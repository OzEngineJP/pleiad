// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { mountWorkspacePlace } from '../../web/ui/composer/WorkspacePlacePop';
import { createWorkspacePlace } from '../../web/workspace-place.mjs';

vi.mock('../../web/i18n.mjs', () => ({
  fmt: { relative: () => 'たった今' },
  t: (key: string, values: Record<string, string | number> = {}) => ({
    'pattern.hostPicker.host': 'ホスト',
    'pattern.hostPicker.noAccess': '利用権なし',
    'pattern.hostPicker.childCount': '子にも {{count}} 台',
    'pattern.hostPicker.childCount_other': '子にも {{count}} 台',
    'pattern.hostPicker.backToSummaryAria': 'ホストの一覧を閉じる',
    'pattern.hostPicker.groupLabel': 'ホストの一覧',
    'pattern.hostPicker.mainHeading': 'メインのホスト',
    'pattern.hostPicker.childHeading': '子にも許可',
    'pattern.hostPicker.selectMainAria': '{{name}} をメインのホストにする',
    'pattern.hostPicker.allowChildAria': '{{name}} を子にも許可',
    'pattern.hostPicker.allowChildDisabledAria': '{{name}} は子に使えません',
    'composer.place.localName': 'この PC',
    'composer.place.status.ready': 'オンライン',
    'composer.place.status.local': 'オンライン',
    'composer.place.status.connecting': 'つないでいます…',
    'composer.place.status.offline': 'オフライン',
    'composer.place.status.cloudStopped': '停止中',
    'composer.place.status.noAccess': '利用権なし',
    'composer.place.status.noTransport': 'ここからはまだ使えません',
    'composer.place.folderUnavailable': 'このホストのフォルダーは、ここからはまだ選べません',
    'composer.place.childUnrestricted': '子への制限なし',
    'composer.place.childUnrestrictedNote': 'この会話は「子にも許可」の一覧が未設定のため、制限なく子を任せられます。チェックを入れると選んだホストだけに絞れます',
    'composer.place.childUnsupportedSummary': '子の許可は非対応',
    'composer.place.childUnsupported': 'このホストは古い版のため、「子にも許可」を保存できません。ホストを更新してください',
    'composer.place.childLoadingSummary': '読み込み中…',
    'composer.place.childLoading': '許可の一覧を読み込んでいます…',
    'composer.place.childStoppedSummary': '止まっています',
    'composer.place.childStopped': 'クラウドが止まっています · 送ると起動します。起動したあとで、「子にも許可」を選べます',
    'composer.place.childLoadFailedSummary': '読み込みに失敗',
    'composer.place.childLoadFailed': '「子にも許可」の一覧を読み込めませんでした。もう一度開いて確かめてください',
    'composer.place.childSaveFailed': '「子にも許可」を保存できませんでした',
    'composer.cwd.placeholder': 'フォルダーのパス',
    'composer.cwd.inputLabel': '作業ディレクトリ',
    'composer.cwd.checking': '確認しています…',
    'composer.cwd.notFound': 'フォルダーが見つかりません',
    'composer.cwd.exists': 'まではあります。',
    'composer.cwd.chooseFrom': 'ここから選ぶ',
    'composer.cwd.recent': '最近',
    'composer.cwd.noRecent': '最近のフォルダーはありません',
    'composer.cwd.choose': 'フォルダーを選ぶ…',
    'composer.cwd.useThis': 'このフォルダーにする',
    'composer.cwd.foldersIn': '{{path}} のフォルダー',
    'composer.cwd.noFolders': 'フォルダーがありません',
    'composer.cwd.up': '上へ',
    'composer.cwd.drive': 'ドライブ',
    'composer.cwd.unset': '未設定',
  }[key]?.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? '')) ?? key),
}));

type Loose = Record<string, any>;
const mounted: Array<{ dispose: () => void }> = [];
afterEach(() => { delete (window as Loose).plyDesktop; for (const view of mounted.splice(0)) view.dispose(); cleanup(); document.body.replaceChildren(); });

