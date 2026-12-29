// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { DataLocationNotice } from '../../web/ui/data-location/DataLocationNotice';
import { FirstLocation, DataLocationSettings } from '../../web/ui/data-location/DataLocationSettings';
import { DataLocationWindows } from '../../web/ui/data-location/DataLocationWindows';
import { createDataLocation, type DataLocation } from '../../web/ui/data-location/location';
import { createLocationSource } from '../../web/ui/data-location/source';
import type { DataLocationActions, DataLocationState, Move } from '../../web/ui/data-location/model';
import { dataLocationState as state, leftData as left, previousData as previous } from '../lib/data-location-state';

const language = vi.hoisted(() => ({ en: false }));
vi.mock('../../web/i18n.mjs', async () => {
  const { default: ja } = await import('../../web/locales/ja/ui.json');
  const { default: en } = await import('../../web/locales/en/ui.json');
  const find = (key: string) => key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], language.en ? en : ja);
  return {
    t: (key: string, params: Record<string, unknown> = {}) => String(find(key) ?? find(`${key}_other`) ?? key).replace(/\{\{(\w+)\}\}/g, (_, name) => String(params[name])),
    fmt: {
      number: String, list: (items: string[]) => items.join('、'),
      dateTime: (day: string) => { const date = new Date(day); return `${date.getMonth() + 1}月${date.getDate()}日`; },
    },
  };
});
vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) });
});
beforeAll(() => {
  if (HTMLDialogElement.prototype.showModal) return;
  HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
});
beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); });
afterEach(() => { language.en = false; cleanup(); vi.unstubAllGlobals(); });

const PLUS = { login: 'in', plan: 'active' } as const;
const SERVER = { name: 'pleiad.example.net', status: 'connected' } as const;
const plusData = left('plus', 'plus');

function open(input: DataLocationState | null) {
  const actions = {
    startHere: vi.fn(), logout: vi.fn(), start: vi.fn(), retry: vi.fn(), closeMove: vi.fn(), cancelMove: vi.fn(), decline: vi.fn(), check: vi.fn(), connectServer: vi.fn(), login: vi.fn(), cancelLogin: vi.fn(),
    removeLeft: vi.fn(), deletePrevious: vi.fn(), dismissNotice: vi.fn(), openLink: vi.fn(),
  } satisfies DataLocationActions;
  const location: DataLocation = createDataLocation(actions);
  if (input) location.update(input);
  render(<><section aria-label="設定"><DataLocationSettings location={location} /></section>
    <aside aria-label="隅"><DataLocationNotice location={location} /></aside><DataLocationWindows location={location} /></>);
  return { actions, location, update: (next: DataLocationState) => act(() => location.update(next)) };
}
const settings = () => within(screen.getByRole('region', { name: '設定' }));
const corner = () => screen.getByRole('complementary', { name: '隅' });
const press = (name: string, scope: Pick<typeof screen, 'getByRole'> = screen) => fireEvent.click(scope.getByRole('button', { name }));

type Inputs = Parameters<typeof createLocationSource>[0];
test.each([
  ['鍵の読み取り前', { signedIn: false, state: 'on', loginKnown: false }],
  ['状態未着', null], ['設定未着', { signedIn: false, state: null }],
  ...['locked', 'undecryptable', 'save_failed'].map(code => [code, { signedIn: false, state: 'on', error: { code } }] as const),
] as const)('%s の間はログアウトの画面を出さない', async (_, status) => {
  await fromHost(state({ current: { kind: 'plus' } }), status);
  expect(document.querySelector('.plus-entrance')).toBeNull();
});
test('Plus のログアウト後と契約終了後は一覧を隠し、この PC で始められる', async () => {
  const { invoke, setAccount } = await fromHost(state({ current: { kind: 'plus' } }), { signedIn: false, state: 'on' });
  expect(document.documentElement.classList.contains('plus-entrance-open')).toBe(true);
  expect(screen.getByText('Pleiad Plus にログイン')).toBeTruthy();
  press('この PC に保存して始める');
  expect(invoke).toHaveBeenCalledWith('place.startHere', {});
  await setAccount({ ...paid, account: { status: 'free', personalAccess: { mode: 'blocked', reason: 'ended' } } });
  expect(screen.getByText('Pleiad Plus の契約が終了しています。')).toBeTruthy();
  press('この PC に保存して始める');
  await setAccount(paid);
  expect(document.documentElement.classList.contains('plus-entrance-open')).toBe(false);
});

test('期限切れで契約情報と接続が消えても、Plus だけログインを促す', async () => {
  const expired = { signedIn: false, error: { code: 'relogin' } };
  const app = await fromHost(state({ current: { kind: 'plus', link: 'down' } }), expired);
  expect(app.sendNotice).toHaveBeenLastCalledWith(expect.objectContaining({
    title: 'ログインの期限が切れたため、送信は止まっています。', text: '', actionLabel: 'ログイン',
  }));
  expect(screen.getByText('ログインの期限が切れました')).toBeTruthy();
  for (const kind of ['this-pc', 'server'] as const) {
    cleanup();
    await fromHost(state({ current: { kind } }), expired);
    expect(screen.queryByText('ログインの期限が切れました')).toBeNull();
  }
});

test('停止された Plus は一覧を覆い、問い合わせと別アカウントと PC 開始を出す', async () => {
  await fromHost(state({ current: { kind: 'plus' } }), { ...paid, account: { status: 'disabled' } });
  expect(screen.getByText('アカウントが停止されています')).toBeTruthy();
  for (const name of ['お問い合わせ', '別のアカウントでログイン', 'この PC に保存して始める']) {
    expect(screen.getByRole('button', { name })).toBeTruthy();
  }
});

test('最初の案内の変更からログインと自分のサーバーを選べ、ログイン後は Plus を示す', () => {
  const { location, update } = open(state());
  const row = render(<FirstLocation location={location} />).container;
  expect(row.textContent).toContain('この PC');
  press('変更…', within(row));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText('自分のサーバー')).toBeTruthy();
  fireEvent.click(dialog.getByText('Pleiad Plus'));
  expect(dialog.getByRole('button', { name: 'ログイン' })).toBeTruthy();
  update(state({ current: { kind: 'plus' }, account: PLUS }));
  expect(row.textContent).toContain('Pleiad Plus');
});

