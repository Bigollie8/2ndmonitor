import React, { useEffect, useRef, useState } from 'react';
import { HFTile } from './tiles';
import {
  type HaState,
  fetchEntities,
  getStoredEntities,
  isActionable,
  pressAction,
  pressEntity,
  setStoredEntities,
} from '../state/homeAssistant';
import { disconnectHa, useHaConnection } from '../state/haConnection';
import { isPhone } from '../phone/env';
import { usePoll } from '../state/usePoll';
import { HaConnectPanel, HaEntityPicker, haSmallBtnStyle } from './HaSetup';
import { TileBody, TileEmpty, TileNeedsSetup } from './tileStates';
import type { Density } from '../types';

const REFRESH_MS = 10 * 1000;
/** How long a failed press stays on its row. */
const PRESS_ERROR_MS = 6000;

export interface HomeAssistantTileProps {
  density: Density;
  accent: string;
  editing: boolean;
}

function HomeAssistantTileImpl({ density, accent, editing }: HomeAssistantTileProps) {
  const { url, token, loaded } = useHaConnection();
  const [entities, setEntities] = useState<string[]>(getStoredEntities);
  const [setupOpen, setSetupOpen] = useState(false);
  /** States shown ahead of Home Assistant confirming a press. */
  const [optimistic, setOptimistic] = useState<Record<string, string>>({});
  const [pressError, setPressError] = useState<{ id: string; text: string } | null>(null);
  const inFlightRef = useRef<Set<string>>(new Set());

  const configured = !!url && !!token;
  const ready = configured && entities.length > 0;

  const poll = usePoll(
    // Unconfigured tiles poll an empty list instead of not polling at all — no
    // network is involved, and the dep change on connect kicks off a real
    // fetch immediately. A total failure throws, so the last rows stay up.
    async () => (ready ? fetchEntities(url, token, entities) : []),
    REFRESH_MS,
    [url, token, entities.join(',')],
    'Home Assistant',
    !ready,
  );
  const { data, refresh } = poll;

  // Real states have arrived; keep only the guesses still waiting on a press.
  useEffect(() => {
    setOptimistic((prev) => {
      const kept = Object.entries(prev).filter(([id]) => inFlightRef.current.has(id));
      return kept.length === Object.keys(prev).length ? prev : Object.fromEntries(kept);
    });
  }, [data]);

  useEffect(() => {
    if (!pressError) return;
    const id = setTimeout(() => setPressError(null), PRESS_ERROR_MS);
    return () => clearTimeout(id);
  }, [pressError]);

  const handlePress = async (state: HaState) => {
    const id = state.entity_id;
    const action = pressAction(state);
    if (!action || inFlightRef.current.has(id)) return;
    inFlightRef.current.add(id);
    setPressError(null);
    if (action.optimistic) setOptimistic((prev) => ({ ...prev, [id]: action.optimistic! }));
    try {
      await pressEntity(url, token, state);
      inFlightRef.current.delete(id);
      refresh();
    } catch (err) {
      inFlightRef.current.delete(id);
      setOptimistic(({ [id]: _dropped, ...rest }) => rest);
      setPressError({ id, text: err instanceof Error ? err.message : 'That did not work.' });
    }
  };

  const toggleEntity = (id: string) => {
    const next = entities.includes(id) ? entities.filter((e) => e !== id) : [...entities, id];
    setStoredEntities(next);
    setEntities(next);
  };

  const headRight = (
    <span style={{
      fontSize: 10, color: 'rgba(255,255,255,0.45)',
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
    }}>{configured ? `${entities.length} ${entities.length === 1 ? 'entity' : 'entities'}` : loaded ? 'not connected' : ''}</span>
  );

  return (
    <HFTile
      title="Smart home" headRight={headRight} accent={accent} density={density} style={{ height: '100%' }}
      source={{ id: poll.healthId }}
      onSettings={ready ? () => setSetupOpen((v) => !v) : undefined}
    >
      <div style={{
        position: 'absolute', inset: 0, padding: 10,
        display: 'flex', flexDirection: 'column', gap: 6,
        overflow: 'hidden',
      }}>
        {loaded && !configured && isPhone && (
          <TileNeedsSetup line="Connect Home Assistant on the PC, then reopen this page. The access token stays there." />
        )}
        {loaded && !configured && !isPhone && !(editing || setupOpen) && (
          <TileNeedsSetup
            accent={accent}
            line="See and switch your Home Assistant devices from here."
            onSetup={() => setSetupOpen(true)}
          />
        )}
        {loaded && !configured && !isPhone && (editing || setupOpen) && (
          <HaConnectPanel accent={accent} initialUrl={url} />
        )}
        {configured && setupOpen && (
          <>
            <HaEntityPicker url={url} token={token} accent={accent} selected={entities} onPick={toggleEntity} />
            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
              <button onClick={() => setSetupOpen(false)} style={{ ...haSmallBtnStyle, color: accent }}>done</button>
              {!isPhone && <button onClick={() => { setSetupOpen(false); void disconnectHa(); }} style={haSmallBtnStyle}>disconnect</button>}
            </div>
          </>
        )}
        {configured && !setupOpen && entities.length === 0 && (
          <TileNeedsSetup
            accent={accent}
            line="Connected. Now pick the lights, switches and sensors to show."
            buttonLabel="Choose entities →"
            onSetup={() => setSetupOpen(true)}
          />
        )}
        {ready && !setupOpen && (
          <div style={{
            flex: 1, minHeight: 0, position: 'relative', overflowY: 'auto',
            display: 'flex', flexDirection: 'column', gap: 4,
          }}>
            <TileBody
              poll={poll}
              skeletonRows={Math.min(entities.length, 6)}
              errorLine={poll.error}
              isEmpty={data?.length === 0}
              empty={<TileEmpty icon="⌂" line="Home Assistant sent nothing back." />}
            >
              {(data ?? []).map(({ entity_id, state }) => (state ? (
                <EntityRow
                  key={entity_id}
                  state={optimistic[entity_id] ? { ...state, state: optimistic[entity_id] } : state}
                  accent={accent}
                  error={pressError?.id === entity_id ? pressError.text : null}
                  onPress={() => void handlePress(state)}
                />
              ) : (
                <MissingRow key={entity_id} id={entity_id} />
              )))}
            </TileBody>
          </div>
        )}
        {ready && editing && !setupOpen && (
          <button onClick={() => setSetupOpen(true)} style={{ ...haSmallBtnStyle, alignSelf: 'flex-start', flexShrink: 0 }}>
            change entities
          </button>
        )}
      </div>
    </HFTile>
  );
}