const hostRows = [
  { id: 'hostownzzzzzzzzzzzzl56od73', name: 'この PC', status: 'オンライン', available: true, permitted: true },
  { id: 'mac', name: 'MacBook', status: 'オンライン', available: true, permitted: true },
  { id: 'cloud', name: 'クラウドホスト', status: '停止中', available: false, permitted: true },
  { id: 'gone', name: '田中の PC', status: 'オフライン', available: false, permitted: true },
  { id: 'denied', name: '鈴木の PC', status: '利用権なし', available: false, permitted: false },
];

function place(extra: Loose = {}): Loose {
  return { hosts: hostRows, mainHostId: 'hostownzzzzzzzzzzzzl56od73', childHostIds: ['mac'], host: 'この PC', ...extra };
}

function mount(target: Loose = {}, on: Loose = {}, options: Loose = {}) {
  const pop = document.createElement('div');
  document.body.append(pop);
  const hide = vi.fn();
  const listFolders = options.listFolders ?? vi.fn(async (path: string) => ({ path, dirs: ['src'], parent: null }));
  const view = mountWorkspacePlace(createRoot, pop, { target: { cwd: 'D:\\work\\app', recent: [], place: place(), ...target }, on, hide, listFolders });
  mounted.push(view);
  return { pop, view, hide, listFolders };
}

test('shows a one-line host summary above the folder section, and opens the host list with focus on the back row', () => {
  const { pop } = mount();
  const summary = screen.getByRole('button', { name: /ホスト.*この PC/ });
  expect(summary.getAttribute('aria-expanded')).toBe('false');
  expect(pop.querySelector('.cpath')).toBeTruthy();
  fireEvent.click(summary);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'ホストの一覧を閉じる' }));
  // 一覧を開いている間は面の全部が一覧（フォルダーの欄は隠れる）
  expect(pop.querySelector('.cpath')).toBeNull();
});

test('a confirmed single local PC omits only the host row and keeps the folder section', () => {
  const { pop } = mount({ place: place({ hosts: hostRows.slice(0, 1), childHostIds: [], singleLocal: true, localHostId: hostRows[0].id }) });
  expect(screen.queryByRole('button', { name: /ホスト.*この PC/ })).toBeNull();
  expect(pop.querySelector('.host-picker')).toBeNull();
  expect(pop.querySelector('.cpath')).toBeTruthy();
});

test('a confirmed single local PC omits the host row even with a child-host note, and two PCs keep the note', () => {
  const note = { summaryNote: '子への制限なし', explanation: 'この会話は子への制限がありません' };
  const { pop } = mount({ place: place({ hosts: hostRows.slice(0, 1), childHostIds: [], singleLocal: true, localHostId: hostRows[0].id, ...note }) });
  expect(pop.querySelector('.host-picker')).toBeNull();
  expect(screen.queryByText(/子への制限/)).toBeNull();
  expect(pop.querySelector('.cpath')).toBeTruthy();
  for (const view of mounted.splice(0)) view.dispose();
  document.body.replaceChildren();
  mount({ place: place({ singleLocal: false, localHostId: hostRows[0].id, ...note }) });
  expect(screen.getByRole('button', { name: /ホスト.*この PC/ }).textContent).toContain('子への制限なし');
});

test('unset hosts, hosts outside the workspace and unavailable folders keep the host row even with one local PC', () => {
  for (const extra of [
    { unset: true },
    { outsideWorkspace: true },
    { folderUnavailable: true },
  ]) {
    for (const view of mounted.splice(0)) view.dispose();
    document.body.replaceChildren();
    mount({ place: place({ hosts: hostRows.slice(0, 1), childHostIds: [], singleLocal: true, localHostId: hostRows[0].id, ...extra }) });
    expect(screen.getByRole('button', { name: /ホスト/ })).toBeTruthy();
  }
  for (const view of mounted.splice(0)) view.dispose();
  document.body.replaceChildren();
});