test('スマホとブラウザーでは Plus が空なら保存中の PC を開ける', () => {
  for (const device of ['phone', 'browser'] as const) {
    const openPc = vi.fn();
    const { update } = open({ ...state({ account: PLUS, current: { kind: 'this-pc' } }), device, openPc, pc: { kind: 'pc', name: 'Windows PC' } });
    expect(screen.getByText('データは Windows PC に保存されています')).toBeTruthy();
    press('Windows PC を開く');
    expect(openPc).toHaveBeenCalledOnce();
    update({ ...state({ account: PLUS, left: [plusData] }), device });
    expect(screen.queryByText('データは Windows PC に保存されています')).toBeNull();
    cleanup();
  }
});

test('ブラウザーでは設定と隅に期限を出し、移行や変更は出さない', () => {
  const { update } = open(state({ device: 'browser', current: { kind: 'plus' },
    account: { login: 'in', plan: 'grace', readableUntil: '2027-01-11' } }));
  expect(settings().getByText('Pleiad Plus')).toBeTruthy();
  expect(settings().queryByText('変更…')).toBeNull();
  expect(within(corner()).getByRole('status').textContent).toContain('1月11日まで読めます');
  expect(screen.queryByText('移行')).toBeNull();
  expect(screen.getByText('書き出す')).toBeTruthy();
  update(state({ device: 'browser', current: { kind: 'plus' }, account: { ...PLUS, paymentFailed: true } }));
  expect(within(corner()).getAllByRole('status')).toHaveLength(1);
  expect(within(corner()).getByText('支払い方法を更新')).toBeTruthy();
});

test('× は端末ごとに記憶する', async () => {
  localStorage.clear();
  const place = state({ current: { kind: 'plus' }, left: [left('mine', 'this-pc')] });
  const pc = await fromHost(place);
  press('閉じる');
  expect(pc.snapshot().dismissed).toEqual(['left']);
  cleanup();
  expect((await fromHost(place)).snapshot().dismissed).toEqual(['left']);
  cleanup();
  expect((await fromHost({ ...place, device: 'phone' })).snapshot().dismissed).toEqual([]);
  expect(screen.getByText('この PC に未移行のデータがあります')).toBeTruthy();
  localStorage.clear();
});

const paid = { signedIn: true, uid: 'demo', account: { status: 'plus' } };
test.each([state({ workspace: 'team', current: { kind: 'plus' } }), state({ current: { kind: 'this-pc' } }), state({ current: { kind: 'server' } })])(
  '契約終了後も $workspace の $current.kind には送れる', async initial => {
    const app = await fromHost(initial, { ...paid, account: { personalAccess: { mode: 'read_only' } } });
    expect(app.sendNotice).toHaveBeenLastCalledWith(null);
  });
test.each(['pc', 'phone', 'browser'] as const)('%s は契約終了後30日の間だけ個人の Plus の送信を止める', async device => {
  const grace = { ...paid, account: { status: 'free', personalAccess: { mode: 'read_only', readOnlyUntil: '2027-01-22' } } };
  const app = await fromHost(state({ device, current: { kind: 'plus' } }), grace);
  expect(screen.getByText(/契約が終了しました。1月22日まで読めます/)).toBeTruthy();
  expect(app.sendNotice).toHaveBeenLastCalledWith(expect.objectContaining({
    id: 'placeGrace', title: '契約が終了したため、送信は止まっています。', text: '',
    secondary: expect.objectContaining({ label: 'Pleiad Plus を再開' }),
  }));
  await app.setAccount(paid);
  expect(app.sendNotice).toHaveBeenLastCalledWith(null);
});
async function fromHost(initial: DataLocationState, status: Inputs['plus']['status'] = paid, peers?: Inputs['peers'], otherRows?: Inputs['otherRows']) {
  let changed = () => {};
  let saved = initial;
  const invoke = vi.fn(async (op: string, _args?: object) => {
    if (op === 'place.decline') saved = state({ current: { kind: 'plus' }, left: [left('local', 'this-pc')] });
    return saved;
  });
  const sendNotice = vi.fn();
  const source = createLocationSource({
    invoke, team: () => initial.workspace === 'team' ? 'Team' : '', device: initial.device, peers, otherRows, sendNotice,
    plus: { get status() { return status; }, send: vi.fn(async () => ({ started: true })), subscribe(fn) { changed = fn; }, getSnapshot: () => ({ message: '' }) },
    remote: { status: null, subscribe: vi.fn(), saveRelay: vi.fn(), refresh: vi.fn() },
    report: vi.fn(), openLink: vi.fn(),
  });
  if (initial.device === 'browser') source.browser(status!, null, null);
  await source.refresh();
  if (peers && !initial.split) expect(peers.list).not.toHaveBeenCalled();
  const { location } = source;
  render(<><DataLocationSettings location={location} /><DataLocationNotice location={location} /><DataLocationWindows location={location} /></>);
  return { location, invoke, refresh: source.refresh, sendNotice,
    setAccount: (next: typeof status) => act(async () => { status = next; changed(); if (initial.device === 'browser') source.browser(next!, null, null); }),
    snapshot: () => location.getSnapshot().state!,
  };
}

test('別の PC は本人の未移行分だけを設定で読み、切断中は追加せず、再接続後も押すまで待つ', async () => {
  let changed = () => {};
  const pc = { kind: 'pc', name: 'MacBook', id: 'mac', mine: true };
  const list = vi.fn(async () => ({ hosts: [pc, { ...pc, id: 'shared', workspaces: [{ shared: true }] },
    { ...pc, id: 'cloud', kind: 'cloud' }, { ...pc, id: 'other', mine: false }, { ...pc, id: 'old' },
    { ...pc, id: 'switched' }, { ...pc, id: 'moved' }] }));
  const remote = state({ current: { kind: 'plus' }, left: [left('pc:42', 'this-pc', { stoppedBots: 1 })] });
  const request = vi.fn(async (op: string) => {
    if (op === 'plus.status') return paid;
    if (op === 'place.start') return state({ current: { kind: 'plus' }, move: {
      kind: 'add', status: 'done', from: remote.left[0], to: remote.current,
    } });
    return remote;
  });
  const link = { state: 'ready', request, onState(fn: () => void) { changed = fn; return () => {}; } };
  const switched = vi.fn(async () => ({ ...paid, uid: 'different' }));
  const connect = vi.fn((id: string) => id === 'mac' ? link : {
    state: 'ready', onState: () => () => {}, request: id === 'switched' ? switched : async (op: string) => {
      if (op === 'plus.status') return paid;
      if (id === 'old') throw new Error('unknown op');
      return state({ current: { kind: 'plus' }, previous: previous('this-pc') });
    },
  });
  const { snapshot, invoke } = await fromHost(state({ current: { kind: 'plus' } }), paid, { list, connect } as Inputs['peers']);
  await screen.findByText('MacBook');
  expect(connect.mock.calls.flat()).toEqual(['mac', 'shared', 'old', 'switched', 'moved']);
  expect(switched).toHaveBeenCalledTimes(1);
  expect(snapshot().left).toMatchObject([{ kind: 'pc', name: 'MacBook', contents: { sessions: 18 }, online: true, stoppedBots: 1 }]);
  expect(document.querySelector('.dl-notice')).toBeNull();
  press('MacBook のデータを追加する');
  act(() => { link.state = 'offline'; changed(); });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: 'MacBook のデータを追加する' })).toBeNull();
  expect(screen.getByText(/オフライン/)).toBeTruthy();
  expect(snapshot().left[0].contents.sessions).toBe(18);
  await act(async () => { link.state = 'ready'; changed(); });
  expect(request.mock.calls.flat()).not.toContain('place.start');
  press('MacBook のデータを追加する');
  await act(async () => { press('追加する', within(screen.getByRole('dialog'))); });
  expect(request).toHaveBeenCalledWith('place.start', { kind: 'add', from: 'pc:42', to: 'plus', peer: { uid: 'demo', dest: 'plus:demo', source: 'pc:42' } });
  expect(snapshot().move?.from).toEqual({ kind: 'pc', name: 'MacBook' });
  expect(snapshot().left).toEqual([]);
  expect(invoke.mock.calls.flat()).not.toContain('place.start');
});