function MissingRow({ id }: { id: string }) {
  return (
    <div
      title="Home Assistant has no entity with this id. It may be mistyped, renamed or removed."
      style={{
        display: 'flex', alignItems: 'center', gap: 10, padding: '6px 8px', fontSize: 11.5,
        border: '1px dashed rgba(255,255,255,0.12)', borderRadius: 5, color: 'rgba(255,255,255,0.5)',
      }}
    >
      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{id}</span>
      <span style={{ fontSize: 10, color: '#fca5a5', flexShrink: 0 }}>not found</span>
    </div>
  );
}

function EntityRow({
  state, accent, error, onPress,
}: { state: HaState; accent: string; error: string | null; onPress: () => void }) {
  const friendly = (state.attributes['friendly_name'] as string | undefined) ?? state.entity_id;
  const isOn = state.state === 'on';
  const actionable = isActionable(state.entity_id);
  const indicator = isOn ? accent
    : (state.state === 'unavailable' || state.state === 'unknown' ? '#ef4444' : 'rgba(255,255,255,0.35)');

  return (
    <button
      onClick={actionable ? onPress : undefined}
      disabled={!actionable}
      style={{
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2px 10px',
        padding: '6px 8px', fontSize: 11.5, flexShrink: 0,
        background: isOn ? `${accent}10` : 'rgba(255,255,255,0.02)',
        border: isOn ? `1px solid ${accent}55` : '1px solid rgba(255,255,255,0.06)',
        borderRadius: 5,
        cursor: actionable ? 'pointer' : 'default',
        textAlign: 'left',
        color: 'rgba(255,255,255,0.85)',
      }}
    >
      <span style={{
        width: 8, height: 8, borderRadius: 999, background: indicator,
        boxShadow: isOn ? `0 0 6px ${indicator}` : 'none',
        flexShrink: 0,
      }} />
      <span style={{
        flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      }}>{friendly}</span>
      <span style={{
        fontSize: 10, color: 'rgba(255,255,255,0.55)',
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        flexShrink: 0,
      }}>{state.state}</span>
      {error && (
        <span role="alert" style={{ flexBasis: '100%', fontSize: 10, lineHeight: 1.4, color: '#fca5a5' }}>{error}</span>
      )}
    </button>
  );
}

/** Memoised (0.7.3 P2): App re-renders on any tweak change, and this tile's
 *  props are primitives or stable identities, so it can bail out. */
export const HomeAssistantTile = React.memo(HomeAssistantTileImpl);