test('one host without the confirmed single-local judgement still shows the host row', () => {
  mount({ place: place({ hosts: hostRows.slice(0, 1), childHostIds: [] }) });
  expect(screen.getByRole('button', { name: /ホスト.*この PC/ })).toBeTruthy();
});

test('Esc in the open host list returns to the summary and keeps the pop open', () => {
  const { pop, hide } = mount();
  const summary = screen.getByRole('button', { name: /ホスト.*この PC/ });
  fireEvent.click(summary);
  fireEvent.keyDown(screen.getByRole('button', { name: 'ホストの一覧を閉じる' }), { key: 'Escape' });
  expect(pop.querySelector('.host-picker-panel')).toBeNull();
  expect(pop.querySelector('.cpath')).toBeTruthy();
  expect(hide).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: /ホスト.*この PC/ }));
});

test('twelve hosts scroll inside the list and each row has a radio, and every row but the main has a child checkbox', () => {
  const many = Array.from({ length: 12 }, (_, index) => ({ id: `h${index}`, name: `ホスト ${index}`, status: 'オンライン', available: true, permitted: true }));
  const { pop } = mount({ place: place({ hosts: many, mainHostId: 'h0', childHostIds: [] }) });
  fireEvent.click(screen.getByRole('button', { name: /ホスト.*ホスト 0/ }));
  expect(pop.querySelectorAll('.host-picker-scroll input[type="radio"]').length).toBe(12);
  expect(pop.querySelectorAll('.host-picker-scroll input[type="checkbox"]').length).toBe(11);
});

test('picking a main host reports it; offline, cloud-stopped and no-access hosts cannot be the main host', () => {
  const onMainHost = vi.fn();
  const { pop } = mount({}, { mainHost: onMainHost });
  fireEvent.click(screen.getByRole('button', { name: /ホスト.*この PC/ }));
  fireEvent.click(screen.getByRole('radio', { name: 'MacBook をメインのホストにする' }));
  expect(onMainHost).toHaveBeenCalledWith('mac');
  for (const name of ['クラウドホスト', '田中の PC', '鈴木の PC']) {
    expect((screen.getByRole('radio', { name: `${name} をメインのホストにする` }) as HTMLInputElement).disabled).toBe(true);
  }
  // 利用権の無いホストは子にも許可できない
  expect((pop.querySelectorAll('.host-picker-scroll input[type="checkbox"]')[3] as HTMLInputElement).disabled).toBe(true);
});

test('toggling a child host reports the new allowance', () => {
  const onChildHost = vi.fn();
  mount({}, { childHost: onChildHost });
  fireEvent.click(screen.getByRole('button', { name: /ホスト.*この PC/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'クラウドホスト を子にも許可' }));
  expect(onChildHost).toHaveBeenCalledWith('cloud', true);
});

test('a locked main host shows the pinned row without radios (bot thread form)', () => {
  const { pop } = mount({ place: place({ mainLocked: true, childDisabled: true, hosts: hostRows.slice(0, 1), childHostIds: [] }) });
  fireEvent.click(screen.getByRole('button', { name: /ホスト.*この PC/ }));
  expect(pop.querySelector('[data-locked]')).toBeTruthy();
  expect(pop.querySelector('input[type="radio"]')).toBeNull();
});

test('a cloud-stopped main host shows no stopped notice and no wake button', () => {
  mount({ place: place({}) }, {});
  expect(screen.queryByText(/止まっています/)).toBeNull();
  expect(screen.queryByRole('button', { name: '起こす' })).toBeNull();
});

test('a host without a connection shows a notice instead of the folder field', () => {
  const { pop } = mount({ place: place({ folderUnavailable: true }) });
  expect(screen.getByText('このホストのフォルダーは、ここからはまだ選べません')).toBeTruthy();
  expect(pop.querySelector('.cpath')).toBeNull();
});