test('初めから停止中の本人の共有 PC は件数なしで示し、他人の PC は出さない', async () => {
  const pc = { id: 'mine', name: 'Notebook', mine: true, shared: true, kind: 'pc', status: 'offline' };
  const list = vi.fn(async () => ({ hosts: [pc, { ...pc, id: 'theirs', mine: false }] }));
  const { snapshot } = await fromHost(state({ current: { kind: 'plus' } }), paid, { list, connect: () => null });
  await screen.findByText('Notebook');
  expect(snapshot().left).toHaveLength(1);
  expect(screen.getByText(/次に接続したときに追加できます/).textContent).not.toContain('0 件');
  expect(screen.queryByRole('button', { name: 'Notebook のデータを追加する' })).toBeNull();
});

test('別の PC の応答を待つ間に利用者が替わったら、前の人の件数を捨てる', async () => {
  let finish!: (data: DataLocationState) => void;
  const pending = new Promise<DataLocationState>(resolve => { finish = resolve; });
  const request = vi.fn(async (op: string) => op === 'plus.status' ? paid : pending);
  const list = vi.fn(async () => ({ hosts: [{ id: 'remote', name: 'Notebook', kind: 'pc', mine: true }] }));
  const { snapshot, setAccount } = await fromHost(state({ current: { kind: 'plus' } }), paid, {
    list, connect: () => ({ state: 'ready', onState: () => () => {}, request }),
  } as Inputs['peers']);
  await waitFor(() => expect(request).toHaveBeenCalledWith('place.status', {}));
  await setAccount({ ...paid, uid: 'another' });
  await act(async () => finish(state()));
  expect(snapshot().left).toEqual([]);
});

function serverPeers() {
  const list = vi.fn(async () => [{ key: 's', via: 'own', selected: true, hostIds: ['pc1', 'pc2'] }]);
  const call = vi.fn(async (_key: string, _op: string, { cursor }: { cursor: string | null }) => ({
    ok: true, result: { rows: (cursor ? ['pc2'] : ['pc1', 'pc2', 'other']).map(hostId => ({ hostId })), next: cursor ? null : 'more' },
  }));
  const hosts = ['pc1', 'pc2', 'other'].map(hostId => ({ hostId, name: hostId, via: 'own' }));
  return { desktop: { rowStores: { list, call }, hosts: { list: async () => ({ hosts }) } }, here: () => 'pc1', list: vi.fn(), connect: () => null };
}

test('この PC に戻すときは一覧の件数を使い、読み終わると窓の中でも更新する', async () => {
  const peers = serverPeers();
  const contents = { sessions: 1, channels: 1, bots: 1, pages: 1 };
  const initial = { ...state({ current: { id: 'server:s', kind: 'server', contents, otherHostSessions: null } }), serverId: 'server:s' };
  let count: number | null = null;
  let changed = () => {};
  const rows = { countOthers: (id: string) => id === 'server:s' ? count : null,
    subscribe(fn: () => void) { changed = fn; return () => {}; } };
  const { snapshot, location, invoke } = await fromHost(initial, { signedIn: false, state: 'on' }, peers, () => rows);
  await waitFor(() => expect(snapshot().left.map(row => row.name)).toEqual(['pc2']));
  invoke.mockResolvedValue({ ...initial, current: { ...initial.current, contents: { ...contents, channels: 2, bots: 2, pages: 2 } } });
  await act(async () => location.show({ type: 'choose', choice: 'pc', go: true }));
  expect(screen.getByText('ほかのホストで始めた会話')).toBeTruthy();
  expect(snapshot().current.contents).toMatchObject({ channels: 2, bots: 2, pages: 2 });
  act(() => { count = 2; changed(); });
  expect(screen.getByText('ほかのホストで始めた 2 件')).toBeTruthy();
  act(() => { count = 0; changed(); });
  expect(screen.queryByText(/ほかのホストで始めた/)).toBeNull();
  expect(peers.desktop.rowStores.call).not.toHaveBeenCalled();
});

test('Plus なしでも同じサーバーにペアリングした PC があればまとめる。保存できない版は更新を案内する', async () => {
  const peers = serverPeers();
  const source = createLocationSource({
    invoke: async () => ({ ...state({ ask: 'server' }), checkServer: true, outdated: true, serverId: 'server:s' }),
    device: 'pc', team: () => '', plus: { status: { signedIn: false, state: 'on' }, send: vi.fn(), subscribe: vi.fn() },
    remote: { status: { relayUrl: 'https://s', connection: { state: 'connected' } }, subscribe: vi.fn(), saveRelay: vi.fn(), refresh: vi.fn() },
    peers, report: vi.fn(), openLink: vi.fn(),
  });
  await source.refresh();
  await waitFor(() => expect(source.location.getSnapshot().state).toMatchObject({ split: 'server', server: { status: 'outdated' } }));
  expect(peers.desktop.rowStores.list).toHaveBeenCalledWith('server:s');
});

