import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { ErrorBoundary, TILE_RETRY_MS, TILE_STABLE_MS } from './ErrorBoundary';

let broken = false;
let renders = 0;
function Child() { renders++; if (broken) throw new Error('boom'); return 'content'; }
const text = (tree: ReactTestRenderer) => JSON.stringify(tree.toJSON());

async function mount(props: { inline?: boolean; allowReload?: boolean }) {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(ErrorBoundary, { surface: 'Weather', ...props, children: createElement(Child) })); });
  return tree;
}

test('a broken tile retries itself twice, then waits for the user', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'error', () => {});
  const tick = (ms: number) => act(async () => { t.mock.timers.tick(ms); });
  broken = true;
  const tree = await mount({ inline: true });
  assert.match(text(tree), /Weather/);
  for (const delay of TILE_RETRY_MS) {
    const before = renders;
    await tick(delay - 1);
    assert.equal(renders, before);
    await tick(1);
    assert.ok(renders > before, `retried after ${delay}`);
  }
  const before = renders;
  await tick(TILE_STABLE_MS * 2);
  assert.equal(renders, before);

  // Fixed by hand and stable for long enough: the automatic retries are back.
  broken = false;
  await act(async () => { tree.root.findByType('button').props.onClick(); });
  assert.equal(text(tree), '"content"');
  await tick(TILE_STABLE_MS);
  broken = true;
  await act(async () => { tree.update(createElement(ErrorBoundary, { surface: 'Weather', inline: true, children: createElement(Child) })); });
  assert.match(text(tree), /boom/);
  broken = false;
  await tick(TILE_RETRY_MS[0]!);
  assert.equal(text(tree), '"content"');
  await act(async () => tree.unmount());
});

test('an overlay says the rest is running; the root does not, and neither retries itself', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'error', () => {});
  broken = true;
  const overlay = await mount({});
  const root = await mount({ allowReload: true });
  assert.match(text(overlay), /rest of the app is still running/);
  assert.doesNotMatch(text(root), /still running/);
  assert.match(text(root), /The dashboard stopped/);
  const before = renders;
  await act(async () => { t.mock.timers.tick(TILE_STABLE_MS); });
  assert.equal(renders, before);
  await act(async () => { overlay.unmount(); root.unmount(); });
});
