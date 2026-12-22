//! Turns the newest mono samples into log-spaced spectrum bands.
//!
//! One 2048-point FFT of the raw signal cannot tell bass bands apart: at 48 kHz
//! its bins are 23 Hz wide, wider than the lowest bands, so neighbours read the
//! same bin and moved as one block. Faster devices were worse, down to eleven
//! bands reading nothing but DC at 192 kHz. So:
//!
//! 1. anything well above 48 kHz is reduced to about that first, which keeps
//!    the analysis window the same length in time on every device;
//! 2. bass gets its own FFT with 6 Hz bins, faded into the normal one between
//!    150 and 300 Hz;
//! 3. a band narrower than its bins is read between them.

use rustfft::{num_complex::Complex32, Fft, FftPlanner};
use std::{f32::consts::PI, sync::Arc};

pub const FFT_SIZE: usize = 2048;
/// Working samples behind the bass FFT: 85 ms at 48 kHz. Longer would separate
/// low notes better but smear kicks.
const LOW_WINDOW: usize = 4096;
/// Extra reduction for the bass FFT. Its input is then a quarter of
/// `FFT_SIZE`, and the zero padding up to it gives the smooth 6 Hz steps.
const LOW_FACTOR: usize = 4;
const LOW_LEN: usize = LOW_WINDOW / LOW_FACTOR;
const FADE_FROM_HZ: f32 = 150.0;
const FADE_TO_HZ: f32 = 300.0;

/// How many device samples become one working sample.
fn rate_factor(rate: f32) -> usize {
    ((rate / 48_000.0).round() as usize).clamp(1, 4)
}

/// Device frames one analysis looks at. The ring must hold this many.
pub fn frames_needed(rate: f32) -> usize {
    let factor = rate_factor(rate);
    (LOW_WINDOW + taps(LOW_FACTOR)) * factor + taps(factor)
}

/// The most `frames_needed` can be.
pub const MAX_FRAMES: usize = (LOW_WINDOW + 16 * LOW_FACTOR + 1) * 4 + 16 * 4 + 1;

fn taps(factor: usize) -> usize {
    if factor == 1 { 1 } else { 16 * factor + 1 }
}

/// Low-pass that removes what a `factor` reduction would fold back.
fn low_pass(factor: usize) -> Vec<f32> {
    let n = taps(factor);
    let mid = (n / 2) as f32;
    let mut h: Vec<f32> = (0..n)
        .map(|i| {
            let x = i as f32 - mid;
            let cutoff = 1.0 / factor as f32;
            let sinc = if x == 0.0 { cutoff } else { (PI * x * cutoff).sin() / (PI * x) };
            let window = if n == 1 { 1.0 } else { 0.54 - 0.46 * (2.0 * PI * i as f32 / (n - 1) as f32).cos() };
            sinc * window
        })
        .collect();
    let sum: f32 = h.iter().sum();
    h.iter_mut().for_each(|v| *v /= sum);
    h
}

/// Fill `out` with every `factor`-th filtered sample, ending at the newest one.
fn reduce(input: &[f32], factor: usize, filter: &[f32], out: &mut [f32]) {
    let n = out.len();
    for (i, o) in out.iter_mut().enumerate() {
        let end = input.len() - (n - 1 - i) * factor;
        *o = input[end - filter.len()..end].iter().zip(filter).map(|(s, h)| s * h).sum();
    }
}

/// Where one band reads one FFT.
enum Read {
    /// Mean power over whole bins.
    Bins(usize, usize),
    /// Narrower than two bins: between two of them, at the band's centre.
    At(usize, f32),
}

impl Read {
    fn new(f0: f32, f1: f32, bin_hz: f32) -> Self {
        let last = FFT_SIZE / 2;
        if (f1 - f0) / bin_hz >= 2.0 {
            let start = ((f0 / bin_hz).floor() as usize).min(last);
            let end = ((f1 / bin_hz).ceil() as usize).min(last).max(start + 1);
            Read::Bins(start, end)
        } else {
            let at = ((f0 * f1).sqrt() / bin_hz).min(last as f32 - 1.0);
            Read::At(at as usize, at.fract())
        }
    }

    fn magnitude(&self, fft: &[Complex32]) -> f32 {
        match *self {
            Read::Bins(start, end) => {
                let power: f32 = fft[start..end].iter().map(|c| c.norm_sqr()).sum();
                (power / (end - start) as f32).sqrt()
            }
            Read::At(bin, part) => fft[bin].norm() * (1.0 - part) + fft[bin + 1].norm() * part,
        }
    }
}

