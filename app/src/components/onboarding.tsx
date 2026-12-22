import React, { useEffect, useState } from 'react';
import { LayoutPreview } from './profile';
import { STARTER_INFO, starterKindOf } from '../state/starterProfiles';
import { geocode, type GeocodeResult } from '../state/weatherLocation';
import type { SpectrumState } from '../state/tauri';
import { useSpectrumDemand } from '../state/spectrumDemand';
import type { Profile, WeatherLocation } from '../types';
import { IS_MAC, shortcutLabel } from '../state/platform';
import { ModalPanel } from './ModalPanel';
import { FLASH_WARNING } from './FlashNotice';
import { DisplayPicker } from './DisplayPicker';
import { canPlace, usePlacement, windowPlacement } from '../state/windowPlacement';
import { BrandMark, Icon } from './Icon';
import { appliedUiScale, maxUiScale, monitorSize, setupUiScale, unzoomedWindow } from '../state/uiScale';

const STEPS = ['Welcome', 'Pick a profile', 'Audio & connections', 'Your location', 'Text size', 'Ready'];

export interface OnboardingResult {
  integrations?: ('discord' | 'claude')[];
  audio?: string;          // legacy — no longer collected; kept optional so App.tsx compiles
  profileId?: string;      // id of profile chosen on the "Pick a profile" step
  hiddenForActive?: Partial<Record<string, boolean>>; // legacy — no longer collected; kept optional so App.tsx compiles
  /** Chosen on the "Your location" step (0.9.6) — undefined means the user
   *  skipped it, and the location tiles ask for a city. */
  weatherLocation?: WeatherLocation;
  /** Interface scale from the "Text size" step. */
  uiScale?: number;
}

