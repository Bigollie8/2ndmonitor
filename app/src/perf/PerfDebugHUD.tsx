/** Live performance-debug HUD.
 *
 * Renders a fixed-position panel in the top-right of the viewport. Subscribes
 * to the perf debug store and refreshes ~4Hz. Cheap to render — only rebuilds
 * when the store notifies. Hidden entirely unless `tweaks.perfDebug` is on.
 */

import { useEffect, useState } from 'react';
import {
  type PerfSnapshot,
  type SpikeRecord,
  getSnapshot,
  subscribe,
  clearSpikes,
  getSessionLog,
  clearSessionLog,
} from './debug';
import { formatSpan, type SessionSummary } from './perfLog';
import { getVizMaxFps } from '../components/viz';

export function PerfDebugHUD() {
  const [snap, setSnap] = useState<PerfSnapshot>(() => getSnapshot());
  const [collapsed, setCollapsed] = useState(false);
  const [showSpikes, setShowSpikes] = useState(true);

  useEffect(() => {
    // Re-render on store notify, throttled by rAF so a burst of long tasks
    // doesn't itself cause re-render thrash.
    let pending = false;
    let raf = 0;
    const refresh = () => {
      pending = false;
      setSnap(getSnapshot());
    };
    const unsub = subscribe(() => {
      if (pending) return;
      pending = true;
      raf = requestAnimationFrame(refresh);
    });
    // Also refresh every 500ms even without notifies — keeps draw rates ticking
    // even when no spikes are firing.
    const id = setInterval(refresh, 500);
    return () => { unsub(); clearInterval(id); cancelAnimationFrame(raf); };
  }, []);

  if (!snap.enabled) return null;

  const gpuColor = (v: number | null) => {
    if (v == null) return '#94a3b8';
    if (v - snap.gpuBaseline >= 15) return '#fb7185';
    if (v - snap.gpuBaseline >= 8) return '#facc15';
    return '#4ade80';
  };

  const longTaskColor = snap.longTaskMaxLast5s >= 100
    ? '#fb7185'
    : snap.longTaskMaxLast5s >= 50
    ? '#facc15'
    : '#4ade80';

  // Sum of all per-viz draw rates over the last 5s — this is the actual
  // gated draw rate, which is what perfMode caps. If this exceeds the cap,
  // the gate is misconfigured. If it's far below, the viz is idle/paused.
  const drawsTotal = snap.drawRatesByName.reduce((s, d) => s + d.perSec, 0);
  const cap = getVizMaxFps();
  // rAF rate is your monitor refresh; cap-vs-rAF mismatch is normal and not
  // itself a strain source — the per-viz gate handles it. Color the rAF
  // value yellow if it's well above cap so it's clear that's expected.
  const rafColor = snap.fps >= 55 ? '#4ade80' : snap.fps >= 30 ? '#facc15' : '#fb7185';
  const drawColor =
    cap > 0 && drawsTotal > cap * 1.1 ? '#fb7185'
    : drawsTotal > 0 ? '#4ade80'
    : '#94a3b8';

  return (
    <div
      style={{
        position: 'fixed',
        top: 12,
        right: 12,
        width: collapsed ? 'auto' : 320,
        maxHeight: '90vh',
        overflowY: 'auto',
        zIndex: 9999,
        padding: 10,
        // No backdrop blur, and so not the theme's glassy surface either: over a
        // moving canvas a blur costs a compositing pass on every frame.
        background: 'rgba(8,9,12,0.92)',
        border: '1px solid rgba(255,255,255,0.12)',
        borderRadius: 8,
        color: 'rgba(255,255,255,0.85)',
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        fontSize: 11,
        lineHeight: 1.55,
        pointerEvents: 'auto',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: collapsed ? 0 : 8 }}>
        <span style={{ fontWeight: 700, color: '#a78bfa' }}>● PERF DEBUG</span>
        <div style={{ flex: 1 }} />
        <button
          onClick={() => setCollapsed((v) => !v)}
          aria-label="Perf debug details"
          aria-expanded={!collapsed}
          style={hudBtn}
        >{collapsed ? '▸' : '▾'}</button>
      </div>

      {!collapsed && (
        <>
          {/* Top-line gauges */}
          <Row>
            <Gauge label="GPU" value={snap.gpuLatest != null ? `${snap.gpuLatest.toFixed(1)}%` : '—'} color={gpuColor(snap.gpuLatest)} />
            <Gauge label="base" value={`${snap.gpuBaseline.toFixed(1)}%`} color="#94a3b8" />
          </Row>

          {/* GPU sparkline (last 30s, 1s buckets) */}
          <Sparkline values={snap.gpuSparkline} />

          {/* rAF Hz (raw monitor refresh, unaffected by cap) vs draws/s
              (sum of all per-viz gated draws — what perfMode actually caps).
              Higher rAF than cap is NORMAL — it's your refresh rate, and the
              gate inside each viz tick bails when over the cap. */}
          <Row>
            <Gauge label="rAF Hz" value={snap.fps.toString()} color={rafColor} />
            <Gauge label="cap" value={cap > 0 ? cap.toString() : '∞'} color="#94a3b8" />
            <Gauge label="draws/s" value={drawsTotal.toFixed(0)} color={drawColor} />
          </Row>

          <Row>
            <Gauge label="mode" value={snap.perfMode} color="#a78bfa" />
            <Gauge label="viz" value={snap.vizMode} color="#a78bfa" />
          </Row>

          {/* Long-task summary */}
          <Section title="Long tasks (last 5s)">
            <Row>
              <Gauge label="count" value={snap.longTaskCountLast5s.toString()} color={longTaskColor} />
              <Gauge label="max" value={`${snap.longTaskMaxLast5s.toFixed(0)}ms`} color={longTaskColor} />
            </Row>
          </Section>

          <Section title="Resize fires (last 5s)">
            <Row>
              <Gauge label="window" value={snap.resizesLast5s.toString()} color={snap.resizesLast5s > 5 ? '#facc15' : '#94a3b8'} />
              <Gauge label="RO" value={snap.roFiresLast5s.toString()} color={snap.roFiresLast5s > 20 ? '#fb7185' : snap.roFiresLast5s > 10 ? '#facc15' : '#94a3b8'} />
            </Row>
          </Section>

          <Section title={`Mounted surfaces (${snap.surfaces.length})`}>
            <div style={{ color: 'rgba(255,255,255,0.65)', wordBreak: 'break-all' }}>
              {snap.surfaces.length ? snap.surfaces.join(' · ') : '—'}
            </div>
          </Section>

          <Section title="Per-viz draw rate (last 5s)">
            {snap.drawRatesByName.length === 0 ? (
              <div style={{ color: 'var(--text-muted)' }}>no draws recorded</div>
            ) : (
              snap.drawRatesByName.map((d) => (
                <div key={d.name} style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'rgba(255,255,255,0.7)' }}>{d.name}</span>
                  <span style={{ color: '#4ade80' }}>{d.perSec.toFixed(1)}/s</span>
                </div>
              ))
            )}
          </Section>

          {/* The session log's own rows, unlike the sections above: what it did
              not keep is not here either. VIZ_NOTES in perfLog.ts explains them. */}
          <Section title="Viz (newest log sample)">
            {!snap.newest?.viz?.length && (
              <div style={{ color: 'var(--text-muted)' }}>{snap.newest ? 'no visualizer' : 'no sample yet'}</div>
            )}
            {snap.newest?.viz?.map((c, i) => (
              <div key={i} style={{ marginBottom: 4 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'rgba(255,255,255,0.7)' }}>{c.name}</span>
                  <span>{c.answeredPerSec?.toFixed(1) ?? '—'}/s of {c.sentPerSec?.toFixed(1) ?? '—'} sent</span>
                </div>
                <div style={{ color: 'rgba(255,255,255,0.55)' }}>
                  {[
                    c.width > 0 && `${c.width}×${c.height} (${(c.width * c.height / 1e6).toFixed(1)}MP)`,
                    c.tickGap ? `tick ${c.tickGap.p50.toFixed(1)}ms` : `${c.ticks} ticks`,
                    c.longestWaitMs != null && `wait max ${c.longestWaitMs.toFixed(0)}ms`,
                    c.oldestWaitingMs != null && `${c.waitingAtEnd} waiting, ${c.oldestWaitingMs.toFixed(0)}ms`,
                    c.slices.minAnswered != null && `${c.slices.minAnswered}–${c.slices.maxAnswered} per ${c.slices.ms}ms`,
                    c.handled < c.answered && `handled ${c.handled} of ${c.answered}, ${c.errors} threw, ${c.noHandler} no handler`,
                    c.handled === c.answered && c.errors > 0 && `${c.errors} threw`,
                    c.contextLost > 0 && `${c.contextLost} without WebGL context`,
                    c.ms != null && `js ${c.ms.toFixed(1)}ms`,
                    c.gpuMs != null && `gpu ${c.gpuMs.toFixed(1)}ms`,
                    c.removed && 'removed',
                  ].filter(Boolean).join(' · ')}
                </div>
              </div>
            ))}
            {!!snap.newest?.vizCut && (
              <div style={{ color: 'var(--text-muted)' }}>
                {snap.newest.vizCut} more left out: sent {snap.newest.vizCutSent ?? 0}, answered {snap.newest.vizCutAnswered ?? 0}
                {snap.newest.vizCutLongestWaitMs != null && `, wait max ${snap.newest.vizCutLongestWaitMs.toFixed(0)}ms`}
              </div>
            )}
          </Section>

          <Section
            title={`Spikes (${snap.spikes.length})`}
            right={
              <>
                <button onClick={() => setShowSpikes((v) => !v)} style={hudBtn}>{showSpikes ? 'hide' : 'show'}</button>
                <button onClick={() => clearSpikes()} style={hudBtn}>clear</button>
              </>
            }
          >
            {showSpikes && (
              snap.spikes.length === 0 ? (
                <div style={{ color: 'var(--text-muted)' }}>none — try playing audio + changing perf mode</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {snap.spikes.slice().reverse().map((s, i) => (
                    <SpikeCard key={`${s.ts}-${i}`} spike={s} />
                  ))}
                </div>
              )
            )}
          </Section>

          <SessionLogSection />
        </>
      )}
    </div>
  );
}

