import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { PropNum } from './edit';

async function mount(v: number) {
  const commits: number[] = [];
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(createElement(PropNum, { v, label: 'Width', cell: 30, onChange: (n: number) => { commits.push(n); } }));
  });
  const input = () => tree.root.findByType('input');
  return {
    commits,
    value: () => input().props.value as string,
    type: (text: string) => act(async () => input().props.onChange({ target: { value: text } })),
    blur: () => act(async () => input().props.onBlur()),
    keyUp: (key: string) => act(async () => input().props.onKeyUp({ key })),
    keyDown: async (key: string, shiftKey = false) => {
      let stopped = false;
      await act(async () => input().props.onKeyDown({
        key, shiftKey, preventDefault() {}, stopPropagation() { stopped = true; },
        currentTarget: { blur: () => input().props.onBlur() },
      }));
      return stopped;
    },
  };
}

test('PropNum: typing 800 digit by digit commits once, on Enter', async () => {
  const f = await mount(420.4);
  for (const text of ['', '8', '80', '800']) { await f.type(text); assert.equal(f.value(), text); }
  assert.deepEqual(f.commits, []);
  await f.keyDown('Enter');
  await f.blur();
  assert.deepEqual(f.commits, [800]);
});

test('PropNum: Esc reverts without committing and does not reach the edit-mode handler', async () => {
  const f = await mount(420);
  await f.type('8');
  assert.equal(await f.keyDown('Escape'), true);
  assert.equal(f.value(), '420');
  assert.deepEqual(f.commits, []);
});

test('PropNum: leaving the field empty or unchanged keeps the tile as it was', async () => {
  const f = await mount(420.4);
  await f.blur();
  await f.type(''); await f.blur();
  await f.type('420'); await f.blur();
  assert.deepEqual(f.commits, []);
  assert.equal(f.value(), '420');
});

test('PropNum: a held arrow steps the number and commits once on release', async () => {
  const f = await mount(420);
  await f.keyDown('ArrowUp'); await f.keyDown('ArrowUp'); await f.keyDown('ArrowUp', true);
  assert.deepEqual(f.commits, []);
  assert.equal(f.value(), '452');
  await f.keyUp('ArrowUp');
  assert.deepEqual(f.commits, [452]);
});
