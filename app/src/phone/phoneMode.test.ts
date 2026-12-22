import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phonePanes } from '../components/settings';
import { seenLabel } from '../components/PhonePanel';
import { needsHelp, timeLeft } from '../components/PhonePairing';
import { seedPhoneProfiles } from '../state/starterProfiles';
import { isPhone, routeLabel } from './env';

test('outside the phone shell nothing is phone mode', () => {
  assert.equal(isPhone, false);
});

test('phone settings drop PC-only rows and empty panes', () => {
  const panes = [
    { id: 'system', rows: [{ id: 'system-version' }, { id: 'system-autostart' }, { id: 'system-tray' }] },
    { id: 'phone', rows: [{ id: 'phone-companion' }] },
    { id: 'visualizer', rows: [{ id: 'viz-style' }, { id: 'viz-audio-source' }] },
  ];
  assert.deepEqual(phonePanes(panes), [
    { id: 'system', rows: [{ id: 'system-version' }] },
    { id: 'visualizer', rows: [{ id: 'viz-style' }] },
  ]);
});

test('says which network the phone came over', () => {
  assert.match(routeLabel('100.75.91.17'), /Tailscale/);
  for (const h of ['192.168.1.20', '100.200.0.1', '10.0.0.4']) assert.match(routeLabel(h), /home network/);
});

test('pairing help appears only when nothing reached the PC', () => {
  const p = { startedAt: 1_000_000, expiresAt: 1_300_000 };
  assert.equal(needsHelp(p, 0, 1_029_000), false);
  assert.equal(needsHelp(p, 0, 1_030_000), true);
  assert.equal(needsHelp(p, 999_000, 1_030_000), true, 'a request from before this code does not count');
  assert.equal(needsHelp(p, 1_010_000, 1_200_000), false);
  assert.deepEqual([900_000, 1_000_000, 1_150_000, 1_300_000, 1_400_000].map((t) => timeLeft(p, t)), [1, 1, 0.5, 0, 0]);
});

test('seen labels', () => {
  const now = 10_000_000;
  assert.equal(seenLabel({ connected: true, lastSeenAt: 0 }, now), 'Connected');
  assert.equal(seenLabel({ connected: false, lastSeenAt: 0 }, now), 'Never connected');
  assert.equal(seenLabel({ connected: false, lastSeenAt: now - 5 * 60000 }, now), 'Last seen 5 min ago');
  assert.equal(seenLabel({ connected: false, lastSeenAt: now - 3 * 3600000 }, now), 'Last seen 3 h ago');
});

test('phone starter profiles fit the screen without overlap in both orientations', () => {
  const profiles = seedPhoneProfiles({ w: 390, h: 844 });
  assert.ok(profiles.length >= 1);
  for (const p of profiles) {
    for (const o of ['portrait', 'landscape'] as const) {
      const rects = p[o].tiles.map((t) => t.rect);
      assert.ok(rects.length > 0);
      for (const r of rects) {
        assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 1 + 1e-9 && r.y + r.h <= 1 + 1e-9, `${o} in bounds`);
      }
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]!, b = rects[j]!;
        const overlap = a.x < b.x + b.w - 1e-9 && b.x < a.x + a.w - 1e-9 && a.y < b.y + b.h - 1e-9 && b.y < a.y + a.h - 1e-9;
        assert.ok(!overlap, `${p.name} ${o} tiles ${i} and ${j} overlap`);
      }
    }
  }
});
