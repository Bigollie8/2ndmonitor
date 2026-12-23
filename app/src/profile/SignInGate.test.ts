import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SIGN_IN_Z } from './SignInGate';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('the sign-in dialog opens above Settings and its dialogs', () => {
  for (const file of ['../components/settings.tsx', '../components/SettingsDialogs.tsx']) {
    const layers = [...source(file).matchAll(/zIndex: (\d+)/g)].map((m) => Number(m[1]));
    assert.ok(Math.max(...layers) >= 2000, `${file}: overlay not found`);
    assert.ok(SIGN_IN_Z > Math.max(...layers), file);
  }
  assert.match(source('./SignInGate.tsx'), /<Dialog [^>]*zIndex=\{SIGN_IN_Z\}/);
  assert.match(source('../market/Dialog.tsx'), /position: 'fixed', inset: 0, zIndex,/);
});
