import React, { useEffect, useState } from 'react';
import { HFTile } from './tiles';
import type { Density } from '../types';
import { RetryButton } from './tileStates';
import { type Weather, useWeather } from '../state/tauri';
import { weatherView } from '../state/weatherView';
import { CityPrompt } from './CityPrompt';
import type { WeatherLocation } from '../types';
import { redactLocation } from '../state/streamer';
import { formatClockParts, formatHourLabel } from '../state/dateTime';
import { formatTemp, type TempUnit, formatWind, type WindUnit } from '../state/units';
import { NARROW_W, useTileBox } from '../phone/tileBox';
import { Icon } from './Icon';
import type { IconName } from './iconPaths';

function NowAndForecastTileImpl({ density, accent, accent2, streamer = false, hour12, tempUnit, windUnit, needsCity, onPickCity }: {
  density: Density; accent: string; accent2: string; streamer?: boolean;
  /** No city chosen yet — ask for one instead of loading forever. */
  needsCity: boolean;
  /** Absent on the phone, where the forecast is for the PC's city. */
  onPickCity?: (loc: WeatherLocation) => void;
  /** Resolved platform clock format (0.7.2 §3) — resolveHour12 in App. */
  hour12: boolean;
  /** Resolved platform temperature unit — resolveTempUnit in App. */
  tempUnit: TempUnit;
  /** Resolved platform wind-speed unit (0.8.1) — resolveWindUnit in App. */
  windUnit: WindUnit;
}) {
  const poll = useWeather(needsCity);
  const weather = poll.data;
  const asking = !weather && needsCity;
  // Phone card (src/phone/tileBox.tsx): stack time over conditions and let
  // the hourly strip scroll, instead of two big blocks colliding side by side.
  const box = useTileBox();
  const narrow = !!box && box.w < NARROW_W;
  const [time, setTime] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  const clock = formatClockParts(time.getTime(), { hour12 });
  const ss = String(time.getSeconds()).padStart(2, '0');
  const view = weather ? weatherView(weather, time.getTime()) : null;
  const dateLabel = time.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

  const grad = bgFor(weather, accent, accent2);

  return (
    <HFTile
      title="Now & forecast"
      density={density}
      headRight={
        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
          {weather ? <span title={view?.staleText ?? undefined}>{redactLocation(weather.location, streamer)}</span> : ''}
        </span>
      }
      style={{ height: '100%' }}
      source={{ id: poll.healthId }}
    >
      <div style={{
        position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
        background: grad,
        overflow: 'hidden',
      }}>
        {/* TOP — clock + current conditions */}
        {narrow ? (
          <div style={{ flex: '0 0 auto', display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 14px 8px' }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 4 }}>
              <span style={{ fontSize: 44, fontWeight: 700, fontFamily: 'var(--font-display, "JetBrains Mono", ui-monospace, monospace)', letterSpacing: '-0.04em', lineHeight: 0.9, color: '#fff' }}>{clock.hm}</span>
              <span style={{ fontSize: 18, fontWeight: 500, fontFamily: '"JetBrains Mono", ui-monospace, monospace', color: accent, lineHeight: 1 }}>:{ss}</span>
              {clock.dayPeriod && <span style={{ fontSize: 13, fontWeight: 600, lineHeight: 1, color: 'rgba(255,255,255,0.55)' }}>{clock.dayPeriod}</span>}
              <span style={{ marginLeft: 'auto', fontSize: 12, color: 'rgba(255,255,255,0.6)', whiteSpace: 'nowrap' }}>{dateLabel}</span>
            </div>
            {weather ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <WeatherIcon symbol={weather.current_icon} size={36} />
                <span style={{ fontSize: 38, fontWeight: 700, color: '#fff', fontFamily: 'var(--font-display, "JetBrains Mono", ui-monospace, monospace)', lineHeight: 0.9, letterSpacing: '-0.04em' }}>
                  {formatTemp(weather.current_temp_f, 'f', tempUnit)}
                </span>
                <div style={{ marginLeft: 'auto', textAlign: 'right', minWidth: 0 }}>
                  <div style={{ fontSize: 13, color: '#fff', fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{weather.current_label}</div>
                  <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.55)' }}>feels {formatTemp(weather.feels_like_f, 'f', tempUnit)}</div>
                </div>
              </div>
            ) : (
              asking ? null : <ForecastPending poll={poll} />
            )}
            {weather && (
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11, color: 'rgba(255,255,255,0.65)' }}>
                <Stat icon="sunrise" label="" value={weather.sunrise} />
                <Stat icon="sunset" label="" value={weather.sunset} />
                <Stat icon="droplets" label="" value={`${weather.humidity}%`} />
                <Stat icon="wind" label="" value={formatWind(weather.wind_mph, 'mph', windUnit)} />
              </div>
            )}
          </div>
        ) : (
        <div style={{ flex: '0 0 auto', display: 'flex', padding: '14px 14px 6px', gap: 14, minHeight: 0 }}>
          {/* Left: time + date */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', minWidth: 0 }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 4 }}>
                <span style={{
                  fontSize: 52, fontWeight: 700,
                  fontFamily: 'var(--font-display, "JetBrains Mono", ui-monospace, monospace)',
                  letterSpacing: '-0.04em', lineHeight: 0.9, color: '#fff',
                }}>{clock.hm}</span>
                <span style={{
                  fontSize: 22, fontWeight: 500,
                  fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                  color: accent, lineHeight: 1,
                }}>:{ss}</span>
                {clock.dayPeriod && (
                  <span style={{
                    fontSize: 15, fontWeight: 600, lineHeight: 1,
                    color: 'rgba(255,255,255,0.55)',
                  }}>{clock.dayPeriod}</span>
                )}
              </div>
              <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.6)', marginTop: 6 }}>
                {dateLabel} · Week {weekNumber(time)}
              </div>
            </div>
            {weather && (
              <div style={{
                display: 'grid', gridTemplateColumns: 'repeat(2, auto)', gap: '4px 14px',
                fontSize: 11, color: 'rgba(255,255,255,0.65)',
              }}>
                <Stat icon="sunrise" label="rise" value={weather.sunrise} />
                <Stat icon="sunset" label="set"  value={weather.sunset} />
                <Stat icon="droplets" label="hum"  value={`${weather.humidity}%`} />
                <Stat icon="wind" label="wind" value={formatWind(weather.wind_mph, 'mph', windUnit)} />
              </div>
            )}
          </div>

          {/* Right: current temp + icon + label */}
          <div style={{
            flex: '0 0 auto', display: 'flex', flexDirection: 'column',
            alignItems: 'flex-end', justifyContent: 'space-between',
          }}>
            {weather ? (
              <>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
                  <WeatherIcon symbol={weather.current_icon} size={56} />
                  <span style={{
                    fontSize: 64, fontWeight: 700, color: '#fff',
                    fontFamily: 'var(--font-display, "JetBrains Mono", ui-monospace, monospace)',
                    lineHeight: 0.9, letterSpacing: '-0.04em',
                  }}>
                    {formatTemp(weather.current_temp_f, 'f', tempUnit)}
                  </span>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 13, color: '#fff', fontWeight: 500 }}>{weather.current_label}</div>
                  <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.55)' }}>
                    feels {formatTemp(weather.feels_like_f, 'f', tempUnit)}
                  </div>
                </div>
              </>
            ) : (
              asking ? null : <ForecastPending poll={poll} />
            )}
          </div>
        </div>
        )}

        {asking && (
          <div style={{ flex: 1, minHeight: 0, borderTop: '1px solid rgba(255,255,255,0.05)', background: 'rgba(0,0,0,0.12)' }}>
            {onPickCity
              ? <CityPrompt accent={accent} streamer={streamer} onPick={onPickCity} />
              : <div style={{ padding: 14, fontSize: 11.5, textAlign: 'center', color: 'rgba(255,255,255,0.6)' }}>Set your city in Settings on the PC to see the forecast.</div>}
          </div>
        )}

        {/* MIDDLE — hourly strip (next 12 hours) fills what used to be dead space */}
        {!asking && <><div style={{
          flex: 1, minHeight: 0, display: 'flex',
          padding: '4px 12px',
          gap: 0,
          alignItems: 'stretch',
          borderTop: '1px solid rgba(255,255,255,0.05)',
          borderBottom: '1px solid rgba(255,255,255,0.08)',
          background: 'rgba(0,0,0,0.12)',
          // Phone: swipe through the hours instead of squeezing 12 into ~370px.
          overflowX: narrow ? 'auto' : 'hidden', overflowY: 'hidden',
        }}>
          {(view?.hourly.length ? view.hourly : Array.from({ length: 12 }, () => null)).slice(0, 12).map((h, i) => (
            <HourlyCell key={i} hour={h} accent={accent2} isNow={i === 0 && view?.firstHourIsNow !== false} hour12={hour12} tempUnit={tempUnit} fixedWidth={narrow ? 52 : undefined} />
          ))}
        </div>

        {/* BOTTOM — 7-day forecast strip */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${view?.forecast.length || 7}, 1fr)`,
          background: 'rgba(0,0,0,0.18)',
          flexShrink: 0,
        }}>
          {(view?.forecast.length ? view.forecast : Array.from({ length: 7 }, () => null)).map((d, i) => (
            <ForecastDay key={i} day={d} accent={accent} isFirst={i === 0} isToday={i === 0 && view?.firstDayIsToday !== false} tempUnit={tempUnit} stacked={narrow} />
          ))}
        </div></>}
      </div>
    </HFTile>
  );
}

/** Stands in for the conditions block; the clock beside it keeps working. */
function ForecastPending({ poll }: { poll: { error: string | null; refresh: () => void } }) {
  if (!poll.error) return <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Loading forecast…</span>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6, maxWidth: 170, textAlign: 'right' }}>
      <span style={{ fontSize: 11, lineHeight: 1.4, color: '#fca5a5' }}>Can't reach the weather service.</span>
      <RetryButton onRetry={poll.refresh} />
    </div>
  );
}

function HourlyCell({
  hour, accent, isNow, hour12, tempUnit, fixedWidth,
}: {
  /** Phone: cells keep this width and the strip scrolls. */
  fixedWidth?: number;
  hour: import('../state/tauri').HourForecast | null;
  accent: string;
  isNow: boolean;
  hour12: boolean;
  tempUnit: TempUnit;
}) {
  const showRain = (hour?.precip_pct ?? 0) >= 20;
  return (
    <div style={{
      flex: fixedWidth ? `0 0 ${fixedWidth}px` : 1,
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'space-between',
      padding: '6px 4px', gap: 2, minWidth: 0,
      borderLeft: 'none',
      background: isNow ? `${accent}10` : 'transparent',
      position: 'relative',
    }}>
      <span style={{
        fontSize: 11, fontWeight: 600,
        color: isNow ? accent : 'rgba(255,255,255,0.55)',
        textTransform: 'uppercase', letterSpacing: '.06em',
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      }}>
        {isNow ? 'NOW' : hourLabelOf(hour, hour12)}
      </span>
      <WeatherIcon symbol={hour?.icon} size={20} />
      <span style={{
        fontSize: 11, fontWeight: 700, color: '#fff',
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      }}>{hour ? formatTemp(hour.temp_f, 'f', tempUnit) : '—'}</span>
      {showRain && hour && (
        <span style={{
          fontSize: 11, color: '#60a5fa',
          fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        }}>{hour.precip_pct}%</span>
      )}
    </div>
  );
}

/** Hourly-strip label. `hour.hour` is the 0.7.2 additive raw hour — fall back
 *  to the Rust-preformatted 12h label when the payload predates it. */
function hourLabelOf(hour: import('../state/tauri').HourForecast | null, hour12: boolean): string {
  if (!hour) return '—';
  return typeof hour.hour === 'number' ? formatHourLabel(hour.hour, hour12) : hour.time;
}

/** The conditions arrive from the native side as a weather emoji. */
const WEATHER_ICONS: Record<string, [IconName, string]> = {
  '☀': ['sun', '#fbbf24'], '⛅': ['cloud-sun', '#fcd34d'], '☁': ['cloud', '#cbd5e1'], '🌫': ['cloud-fog', '#cbd5e1'],
  '🌦': ['cloud-drizzle', '#93c5fd'], '🌧': ['cloud-rain', '#60a5fa'], '⛈': ['cloud-lightning', '#c4b5fd'],
  '❄': ['cloud-snow', '#e0f2fe'], '🌨': ['cloud-snow', '#e0f2fe'],
};

function WeatherIcon({ symbol, size }: { symbol?: string; size: number }) {
  // Some of these carry an invisible emoji-style marker; it is not part of the key.
  const known = symbol ? WEATHER_ICONS[symbol.replace(/\uFE0F/g, '')] : undefined;
  if (!known) return <span style={{ fontSize: size, lineHeight: 1 }}>{symbol ?? '·'}</span>;
  return <Icon name={known[0]} size={size} style={{ color: known[1] }} />;
}

function Stat({ icon, label, value }: { icon: IconName; label: string; value: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: label ? 6 : 4, fontFamily: '"JetBrains Mono", ui-monospace, monospace', whiteSpace: 'nowrap' }}>
      <Icon name={icon} size={13} style={{ opacity: 0.7 }} />
      {label && <span style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '.08em', minWidth: 28 }}>{label}</span>}
      <span style={{ color: '#fff' }}>{value}</span>
    </div>
  );
}

function ForecastDay({
  day, accent, isFirst, isToday, tempUnit, stacked,
}: {
  /** Phone: high over low, so seven days fit a narrow card. */
  stacked?: boolean;
  day: import('../state/tauri').DayForecast | null;
  accent: string;
  isFirst: boolean;
  isToday: boolean;
  tempUnit: TempUnit;
}) {
  return (
    <div style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      padding: stacked ? '8px 2px' : '10px 6px', gap: 4, minWidth: 0,
      borderLeft: isFirst ? 'none' : '1px solid rgba(255,255,255,0.04)',
      background: isToday ? `${accent}12` : 'transparent',
    }}>
      <span style={{
        fontSize: 11, fontWeight: 600, color: isToday ? accent : 'rgba(255,255,255,0.55)',
        textTransform: 'uppercase', letterSpacing: '.06em',
      }}>
        {day?.day_of_week ?? '—'}
      </span>
      <WeatherIcon symbol={day?.icon} size={24} />
      <div style={{ display: 'flex', flexDirection: stacked ? 'column' : 'row', gap: stacked ? 1 : 6, alignItems: stacked ? 'center' : 'baseline', fontFamily: '"JetBrains Mono", ui-monospace, monospace' }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: '#fff' }}>
          {day ? formatTemp(day.high_f, 'f', tempUnit) : '—'}
        </span>
        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
          {day ? formatTemp(day.low_f, 'f', tempUnit) : ''}
        </span>
      </div>
    </div>
  );
}

function weekNumber(d: Date): number {
  const onejan = new Date(d.getFullYear(), 0, 1);
  return Math.ceil(((d.getTime() - onejan.getTime()) / 86400000 + onejan.getDay() + 1) / 7);
}

/**
 * Background gradient picks up the dominant weather mood — sunny gets warm,
 * rainy gets cool blue, snow gets pale, etc. Falls back to the global accent
 * gradient when we don't have weather yet.
 */
function bgFor(weather: Weather | null, accent: string, accent2: string): string {
  if (!weather) {
    return `linear-gradient(135deg, ${accent}18, ${accent2}10), #0a0c11`;
  }
  const code = weather.current_code;
  // Sunny / clear
  if (code === 0 || code === 1) {
    return 'radial-gradient(ellipse at 80% 0%, rgba(251,191,36,0.18), transparent 55%), linear-gradient(135deg, #1a1814 0%, #0a0c11 60%)';
  }
  // Partly cloudy
  if (code === 2 || code === 3) {
    return 'radial-gradient(ellipse at 75% 10%, rgba(186,210,255,0.10), transparent 60%), linear-gradient(135deg, #131820 0%, #0a0c11 60%)';
  }
  // Fog
  if (code === 45 || code === 48) {
    return 'radial-gradient(ellipse at 50% 30%, rgba(180,180,180,0.13), transparent 70%), #11141a';
  }
  // Rain / showers
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    return 'radial-gradient(ellipse at 60% 0%, rgba(96,165,250,0.18), transparent 55%), linear-gradient(135deg, #0e1722 0%, #0a0c11 60%)';
  }
  // Snow
  if (code >= 71 && code <= 86) {
    return 'radial-gradient(ellipse at 50% 0%, rgba(220,231,255,0.18), transparent 55%), linear-gradient(135deg, #131822 0%, #0a0c11 60%)';
  }
  // Thunderstorm
  if (code === 95 || code === 96 || code === 99) {
    return 'radial-gradient(ellipse at 70% 0%, rgba(167,139,250,0.22), transparent 55%), linear-gradient(135deg, #0c0e18 0%, #06070a 60%)';
  }
  return `linear-gradient(135deg, ${accent}18, ${accent2}10), #0a0c11`;
}

/** Memoised (0.7.3 P2): App re-renders on any tweak change, and this tile's
 *  props are primitives or stable identities, so it can bail out. */
export const NowAndForecastTile = React.memo(NowAndForecastTileImpl);