export function Onboarding({ accent, profiles, spectrumRef, audioSourceLabel, onAllowAudio, uiScale, reduceFlashing, onReduceFlashing, onFinish }: {
  /** Set while macOS has not been asked for audio access yet. */
  onAllowAudio?: () => void;
  spectrumRef: React.MutableRefObject<SpectrumState>;
  audioSourceLabel: string;
  /** The first step carries the flashing notice, so it is read before any
   *  visualizer plays. Applied at once: Skip must not lose it. */
  reduceFlashing: boolean;
  onReduceFlashing: (on: boolean) => void;
  /** The scale in use, or null on a first run: then one is suggested. */
  uiScale: number | null;
  accent: string;
  profiles: Profile[];
  onFinish: (result?: OnboardingResult) => void;
}) {
  const [integrations, setIntegrations] = useState<('discord' | 'claude')[]>([]);
  const [step, setStep] = useState(0);
  const [back, setBack] = useState(false);
  const goTo = (next: number) => { setBack(next < step); setStep(next); };
  const [profile, setProfile] = useState<string | null>(null);
  const [location, setLocation] = useState<WeatherLocation | null>(null);

  const [pickedScale, setPickedScale] = useState(uiScale);
  const scale = setupUiScale(pickedScale, monitorSize());

  const buildResult = (): OnboardingResult => ({
    profileId: profile ?? undefined,
    integrations,
    weatherLocation: location ?? undefined,
    uiScale: scale.value,
  });

  return (
    <ModalPanel page label="Set up your dashboard" style={{
      position: 'absolute', inset: 0, zIndex: 90,
      background: 'var(--surface-canvas, #06070a)',
      display: 'flex', flexDirection: 'column',
    }}>
      <div style={{
        position: 'absolute', inset: 0,
        background: `radial-gradient(ellipse at 30% 20%, ${accent}25 0%, transparent 50%), radial-gradient(ellipse at 70% 80%, ${accent}15 0%, transparent 50%)`,
        opacity: 0.7,
      }} />
      <div style={{ position: 'absolute', inset: 0, background: 'radial-gradient(ellipse at 50% 50%, transparent 30%, rgba(0,0,0,0.5) 100%)' }} />
      <div style={{ position: 'relative', zIndex: 2, padding: '32px 48px', display: 'flex', alignItems: 'center', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <BrandMark size={28} />
          <span style={{ fontSize: 16, fontWeight: 700 }}>Hub</span>
        </div>
        <div style={{ flex: 1 }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {STEPS.map((s, i) => (
            <React.Fragment key={s}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{
                  width: 22, height: 22, borderRadius: 11,
                  background: i < step ? accent : 'transparent',
                  border: i === step ? `2px solid ${accent}` : (i < step ? 'none' : '2px solid rgba(255,255,255,0.15)'),
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 11, fontWeight: 700, color: i < step ? '#000' : (i === step ? accent : 'var(--text-muted)'),
                }}>{i < step ? '✓' : i + 1}</div>
                <span style={{ fontSize: 12, color: i <= step ? '#fff' : 'var(--text-muted)', fontWeight: i === step ? 600 : 400 }}>{s}</span>
              </div>
              {i < STEPS.length - 1 && <div style={{ width: 24, height: 1, background: i < step ? accent : 'rgba(255,255,255,0.1)' }} />}
            </React.Fragment>
          ))}
        </div>
        <div style={{ flex: 1 }} />
        <button onClick={() => onFinish()} style={{ fontSize: 11, color: 'var(--text-muted)', background: 'transparent', border: 'none', cursor: 'pointer' }}>Skip setup</button>
      </div>
      <div key={step} style={{
        flex: 1, minHeight: 0, overflowY: 'auto', position: 'relative', zIndex: 2,
        display: 'flex', alignItems: 'safe center', justifyContent: 'center', padding: 40,
        // Slides in the way you are going. Not on the first step: the whole page is arriving then.
        animation: step === 0 && !back ? undefined : `${back ? 'step-back' : 'step-next'} var(--dur-base) var(--ease-out)`,
      }}>
        {step === 0 && <OnbWelcome accent={accent} reduceFlashing={reduceFlashing} onReduceFlashing={onReduceFlashing} />}
        {step === 1 && <OnbProfile accent={accent} profiles={profiles} value={profile} setValue={setProfile} />}
        {step === 2 && <OnbAudio accent={accent} spectrumRef={spectrumRef} source={audioSourceLabel} onAllowAudio={onAllowAudio} integrations={integrations} setIntegrations={setIntegrations} />}
        {step === 3 && <OnbLocation accent={accent} value={location} setValue={setLocation} />}
        {step === 4 && <OnbTextSize accent={accent} {...scale} setValue={setPickedScale} />}
        {step === 5 && <OnbReady accent={accent} profile={profile} profiles={profiles} />}
      </div>
      <div style={{ position: 'relative', zIndex: 2, padding: '24px 48px', display: 'flex', alignItems: 'center', gap: 12, borderTop: '1px solid rgba(255,255,255,0.04)' }}>
        <button onClick={() => step > 0 && goTo(step - 1)} disabled={step === 0} style={{
          padding: '10px 18px', fontSize: 13, fontWeight: 500,
          background: 'transparent', color: step === 0 ? 'var(--text-disabled)' : 'rgba(255,255,255,0.7)',
          border: '1px solid rgba(255,255,255,0.08)', borderRadius: 8,
          cursor: step === 0 ? 'default' : 'pointer',
        }}>← Back</button>
        <div style={{ flex: 1 }} />
        <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: '"JetBrains Mono", ui-monospace, monospace' }}>Step {step + 1} of {STEPS.length}</span>
        <div style={{ flex: 1 }} />
        {step < STEPS.length - 1 ? (
          <button onClick={() => goTo(step + 1)} style={{
            padding: '10px 22px', fontSize: 13, fontWeight: 600,
            background: accent, color: '#000', border: 'none', borderRadius: 8,
            cursor: 'pointer', boxShadow: `0 8px 24px -6px ${accent}aa`,
          }}>Continue →</button>
        ) : (
          <button onClick={() => onFinish(buildResult())} style={{
            padding: '10px 22px', fontSize: 13, fontWeight: 600,
            background: accent, color: '#000', border: 'none', borderRadius: 8,
            cursor: 'pointer', boxShadow: `0 8px 24px -6px ${accent}aa`,
          }}>Launch Hub →</button>
        )}
      </div>
    </ModalPanel>
  );
}

