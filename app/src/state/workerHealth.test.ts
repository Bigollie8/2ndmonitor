import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { workerHealth, workerLabel } from './workerHealth';

test('only a service that has given up is listed, once', () => {
  workerHealth.down({ name: 'weather', restarting: true });
  assert.deepEqual(workerHealth.getSnapshot(), []);
  workerHealth.down({ name: 'weather', restarting: false });
  workerHealth.down({ name: 'weather', restarting: false });
  assert.deepEqual(workerHealth.getSnapshot(), ['Weather']);
});

test('every supervised worker has a name people can read', () => {
  const dir = new URL('../../src-tauri/src/', import.meta.url);
  const names = readdirSync(dir).filter((f) => f.endsWith('.rs'))
    .flatMap((f) => [...readFileSync(new URL(f, dir), 'utf8').matchAll(/supervise\(&handle, "([^"]+)"/g)].map((m) => m[1]!));
  assert.ok(names.length >= 10, names.join());
  assert.deepEqual(names.filter((n) => workerLabel(n) === 'A background task'), []);
});
