import { expect, test, vi } from 'vitest';
import { createPageHosts } from '../../web/page-hosts.mjs';

const a = 'a'.repeat(26);
const b = 'b'.repeat(26);
const status = (id: string) => ({ current: { id, kind: id.startsWith('pc') ? 'this-pc' : id.split(':')[0], link: 'ok' } });

function connection(kind: string, place: string) {
  const states = new Set<() => void>();
  const events = new Set<(frame: { event: { type: string } }) => void>();
  return {
    state: 'ready', kind, ready: { browserAccess: '' }, generation: 1, states, events,
    onState(callback: () => void) { states.add(callback); return () => states.delete(callback); },
    subscribe(callback: (frame: { event: { type: string } }) => void) {
      events.add(callback);
      return () => events.delete(callback);
    },
    change() { for (const callback of events) callback({ event: { type: 'placeChanged' } }); },
    setState(state: string) { this.state = state; for (const callback of states) callback(); },
    readCapabilities: async () => ({ personalPageTarget: true }),
    request: vi.fn(async () => status(place)),
  };
}

function setup(local: string, remote: string) {
  const own = connection('own', local);
  const peer = connection('desktop', remote);
  const rows: Record<string, { online: boolean; name: string }> = { [b]: { online: true, name: 'B' } };
  const hosts = createPageHosts({ localId: () => a, directory: () => rows, connect: (id: string) => id === a ? own : peer });
  return { hosts, own, peer, rows };
}

test.each([
  ['pc', 'pc', true], ['plus:one', 'pc', true], ['pc', 'plus:one', true], ['pc', 'server:one', true],
  ['plus:one', 'plus:one', false], ['server:one', 'server:one', false],
  ['plus:one', 'plus:two', true], ['server:one', 'server:two', true], ['plus:', 'pc', false], ['pc', 'server:', false],
] as const)('personal destinations %s and %s', async (local, remote, available) => {
  const { hosts, peer } = setup(local, remote);
  hosts.reconcile();
  await vi.waitFor(() => expect(peer.request).toHaveBeenCalledOnce());
  expect(hosts.canOpen(b)).toBe(available);
  expect(hosts.getState().items.length).toBe(Number(available));
});

test('running updates share subscriptions, stale replies cannot change the destination', async () => {
  const { hosts, peer, own, rows } = setup('pc', 'plus:one');
  for (let i = 0; i < 100; i++) hosts.reconcile();
  await vi.waitFor(() => expect(hosts.canOpen(b)).toBe(true));
  expect(peer.states.size).toBe(1);
  expect(peer.events.size).toBe(1);
  expect(peer.request).toHaveBeenCalledOnce();
  expect(own.request).toHaveBeenCalledOnce();
  const target = hosts.getTarget(b);
  const delayed = Promise.withResolvers<ReturnType<typeof status>>();
  peer.request.mockReturnValueOnce(delayed.promise).mockResolvedValue(status('server:two'));
  peer.change();
  await vi.waitFor(() => expect(peer.request).toHaveBeenCalledTimes(2));
  peer.change();
  peer.setState('offline');
  peer.generation++;
  peer.setState('ready');
  expect(() => hosts.connection(target)).toThrow();
  delayed.resolve(status('plus:one'));
  await vi.waitFor(() => expect(hosts.getTarget(b)?.place.id).toBe('server:two'));
  expect(peer.request).toHaveBeenCalledTimes(3);
  expect(() => hosts.connection(target)).toThrow();
  peer.setState('no-access');
  expect(hosts.getTarget(b)).toBeNull();
  delete rows[b];
  hosts.reconcile();
  expect(peer.states.size + peer.events.size).toBe(0);
  expect(hosts.getTarget(b)).toBeNull();
});

test('conversation access cannot expose a page destination', () => {
  const { hosts, peer } = setup('pc', 'pc');
  peer.ready.browserAccess = 'conversation';
  hosts.reconcile();
  expect(peer.request).not.toHaveBeenCalled();
  expect(hosts.canOpen(b)).toBe(false);
  expect(hosts.getTarget(b)).toBeNull();
});