/** "Your location" (0.9.6) — every fresh install used to start on the
 *  hardcoded Knoxville default with nothing ever asking. One search step:
 *  the same Open-Meteo geocoder Settings uses, skippable (the footer's
 *  Continue works with nothing chosen; the location tiles then ask). */
function OnbLocation({ accent, value, setValue }: {
  accent: string;
  value: WeatherLocation | null;
  setValue: (l: WeatherLocation | null) => void;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const q = query.trim();
    setError(null);
    if (q.length < 2) { setResults([]); setSearching(false); return; }
    setSearching(true);
    const id = window.setTimeout(() => {
      geocode(q)
        .then((r) => { if (cancelled) return; setResults(r); setSearching(false); setError(null); })
        .catch(() => { if (cancelled) return; setSearching(false); setError('Search failed — check your connection, or skip this step.'); });
    }, 350);
    return () => { cancelled = true; window.clearTimeout(id); };
  }, [query]);

  const field: React.CSSProperties = {
    width: '100%', padding: '10px 14px', fontSize: 14, borderRadius: 8,
    background: 'rgba(0,0,0,0.3)', color: '#fff',
    border: '1px solid rgba(255,255,255,0.1)', fontFamily: 'inherit',
  };
  return (
    <div style={{ maxWidth: 560, width: '100%', textAlign: 'center' }}>
      <h2 style={{ fontSize: 24, fontWeight: 700, margin: '0 0 10px' }}>Where are you?</h2>
      <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.55)', lineHeight: 1.6, margin: '0 0 24px' }}>
        Weather, radar, sun, air quality and pollen tiles all key off one place.
        Search your city, or skip this and set it later. Until then those tiles
        ask for a city.
      </p>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search a city…"
        autoFocus
        spellCheck={false}
        style={field}
      />
      {error && (
        <div style={{ marginTop: 10, fontSize: 12, color: '#fca5a5' }}>{error}</div>
      )}
      <div style={{ marginTop: 10, textAlign: 'left', maxHeight: 220, overflowY: 'auto' }}>
        {searching && <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: 8 }}>Searching…</div>}
        {!searching && results.map((r) => {
          const selected = value?.label === r.label;
          return (
            <button
              key={`${r.label}:${r.lat}`}
              onClick={() => setValue({ label: r.label, lat: r.lat, lon: r.lon })}
              style={{
                display: 'flex', alignItems: 'center', gap: 10, width: '100%',
                padding: '9px 12px', borderRadius: 8, cursor: 'pointer', textAlign: 'left',
                background: selected ? `${accent}18` : 'transparent',
                border: selected ? `1px solid ${accent}55` : '1px solid transparent',
                color: selected ? accent : 'rgba(255,255,255,0.8)', fontSize: 13,
              }}
            >
              <span style={{ fontSize: 14 }}><Icon name={selected ? 'check' : 'map-pin'} size={15} /></span>
              {r.label}
            </button>
          );
        })}
      </div>
      {value && (
        <div style={{ marginTop: 14, fontSize: 12.5, color: 'rgba(255,255,255,0.6)' }}>
          Using <span style={{ color: accent, fontWeight: 600 }}>{value.label}</span>
        </div>
      )}
    </div>
  );
}

/** A second monitor usually sits further away than the main one, so its size
 *  only suggests a starting point. The sample shows the text at the size it
 *  will have; nothing is zoomed until setup finishes. */
