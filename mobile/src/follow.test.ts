import { isTailscale, LinkFollower } from './follow';

const LAN = '192.168.1.20', TS = '100.75.91.17';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

function setup(start: string) {
  const net = { reachable: [LAN] as string[], active: true };
  const log: string[] = [];
  const f = new LinkFollower(start, {
    hosts: () => [LAN, TS],
    find: async (hosts) => hosts.find((h) => net.reachable.includes(h)) ?? null,
    move: (h) => log.push(`move ${h}`),
    load: (h) => log.push(`load ${h}`),
    active: () => net.active,
  });
  return { f, net, log };
}
const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms);

test('knows the Tailscale range', () => {
  expect([TS, '100.64.0.1', '100.127.9.9'].every(isTailscale)).toBe(true);
  expect([LAN, '100.63.0.1', '100.128.0.1', '10.100.64.1'].some(isTailscale)).toBe(false);
});

test('leaving home moves the link to Tailscale, then the page', async () => {
  const { f, net, log } = setup(LAN);
  f.link('ready');
  net.reachable = [TS];
  f.link('offline');
  await pass(3900);
  expect(log).toEqual([]);
  await pass(200);
  expect(log).toEqual([`move ${TS}`]);
  f.link('connecting');
  f.link('ready');
  await pass(2000);
  expect(log).toEqual([`move ${TS}`, `load ${TS}`]);
});

test('a short drop changes nothing', async () => {
  const { f, log } = setup(LAN);
  f.link('ready');
  f.link('offline');
  await pass(2000);
  f.link('ready');
  await pass(60000);
  expect(log).toEqual([]);
});

test('keeps looking while nothing answers, but not in the background', async () => {
  const { f, net, log } = setup(LAN);
  net.reachable = [];
  f.link('offline');
  await pass(30000);
  net.active = false;
  net.reachable = [TS];
  await pass(30000);
  expect(log).toEqual([]);
  net.active = true;
  await f.foreground();
  expect(log).toEqual([`move ${TS}`]);
});

test('the page is not reloaded while its layout is being edited', async () => {
  const { f, net, log } = setup(LAN);
  f.setEditing(true);
  net.reachable = [TS];
  f.link('offline');
  await pass(4100);
  f.link('ready');
  await pass(10000);
  expect(log).toEqual([`move ${TS}`]);
  f.setEditing(false);
  await pass(2000);
  expect(log).toEqual([`move ${TS}`, `load ${TS}`]);
});

test('the page is not reloaded while it has unsaved changes', async () => {
  const { f, net, log } = setup(LAN);
  f.link('ready');
  net.reachable = [TS];
  f.link('offline');
  await pass(4100);
  f.link('ready');
  await pass(1000);
  f.setUnsaved(true);
  await pass(60000);
  expect(log).toEqual([`move ${TS}`]);
  f.setUnsaved(false);
  await pass(2000);
  expect(log).toEqual([`move ${TS}`, `load ${TS}`]);
});

test('a layout replaced on the PC loads even with changes that can no longer be saved', async () => {
  const { f, net, log } = setup(LAN);
  net.reachable = [TS];
  f.link('offline');
  await pass(4100);
  f.link('ready');
  f.setUnsaved(true);
  f.layoutReplaced();
  f.setUnsaved(true);
  await pass(2000);
  expect(log).toEqual([`move ${TS}`, `load ${TS}`]);
});

test('a link that drops again right away is not used to load the page', async () => {
  const { f, net, log } = setup(LAN);
  net.reachable = [TS];
  f.link('offline');
  await pass(4100);
  f.link('ready');
  await pass(500);
  f.link('offline');
  await pass(3000);
  expect(log).toEqual([`move ${TS}`]);
  f.link('ready');
  await pass(2000);
  expect(log).toEqual([`move ${TS}`, `load ${TS}`]);
});

test('goes back to the home network only when the app is opened again', async () => {
  const { f, net, log } = setup(TS);
  net.reachable = [LAN, TS];
  f.link('ready');
  await pass(60000);
  expect(log).toEqual([]);
  await f.foreground();
  expect(log).toEqual([`move ${LAN}`]);
});

test('does nothing after it is stopped', async () => {
  const { f, net, log } = setup(LAN);
  net.reachable = [TS];
  f.link('offline');
  f.stop();
  await pass(30000);
  await f.foreground();
  expect(log).toEqual([]);
});