test('a pop without a host connection (thread and work composers) is only the folder section', () => {
  const { pop } = mount({ place: undefined });
  expect(pop.querySelector('.host-picker')).toBeNull();
  expect(pop.querySelector('.cpath')).toBeTruthy();
});

test('Enter on a typed path checks it, closes the pop and reports the folder', async () => {
  const onCwd = vi.fn();
  const { pop, hide, listFolders } = mount({}, { cwd: onCwd });
  const input = pop.querySelector('.cpath') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'D:\\work\\other' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(onCwd).toHaveBeenCalledWith('D:\\work\\other'));
  expect(listFolders).toHaveBeenCalledWith('D:\\work\\other');
  expect(hide).toHaveBeenCalled();
});

test('a missing folder keeps the pop open with the reason and the nearest existing folder', async () => {
  const listFolders = vi.fn(async (path: string) => {
    if (path === 'D:\\work\\nope\\deep') throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    if (path === 'D:\\work\\nope') throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return { path, dirs: [], parent: null };
  });
  const onCwd = vi.fn();
  const { pop, hide } = mount({}, { cwd: onCwd }, { listFolders });
  const input = pop.querySelector('.cpath') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'D:\\work\\nope\\deep' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(screen.getByText(/✕ フォルダーが見つかりません/)).toBeTruthy());
  expect(pop.querySelector('.cmsg.hint code')?.textContent).toBe('D:\\work');
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(onCwd).not.toHaveBeenCalled();
  expect(hide).not.toHaveBeenCalled();
});

test('main-host change links the child allowance, the folder and the chip text (3 points)', async () => {
  const state = { cwd: 'D:\\work\\app' };
  const connections = { hostConnection: () => ({ state: 'ready', capabilities: { features: { childHosts: true } }, request: vi.fn(), wake: vi.fn(), onState: () => () => {} }) };
  const repaint = vi.fn();
  const controller = createWorkspacePlace({
    connections,
    localHost: () => ({ id: 'hostownzzzzzzzzzzzzl56od73', name: '' }),
    plusHosts: () => [{ id: 'mac', name: 'MacBook', kind: 'pc', status: 'online' }, { id: 'mini', name: 'Mac mini', kind: 'pc', status: 'online' }],
    canOpen: () => true,
    getCwd: () => state.cwd,
    setCwd: (path: string) => { state.cwd = path; },
    recent: () => [{ value: 'D:\\work\\app' }],
    repaint,
  });
  controller.toggleChild('mac', true);
  controller.toggleChild('mini', true);
  expect(controller.childHostIds).toEqual(['mac', 'mini']);
  controller.selectMain('mac');
  // ① 新しいメインは子から外れる ② メインと表示が変わる ③ そのホストの先頭のフォルダー（まだ使っていない → 空ではなく旧の値を持ち越さない）
  expect(controller.mainHostId).toBe('mac');
  expect(controller.childHostIds).toEqual(['mini']);
  expect(controller.place().host).toBe('MacBook');
  expect(state.cwd).toBe('D:\\work\\app');
  // 戻すと、手元で最後に使ったフォルダーに戻る
  controller.selectMain('hostownzzzzzzzzzzzzl56od73');
  expect(controller.mainHostId).toBe('hostownzzzzzzzzzzzzl56od73');
  expect(repaint).toHaveBeenCalled();
});