function OnbTextSize({ accent, value, suggested, options, setValue }: {
  accent: string; value: number; suggested: number; options: number[]; setValue: (v: number) => void;
}) {
  const windowLimit = maxUiScale(unzoomedWindow());
  const px = (n: number) => n * value / appliedUiScale();
  return (
    <div style={{ maxWidth: 640, width: '100%', textAlign: 'center' }}>
      <h2 style={{ fontSize: 24, fontWeight: 700, margin: '0 0 10px' }}>Can you read this from where you sit?</h2>
      <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.55)', lineHeight: 1.6, margin: '0 0 24px' }}>
        Pick the size that is comfortable at your usual distance. You can change it
        later in Settings, under Appearance.
      </p>
      <div role="group" aria-label="Text size" style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
        {options.map((s) => (
          <button key={s} onClick={() => setValue(s)} aria-pressed={s === value} style={{
            padding: '9px 14px', fontSize: 13, fontWeight: 600, borderRadius: 8, cursor: 'pointer',
            background: s === value ? `${accent}18` : 'transparent',
            border: s === value ? `1px solid ${accent}66` : '1px solid rgba(255,255,255,0.1)',
            color: s === value ? accent : 'rgba(255,255,255,0.8)',
          }}>{Math.round(s * 100)}%{s === suggested && ' · suggested'}</button>
        ))}
      </div>
      {value > windowLimit && (
        <p role="status" style={{ fontSize: 12, color: 'rgba(255,255,255,0.65)', margin: '12px 0 0' }}>
          Shown at {Math.floor(windowLimit * 100)}% until you make the window larger.
        </p>
      )}
      <div style={{ height: 210, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{
          width: px(270), padding: px(12), borderRadius: px(14), textAlign: 'left', boxSizing: 'border-box',
          background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.1)',
        }}>
          <div style={{ fontSize: px(11), fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.55)' }}>Now playing</div>
          <div style={{ fontSize: px(16), fontWeight: 700, margin: `${px(6)}px 0 ${px(2)}px` }}>A song you like</div>
          <div style={{ fontSize: px(12), color: 'rgba(255,255,255,0.65)' }}>The artist, and the album it is from</div>
        </div>
      </div>
    </div>
  );
}

function OnbWelcome({ accent, reduceFlashing, onReduceFlashing }: { accent: string; reduceFlashing: boolean; onReduceFlashing: (on: boolean) => void }) {
  return (
    <div style={{ maxWidth: 720, textAlign: 'center' }}>
      <div style={{
        width: 96, height: 96, margin: '0 auto 32px', borderRadius: 24,
        background: `linear-gradient(135deg, ${accent}, ${accent}66)`,
        boxShadow: `0 20px 80px -10px ${accent}88`,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}>
        <Icon name="audio-lines" size={52} style={{ color: '#000' }} />
      </div>
      <h1 style={{ fontSize: 56, fontWeight: 800, margin: '0 0 16px 0', letterSpacing: '-0.03em' }}>
        Your second monitor, finally with a job.
      </h1>
      <p style={{ fontSize: 18, color: 'rgba(255,255,255,0.6)', lineHeight: 1.5, margin: '0 0 40px 0' }}>
        Hub turns spare screens into a glanceable cockpit. Audio reactive visualizers, system monitor, your apps as tiles —
        all themed to whatever's playing. {IS_MAC ? 'macOS asks once for permission to hear your audio' : 'Audio just works out of the box'} — and you can point the visualizer at a single app instead of the whole mix anytime in Settings.
      </p>
      <div style={{ display: 'flex', gap: 24, justifyContent: 'center', marginTop: 48 }}>
        {[
          { i: 'audio-lines' as const, label: 'Audio reactive' },
          { i: 'cpu' as const, label: 'System monitor' },
          { i: 'layout-grid' as const, label: 'App tiles' },
          { i: 'palette' as const, label: 'Theme-linked' },
        ].map((f) => (
          <div key={f.label} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
            <div style={{ width: 48, height: 48, borderRadius: 10, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22, color: accent }}><Icon name={f.i} size={22} /></div>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{f.label}</span>
          </div>
        ))}
      </div>
      <div style={{ marginTop: 40, fontSize: 13, lineHeight: 1.55, color: 'rgba(255,255,255,0.72)' }}>
        {FLASH_WARNING}
        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 10, cursor: 'pointer', color: '#fff' }}>
          <input type="checkbox" checked={reduceFlashing} onChange={(e) => onReduceFlashing(e.target.checked)} style={{ accentColor: accent, width: 15, height: 15 }} />
          Reduce flashing
        </label>
      </div>
      {canPlace && <OnbDisplay accent={accent} />}
    </div>
  );
}

