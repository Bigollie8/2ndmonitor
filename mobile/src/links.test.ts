import { isExternalLink, isHubUrl } from './links';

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
