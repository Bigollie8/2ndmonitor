import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clip, createReportGate, logField, redactDetail } from './errorReport';

test('redactDetail: drops URL queries but keeps the address and stack position', () => {
  assert.equal(redactDetail('GET https://api.x.com/v1?key=SECRET&lat=3 failed'), 'GET https://api.x.com/v1 failed');
  assert.equal(redactDetail('at f (http://localhost:1420/src/App.tsx?t=17:12:9)'), 'at f (http://localhost:1420/src/App.tsx:12:9)');
  assert.equal(redactDetail('https://x.com/cb#access_token=abc'), 'https://x.com/cb');
  assert.equal(redactDetail('https://me:pw@x.com/a'), 'https://x.com/a');
  assert.equal(redactDetail('at g (http://tauri.localhost/assets/i.js:1:20)'), 'at g (http://tauri.localhost/assets/i.js:1:20)');
});

test('redactDetail: hides the account name in home folders', () => {
  assert.equal(redactDetail('open C:\\Users\\Jane Doe\\AppData\\x.json'), 'open C:\\Users\\~\\AppData\\x.json');
  assert.equal(redactDetail('/Users/jane/Library/x and /home/jo/x'), '/Users/~/Library/x and /home/~/x');
});

test('redactDetail: brackets and quotes inside a query do not end it', () => {
  assert.equal(redactDetail('https://h/x?a=(1)secret failed'), 'https://h/x failed');
  assert.equal(redactDetail(`https://h/x?a='1'secret`), 'https://h/x');
  assert.equal(redactDetail('https://h/x(1)?a=secret'), 'https://h/x(1)');
  assert.equal(redactDetail('fetch "https://h/x?a=1" failed'), 'fetch "https://h/x" failed');
});

test('logField: a huge unbroken message is bounded quickly', () => {
  const started = performance.now();
  for (const unit of ['a', 'a://', '/', 'a://b?']) {
    assert.ok(logField(unit.repeat(400_000)).length < 9000);
  }
  assert.ok(performance.now() - started < 2000);
});

test('logField: a credential halved by the cut is dropped, not logged', () => {
  // Redaction shrinks the queries, so the cut end would otherwise be visible.
  const filler = `https://h/x?${'q'.repeat(16_300)} `;
  const out = logField(`${filler}https://me:hunter2${'x'.repeat(200)}@h/`);
  assert.equal(out.includes('hunter2'), false);
  assert.match(out, /^https:\/\/h\/x/);
});

test('clip: bounds a field', () => {
  assert.equal(clip('abc', 3), 'abc');
  assert.equal(clip('abcd', 3), 'abc… (cut)');
});

test('report gate: repeats are held back, then allowed again later', () => {
  const allow = createReportGate();
  assert.equal(allow('a', 0), true);
  assert.equal(allow('a', 1000), false);
  assert.equal(allow('a', 10 * 60_000), true);
});

test('report gate: a burst of different failures is capped per minute', () => {
  const allow = createReportGate();
  const passed = Array.from({ length: 50 }, (_, i) => allow(`e${i}`, i)).filter(Boolean).length;
  assert.equal(passed, 6);
  assert.equal(allow('later', 61_000), true);
});