/** Which monitor, and whether to fill it. Takes effect at once, so the rest of
 *  the setup already happens where the hub is going to live. */
function OnbDisplay({ accent }: { accent: string }) {
  const { filling } = usePlacement();
  return (
    <div style={{ marginTop: 40, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, fontSize: 13, color: 'rgba(255,255,255,0.75)' }}>
      <DisplayPicker accent={accent} />
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
        <input
          type="checkbox" checked={filling} style={{ accentColor: accent }}
          onChange={() => { windowPlacement.toggle().catch((err) => console.warn('fullscreen failed:', err)); }}
        />
        {IS_MAC ? 'Fill this display (⌃⌘F later)' : 'Fill this monitor, taskbar included (F11 later)'}
      </label>
    </div>
  );
}

function OnbProfile({ accent, profiles, value, setValue }: {
  accent: string;
  profiles: Profile[];
  value: string | null;
  setValue: (s: string) => void;
}) {
  // The user's first 3 real profiles, drawn from their real tiles. On a replay
  // these may be customised, so the starter blurb shows only while it is true.
  const cards = profiles.slice(0, 3).map((p) => {
    const kind = starterKindOf(p.landscape.tiles, 'landscape');
    const count = p.landscape.tiles.length;
    return {
      id: p.id,
      name: p.name,
      subtitle: kind ? STARTER_INFO[kind].subtitle : `Your layout, ${count} tile${count === 1 ? '' : 's'}`,
      tiles: p.landscape.tiles,
      color: p.color,
    };
  });
  return (
    <div style={{ maxWidth: 1200, width: '100%' }}>
      <h1 style={{ fontSize: 40, fontWeight: 700, margin: '0 0 8px 0', letterSpacing: '-0.02em', textAlign: 'center' }}>Pick a starter layout</h1>
      <p style={{ fontSize: 15, color: 'var(--text-muted)', margin: '0 0 36px 0', textAlign: 'center' }}>You can have multiple profiles and switch with {shortcutLabel('mod+1-9')}. Customize anytime.</p>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.max(1, cards.length)}, 1fr)`, gap: 18 }}>
        {cards.map((p) => (
          <button key={p.id} onClick={() => setValue(p.id)} style={{
            padding: 0, borderRadius: 12, overflow: 'hidden', textAlign: 'left',
            background: value === p.id ? `${accent}10` : 'rgba(255,255,255,0.02)',
            border: value === p.id ? `2px solid ${accent}` : '2px solid rgba(255,255,255,0.06)',
            cursor: 'pointer', color: '#fff',
            transform: value === p.id ? 'translateY(-2px)' : 'none',
            boxShadow: value === p.id ? `0 12px 40px -8px ${accent}88` : 'none',
          }}>
            <LayoutPreview tiles={p.tiles} color={p.color} />
            <div style={{ padding: 18 }}>
              <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 4 }}>{p.name}</div>
              <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.55)' }}>{p.subtitle}</div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

function OnbReady({ accent, profile, profiles }: {
  accent: string;
  profile: string | null;
  profiles: { id: string; name: string }[];
}) {
  const profileName = profile ? (profiles.find((p) => p.id === profile)?.name ?? profiles[0]?.name ?? 'Work') : (profiles[0]?.name ?? 'Work');
  return (
    <div style={{ maxWidth: 720, textAlign: 'center' }}>
      <div style={{
        width: 96, height: 96, margin: '0 auto 32px', borderRadius: 24,
        background: `linear-gradient(135deg, ${accent}, ${accent}88)`,
        boxShadow: `0 20px 80px -10px ${accent}88`,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}>
        <Icon name="check" size={52} style={{ color: '#000' }} />
      </div>
      <h1 style={{ fontSize: 48, fontWeight: 800, margin: '0 0 16px 0', letterSpacing: '-0.03em' }}>You're set.</h1>
      <p style={{ fontSize: 16, color: 'rgba(255,255,255,0.6)', lineHeight: 1.5, margin: '0 0 40px 0' }}>
        Hub will launch with your <b style={{ color: accent }}>{profileName}</b> profile.
      </p>
      <div style={{
        padding: 20, borderRadius: 12, background: 'rgba(255,255,255,0.02)',
        border: '1px solid rgba(255,255,255,0.06)', textAlign: 'left',
        display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 12,
      }}>
        <KbHint k={shortcutLabel('mod+E')} desc="Toggle edit mode" />
        <KbHint k={shortcutLabel('mod+1-9')} desc="Switch profiles" />
        <KbHint k="V" desc="Cycle viz mode" />
        <KbHint k={shortcutLabel('mod+K')} desc="Find anything" />
      </div>
    </div>
  );
}

function KbHint({ k, desc }: { k: string; desc: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <kbd style={{
        padding: '4px 10px', fontSize: 11, fontWeight: 600,
        background: 'rgba(255,255,255,0.06)', color: '#fff',
        border: '1px solid rgba(255,255,255,0.1)', borderRadius: 5,
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        minWidth: 60, textAlign: 'center',
      }}>{k}</kbd>
      <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>{desc}</span>
    </div>
  );
}

function OnbAudio({ accent, spectrumRef, source, onAllowAudio, integrations, setIntegrations }: {
  onAllowAudio?: () => void;
  accent: string; spectrumRef: React.MutableRefObject<SpectrumState>; source: string;
  integrations: ('discord' | 'claude')[]; setIntegrations: (value: ('discord' | 'claude')[]) => void;
}) {
  const [level, setLevel] = useState(0);
  const [detected, setDetected] = useState(false);
  useSpectrumDemand();
  useEffect(() => {
    const timer = setInterval(() => {
      const audio = spectrumRef.current;
      const next = audio.live ? Math.max(0, Math.min(1, audio.level)) : 0;
      setLevel(next);
      if (next > .005) setDetected(true);
    }, 250);
    return () => clearInterval(timer);
  }, [spectrumRef]);
  return <div style={{ maxWidth: 640, width: '100%' }}>
    <h2>Check your audio</h2>
    {onAllowAudio ? <>
      <p>The visualizers react to what this Mac is playing, so macOS will ask whether the app may record its audio. Nothing is recorded, stored or sent anywhere. If Music or Spotify is open, macOS also asks to let the app see and control what is playing there.</p>
      <button onClick={onAllowAudio} style={{ padding: '8px 16px', marginBottom: 14, fontSize: 13, fontWeight: 600, background: accent, color: '#000', border: 'none', borderRadius: 8, cursor: 'pointer' }}>Allow audio access</button>
    </> : <p>Play some music or a video. Listening to {source}.</p>}
    <meter aria-label="Audio input level" min={0} max={1} value={level} style={{ width: '100%', height: 24, accentColor: accent }} />
    <p role="status">{detected ? 'Audio activity detected ✓' : 'Waiting for audio activity. Silence is okay — you can continue and choose an audio source in Settings.'}</p>
    <h3>Optional connections</h3>
    <p>Your starter profiles work with local tiles. Add these integrations to the selected profile if you want them; each tile will guide you through its own setup.</p>
    {(['discord', 'claude'] as const).map(type => <label key={type} style={{ display: 'block', margin: '10px 0' }}><input type="checkbox" checked={integrations.includes(type)} onChange={e => setIntegrations(e.target.checked ? [...integrations, type] : integrations.filter(t => t !== type))} /> {type === 'discord' ? 'Discord' : 'Claude'} tile</label>)}
  </div>;
}