test('shows unrestricted note for legacy null conversations separately from 0-host new conversations, and disables checkboxes on old hosts', async () => {
  // 1. 既存会話（null = 制限なし）
  let sid = 'legacy';
  const req = vi.fn(async (op: string) => (op === 'sessions.childHosts' ? { sessionId: sid, hosts: null } : { sessionId: sid, hosts: ['mac'], changed: true }));
  const ctrl = createWorkspacePlace({
    connections: { hostConnection: () => ({ state: 'ready', capabilities: { features: { childHosts: true } }, request: req, wake: vi.fn(), onState: () => () => {} }) },
    localHost: () => ({ id: 'hostownzzzzzzzzzzzzl56od73', name: 'この PC' }),
    remoteHosts: () => ({ mac: { name: 'MacBook', online: true } }),
    getCwd: () => 'D:\\work\\app',
    setCwd: () => {},
    sessionId: () => sid,
    repaint: () => {},
  });
  await ctrl.refresh();
  const { pop, view } = mount({ place: ctrl.place() }, { childHost: (id: string, allowed: boolean) => { ctrl.toggleChild(id, allowed); view.paint({ cwd: 'D:\\work\\app', recent: [], place: ctrl.place() }); } });
  expect(screen.getByText(/子への制限なし/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /ホスト.*この PC/ }));
  expect(screen.getByText(/一覧が未設定のため/)).toBeTruthy();
  expect((screen.getByRole('checkbox', { name: 'MacBook を子にも許可' }) as HTMLInputElement).checked).toBe(false);

  // 2. 古いホスト（features.childHosts なし）: チェック無効で保存できない旨が出る
  const oldCtrl = createWorkspacePlace({
    connections: { hostConnection: () => ({ state: 'ready', capabilities: { osActions: true }, request: vi.fn(), wake: vi.fn(), onState: () => () => {} }) },
    localHost: () => ({ id: 'hostownzzzzzzzzzzzzl56od73', name: 'この PC' }),
    remoteHosts: () => ({ mac: { name: 'MacBook', online: true } }),
    getCwd: () => 'D:\\work\\app',
    setCwd: () => {},
    sessionId: () => 'legacy',
    repaint: () => {},
  });
  await oldCtrl.refresh();
  view.paint({ cwd: 'D:\\work\\app', recent: [], place: oldCtrl.place() });
  expect(screen.getByText(/このホストは古い版のため/)).toBeTruthy();
  expect((screen.getByRole('checkbox', { name: 'MacBook を子にも許可' }) as HTMLInputElement).disabled).toBe(true);
  expect(pop.querySelector('.host-picker-note')).toBeTruthy();
});

test('re-runs refresh when capabilities arrive while the pop stays open after reconnect', async () => {
  let state = 'connecting';
  let capabilities: Record<string, any> | null = null;
  const listeners = new Set<() => void>();
  const req = vi.fn(async (op: string) => (op === 'sessions.childHosts' ? { sessionId: 's1', hosts: ['mac'] } : {}));
  let viewRef: { paint: (target: Loose) => void } | null = null;
  const ctrl = createWorkspacePlace({
    connections: {
      hostConnection: () => ({
        get state() { return state; },
        get capabilities() { return capabilities; },
        readCapabilities: async () => capabilities,
        request: req,
        wake: vi.fn(),
        onState: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
      }),
    },
    localHost: () => ({ id: 'hostownzzzzzzzzzzzzl56od73', name: 'この PC' }),
    remoteHosts: () => ({ mac: { name: 'MacBook', online: true } }),
    getCwd: () => 'D:\\work\\app',
    setCwd: () => {},
    sessionId: () => 's1',
    repaint: () => { viewRef?.paint({ cwd: 'D:\\work\\app', recent: [], place: ctrl.place() }); },
  });
  await ctrl.refresh();
  const { view } = mount({ place: ctrl.place() });
  viewRef = view;
  fireEvent.click(screen.getByRole('button', { name: /ホスト.*この PC/ }));
  expect(screen.getByText(/許可の一覧を読み込んでいます/)).toBeTruthy();
  expect((screen.getByRole('checkbox', { name: 'MacBook を子にも許可' }) as HTMLInputElement).disabled).toBe(true);

  // ポップを開いたまま再接続して能力が届くと、自動で refresh() が走りチェック可能になる
  state = 'ready';
  capabilities = { features: { childHosts: true } };
  for (const fn of listeners) fn();
  await waitFor(() => {
    const box = screen.getByRole('checkbox', { name: 'MacBook を子にも許可' }) as HTMLInputElement;
    expect(box.disabled).toBe(false);
    expect(box.checked).toBe(true);
  });
  expect(req).toHaveBeenCalledWith('sessions.childHosts', { sessionId: 's1' });
});