/** Long-running session log: one-line summary + export controls. Reads the
 *  log on every HUD refresh; the log sums up its ≤3600 samples once for each new
 *  one. */
function SessionLogSection() {
  const [flash, setFlash] = useState<string | null>(null);
  const log = getSessionLog();
  const summary: SessionSummary | null = log ? log.summary() : null;

  const say = (msg: string) => {
    setFlash(msg);
    setTimeout(() => setFlash(null), 1500);
  };

  const copy = async (label: string, text: () => string) => {
    if (!log) return;
    try {
      await navigator.clipboard.writeText(text());
      say(`${label} copied`);
    } catch (e) {
      console.warn('perf log copy failed', e);
      say('copy failed');
    }
  };

  // Blob download works in WebView2/Chromium; if the webview swallows it the
  // clipboard buttons remain the reliable path.
  const save = (ext: 'json' | 'csv') => {
    if (!log) return;
    try {
      const body = ext === 'json' ? log.toJSONString() : log.toCSV();
      const blob = new Blob([body], { type: ext === 'json' ? 'application/json' : 'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      a.href = url;
      a.download = `2ndmonitor-perf-${stamp}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      say(`${ext.toUpperCase()} saved`);
    } catch (e) {
      console.warn('perf log save failed', e);
      say('save failed');
    }
  };

  const disabled = !log || log.size === 0;
  const dim: React.CSSProperties = disabled ? { ...hudBtn, opacity: 0.4, cursor: 'default' } : hudBtn;

  return (
    <Section
      title={`Session log (${summary?.samples ?? 0}${log ? `/${log.capacity}` : ''})`}
      right={flash ? <span style={{ color: '#4ade80', marginLeft: 4 }}>{flash}</span> : null}
    >
      {summary && summary.samples > 0 ? (
        <div style={{ color: 'rgba(255,255,255,0.65)' }}>
          span {formatSpan(summary.spanMs)}
          {' · '}GPU {summary.gpu ? `${summary.gpu.avg.toFixed(1)}/${summary.gpu.max.toFixed(1)}%` : '—'}
          {' · '}fps {summary.fps ? summary.fps.avg.toFixed(0) : '—'}
          {' · '}long {summary.longTaskCount}× {summary.longTaskMs.toFixed(0)}ms
          {summary.memory ? ` · heap ${(summary.memory.max / 1048576).toFixed(0)}MB` : ''}
        </div>
      ) : (
        <div style={{ color: 'var(--text-muted)' }}>
          {log ? `sampling every ${(log.intervalMs / 1000).toFixed(0)}s…` : 'not running'}
        </div>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', marginTop: 4, marginLeft: -4 }}>
        <button disabled={disabled} onClick={() => copy('JSON', () => log!.toJSONString())} style={dim}>Copy JSON</button>
        <button disabled={disabled} onClick={() => copy('CSV', () => log!.toCSV())} style={dim}>Copy CSV</button>
        <button disabled={disabled} onClick={() => save('json')} style={dim}>Save JSON</button>
        <button disabled={disabled} onClick={() => save('csv')} style={dim}>Save CSV</button>
        <button disabled={disabled} onClick={() => clearSessionLog()} style={dim}>Clear</button>
      </div>
    </Section>
  );
}

const hudBtn: React.CSSProperties = {
  background: 'rgba(255,255,255,0.06)',
  border: '1px solid rgba(255,255,255,0.1)',
  color: 'rgba(255,255,255,0.7)',
  fontFamily: 'inherit',
  fontSize: 11,
  padding: '2px 6px',
  borderRadius: 3,
  cursor: 'pointer',
  marginLeft: 4,
};

function Row({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>{children}</div>
  );
}

function Gauge({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <div style={{
      flex: 1,
      padding: '4px 6px',
      background: 'rgba(255,255,255,0.03)',
      border: '1px solid rgba(255,255,255,0.06)',
      borderRadius: 4,
      display: 'flex', flexDirection: 'column', alignItems: 'flex-start',
    }}>
      <span style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '.08em' }}>{label}</span>
      <span style={{ color, fontWeight: 700, fontSize: 12 }}>{value}</span>
    </div>
  );
}

function Section({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{
        display: 'flex', alignItems: 'center',
        fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '.08em',
        borderBottom: '1px solid rgba(255,255,255,0.06)',
        paddingBottom: 2, marginBottom: 4,
      }}>
        <span style={{ flex: 1 }}>{title}</span>
        {right}
      </div>
      {children}
    </div>
  );
}

function Sparkline({ values }: { values: number[] }) {
  // Auto-scale to max so a baseline shift is visible. Floor at 30 so an idle
  // GPU doesn't render the noise as huge swings.
  const max = Math.max(30, ...values);
  const W = 300, H = 30;
  const stepX = W / Math.max(1, values.length - 1);
  return (
    <svg width={W} height={H} style={{ display: 'block', marginBottom: 4 }}>
      <rect x={0} y={0} width={W} height={H} fill="rgba(255,255,255,0.03)" />
      <polyline
        fill="none"
        stroke="#a78bfa"
        strokeWidth="1.5"
        points={values.map((v, i) => `${i * stepX},${H - (v / max) * (H - 2) - 1}`).join(' ')}
      />
    </svg>
  );
}

function SpikeCard({ spike }: { spike: SpikeRecord }) {
  const top = spike.topDrawers.slice(0, 3)
    .map((d) => `${d.name}×${d.count}`).join(' · ');
  return (
    <div style={{
      padding: 6,
      border: '1px solid rgba(251,113,133,0.3)',
      borderRadius: 4,
      background: 'rgba(251,113,133,0.05)',
      fontSize: 11,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
        <span style={{ color: '#fb7185', fontWeight: 700 }}>
          {spike.gpu.toFixed(1)}% (+{spike.delta.toFixed(1)})
        </span>
        <span style={{ color: 'var(--text-muted)' }}>{spike.wallTime}</span>
      </div>
      <div style={{ color: 'rgba(255,255,255,0.7)' }}>
        {spike.perfMode}/{spike.vizMode} · {spike.fps}fps
      </div>
      {spike.surfaces.length > 0 && (
        <div style={{ color: 'rgba(255,255,255,0.55)', wordBreak: 'break-all' }}>
          surfaces: {spike.surfaces.join(', ')}
        </div>
      )}
      {top && (
        <div style={{ color: 'rgba(255,255,255,0.55)' }}>
          drew: {top}
        </div>
      )}
      {(spike.recentLongTasks.length > 0 || spike.resizesPrior > 0 || spike.roFiresPrior > 0) && (
        <div style={{ color: 'rgba(255,255,255,0.55)' }}>
          prior 2s: {spike.recentLongTasks.length > 0 && (
            <span style={{ color: '#fb7185' }}>
              {spike.recentLongTasks.length} longtask{spike.recentLongTasks.length === 1 ? '' : 's'}
              {(() => {
                const max = spike.recentLongTasks.reduce((m, t) => Math.max(m, t.duration), 0);
                return ` (max ${max.toFixed(0)}ms)`;
              })()}
            </span>
          )}
          {spike.resizesPrior > 0 && <span> · {spike.resizesPrior} resize</span>}
          {spike.roFiresPrior > 0 && <span style={{ color: spike.roFiresPrior > 20 ? '#fb7185' : '#facc15' }}> · {spike.roFiresPrior} RO-fires</span>}
        </div>
      )}
      {spike.recentLongTasks.length > 0 && (
        <div style={{ color: 'var(--text-muted)', fontSize: 11 }}>
          longtask attribution: {Array.from(new Set(spike.recentLongTasks.map((t) => t.attributedTo ?? '?'))).join(', ')}
        </div>
      )}
    </div>
  );
}