test('まとめるでは手元の完了後に接続済みの PC だけを順に追加し、失敗した分を残す', async () => {
  const calls: string[] = [];
  const list = vi.fn(async () => ({ hosts: ['a', 'b', 'c'].map(id => ({ id, name: id, kind: 'pc', mine: true })) }));
  const connect = (id: string) => ({ state: 'ready', onState: () => () => {}, async request(op: string) {
    if (op === 'plus.status') return paid;
    if (op === 'place.start') {
      calls.push(id);
      if (id === 'b') throw new Error('offline');
      return state({ current: { kind: 'plus' }, move: { kind: 'add', status: 'done', from: left('pc', 'this-pc'), to: plusData } });
    }
    return state();
  } });
  const { location, snapshot, invoke } = await fromHost(state({ split: 'plus', ask: 'plus', left: [plusData] }), paid, { list, connect } as Inputs['peers']);
  await waitFor(() => expect(snapshot().left).toHaveLength(4));
  const move = { kind: 'merge', from: snapshot().current, to: plusData, status: 'running' } as const;
  invoke.mockResolvedValueOnce(state({ move }));
  await act(async () => location.actions.start({ kind: 'merge', from: 'current', to: 'plus' }));
  expect(calls).toEqual([]);
  invoke.mockResolvedValue(state({ current: { kind: 'plus' }, move: { ...move, status: 'done' } }));
  await waitFor(() => expect(calls).toEqual(['a', 'b', 'c']), { timeout: 2500 });
  expect(snapshot().left.map(row => row.name)).toEqual(['b']);
});

test('サーバーへの接続失敗の後に同じサーバーにつながれば、失敗の表示を消す', async () => {
  let changed = () => {};
  const url = 'https://s.example.net';
  const remote = { status: { relayUrl: url, connection: { state: 'disconnected' } },
    subscribe(fn: () => void) { changed = fn; }, saveRelay: async () => false, refresh: vi.fn() };
  const { location, refresh } = createLocationSource({
    invoke: async () => state(), team: () => '', device: 'pc', remote,
    plus: { status: paid, send: vi.fn(), subscribe: vi.fn() }, report: vi.fn(), openLink: vi.fn(),
  });
  await refresh();
  await location.actions.connectServer({ url, code: 'sample' });
  expect(location.getSnapshot().state?.server?.status).toBe('unreachable');
  remote.status.connection.state = 'connected';
  changed();
  await refresh();
  expect(location.getSnapshot().state?.server?.status).toBe('connected');
});

test('支払い失敗で読み取り専用なら支払い方法と移行を案内する', async () => {
  const { snapshot } = await fromHost(state({ current: { kind: 'plus' } }), { ...paid, account: { status: 'free',
    personalAccess: { mode: 'read_only', reason: 'payment_failed', endedAt: '2026-12-01', readOnlyUntil: '2026-12-31' } } });
  expect(screen.getByRole('button', { name: '支払い方法を更新' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '移行' })).toBeTruthy();
  expect(document.body.textContent).not.toContain('契約が終了');
  expect(snapshot().account.plan).toBe('grace');
});

test('支払いの失敗、解約の予定、契約後の読み取り期限は別に扱う', async () => {
  const { snapshot, setAccount } = await fromHost(state({ current: { kind: 'plus' } }));
  const end = '2026-11-30', until = '2026-12-30';
  await setAccount({ ...paid, account: { status: 'plus', billing: { state: 'past_due' } } });
  expect(snapshot().account).toMatchObject({ plan: 'active', paymentFailed: true, readableUntil: null });
  await setAccount({ ...paid, account: { status: 'plus', billing: { state: 'canceling', endsAt: end } } });
  expect(snapshot().account).toMatchObject({ plan: 'active', endsAt: end, paymentFailed: false });
  await setAccount({ ...paid, account: { status: 'free', personalAccess: { mode: 'read_only', endedAt: end, readOnlyUntil: until } } });
  expect(snapshot().account).toMatchObject({ plan: 'grace', endsAt: end, readableUntil: until });
  await setAccount({ ...paid, account: { status: 'free', personalAccess: { mode: 'blocked', reason: 'ended' } } });
  expect(snapshot().account).toMatchObject({ plan: 'ended', readableUntil: null });
  await setAccount({ ...paid, account: { status: 'free', personalAccess: { mode: 'blocked', reason: 'never_used' } } });
  expect(snapshot().account.plan).toBe('none');
});

test.each([
  ['この PC', 'this-pc', [], '移行する', 'move'],
  ['2 台目', 'this-pc', [plusData], '追加する', 'add'],
  ['自分のサーバー', 'server', [], '移行する', 'move'],
] as const)('%s からログインして保存先を決める', async (_, kind, items, action, expected) => {
  const { invoke } = await fromHost(state({ current: { kind }, ask: 'plus', left: [...items] }));
  await act(async () => { press(action); });
  expect(invoke).toHaveBeenLastCalledWith('place.start', { kind: expected, from: 'current', to: 'plus' });
});

test('あとでを選ぶと Plus が開き、未移行の分を隅に知らせる', async () => {
  const { invoke, snapshot } = await fromHost(state({ ask: 'plus', left: [plusData] }));
  await act(async () => { press('あとで'); });
  expect(invoke).toHaveBeenLastCalledWith('place.decline', {});
  expect(snapshot().current.kind).toBe('plus');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.querySelectorAll('.dl-notice')).toHaveLength(1);
});

test('Plus からのログアウトは、この PC で実行中の会話があるときだけ確認する', async () => {
  const { location } = await fromHost(state({ current: { kind: 'plus' } }));
  expect(location.confirmLogout(0)).toBeUndefined();
  expect(screen.queryByRole('dialog')).toBeNull();
  let answer: Promise<boolean> | undefined;
  act(() => { answer = location.confirmLogout(1); });
  expect(screen.getByRole('dialog').textContent).toContain('この PC で実行中の会話 1 件は止まります。');
  expect(screen.getByRole('dialog').textContent).not.toContain('未送信');
  press('ログアウト');
  expect(await answer).toBe(true);
  act(() => { answer = location.confirmLogout(2); });
  expect(screen.getByRole('dialog').textContent).toContain('この PC で実行中の会話 2 件は止まります。');
  press('閉じる');
  expect(await answer).toBe(false);
});

test('移行中に開き直して失敗を知り、もう一度を押す', async () => {
  const move: Move = { from: { kind: 'this-pc', name: '' }, to: { kind: 'plus', name: '' }, kind: 'move', status: 'running' };
  const { invoke, refresh } = await fromHost(state({ move }));
  expect(screen.getByRole('dialog')).toBeTruthy();
  invoke.mockResolvedValueOnce(state({ move: { ...move, status: 'failed' } }));
  await act(refresh);
  invoke.mockResolvedValueOnce(state({ move: { ...move, status: 'done' } }));
  await act(async () => { press('もう一度'); });
  expect(invoke).toHaveBeenLastCalledWith('place.retry', {});
});

