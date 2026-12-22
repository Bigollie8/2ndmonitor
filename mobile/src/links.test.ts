import { isExternalLink, isHubUrl, onOpenedLink } from './links';

test('only the exact hub origin loads in the app', () => {
  const hub = (u: string) => isHubUrl(u, '192.168.1.20', 47290);
  expect(hub('http://192.168.1.20:47290/')).toBe(true);
  expect(hub('http://192.168.1.20:47290')).toBe(true);
  expect(hub('http://192.168.1.20:47290/__vizsandbox/x?y#z')).toBe(true);
  expect(hub('http://192.168.1.20:47290@other.site/')).toBe(false);
  expect(hub('http://192.168.1.20:47290\\@other.site/')).toBe(false);
  expect(hub('http://192.168.1.20:472901/')).toBe(false);
  expect(hub('https://192.168.1.20:47290/')).toBe(false);
  expect(hub('https://news.example/a')).toBe(false);
});

test('only web and mail links leave the app', () => {
  expect(isExternalLink('https://news.example/a')).toBe(true);
  expect(isExternalLink('http://news.example/a')).toBe(true);
  expect(isExternalLink('mailto:a@b.c')).toBe(true);
  for (const u of ['tel:1', 'intent://x', 'javascript:alert(1)', 'file:///x', 'secondmonitor://pair?d=x']) {
    expect(isExternalLink(u)).toBe(false);
  }
});

test('every opened link is handled, also the same one twice', async () => {
  let open: (e: { url: string }) => void = () => {};
  const remove = jest.fn();
  const source = (initial: string | null) => ({
    getInitialURL: async () => initial,
    addEventListener: (_: 'url', h: typeof open) => { open = h; return { remove }; },
  });
  const seen: string[] = [];
  const stop = onOpenedLink(source('a'), (u) => seen.push(u));
  await Promise.resolve();
  expect(seen).toEqual(['a']);
  open({ url: 'a' });
  open({ url: 'a' });
  expect(seen).toEqual(['a', 'a', 'a']);
  stop();
  expect(remove).toHaveBeenCalledTimes(1);

  seen.length = 0;
  onOpenedLink(source('a'), (u) => seen.push(u))();
  await Promise.resolve();
  expect(seen).toEqual([]);
});
