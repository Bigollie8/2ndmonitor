import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, countTypes, scrub, type Diagnostics } from './problemReport';

const PC: Diagnostics = {
  appVersion: '1.2.3', os: 'Windows 11 Home (26300, x86_64)', webview: '159.0',
  gpus: [{ name: 'RTX', driverVersion: '32.0' }, { name: null, driverVersion: null }],
  monitors: [{ width: 2560, height: 1440, scale: 1.25 }], dumps: 0, newestDump: null,
  log: '[2026-01-01T00:00:00Z] start v1.2.3',
};
const boot = { safeMode: false, automatic: false, unclean: true };

test('scrub: tokens, addresses and places are removed, the rest of the line stays', () => {
  assert.equal(scrub('401 for Bearer abc.def-123 at x'), '401 for Bearer (removed) at x');
  assert.equal(scrub('{"access_token":"s3cret","n":1}'), '{"access_token":"(removed)","n":1}');
  assert.equal(scrub("api_key=abc123, password: 'hunter2'"), "api_key=(removed), password: '(removed)'");
  assert.equal(scrub('jwt eyJhbGciOi.eyJzdWIi.c2ln end'), 'jwt (removed) end');
  assert.equal(scrub('sent to jane.doe@example.com'), 'sent to (email removed)');
  assert.equal(scrub('at 51.50735, -0.12776 now'), 'at (location removed) now');
  assert.equal(scrub('{"lat":51.5,"lon":-0.12}'), '{"lat":(removed),"lon":(removed)}');
  assert.equal(scrub('C:\\Users\\Jane Doe\\x?'), 'C:\\Users\\~\\x?');
});

test('scrub: ordinary crash lines are left alone', () => {
  for (const line of [
    "[2026-09-06T12:00:00Z] panic pid=42 in thread 'main' at src\\audio.rs:10:5: index out of bounds",
    'WebView2 ProcessFailed label=main kind=6 detail=Some("reason=1 exit_code=-2147483645")',
    'client +8,+1 inside outer; 2560x1440 scale 1.25',
    'TypeError: Unexpected token < in JSON at position 0',
  ]) assert.equal(scrub(line), line);
});

test('a report says what the user typed and what the PC is, and closes its log block', () => {
  const report = buildReport('It froze\non Tuesday', PC, boot, {
    perfMode: 'balanced', vizMode: 'bundle:aurora', glass: true, uiScale: 1,
    window: '1920x1080', tiles: { clock: 1, 'bundle:news': 2 },
  });
  assert.match(report, /^What happened\nIt froze\non Tuesday\n/);
  assert.match(report, /App: 1\.2\.3/);
  assert.match(report, /did not close properly/);
  assert.match(report, /Graphics: RTX \(driver 32\.0\)\n/);
  assert.match(report, /Displays: 2560x1440 at 125%/);
  assert.match(report, /Tiles: bundle:news x2, clock\n/);
  assert.equal(report.split('```').length, 3);
  // A fence inside the log must not end the block early.
  const fenced = buildReport('', { ...PC, log: 'a ``` b' }, boot, null);
  assert.equal(fenced.split('```').length, 3);
  assert.match(fenced, /\(nothing written\)/);
});

test('the log is scrubbed; what the user wrote is not', () => {
  const report = buildReport('mail me at a@b.co', { ...PC, log: 'token=abc' }, boot, null);
  assert.match(report, /mail me at a@b\.co/);
  assert.doesNotMatch(report, /abc/);
});

test('countTypes: repeated tiles are counted', () => {
  assert.deepEqual(countTypes([{ type: 'clock' }, { type: 'viz' }, { type: 'clock' }]), { clock: 2, viz: 1 });
});
