// Loading an installed tile bundle and making its http request. Shared by the
// tile itself (DeclarativeTile) and by the PC side of the phone companion
// (phone/pcCommands.ts), which makes the request for a phone so the saved
// credential never leaves the PC.
import { validateManifest, type Permission, type VizManifest } from '../sandbox/manifest';
import { brokerDecide, permissionsOf } from '../sandbox/broker';
import { validateViewSpec, type TileSource, type TileViewSpec } from './viewSpec';
import { buildRequest } from './request';
import { effectivePermissions } from '../state/permissionDelta';

export interface LoadedBundle {
  manifest: VizManifest;
  spec: TileViewSpec;
  perms: Permission[];
}

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

/** Reads and validates manifest.json and view.json. Throws a readable message
 *  for every failure: unreadable folder, bad JSON, a validator rejection. */
export async function loadTileBundle(invoke: Invoke, bundleId: string): Promise<LoadedBundle> {
  const raw = await invoke<{ manifest: string; view: string; approved?: string[] | null }>('tiles_read', { id: bundleId });

  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(raw.manifest);
  } catch {
    throw new Error('manifest.json is not valid JSON');
  }
  const mv = validateManifest(manifestJson, { allowPermissions: true });
  if (!mv.ok) throw new Error(`manifest.json: ${mv.error}`);

  let viewJson: unknown;
  try {
    viewJson = JSON.parse(raw.view);
  } catch {
    throw new Error('view.json is not valid JSON');
  }
  const vv = validateViewSpec(viewJson);
  if (!vv.ok) throw new Error(`view.json: ${vv.error}`);

  return { manifest: mv.manifest, spec: vv.spec, perms: permissionsOf(effectivePermissions(mv.manifest.permissions, raw.approved)) };
}

/** Parses a `broker_fetch` response body. An empty 200 body is not malformed
 *  JSON — it's the absence of data (e.g. an ntfy topic with no new messages,
 *  the majority state for `tile-phonenotifs`) — so it is treated as `null`
 *  rather than a parse failure. `data == null` already renders `TileEmpty`
 *  for free (see `ViewRenderer` in DeclarativeTile); before this fix an empty
 *  body threw "response body was not valid JSON" and surfaced as a raw
 *  `TileError` instead. Whitespace-only bodies (e.g. a lone newline some
 *  servers emit for an empty 200) are treated the same way. */
export function parseResponseBody(body: string): unknown {
  if (body.trim() === '') return null;
  try {
    return JSON.parse(body);
  } catch {
    throw new Error('response body was not valid JSON');
  }
}

/** Redacts every known secret VALUE from an error message before it's ever
 *  rendered — `TileError` shows `error` verbatim. `broker_fetch` (marketplace.
 *  rs) surfaces `format!("request failed: {e}")` on any HTTP failure, and
 *  ureq's error `Display` includes the full request URL; the view-spec
 *  grammar explicitly blesses secrets in `source.url` (e.g.
 *  `?key={{secret.api_key}}`). Without this, a 401/DNS/TLS/timeout would put
 *  a live credential in plain text on screen (I1). */
export function redactSecrets(message: string, secretValues: Record<string, string>): string {
  let out = message;
  // Longest first, so a secret that contains another is not left half visible.
  for (const value of Object.values(secretValues).sort((a, b) => b.length - a.length)) {
    if (!value) continue;
    // Both spellings: a URL in the message carries the encoded one.
    out = out.split(value).join('***').split(encodeURIComponent(value)).join('***');
  }
  return out;
}

/** Makes a bundle's http request and returns the parsed response. Secrets are
 *  injected right here, host-side, and only into the outgoing request, after
 *  which the final URL must still be one the manifest was granted. */
export async function fetchTileHttp(
  invoke: Invoke,
  bundle: Pick<LoadedBundle, 'perms'> & { source: Extract<TileSource, { kind: 'http' }> },
  config: Record<string, unknown>,
  secret: Record<string, string>,
): Promise<unknown> {
  const req = buildRequest(bundle.source, { config, secret });
  const decision = brokerDecide(bundle.perms, { rpc: 'net.fetch', url: req.url });
  if (!decision.allow) throw new Error(decision.reason);

  // Send `undefined` rather than `{}` when there are no headers, so the
  // common no-header case is unchanged on the wire (and the Rust side's
  // `Option<HashMap<...>>` sees `None`, skipping header validation
  // entirely instead of validating an empty map).
  const headers = Object.keys(req.headers).length > 0 ? req.headers : undefined;
  const res = await invoke<{ status: number; body: string }>('broker_fetch', { url: req.url, headers });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`request failed: HTTP ${res.status}`);
  }
  return parseResponseBody(res.body);
}
