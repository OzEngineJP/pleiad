import { expect, test, vi } from 'vitest';
import { pageRecords } from '../../web/page-keep.mjs';
import { createPageHosts, pageRequests } from '../../web/page-hosts.mjs';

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

test.each(['own', 'peer'] as const)('a %s place notice holds writes without hiding or freezing the open PC', async side => {
  const env = setup('plus:local', 'server:remote');
  const { hosts } = env;
  hosts.reconcile();
  await vi.waitFor(() => expect(hosts.canOpen(b)).toBe(true));
  const target = hosts.getTarget(b)!;
  const freeze = vi.fn();
  target.freeze = freeze;
  const pending = Promise.withResolvers<ReturnType<typeof status>>();
  env[side].request.mockReturnValueOnce(pending.promise);
  env[side].change();
  const http = { requestWorkspace: vi.fn(async () => 'ok') };
  const write = pageRequests(hosts, target, http)('updatePage', { title: '予定', ifRevision: 1 });
  await vi.waitFor(() => expect(env[side].request).toHaveBeenCalledTimes(2));
  expect(hosts.getState().items).toEqual([{ id: b, name: 'B', offline: false }]);
  expect(hosts.getTarget(b)).toBe(target);
  expect(freeze).not.toHaveBeenCalled();
  expect(http.requestWorkspace).not.toHaveBeenCalled();
  expect(() => hosts.connection(target)).toThrow();
  pending.resolve(status(side === 'own' ? 'plus:local' : 'server:remote'));
  expect(await write).toBe('ok');
  expect(http.requestWorkspace).toHaveBeenCalledOnce();
  expect(freeze).not.toHaveBeenCalled();
});

test.each(['moved', 'no-access', 'approval-required', 'sign-in-required', 'removed', 'conversation'])('do not release pending writes when the destination is %s', async reason => {
  const { hosts, peer, rows } = setup('pc', 'plus:one');
  hosts.reconcile();
  await vi.waitFor(() => expect(hosts.canOpen(b)).toBe(true));
  const target = hosts.getTarget(b)!;
  target.dirty = () => true;
  const http = { requestWorkspace: vi.fn(async () => 'ok') };
  const send = pageRequests(hosts, target, http);
  await send('listPages', {});
  peer.setState('offline');
  expect(hosts.getState().items).toEqual([{ id: b, name: 'B', offline: true }]);
  const write = send('updatePage', { title: '予定', ifRevision: 1 });
  if (reason === 'removed') { delete rows[b]; hosts.reconcile(); }
  else if (reason !== 'moved' && reason !== 'conversation') peer.setState(reason);
  else {
    if (reason === 'conversation') peer.ready.browserAccess = 'conversation';
    else peer.request.mockResolvedValue(status('plus:two'));
    peer.setState('ready');
  }
  await expect(write).rejects.toMatchObject({ code: 'NO_HOST' });
  expect(hosts.getTarget(b)).toBe(target);
  expect(target.status).toBe('blocked');
  expect(hosts.canOpen(b)).toBe(false);
  expect(hosts.getState().items).toEqual([]);
  expect(http.requestWorkspace).toHaveBeenCalledOnce();
});

test.each(['removed', 'conversation', 'moved'])('offline restart keeps the draft but drops copies for %s', async reason => {
  const { own, peer, rows } = setup('pc', 'pc');
  const records = pageRecords(undefined, [], []);
  const place = { id: 'pc', kind: 'this-pc' };
  const store = records.bind(a, b, place);
  store.draft({ field: 'title', requestId: 'original' });
  store.copy('tree', ['first']);
  rows[b].online = false;
  const hosts = createPageHosts({ localId: () => a, directory: () => rows,
    connect: (id: string) => id === a ? own : peer, records: Promise.resolve(records) });
  hosts.reconcile();
  await vi.waitFor(() => expect(hosts.getState().items).toEqual([{ id: b, name: 'B', offline: true }]));
  expect(peer.request).not.toHaveBeenCalled();
  expect(hosts.getTarget(b).keep.read('tree')).toEqual(['first']);
  if (reason === 'removed') delete rows[b];
  else {
    rows[b].online = true;
    if (reason === 'conversation') peer.ready.browserAccess = 'conversation';
    else peer.request.mockResolvedValue(status('server:other'));
  }
  hosts.reconcile();
  await vi.waitFor(() => expect(records.last(a, b)).toBeUndefined());
  expect(store.restored).toHaveLength(1);
  if (reason === 'moved') expect(hosts.getTarget(b).keep.restored).toEqual([]);
  else expect(hosts.getTarget(b)).toBeNull();
});

test('a late read from before the disconnect cannot replace the new copy', async () => {
  const { hosts, peer } = setup('pc', 'pc');
  hosts.reconcile();
  await vi.waitFor(() => expect(hosts.canOpen(b)).toBe(true));
  const target = hosts.getTarget(b)!;
  const pending = Promise.withResolvers<string>();
  const requestWorkspace = vi.fn(async () => 'current').mockReturnValueOnce(pending.promise);
  const result = pageRequests(hosts, target, { requestWorkspace })('getPage', { id: 'page' });
  peer.setState('offline');
  peer.setState('ready');
  await vi.waitFor(() => expect(hosts.canOpen(b)).toBe(true));
  pending.resolve('old');
  expect(await result).toBe('current');
  expect(requestWorkspace).toHaveBeenCalledTimes(2);
});

test('never-read PCs disappear, an interrupted row update resumes with its original version and request id', async () => {
  const { hosts, peer } = setup('pc', 'pc');
  hosts.reconcile();
  await vi.waitFor(() => expect(hosts.canOpen(b)).toBe(true));
  const target = hosts.getTarget(b)!;
  peer.setState('offline');
  expect(hosts.getState().items).toEqual([]);
  peer.setState('ready');
  await vi.waitFor(() => expect(hosts.canOpen(b)).toBe(true));
  const pending = Promise.withResolvers<string>();
  const requestWorkspace = vi.fn(async () => 'ok').mockReturnValueOnce(pending.promise);
  const input = { id: 'row', title: '予定', requestId: 'request', ifVersion: 3 };
  const result = pageRequests(hosts, target, { requestWorkspace })('updateRow', input);
  peer.setState('offline');
  pending.reject(new Error('offline'));
  await Promise.resolve();
  expect(requestWorkspace).toHaveBeenCalledOnce();
  peer.setState('ready');
  expect(await result).toBe('ok');
  expect(requestWorkspace).toHaveBeenCalledTimes(2);
  expect(requestWorkspace).toHaveBeenLastCalledWith('updateRow', input, undefined);
});