struct Band {
    high: Read,
    low: Read,
    /// How much of the bass FFT this band uses, 0 to 1.
    low_share: f32,
}

pub struct Analyzer {
    frames: usize,
    factor: usize,
    filter: Vec<f32>,
    low_filter: Vec<f32>,
    fft: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    low_window: Vec<f32>,
    bands: Vec<Band>,
    /// The signal at the working rate.
    work: Vec<f32>,
    low: Vec<f32>,
    high_out: Vec<Complex32>,
    low_out: Vec<Complex32>,
    scratch: Vec<Complex32>,
}

impl Analyzer {
    pub fn new(rate: f32, bands: usize, fmin: f32, fmax: f32) -> Self {
        let factor = rate_factor(rate);
        let bin_hz = rate / factor as f32 / FFT_SIZE as f32;
        let edge = |b: usize| fmin * (fmax / fmin).powf(b as f32 / bands as f32);
        let bands = (0..bands)
            .map(|b| {
                let (f0, f1) = (edge(b), edge(b + 1));
                let fade = ((f0 * f1).sqrt() / FADE_FROM_HZ).ln() / (FADE_TO_HZ / FADE_FROM_HZ).ln();
                Band {
                    high: Read::new(f0, f1, bin_hz),
                    low: Read::new(f0, f1, bin_hz / LOW_FACTOR as f32),
                    low_share: 1.0 - fade.clamp(0.0, 1.0),
                }
            })
            .collect();
        let fft = FftPlanner::<f32>::new().plan_fft_forward(FFT_SIZE);
        // The bass window leans on the newest quarter, so its centre is no older
        // than the short window's and a kick shows up at the same moment.
        let peak = LOW_LEN * 3 / 4;
        let low_window = (0..LOW_LEN)
            .map(|i| {
                let x = if i < peak { i as f32 / peak as f32 } else { (LOW_LEN - i) as f32 / (LOW_LEN - peak) as f32 };
                0.5 - 0.5 * (PI * x).cos()
            })
            .collect();
        Analyzer {
            frames: frames_needed(rate),
            factor,
            filter: low_pass(factor),
            low_filter: low_pass(LOW_FACTOR),
            window: (0..FFT_SIZE).map(|i| 0.5 - 0.5 * (2.0 * PI * i as f32 / FFT_SIZE as f32).cos()).collect(),
            low_window,
            bands,
            work: vec![0.0; LOW_WINDOW + taps(LOW_FACTOR)],
            low: vec![0.0; LOW_LEN],
            high_out: vec![Complex32::default(); FFT_SIZE],
            low_out: vec![Complex32::default(); FFT_SIZE],
            scratch: vec![Complex32::default(); fft.get_inplace_scratch_len()],
            fft,
        }
    }

    /// Mono samples `load` wants.
    pub fn frames(&self) -> usize {
        self.frames
    }

    /// Device samples per working sample.
    pub fn factor(&self) -> usize {
        self.factor
    }

    /// Take the newest `frames()` mono samples.
    pub fn load(&mut self, mono: &[f32]) {
        reduce(mono, self.factor, &self.filter, &mut self.work);
    }

    /// The newest `FFT_SIZE` samples at the working rate.
    pub fn recent(&self) -> &[f32] {
        &self.work[self.work.len() - FFT_SIZE..]
    }

