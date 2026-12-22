let ctx: AudioContext | null = null;

const PEAK = 0.12;
/** E5 then A5. */
const NOTES = [659.25, 880];

/** A short two-note chime. */
export function playChime(): void {
  try {
    ctx ??= new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    const audio = ctx;
    const play = () => NOTES.forEach((freq, i) => {
      const at = audio.currentTime + i * 0.18;
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      osc.connect(gain).connect(audio.destination);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(PEAK, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.7);
      osc.start(at);
      osc.stop(at + 0.7);
    });
    // Suspended until the first click after a launch. Then there is no sound,
    // rather than one that arrives late.
    if (audio.state === 'running') play();
    else void Promise.race([audio.resume().then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 1000))])
      .then((ok) => { if (ok) play(); });
  } catch (err) {
    console.warn('chime failed', err);
  }
}
