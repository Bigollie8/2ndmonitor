import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { PlaybackProgress } from './playback-progress';
import { mediaControls, type Playback } from '../state/tauri';

const playback = (over: Partial<Playback> = {}): Playback => ({
  positionAtSync: 100, duration: 200, playing: false, syncedAt: 0, canSeek: true, ...over,
});

test('a key seek waits for the key to rest, and is dropped when the song changes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const had = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: globalThis });
  t.after(() => {
    if (had) Object.defineProperty(globalThis, 'window', had);
    else delete (globalThis as { window?: unknown }).window;
  });
  const seeks: number[] = [];
  t.mock.method(mediaControls, 'seek', async (s: number) => { seeks.push(s); });

  const bar = (trackKey: string, pb: Playback) => createElement(PlaybackProgress, {
    playback: pb, trackKey, accent: '#fff', accent2: '#fff', variant: 'stacked',
  });
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(bar('one', playback())); });
  const right = () => tree.root.findByProps({ role: 'slider' }).props
    .onKeyDown({ key: 'ArrowRight', preventDefault() {} });

  right();
  right();
  t.mock.timers.tick(400);
  assert.deepEqual(seeks, [110]);

  right();
  await act(async () => tree.update(bar('one', playback({ duration: 201 }))));
  t.mock.timers.tick(400);
  assert.deepEqual(seeks, [110, 105], 'a corrected duration does not cancel it');

  right();
  await act(async () => tree.update(bar('two', playback({ duration: 201, positionAtSync: 0 }))));
  t.mock.timers.tick(400);
  assert.deepEqual(seeks, [110, 105], 'the next song is left alone, even at the same length');
  await act(async () => tree.unmount());
});
