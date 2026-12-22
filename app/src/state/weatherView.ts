// What the forecast tile may honestly show of a payload that could be hours
// old: a laptop back from sleep, or a long offline spell, must not label
// yesterday's first hour NOW.

/** Rust polls every 30 minutes; older than two polls counts as stale. */
export const WEATHER_POLL_MS = 30 * 60_000;

export interface DatedWeather<H extends { iso?: string }, D extends { date: string }> {
  fetched_at_ms?: number;
  /** The forecast city's offset — its times are local to it, not to this PC. */
  utc_offset_seconds?: number;
  hourly: H[];
  forecast: D[];
}

function agoText(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  return hours < 48 ? `Updated ${hours} h ago` : `Updated ${Math.floor(hours / 24)} days ago`;
}

export function weatherView<H extends { iso?: string }, D extends { date: string }>(w: DatedWeather<H, D>, nowMs: number) {
  if (w.fetched_at_ms === undefined || w.utc_offset_seconds === undefined) {
    return { hourly: w.hourly, forecast: w.forecast, firstHourIsNow: true, firstDayIsToday: true, staleText: null };
  }
  const local = new Date(nowMs + w.utc_offset_seconds * 1000).toISOString();
  const hour = local.slice(0, 13);
  const today = local.slice(0, 10);
  const hourly = w.hourly.filter((h) => !h.iso || h.iso.slice(0, 13) >= hour);
  const forecast = w.forecast.filter((d) => d.date >= today);
  const age = nowMs - w.fetched_at_ms;
  return {
    hourly, forecast,
    firstHourIsNow: hourly[0]?.iso?.slice(0, 13) === hour,
    firstDayIsToday: forecast[0]?.date === today,
    staleText: age > 2 * WEATHER_POLL_MS ? agoText(age) : null,
  };
}
