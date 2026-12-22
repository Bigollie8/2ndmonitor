import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openLink } from './openLink';

function target(phone: boolean) {
  const got: string[] = [];
  return {
    got,
    t: {
      phone,
      navigate: (u: string) => { got.push(`phone ${u}`); },
      openOnPc: async (u: string) => { got.push(`pc ${u}`); },
    },
  };
}

test('a link opens on the device it was tapped on', () => {
  const phone = target(true);
  openLink('https://example.com/a', phone.t);
  assert.deepEqual(phone.got, ['phone https://example.com/a']);
  const pc = target(false);
  openLink('https://example.com/a', pc.t);
  assert.deepEqual(pc.got, ['pc https://example.com/a']);
});

test('on the phone only web links navigate the page', () => {
  const { got, t } = target(true);
  for (const u of ['javascript:alert(1)', 'data:text/html,x', '/local', '']) openLink(u, t);
  assert.deepEqual(got, []);
});
