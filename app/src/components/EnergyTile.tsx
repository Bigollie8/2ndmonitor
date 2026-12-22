import React, { useMemo, useRef, useState } from 'react';
import { HFTile, Sparkline } from './tiles';
import { fetchEntities } from '../state/homeAssistant';
import { disconnectHa, useHaConnection } from '../state/haConnection';
import { type EnergyConfig, isPowerSensor, parseEnergyConfig, parseWatts } from '../state/energy';
import { usePoll } from '../state/usePoll';
import { HaConnectPanel, HaEntityPicker, haSmallBtnStyle } from './HaSetup';
import { TileBody, TileNeedsSetup } from './tileStates';
import { isPhone } from '../phone/env';
import type { Density } from '../types';

const POLL_MS = 15 * 1000;
const HISTORY_LEN = 60; // ~15 minutes at 15s polling

export interface EnergyTileProps {
  density: Density;
  accent: string;
  accent2: string;
  editing: boolean;
  config: Record<string, unknown> | undefined;
  setConfig: (next: Record<string, unknown>) => void;
}

function EnergyTileImpl({ density, accent, accent2, editing, config, setConfig }: EnergyTileProps) {
  const parsed = useMemo(() => parseEnergyConfig(config), [config]);
  const { url: haUrl, token: haToken, loaded } = useHaConnection();
  const [setupOpen, setSetupOpen] = useState(false);
  const solarHistoryRef = useRef<number[]>([]);
  const gridHistoryRef = useRef<number[]>([]);

  const haReady = !!haUrl && !!haToken;
  const configured = !!parsed.solarEntity || !!parsed.gridEntity;

  const poll = usePoll(
    async () => {
      if (!haReady || !configured) return null;
      // Throws when Home Assistant can't be read at all, so the last readings
      // stay up and the header says how old they are.
      const got = await fetchEntities(haUrl, haToken, [parsed.solarEntity, parsed.gridEntity].filter(Boolean));
      const read = (id: string): Reading => {
        const state = got.find((e) => e.entity_id === id)?.state;
        if (!state) return { watts: null, note: 'not found in Home Assistant' };
        const watts = parseWatts(state.state, state.attributes.unit_of_measurement);
        return { watts, note: watts == null ? state.state : null };
      };
      const solar = read(parsed.solarEntity);
      const grid = read(parsed.gridEntity);
      const s = solar.watts;
      const g = grid.watts;
      if (s != null) {
        solarHistoryRef.current = [...solarHistoryRef.current, s].slice(-HISTORY_LEN);
      }
      if (g != null) {
        gridHistoryRef.current = [...gridHistoryRef.current, g].slice(-HISTORY_LEN);
      }
      // usePoll's own setState is the render tick that used to be `force` —
      // the fresh object each poll keeps the history refs painting.
      return { solar, grid };
    },
    POLL_MS,
    [haReady, configured, haUrl, haToken, parsed.solarEntity, parsed.gridEntity],
    'Energy',
    !haReady || !configured,
  );

  const headRight = (
    <span style={{
      fontSize: 10, color: 'rgba(255,255,255,0.55)',
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
    }}>{!loaded ? '' : !haReady ? 'not connected' : !configured ? 'no sensors' : poll.data && !poll.error ? 'live' : ''}</span>
  );

  return (
    <HFTile
      title="Energy" headRight={headRight} accent={accent} density={density} style={{ height: '100%' }}
      source={{ id: poll.healthId }}
      onSettings={haReady && configured ? () => setSetupOpen((v) => !v) : undefined}
    >
      <div style={{
        position: 'absolute', inset: 0, padding: 10,
        display: 'flex', flexDirection: 'column', gap: 6,
        overflow: 'hidden',
      }}>
        {loaded && !haReady && isPhone && (
          <TileNeedsSetup line="Connect Home Assistant on the PC first, in its Smart home tile." />
        )}
        {loaded && !haReady && !isPhone && (editing || setupOpen
          ? <HaConnectPanel accent={accent} initialUrl={haUrl} />
          : (
            <TileNeedsSetup
              accent={accent}
              line="Shows solar and grid power from your Home Assistant."
              onSetup={() => setSetupOpen(true)}
            />
          ))}
        {haReady && setupOpen && (
          <SensorPanel url={haUrl} token={haToken} accent={accent} value={parsed}
            onChange={(next) => {
              // A chart must not run on from the previous sensor's readings.
              if (next.solarEntity !== parsed.solarEntity) solarHistoryRef.current = [];
              if (next.gridEntity !== parsed.gridEntity) gridHistoryRef.current = [];
              setConfig({ ...(config ?? {}), ...next });
            }}
            onDone={() => setSetupOpen(false)} />
        )}
        {haReady && !setupOpen && !configured && (
          <TileNeedsSetup
            accent={accent}
            line="Connected. Now pick your solar or grid power sensor."
            buttonLabel="Choose sensors →"
            onSetup={() => setSetupOpen(true)}
          />
        )}
        {haReady && !setupOpen && configured && (
          <div style={{ flex: 1, minHeight: 0, position: 'relative', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <TileBody poll={poll} errorLine={poll.error}>
              {parsed.solarEntity && (
                <Pillar label="Solar" reading={poll.data?.solar} unit="W" color={accent}
                  history={solarHistoryRef.current} />
              )}
              {parsed.gridEntity && (
                <Pillar label="Grid" reading={poll.data?.grid} unit="W" color={accent2}
                  history={gridHistoryRef.current} />
              )}
            </TileBody>
          </div>
        )}
        {haReady && configured && editing && !setupOpen && (
          <button onClick={() => setSetupOpen(true)} style={{ ...haSmallBtnStyle, alignSelf: 'flex-start', flexShrink: 0 }}>
            change sensors
          </button>
        )}
      </div>
    </HFTile>
  );
}

interface Reading {
  watts: number | null;
  /** Why there is no number: the sensor's own word for it, or that it's gone. */
  note: string | null;
}

function Pillar({
  label, reading, unit, color, history,
}: { label: string; reading: Reading | undefined; unit: string; color: string; history: number[] }) {
  const value = reading?.watts ?? null;
  // Normalize history to 0..1 for the Sparkline component.
  const norm = useMemo(() => {
    if (history.length < 2) return [];
    const max = Math.max(...history, 1);
    const min = Math.min(...history, 0);
    const range = Math.max(1, max - min);
    return history.map((v) => (v - min) / range);
  }, [history]);

  return (
    <div style={{
      flex: 1, minHeight: 0,
      padding: '6px 8px', borderRadius: 5,
      background: 'rgba(255,255,255,0.02)',
      border: '1px solid rgba(255,255,255,0.06)',
      display: 'flex', flexDirection: 'column', gap: 4,
    }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <span style={{
          fontSize: 9, color: 'rgba(255,255,255,0.45)',
          textTransform: 'uppercase', letterSpacing: '.08em',
          fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        }}>{label}</span>
        <span style={{
          fontSize: 18, fontWeight: 700, color,
          fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        }}>{value != null ? value.toFixed(0) : '—'}</span>
        <span style={{
          fontSize: 10, color: 'rgba(255,255,255,0.5)',
          fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        }}>{reading?.note ?? unit}</span>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        {norm.length >= 2 ? (
          <Sparkline data={norm} color={color} height="100%" />
        ) : (
          <div style={{ fontSize: 9, color: 'rgba(255,255,255,0.4)' }}>
            collecting…
          </div>
        )}
      </div>
    </div>
  );
}

type Slot = 'solarEntity' | 'gridEntity';
const SLOTS: { id: Slot; label: string }[] = [
  { id: 'solarEntity', label: 'Solar' },
  { id: 'gridEntity', label: 'Grid' },
];

function SensorPanel({ url, token, accent, value, onChange, onDone }: {
  url: string; token: string; accent: string; value: EnergyConfig;
  onChange: (next: EnergyConfig) => void;
  onDone: () => void;
}) {
  const [slot, setSlot] = useState<Slot>('solarEntity');
  return (
    <>
      <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
        {SLOTS.map((s) => (
          <button
            key={s.id}
            onClick={() => setSlot(s.id)}
            aria-pressed={slot === s.id}
            title={value[s.id] || 'Not set'}
            style={{
              ...haSmallBtnStyle, flex: 1, minWidth: 0,
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              color: slot === s.id ? accent : haSmallBtnStyle.color,
              border: slot === s.id ? `1px solid ${accent}55` : haSmallBtnStyle.border,
            }}
          >{s.label}: {value[s.id] || 'not set'}</button>
        ))}
      </div>
      <HaEntityPicker
        url={url} token={token} accent={accent} prefer={isPowerSensor}
        selected={value[slot] ? [value[slot]] : []}
        onPick={(id) => onChange({ ...value, [slot]: value[slot] === id ? '' : id })}
      />
      <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
        <button onClick={onDone} style={{ ...haSmallBtnStyle, color: accent }}>done</button>
        {!isPhone && <button onClick={() => { onDone(); void disconnectHa(); }} style={haSmallBtnStyle}>disconnect</button>}
      </div>
    </>
  );
}

/** Memoised (0.7.3 P2): App re-renders on any tweak change, and this tile's
 *  props are primitives or stable identities, so it can bail out. */
export const EnergyTile = React.memo(EnergyTileImpl);