test('a cloud-stopped main host shows how to start it instead of "loading", and returns to the normal list once ready', async () => {
  let state = 'cloud-stopped';
  let capabilities: Record<string, any> | null = null;
  const listeners = new Set<() => void>();
  const req = vi.fn(async (op: string) => (op === 'sessions.childHosts' ? { sessionId: 's1', hosts: ['mac'] } : {}));
  let viewRef: { paint: (target: Loose) => void } | null = null;
  const ctrl = createWorkspacePlace({
    connections: {
      hostConnection: () => ({
        cloud: true,
        get state() { return state; },
        get capabilities() { return capabilities; },
        readCapabilities: async () => capabilities,
        request: req,
        wake: vi.fn(),
        onState: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
      }),
    },
    localHost: () => ({ id: 'hostownzzzzzzzzzzzzl56od73', name: 'この PC' }),
    remoteHosts: () => ({ mac: { name: 'MacBook', online: true } }),
    getCwd: () => 'D:\\work\\app',
    setCwd: () => {},
    sessionId: () => 's1',
    repaint: () => { viewRef?.paint({ cwd: 'D:\\work\\app', recent: [], place: ctrl.place() }); },
  });
  await ctrl.refresh();
  const stopped = ctrl.place();
  expect(stopped.summaryNote).toBe('止まっています');
  expect(stopped.explanation).toContain('送ると起動します');
  const { view } = mount({ place: stopped });
  viewRef = view;
  fireEvent.click(screen.getByRole('button', { name: /ホスト.*この PC/ }));
  expect(screen.queryByText(/読み込んでいます/)).toBeNull();
  expect(screen.queryByText('読み込み中…')).toBeNull();
  expect(screen.getByText(/送ると起動します/)).toBeTruthy();

  state = 'ready';
  capabilities = { features: { childHosts: true } };
  for (const fn of listeners) fn();
  await waitFor(() => {
    expect((screen.getByRole('checkbox', { name: 'MacBook を子にも許可' }) as HTMLInputElement).disabled).toBe(false);
  });
  expect(screen.queryByText(/送ると起動します/)).toBeNull();
});

test('a confirmed single local PC makes the chip folder-only even while child hosts are loading, and a host added later restores the host name', () => {
  const remote: Loose = {};
  const plus: Loose[] = [];
  let capabilities: Loose | null = null;
  const controller = createWorkspacePlace({
    connections: { hostConnection: () => ({ state: 'ready', get capabilities() { return capabilities; }, request: vi.fn(), wake: vi.fn(), onState: () => () => {} }) },
    localHost: () => ({ id: 'hostownzzzzzzzzzzzzl56od73', name: 'この PC' }),
    ownHostId: () => 'hostownzzzzzzzzzzzzl56od73',
    remoteHosts: () => remote,
    plusHosts: () => plus,
    getCwd: () => 'D:\\work\\app',
    setCwd: () => {},
    repaint: () => {},
  });
  expect(controller.place().singleLocal).toBe(true);
  expect(controller.place().explanation).toBeTruthy();   // 許可の確認の案内がある間も省く
  expect(controller.chipText()).toBe('app');
  capabilities = { features: { childHosts: true } };
  expect(controller.chipText()).toBe('app');
  plus.push({ id: 'shared', name: '共有先', kind: 'pc', status: 'offline' });
  expect(controller.place().singleLocal).toBe(false);
  expect(controller.chipText()).toBe('この PC / app');
});

