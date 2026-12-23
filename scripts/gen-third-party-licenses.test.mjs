import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupTexts } from './gen-third-party-licenses.mjs';

const row = (name, ...texts) => ({ name, version: '1.0.0', texts });

test('the same licence wrapped differently appears once, crediting everyone', () => {
  const groups = groupTexts([row('b', 'MIT License\r\n\r\nCopyright (c) Ann\r\n'), row('a', 'MIT License\nCopyright (c)  Ann')]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].users, ['a 1.0.0', 'b 1.0.0']);
  assert.equal(groups[0].text, 'MIT License\n\nCopyright (c) Ann');
});

test('different copyright holders are never merged', () => {
  const names = ['Ann', 'Bob', 'Zoë', 'Zo', '李雷'];
  assert.equal(groupTexts(names.map((n) => row(n, `MIT License\nCopyright (c) ${n}`))).length, names.length);
});

test('a package with two licence files is listed under both', () => {
  assert.equal(groupTexts([row('a', 'MIT', 'Apache')]).length, 2);
});
