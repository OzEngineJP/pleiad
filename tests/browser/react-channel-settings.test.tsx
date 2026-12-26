// @vitest-environment jsdom
import { act, fireEvent } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { openChannelSettings } from '../../web/ui/channels/ChannelSettingsDialog';

// チャンネルの設定（脇のチャンネルのメニューから開く。channels.update）。実ブラウザーの打鍵は tests/browser/channels.cjs。
// ここは取り付け・保存の中身・失敗の表示・Esc の取り分けを見る
vi.mock('../../web/i18n.mjs', () => ({ t: (key: string) => key }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.open = false; } });
});
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

type Loose = Record<string, any>;
const bots = [
  { id: 'b1', name: 'Owl', backend: 'fake' },
  { id: 'b2', name: 'Fox', backend: 'fake' },
];

function fakeHost(update: (args: Loose) => unknown = () => ({})) {
  const invoke = vi.fn(async (op: string, args: Loose = {}) => (op === 'channels.update' ? update(args) : {}));
  return { invoke, loadModes: async () => ({}), recentCwds: () => [{ value: '/work/a' }, { value: '/work/b' }], listFolders: vi.fn() };
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const dialog = () => document.querySelector<HTMLDialogElement>('dialog.ch-settings');
const submit = async () => { await act(async () => { fireEvent.submit(dialog()!.querySelector('form.cs-form')!); }); await settle(); };

test('チャンネルの名前・目的・作業フォルダー・メンバーを 1 回の channels.update で送り、保存したら閉じる', async () => {
  const host = fakeHost();
  const channel = { id: 'c1', kind: 'channel', name: 'dev', purpose: '', memo: '', members: ['b1'], cwd: '' };
  act(() => { openChannelSettings(createRoot, { host, channel, bots }); });
  await settle();
  const shown = dialog()!;
  expect(shown.open).toBe(true);
  expect(shown.querySelector('#chSettingsTitle')?.textContent).toBe('channels:feed.settings.title');
  const boxes = [...shown.querySelectorAll<HTMLInputElement>('.cs-members input[type=checkbox]')];
  expect(boxes.map(box => box.checked)).toEqual([true, false]);
  fireEvent.click(boxes[1]);
  fireEvent.change(shown.querySelector<HTMLInputElement>('input.cs-input')!, { target: { value: '  dev2  ' } });
  fireEvent.change(shown.querySelector<HTMLTextAreaElement>('textarea.cs-memo')!, { target: { value: 'rule' } });
  await submit();
  expect(host.invoke).toHaveBeenCalledWith('channels.update',
    { channelId: 'c1', memo: 'rule', name: 'dev2', purpose: '', cwd: null, members: ['b1', 'b2'] });
  expect(dialog()).toBeNull();
});

test('チャンネルの設定は、名前から始まり、メモと通知の欄もある（DM 用の枝は無い）', async () => {
  const host = fakeHost();
  const channel = { id: 'c1', kind: 'channel', name: 'dev', memo: 'old', members: [] };
  act(() => { openChannelSettings(createRoot, { host, channel, bots }); });
  await settle();
  const shown = dialog()!;
  expect(document.activeElement).toBe(shown.querySelector('input.cs-input'));
  expect(shown.querySelector('textarea.cs-memo')).not.toBeNull();
  fireEvent.click(shown.querySelector<HTMLInputElement>('.cs-check input[type=checkbox]')!);
  await submit();
  expect(host.invoke).toHaveBeenCalledWith('channels.update', expect.objectContaining({ channelId: 'c1', memo: 'old', notify: false }));
});

test('ホストが 2 台以上ある時だけ、作業フォルダーの見出しに、どのホストの設定かを添える', async () => {
  const [HERE, THERE] = ['a', 'b'].map(c => c.repeat(26));
  for (const [others, label] of [[{}, ''], [{ [THERE]: { name: 'Studio', online: false } }, ' · Studio']] as [Loose, string][]) {
    const host = { ...fakeHost(), invokeOn: vi.fn(async () => ({})), ownHostId: () => HERE, localHost: () => ({ id: HERE, name: 'MacBook' }), remoteHosts: () => others };
    act(() => { openChannelSettings(createRoot, { host, channel: { id: 'c1', kind: 'channel', name: 'dev', members: [], hostId: label ? THERE : HERE }, bots }); });
    await settle();
    expect(document.querySelector('#csCwdLabel')?.textContent).toBe('channels:feed.settings.cwd' + label);
    document.body.replaceChildren();
  }
});

test('保存に失敗したら閉じずに理由を出す', async () => {
  const host = fakeHost(() => { throw new Error('boom'); });
  act(() => { openChannelSettings(createRoot, { host, channel: { id: 'c1', kind: 'channel', name: 'dev', members: [] }, bots }); });
  await settle();
  await submit();
  expect(dialog()).not.toBeNull();
  expect(dialog()!.querySelector('.cs-error')?.textContent).toBe('channels:feed.settings.failed');
});

test('作業フォルダーの面: 最近から選ぶとパスに入り、Esc は面だけを閉じてダイアログは残す', async () => {
  const host = fakeHost();
  act(() => { openChannelSettings(createRoot, { host, channel: { id: 'c1', kind: 'channel', name: 'dev', members: [] }, bots }); });
  await settle();
  const shown = dialog()!;
  const pop = shown.querySelector<HTMLElement>('#csCwdPop')!;
  expect(pop.hidden).toBe(true);
  act(() => { fireEvent.click(shown.querySelector('.cs-pick')!); });
  expect(pop.hidden).toBe(false);
  const recent = [...pop.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('/work/b'))!;
  act(() => { fireEvent.click(recent); });
  await settle();
  expect(pop.hidden).toBe(true);
  expect(shown.querySelector('#csCwdPath')?.textContent).toBe('/work/b');
  act(() => { fireEvent.click(shown.querySelector('.cs-pick')!); });
  expect(pop.hidden).toBe(false);
  act(() => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); });
  expect(pop.hidden).toBe(true);
  expect(dialog()?.open).toBe(true);
  expect(document.activeElement).toBe(shown.querySelector('.cs-pick'));
});