test('while the host list has not arrived or failed to load, the chip and the pop keep the host as before', () => {
  const controller = createWorkspacePlace({
    connections: { hostConnection: () => ({ state: 'ready', capabilities: { features: { childHosts: true } }, request: vi.fn(), wake: vi.fn(), onState: () => () => {} }) },
    localHost: () => ({ id: 'hostownzzzzzzzzzzzzl56od73', name: 'この PC' }),
    ownHostId: () => 'hostownzzzzzzzzzzzzl56od73',
    remoteHosts: () => ({}),
    plusHosts: () => null,
    getCwd: () => 'D:\\work\\app',
    setCwd: () => {},
    repaint: () => {},
  });
  expect(controller.place().singleLocal).toBeNull();
  expect(controller.chipText()).toBe('この PC / app');
  mount({ place: place({ hosts: hostRows.slice(0, 1), childHostIds: [], singleLocal: null, localHostId: hostRows[0].id }) });
  expect(screen.getByRole('button', { name: /ホスト.*この PC/ })).toBeTruthy();
});

test('choose folder opens FolderBrowser instead of the local OS dialog when main host is remote, and verifies local dialog picks', async () => {
  const chooseFolder = vi.fn(async () => 'D:\\work\\picked');
  (window as Loose).plyDesktop = { chooseFolder };

  // 別のホスト（mac）がメインのときは、plyDesktop.chooseFolder があっても呼ばず FolderBrowser を開く
  const remoteList = vi.fn(async (path: string) => ({ path, dirs: ['repo'], parent: '/srv/work' }));
  const onRemoteCwd = vi.fn();
  const { pop, view } = mount(
    { cwd: '/srv/work/app', place: place({ mainHostId: 'mac', localHostId: 'hostownzzzzzzzzzzzzl56od73', host: 'MacBook' }) },
    { cwd: onRemoteCwd },
    { listFolders: remoteList },
  );
  fireEvent.click(screen.getByRole('button', { name: 'フォルダーを選ぶ…' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'このフォルダーにする' })).toBeTruthy());
  expect(chooseFolder).not.toHaveBeenCalled();
  expect(remoteList).toHaveBeenCalledWith('/srv/work/app');
  expect(pop.querySelector('.cbrowse')).toBeTruthy();
  view.dispose();

  // メインが手元のときは OS のダイアログを使い、選んだ値も verify（listFolders）を通してから commit する
  const localList = vi.fn(async (path: string) => ({ path, dirs: [], parent: null }));
  const onLocalCwd = vi.fn();
  mount(
    { cwd: 'D:\\work\\app', place: place({ mainHostId: 'hostownzzzzzzzzzzzzl56od73', localHostId: 'hostownzzzzzzzzzzzzl56od73' }) },
    { cwd: onLocalCwd },
    { listFolders: localList },
  );
  fireEvent.click(screen.getByRole('button', { name: 'フォルダーを選ぶ…' }));
  await waitFor(() => expect(onLocalCwd).toHaveBeenCalledWith('D:\\work\\picked'));
  expect(chooseFolder).toHaveBeenCalledTimes(1);
  expect(localList).toHaveBeenCalledWith('D:\\work\\picked');
});

test('shows the recent folders of the main host, and no empty section for a remote host', () => {
  const remote = place({ mainHostId: 'mac', localHostId: 'hostownzzzzzzzzzzzzl56od73', host: 'MacBook' });
  const { pop, view } = mount({ cwd: '/srv/work/app', recent: [], place: remote });
  expect(pop.querySelector('.chead')).toBeNull();
  expect(screen.queryByText('最近')).toBeNull();

  // ほかのホストの欄には、呼び手がそのホストの会話の場所を渡す
  view.paint({ cwd: '/srv/work/app', recent: [{ value: '/srv/work/other', time: Date.now() }], place: remote });
  expect(screen.getByText('最近')).toBeTruthy();
  expect(screen.getByText('/srv/work/other')).toBeTruthy();

  view.paint({
    cwd: 'D:\\work\\app',
    recent: [],
    place: place({ mainHostId: 'hostownzzzzzzzzzzzzl56od73', localHostId: 'hostownzzzzzzzzzzzzl56od73' }),
  });
  expect(screen.getByText('最近のフォルダーはありません')).toBeTruthy();
});