    /// Level per band in dB, untilted, for what `load` took.
    pub fn analyze(&mut self, db: &mut [f32]) {
        let recent = &self.work[self.work.len() - FFT_SIZE..];
        for ((out, s), w) in self.high_out.iter_mut().zip(recent).zip(&self.window) {
            *out = Complex32::new(s * w, 0.0);
        }
        self.fft.process_with_scratch(&mut self.high_out, &mut self.scratch);

        reduce(&self.work, LOW_FACTOR, &self.low_filter, &mut self.low);
        self.low_out.fill(Complex32::default());
        for ((out, s), w) in self.low_out.iter_mut().zip(&self.low).zip(&self.low_window) {
            *out = Complex32::new(s * w, 0.0);
        }
        self.fft.process_with_scratch(&mut self.low_out, &mut self.scratch);

        let high_scale = 1.0 / FFT_SIZE as f32;
        let low_scale = 1.0 / LOW_LEN as f32;
        for (out, band) in db.iter_mut().zip(&self.bands) {
            let high = if band.low_share < 1.0 { band.high.magnitude(&self.high_out) * high_scale } else { 0.0 };
            let low = if band.low_share > 0.0 { band.low.magnitude(&self.low_out) * low_scale } else { 0.0 };
            let magnitude = low * band.low_share + high * (1.0 - band.low_share);
            *out = 20.0 * (magnitude + 1e-10 * high_scale).log10();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATES: [f32; 6] = [44_100.0, 48_000.0, 88_200.0, 96_000.0, 176_400.0, 192_000.0];

    fn levels(rate: f32, signal: impl Fn(f32) -> f32) -> Vec<f32> {
        let mut a = Analyzer::new(rate, 64, 30.0, 16_000.0);
        let mono: Vec<f32> = (0..a.frames()).map(|i| signal(i as f32 / rate)).collect();
        a.load(&mono);
        let mut db = vec![0.0; 64];
        a.analyze(&mut db);
        db
    }
    fn tone(hz: f32) -> impl Fn(f32) -> f32 {
        move |t| (2.0 * PI * hz * t).sin()
    }
    fn loudest(db: &[f32]) -> usize {
        (0..db.len()).max_by(|a, b| db[*a].total_cmp(&db[*b])).unwrap()
    }
    fn band_of(hz: f32) -> i32 {
        ((hz / 30.0).ln() / (16_000.0f32 / 30.0).ln() * 64.0) as i32
    }

    #[test]
    fn a_tone_peaks_in_its_own_band_at_every_rate() {
        for rate in RATES {
            for hz in [40.0, 55.0, 80.0, 110.0, 200.0, 440.0, 1_000.0, 5_000.0, 12_000.0] {
                let at = loudest(&levels(rate, tone(hz))) as i32;
                assert!((at - band_of(hz)).abs() <= 1, "{rate} Hz: {hz} Hz landed in band {at}, not {}", band_of(hz));
            }
        }
    }

    #[test]
    fn neighbouring_bass_bands_never_read_the_same_thing() {
        for rate in RATES {
            let db = levels(rate, |t| tone(37.0)(t) + 0.5 * tone(71.0)(t) + 0.3 * tone(143.0)(t));
            for b in 0..24 {
                assert_ne!(db[b], db[b + 1], "{rate} Hz: bands {b} and {}", b + 1);
            }
        }
    }

    #[test]
    fn the_same_sound_reads_the_same_at_every_rate() {
        for hz in [60.0, 150.0, 210.0, 300.0, 1_000.0, 8_000.0] {
            let expected = levels(48_000.0, tone(hz))[band_of(hz) as usize];
            for rate in RATES {
                let level = levels(rate, tone(hz))[band_of(hz) as usize];
                assert!((level - expected).abs() < 2.0, "{rate} Hz: {hz} Hz reads {level} dB, not {expected}");
            }
        }
    }

    #[test]
    fn ultrasound_does_not_fold_into_the_picture() {
        for rate in [96_000.0, 192_000.0] {
            let db = levels(rate, tone(rate / 2.0 - 8_000.0));
            assert!(db[loudest(&db)] < -45.0, "{rate} Hz: {}", db[loudest(&db)]);
        }
    }

    #[test]
    fn a_kick_reaches_half_height_within_a_few_frames() {
        for rate in [48_000.0, 192_000.0] {
            let mut a = Analyzer::new(rate, 64, 30.0, 16_000.0);
            let mut db = vec![0.0; 64];
            let band = band_of(60.0) as usize;
            let mut at = |ms: f32| {
                let start = (a.frames() as f32 - ms / 1000.0 * rate) as usize;
                let mono: Vec<f32> = (0..a.frames())
                    .map(|i| if i < start { 0.0 } else { tone(60.0)((i - start) as f32 / rate) })
                    .collect();
                a.load(&mono);
                a.analyze(&mut db);
                db[band]
            };
            let full = at(200.0);
            assert!(at(35.0) > full - 6.5, "{rate}: {} of {full}", at(35.0));
        }
    }

    #[test]
    fn frames_needed_fits_the_limit() {
        for rate in RATES.into_iter().chain([8_000.0, 16_000.0, 384_000.0, 768_000.0]) {
            assert!(frames_needed(rate) <= MAX_FRAMES, "{rate}");
            Analyzer::new(rate, 64, 30.0, 16_000.0);
        }
    }
}