test('Plus の設定からこの PC に戻す', async () => {
  const { invoke } = await fromHost(state({ current: { kind: 'plus' } }));
  press('変更…');
  fireEvent.click(screen.getByRole('radio', { name: /^この PC/ }));
  press('次へ');
  await act(async () => { press('移行する'); });
  expect(invoke).toHaveBeenLastCalledWith('place.start', { kind: 'move', from: 'current', to: 'this-pc' });
});

test('PC だけ・空の PC・チームの席だけでは聞かない', async () => {
  await fromHost(state(), { signedIn: false });
  expect(document.querySelector('dialog, .dl-notice')).toBeNull();
  cleanup();
  await fromHost(state({ ask: 'plus', current: { contents: { sessions: 0, channels: 0, pages: 0, bots: 0 } } }));
  expect(screen.queryByRole('dialog')).toBeNull();
  cleanup();
  await fromHost(state({ ask: 'plus' }), { ...paid, account: { status: 'free' } });
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('ログインの後にアカウントを読めないときは、待つ窓を残さない', async () => {
  const { setAccount, snapshot, location } = await fromHost(state(), { signedIn: false });
  await act(async () => {
    location.show({ type: 'choose', choice: 'plus', go: true });
    location.actions.login({ ask: false });
  });
  await setAccount({ signedIn: true, uid: paid.uid, reachable: false });
  expect(snapshot().account.loggingIn).toBe(false);
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('入口で［ログイン］が失敗したら理由を 1 行出し、次に押すと消す。人がやめた時は出さない', async () => {
  let changed = () => {};
  let status: NonNullable<Inputs['plus']['status']> = { signedIn: false, state: 'on' };
  let message = '';
  let reply: { started?: boolean } | undefined;
  const { location, refresh } = createLocationSource({
    invoke: async () => state({ current: { kind: 'plus' } }), team: () => '', device: 'pc',
    plus: { get status() { return status; }, send: async () => reply, subscribe(fn) { changed = fn; }, getSnapshot: () => ({ message }) },
    remote: { status: null, subscribe: vi.fn(), saveRelay: vi.fn(), refresh: vi.fn() }, report: vi.fn(), openLink: vi.fn(),
  });
  await refresh();
  render(<><DataLocationNotice location={location} /><DataLocationWindows location={location} /></>);
  const press = () => act(async () => { fireEvent.click(document.querySelector('.plus-entrance-actions .btn-primary')!); });
  const push = (next: typeof status) => act(async () => { status = { signedIn: false, state: 'on', ...next }; changed(); });
  const error = () => document.querySelector('.plus-entrance [role="alert"]')?.textContent ?? null;

  // 始まる前に断られる
  message = 'Pleiad Plus はメンテナンス中です';
  await press();
  expect(error()).toBe(message);
  expect(screen.queryByRole('dialog')).toBeNull();

  // 次に押すと消す。ブラウザーから戻った後の失敗
  reply = { started: true };
  await press();
  expect(error()).toBeNull();
  await push({ login: { phase: 'waiting' } });
  await push({ login: { phase: 'failed' } });
  expect(error()).toBe('ログインできませんでした');
  expect(screen.queryByRole('dialog')).toBeNull();

  // ブラウザーを閉じた・ログインの画面で取り消した。始める前の idle の知らせでは、待つ窓は閉じない
  await press();
  await push({ login: { phase: 'idle' } });
  expect(screen.queryByRole('dialog')).not.toBeNull();
  await push({ login: { phase: 'waiting' } });
  await push({ login: { phase: 'failed', abandoned: true } });
  expect(error()).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();

  // 待つ窓で取り消した
  await press();
  await push({ login: { phase: 'waiting' } });
  await act(async () => location.actions.cancelLogin());
  await push({ login: { phase: 'idle' } });
  expect(error()).toBeNull();

  // ログイン情報の保存の失敗でも入口に残って理由を出す
  await press();
  await push({ login: { phase: 'waiting' } });
  await push({ login: { phase: 'failed' }, error: { code: 'save_failed' } });
  expect(error()).toBe('認証には成功しましたが、この PC にログイン情報を保存できませんでした。');
});

test('選択からのログインでは契約の判明まで待ち、確認を重ねない', async () => {
  const { setAccount, snapshot, location } = await fromHost(state({ ask: 'plus' }), { signedIn: false });
  await act(async () => {
    location.show({ type: 'choose', choice: 'plus', go: true });
    location.actions.login({ ask: false });
  });
  expect(snapshot().account.loggingIn).toBe(true);
  await setAccount({ signedIn: true, uid: paid.uid });
  expect(snapshot().account.loggingIn).toBe(true);
  await setAccount(paid);
  expect(snapshot().account.loggingIn).toBe(false);
  expect(snapshot().ask).toBeNull();
  expect(screen.getByRole('button', { name: '戻る' })).toBeTruthy();
  act(() => location.show(null));
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('この PC の未移行分だけを現在の件数に足し、別の人には前の応答を渡さない', async () => {
  const old = state({ left: [left('old', 'this-pc')], previous: previous('server') });
  const { invoke, refresh, snapshot, setAccount } = await fromHost(old);
  expect(snapshot().current.contents.sessions).toBe(146);
  expect(snapshot().left).toEqual([]);
  const delayed = Promise.withResolvers<DataLocationState>();
  invoke.mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(state());
  const pending = refresh();
  await setAccount({ ...paid, uid: 'other' });
  delayed.resolve(old);
  await pending;
  expect(snapshot().current.contents.sessions).toBe(128);
  expect(snapshot().previous).toBeNull();
});

test('移行と追加の窓ではアイコン・名前・件数が横一列に並ぶ', () => {
  open(state({ ask: 'plus', account: PLUS }));
  expect(getComputedStyle(document.querySelector('.wp-move-line')!).display).toBe('flex');
});

test('契約の直後に、移るものと移らないものを出して 1 回だけ聞く', () => {
  const { actions } = open(state({ ask: 'plus', account: PLUS }));
  const dialog = within(screen.getByRole('dialog', { name: 'この PC のデータを Pleiad Plus に移行しますか' }));
  for (const text of ['会話の一覧', 'チャンネル', 'bot と記憶', 'ページ', 'チャットとスレッドの中身・添付', 'この PC に残り、この PC がつながっている時に開けます', '移るものは Pleiad Plus のサーバーに保存されます。']) {
    expect(dialog.getByText(text, { exact: false })).toBeTruthy();
  }
  press('移行する');
  expect(actions.start).toHaveBeenCalledWith({ kind: 'move', from: 'current', to: 'plus' });
  press('この PC のまま使う');
  expect(actions.decline).toHaveBeenCalledTimes(1);
  press('閉じる', within(screen.getByRole('dialog')));
  expect(actions.decline).toHaveBeenCalledTimes(2);
});

test('行き先にもデータがあれば「追加しますか」。答えるまで止まる bot を知らせる', () => {
  open(state({ ask: 'plus', account: PLUS, current: { activeBots: 1 }, left: [plusData] }));
  expect(screen.getByRole('dialog', { name: 'この PC のデータを Pleiad Plus に追加しますか' })).toBeTruthy();
  expect(screen.getByText('追加するまで、この PC の bot 1 件は止まります')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'あとで' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '追加する' })).toBeTruthy();
});

test('自分のサーバーの人には、サーバーのデータとして聞く', () => {
  open(state({ ask: 'plus', account: PLUS, server: SERVER, current: { kind: 'server', name: SERVER.name } }));
  expect(screen.getByRole('dialog', { name: '自分のサーバーのデータを Pleiad Plus に移行しますか' })).toBeTruthy();
  expect(screen.getByText('始めたホストに残り、そのホストがつながっている時に開けます')).toBeTruthy();
  expect(screen.getByRole('button', { name: '自分のサーバーのまま使う' })).toBeTruthy();
});

test('まとめる先のサーバーが古ければ、［まとめる］の代わりに更新を案内する', () => {
  const { actions } = open(state({ ask: 'server', split: 'server', server: { name: SERVER.name, status: 'outdated', requiredVersion: '0.49.5' }, left: [left('mac', 'pc', { name: 'MacBook' })] }));
  const dialog = within(screen.getByRole('dialog', { name: 'データを 1 つにまとめます' }));
  expect(dialog.getByRole('alert').textContent).toContain('0.49.5 以降に更新してください');
  expect(dialog.queryByRole('button', { name: 'まとめる' })).toBeNull();
  press('再試行', dialog);
  expect(actions.check).toHaveBeenCalledTimes(1);
});

test('この PC に戻す時は、一覧から外れる件数を、契約の終了後はクラウドの件数も出す', () => {
  const { actions, update } = open(state({ account: PLUS, current: { kind: 'plus', otherHostSessions: 12, cloudSessions: 8 } }));
  press('変更…');
  fireEvent.click(screen.getByRole('radio', { name: /^この PC/ }));
  press('次へ');
  expect(screen.getByRole('dialog', { name: 'この PC に移行' })).toBeTruthy();
  expect(screen.getByText('ほかのホストで始めた 12 件', { exact: false })).toBeTruthy();
  expect(screen.queryByText('クラウドで始めた 8 件の中身')).toBeNull();
  update(state({ account: { login: 'in', plan: 'grace', endsAt: '2026-12-20T00:00:00', readableUntil: '2027-01-19T00:00:00' }, current: { kind: 'plus', otherHostSessions: 12, cloudSessions: 8 } }));
  expect(screen.getByText('クラウドで始めた 8 件の中身')).toBeTruthy();
  expect(screen.getByText('Pleiad Plus の契約は 12月20日に終わりました。1月19日まで移行できます。')).toBeTruthy();
  press('移行する');
  expect(actions.start).toHaveBeenCalledWith({ kind: 'move', from: 'current', to: 'this-pc' });
  press('戻る');
  expect(screen.getByRole('radio', { name: /^この PC/ })).toHaveProperty('checked', true);
});

test('保存先は 1 組のラジオで選び、ログインが済むと確認へ進む', () => {
  const { actions, update } = open(state());
  press('変更…');
  const pc = screen.getByRole('radio', { name: /^この PC/ });
  expect(pc).toHaveProperty('checked', true);
  expect(screen.getByRole('button', { name: '次へ' })).toHaveProperty('disabled', true);
  const plus = screen.getByRole('radio', { name: /^Pleiad Plus/ });
  fireEvent.click(plus);
  expect(plus).toHaveProperty('checked', true);
  expect(pc).toHaveProperty('checked', false);
  expect(plus.getAttribute('name')).toBe(pc.getAttribute('name'));
  press('ログイン', within(screen.getByRole('dialog')));
  expect(actions.login).toHaveBeenCalledWith({ ask: false });
  update(state({ account: { loggingIn: true } }));
  expect(screen.getByRole('dialog', { name: 'Pleiad Plus にログイン' })).toBeTruthy();
  update(state({ account: PLUS }));
  expect(screen.getByRole('dialog', { name: 'Pleiad Plus に移行' })).toBeTruthy();
});

test('自分のサーバーは URL と登録コードでつなぎ、失敗した理由をその場に出す', () => {
  const { actions, update } = open(state());
  press('変更…');
  fireEvent.click(screen.getByRole('radio', { name: /^自分のサーバー/ }));
  const connect = () => screen.getByRole('button', { name: '接続' });
  expect(connect()).toHaveProperty('disabled', true);
  fireEvent.change(screen.getByRole('textbox', { name: 'サーバーの URL' }), { target: { value: ' https://pleiad.example.net ' } });
  fireEvent.change(screen.getByRole('textbox', { name: '登録コード' }), { target: { value: 'K7QF-2M9D' } });
  fireEvent.click(connect());
  expect(actions.connectServer).toHaveBeenCalledWith({ url: 'https://pleiad.example.net', code: 'K7QF-2M9D' });
  update(state({ server: { name: SERVER.name, status: 'connecting' } }));
  expect(screen.getByRole('button', { name: '接続中…' })).toHaveProperty('disabled', true);
  update(state({ server: { name: SERVER.name, status: 'unreachable' } }));
  expect(screen.getByRole('alert').textContent).toContain('接続できません');
  expect(screen.getByRole('textbox', { name: '登録コード' })).toHaveProperty('value', 'K7QF-2M9D');
  update(state({ server: SERVER }));
  expect(screen.getByRole('dialog', { name: 'pleiad.example.net に移行' })).toBeTruthy();
});

test.each([
  ['plus', '', 'Pleiad Plus', 'Pleiad Plus'],
  ['server', '', '自分のサーバー', 'your own server'],
  ['server', 'home.example', 'home.example', 'home.example'],
  ['pc', 'Windows PC', 'Windows PC', 'Windows PC'],
  ['this-pc', '', 'Windows PC', 'Windows PC'],
] as const)('ほかの PC の移行先を日英で明示する %s %s', (kind, name, ja, en) => {
  for (const english of [false, true]) {
    language.en = english;
    const move: Move = { kind: 'move', from: plusData, to: { kind, name }, status: 'running', startedOn: 'Windows PC' };
    const { update } = open(state({ account: PLUS, move }));
    const target = language.en ? en : ja;
    const title = language.en ? 'Move data from Windows PC to ' + target
      : 'Windows PC のデータを' + (target === '自分のサーバー' ? target : ' ' + target + ' ') + 'に移行';
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe(title);
    update(state({ account: PLUS, move: { ...move, status: 'failed', failure: 'unreachable' } }));
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe(title);
    update(state({ account: PLUS, move: { ...move, status: 'done' } }));
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toContain(target);
    cleanup();
  }
});

test('ほかの PC の移行は閉じたまま見られ、確認してからやめられる', () => {
  const move: Move = { kind: 'move', from: plusData, to: { kind: 'server', name: '' }, status: 'running', startedOn: 'Windows PC' };
  const next = state({ current: { kind: 'plus' }, account: PLUS, move });
  const { actions, update } = open(next);
  press('閉じる', within(screen.getByRole('dialog')));
  update(next);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(actions.closeMove).not.toHaveBeenCalled();
  press('移行をやめる', within(corner()));
  expect(actions.cancelMove).not.toHaveBeenCalled();
  press('移行をやめる', within(screen.getByRole('dialog')));
  expect(actions.cancelMove).toHaveBeenCalledOnce();
  update(state());
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('移行している間は閉じられず、失敗したら元のまま使えて、もう一度始められる', () => {
  const move: Move = { kind: 'move', from: { kind: 'this-pc', name: '' }, to: { kind: 'plus', name: '' }, status: 'running' };
  const { actions, update } = open(state({ ask: 'plus', account: PLUS }));
  const dialog = screen.getByRole('dialog');
  update(state({ account: PLUS, move }));
  expect(screen.getByRole('dialog', { name: 'Pleiad Plus に移行' })).toBe(dialog);
  expect(within(dialog).getByRole('status').textContent).toBe('移行しています');
  expect(dialog.contains(document.activeElement)).toBe(true);
  expect(within(dialog).queryByRole('button')).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(actions.closeMove).not.toHaveBeenCalled();
  update(state({ account: PLUS, move: { ...move, startedOn: 'Windows PC' } }));
  expect(screen.getByRole('dialog', { name: 'Windows PC のデータを Pleiad Plus に移行' })).toBe(dialog);
  update(state({ account: PLUS, move: { ...move, status: 'failed', failure: 'unreachable' } }));
  expect(within(dialog).getByRole('alert').textContent).toBe('Pleiad Plus に接続できません。データは元のまま使えます。');
  press('もう一度', within(dialog));
  expect(actions.retry).toHaveBeenCalledTimes(1);
  press('閉じる', within(dialog));
  expect(actions.closeMove).toHaveBeenCalledTimes(1);
});

test('行き先に入りきらない時は、その理由を出して、元のまま使える', () => {
  const move: Move = { kind: 'move', from: { kind: 'this-pc', name: '' }, to: { kind: 'plus', name: '' }, status: 'running' };
  const { update } = open(state({ ask: 'plus', account: PLUS }));
  update(state({ account: PLUS, move }));
  update(state({ account: PLUS, move: { ...move, status: 'failed', failure: 'full' } }));
  expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toBe('Pleiad Plus に入りきらないため、移行できません。データは元のまま使えます。');
});

test('終わった窓には、名前が変わった bot だけを出す', () => {
  const move: Move = { kind: 'add', from: { kind: 'this-pc', name: '' }, to: { kind: 'plus', name: '' }, status: 'done', renamedBots: [{ from: 'レポート係', to: 'レポート係 2' }] };
  const { actions } = open(state({ account: PLUS, current: { kind: 'plus' }, move }));
  const dialog = within(screen.getByRole('dialog', { name: 'Pleiad Plus に追加しました' }));
  expect(dialog.getByText('同じ名前の bot「レポート係」は「レポート係 2」になりました。')).toBeTruthy();
  press('完了', dialog);
  expect(actions.closeMove).toHaveBeenCalledTimes(1);
});

test('設定には、今の保存先と、PC ごとの未移行のデータを出す', () => {
  const { actions } = open(state({
    account: PLUS, current: { kind: 'plus' }, dismissed: ['left'],
    left: [left('this', 'this-pc', { stoppedBots: 1 }), left('mac', 'pc', { name: 'MacBook' }), left('old', 'pc', { name: '経理のノート', online: false })],
  }));
  const text = screen.getByRole('region', { name: '設定' }).textContent;
  for (const part of ['会話 128・ページ 24', 'まだ移していないデータ', '会話 18・ページ 3 · bot 停止中', '会話 18・ページ 3 · オンライン', '次に接続したときに追加できます']) expect(text).toContain(part);
  press('経理のノートを外す', settings());
  expect(screen.getByText('この一覧から外します。経理のノートの中のデータは消えません。')).toBeTruthy();
  press('外す', within(screen.getByRole('dialog')));
  expect(actions.removeLeft).toHaveBeenCalledWith('old');
  press('MacBook のデータを追加する', settings());
  press('追加する', within(screen.getByRole('dialog', { name: 'Pleiad Plus に追加' })));
  expect(actions.start).toHaveBeenCalledWith({ kind: 'add', from: 'mac', to: 'plus' });
});

test('契約が終わった・停止された Plus は、開けない行と次の手を出す', () => {
  const { actions, update } = open(state({ account: { login: 'in', plan: 'ended' }, left: [plusData] }));
  expect(settings().getByText('契約が終わっています')).toBeTruthy();
  press('Pleiad Plus を再開', settings());
  expect(actions.openLink).toHaveBeenLastCalledWith('resume');
  update(state({ account: { login: 'stopped', plan: 'active' }, left: [plusData] }));
  expect(settings().getByText('アカウントの停止中')).toBeTruthy();
  press('お問い合わせ', settings());
  expect(actions.openLink).toHaveBeenLastCalledWith('support');
});

// 狭い画面の ⋮。広い画面の見た目の決まりでは隠れているので、隠れたままのボタンを押す
const pressPreviousMenu = () => fireEvent.click(screen.getByLabelText('以前の保存先の操作'));

test('以前の保存先は、行のボタンから元に戻すか、確かめてから消す', () => {
  const { actions } = open(state({ account: PLUS, current: { kind: 'plus' }, previous: previous('this-pc') }));
  expect(screen.queryByRole('button', { name: '以前の保存先の操作' })).toBeNull();
  press('元に戻す', settings());
  expect(screen.getByRole('dialog', { name: 'この PC に移行' })).toBeTruthy();
  press('閉じる', within(screen.getByRole('dialog')));
  press('削除', settings());
  expect(screen.getByRole('dialog', { name: '以前の保存先を削除' }).textContent).toContain('チャットとスレッドの中身は消えません');
  expect(actions.deletePrevious).not.toHaveBeenCalled();
  press('削除', within(screen.getByRole('dialog')));
  expect(actions.deletePrevious).toHaveBeenCalledTimes(1);
});

test('狭い画面の以前の保存先は、メニューから元に戻すか、確かめてから消す', async () => {
  const { actions } = open(state({ account: PLUS, current: { kind: 'plus' }, previous: previous('this-pc') }));
  pressPreviousMenu();
  fireEvent.click(await screen.findByRole('menuitem', { name: '元に戻す' }));
  expect(screen.getByRole('dialog', { name: 'この PC に移行' })).toBeTruthy();
  press('閉じる', within(screen.getByRole('dialog')));
  pressPreviousMenu();
  fireEvent.click(await screen.findByRole('menuitem', { name: '削除' }));
  expect(screen.getByRole('dialog', { name: '以前の保存先を削除' }).textContent).toContain('チャットとスレッドの中身は消えません');
  press('削除', within(screen.getByRole('dialog')));
  expect(actions.deletePrevious).toHaveBeenCalledTimes(1);
});

test('契約が終わって読むだけの Plus にある以前の保存先は、理由を出して消せなくする', async () => {
  const { actions, update } = open(state({ account: { login: 'in', plan: 'grace', readableUntil: '2027-01-11' }, previous: previous('plus') }));
  expect((settings().getByRole('button', { name: '削除' }) as HTMLButtonElement).disabled).toBe(true);
  expect(settings().getByText(/契約が終わっています/)).toBeTruthy();
  pressPreviousMenu();
  const item = await screen.findByRole('menuitem', { name: /削除/ });
  expect((item as HTMLButtonElement).disabled).toBe(true);
  expect(item.textContent).toContain('契約が終わっています');
  fireEvent.click(item);
  expect(screen.queryByRole('dialog', { name: '以前の保存先を削除' })).toBeNull();
  expect(actions.deletePrevious).not.toHaveBeenCalled();
  update(state({ account: PLUS, previous: previous('plus') }));
  expect((screen.getByRole('menuitem', { name: '削除' }) as HTMLButtonElement).disabled).toBe(false);
});

test('自分のサーバーを作り直したら、この PC の写しから戻せる', () => {
  const down = { server: SERVER, current: { kind: 'server', name: SERVER.name, link: 'down' } } as const;
  const { actions, update } = open(state(down));
  press('つなぎ直す');
  fireEvent.change(screen.getByRole('textbox', { name: 'サーバーの URL' }), { target: { value: 'https://pleiad.example.net' } });
  fireEvent.change(screen.getByRole('textbox', { name: '登録コード' }), { target: { value: 'K7QF-2M9D' } });
  press('接続');
  expect(actions.connectServer).toHaveBeenCalledTimes(1);
  update(state({ ...down, restore: { sessions: 128, channels: 4, bots: 6, pages: 24 } }));
  const dialog = within(screen.getByRole('dialog', { name: 'サーバーにデータがありません' }));
  expect(dialog.getByText('サーバーのバックアップにある分だけ戻せます')).toBeTruthy();
  press('この PC の写しから戻す', dialog);
  expect(actions.start).toHaveBeenCalledWith({ kind: 'restore', from: 'current', to: 'server' });
});

test('隅の知らせは 1 つだけで、窓が開いている間は出さない', () => {
  const both = state({ account: { ...PLUS, paymentFailed: true }, current: { kind: 'plus' }, left: [left('this', 'this-pc')] });
  const { actions, update } = open(both);
  expect(corner().querySelectorAll('.update-notice')).toHaveLength(1);
  expect(corner().textContent).toBe('お支払いを確認できませんでした支払い方法を更新');
  expect(within(corner()).queryByRole('button', { name: '閉じる' })).toBeNull();
  update({ ...both, account: { ...both.account, paymentFailed: false } });
  expect(within(corner()).getByRole('status').textContent).toBe('この PC に未移行のデータがあります');
  press('閉じる', within(corner()));
  expect(actions.dismissNotice).toHaveBeenCalledWith('left');
  press('追加する', within(corner()));
  expect(screen.getByRole('dialog', { name: 'Pleiad Plus に追加' })).toBeTruthy();
  expect(corner().textContent).toBe('');
});

test('まとめる先が Plus でログインが切れていれば、先にログインする', () => {
  const { actions, update } = open(state({ account: { login: 'expired', plan: 'active' }, split: 'plus', left: [plusData] }));
  press('まとめる', within(corner()));
  expect(actions.login).toHaveBeenCalledWith({ ask: true });
  expect(screen.queryByRole('dialog')).toBeNull();
  update(state({ account: PLUS, split: 'plus', left: [plusData] }));
  press('まとめる', within(corner()));
  press('あとで');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(actions.decline).not.toHaveBeenCalled();
});

test('契約が終わった知らせには、読める日と残りの日数を出す', () => {
  const until = new Date();
  until.setDate(until.getDate() + 26);
  const { actions } = open(state({ account: { login: 'in', plan: 'grace', endsAt: '2026-12-20T00:00:00', readableUntil: until.toISOString() }, current: { kind: 'plus' } }));
  expect(within(corner()).getByRole('status').textContent).toBe(`契約が終了しました。${until.getMonth() + 1}月${until.getDate()}日まで読めます（あと 26 日）`);
  press('Pleiad Plus を再開', within(corner()));
  expect(actions.openLink).toHaveBeenCalledWith('resume');
  press('移行', within(corner()));
  expect(screen.getByRole('radio', { name: /^この PC/ })).toHaveProperty('checked', true);
});

test('状態が届くまでは、本物と同じ行の骨組みだけを出す', async () => {
  const { location } = open(null);
  await waitFor(() => expect(settings().getByRole('status')).toBeTruthy());
  const row = () => screen.getByRole('region', { name: '設定' }).querySelector('.setting-row')!;
  expect(row().querySelectorAll('.history-line')).toHaveLength(3);
  expect(settings().getByRole('button', { name: '変更…' })).toHaveProperty('disabled', true);
  act(() => location.update(state()));
  expect(row().querySelectorAll('.history-line')).toHaveLength(0);
  expect(settings().getByRole('button', { name: '変更…' })).toHaveProperty('disabled', false);
});