// 止まっているクラウドのチャンネル: すぐ開き、ホストを起こしている間は同じ場所・同じ形の骨組みを出す。
// 起きる前に保存・読み込み（places.ensure・people）はしない。起きたら本物の値に差し替え、起きなければ「ホストが使えない」を出す
const stoppedRow = { id: 'c1', kind: 'channel', name: '', purpose: '', memo: '', members: [], cwd: '' };

test('起こしている間は骨組みを出して保存を止め、起きたら本物の値に替える', async () => {
  const host = fakeHost();
  let wake!: (value: { channel: Loose; bots: Loose[] }) => void;
  const pending = new Promise<{ channel: Loose; bots: Loose[] }>((resolve) => { wake = resolve; });
  act(() => { openChannelSettings(createRoot, { host, channel: stoppedRow, bots: [], pending }); });
  await settle();
  const shown = dialog()!;
  expect(shown.open).toBe(true);
  expect(shown.querySelector('form.cs-form')?.getAttribute('aria-busy')).toBe('true');
  expect(shown.querySelectorAll('.cs-sk').length).toBeGreaterThan(0);
  expect(shown.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(true);
  expect(shown.querySelector('input.cs-input')).toBeNull();
  await submit();
  expect(host.invoke).not.toHaveBeenCalledWith('channels.update', expect.anything());
  expect(host.invoke.mock.calls.map(([op]) => op)).not.toContain('places.ensure');
  expect(host.invoke.mock.calls.map(([op]) => op)).not.toContain('channels.people');
  await act(async () => { wake({ channel: { ...stoppedRow, name: 'dev', members: ['b1'] }, bots }); });
  await settle();
  expect(shown.querySelectorAll('.cs-sk').length).toBe(0);
  expect(shown.querySelector('form.cs-form')?.getAttribute('aria-busy')).toBeNull();
  expect(shown.querySelector<HTMLInputElement>('input.cs-input')!.value).toBe('dev');
  expect([...shown.querySelectorAll<HTMLInputElement>('.cs-members input[type=checkbox]')].map(box => box.checked)).toEqual([true, false]);
  expect(shown.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(false);
});

test('起こせなかったら「ホストが使えない」を出し、保存はできないまま', async () => {
  const host = fakeHost();
  const pending = Promise.reject(new Error('down'));
  act(() => { openChannelSettings(createRoot, { host, channel: stoppedRow, bots: [], pending }); });
  await settle();
  const shown = dialog()!;
  expect(shown.querySelector('.cs-error')?.textContent).toBe('channels:bot.hostUnavailable');
  expect(shown.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(true);
  expect(shown.querySelector('form.cs-form')?.hasAttribute('data-failed')).toBe(true);
  await submit();
  expect(host.invoke).not.toHaveBeenCalledWith('channels.update', expect.anything());
});
