// @vitest-environment jsdom
// 通話の画面の部品（web/ui/call/）。View を描き、押されたことを Action にして dispatch へ渡すだけ。
// つなぎは偽の約束（tests/lib/call-contract.mjs の createCallFakes）で、subscribe(onView) → 描く → dispatch を通す。
// 偽の dispatch は Action.parse を通すので、押したときに送る形が約束（#898）から外れると試験が落ちる。
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { connectCallDisplay } from '../../web/call/desktop-window.mjs';
import { presentCallWindow } from '../../web/ui/call-window';
import type { Ring, View } from '../../web/call/contract';
import { CallCard, CallScreen, HostUpdateNotice, IncomingCard, IncomingCards, shownRows, type CallWindowProps } from '../../web/ui/call';
import { setSelfPerson } from '../../web/ui/parts/PersonFace';
import { createCallFakes, fixtures } from '../lib/call-contract.mjs';

// jsdom では i18n.mjs が辞書のファイルを読めないので、日本語の辞書を直接入れた i18next で引く（react-git-pull-requests と同じ形）
vi.mock('../../web/i18n.mjs', async importOriginal => {
  const [original, { default: i18next }, { default: ui }, { default: channels }] = await Promise.all([
    importOriginal<Record<string, unknown>>(), import('i18next'),
    import('../../web/locales/ja/ui.json'), import('../../web/locales/ja/channels.json'),
  ]);
  const translations = i18next.createInstance();
  await translations.init({ lng: 'ja', defaultNS: 'ui', ns: ['ui', 'channels'], resources: { ja: { ui, channels } } });
  return { ...original, t: translations.t.bind(translations) };
});

type Fakes = ReturnType<typeof createCallFakes>;
type Rows = View['rows'];

const START = fixtures.view.startedAt;
const NOW = START + 65_000;
const HOST = fixtures.windows['callWindow.open'].hostId;
let narrow = false;

beforeEach(() => {
  narrow = false;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: narrow, addEventListener() {}, removeEventListener() {} })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  act(() => setSelfPerson({}));
});

/** つなぐ側と同じ形: subscribe で View を受けて描き、押されたことは dispatch へ */
function Wired({ fakes, ...props }: { fakes: Fakes } & Omit<CallWindowProps, 'view' | 'dispatch'>) {
  const [view, setView] = useState<View | null>(null);
  useEffect(() => fakes.subscribe(next => setView(next as View)), [fakes]);
  return view ? <CallScreen view={view} dispatch={fakes.dispatch} now={NOW} {...props} /> : null;
}

function mount(patch: Partial<View> = {}, props: Omit<CallWindowProps, 'view' | 'dispatch'> = {}) {
  const fakes = createCallFakes();
  if (Object.keys(patch).length) fakes.emitView({ ...fixtures.view, ...patch });
  const result = render(<Wired fakes={fakes} {...props} />);
  const update = (next: Partial<View>) => act(() => fakes.emitView({ ...fixtures.view, ...patch, ...next }));
  return { fakes, update, ...result };
}

/** 送られた Action（requestId を除いた action と value）。偽の dispatch が約束の形を確かめた後のもの */
function sent(fakes: Fakes) {
  return fakes.calls.filter(call => call.method === 'dispatch').map(call => {
    const { action, value, requestId } = call.args as { action: string; value: unknown; requestId: string };
    expect(requestId).toEqual(expect.any(String));
    return [action, value];
  });
}

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const tile = (id: string, name: string, extra: Partial<View['tiles'][number]> = {}): View['tiles'][number] => ({
  id, uid: null, name, avatarVersion: null, media: { audio: true, camera: false, screen: false }, talking: false, streamKey: null, ...extra,
});
const row = (id: string, rev: number, phase: 'partial' | 'final', text: string, at = 2000): Rows[number] => ({
  id, rev, at, phase, text, speaker: { kind: 'person', id: 'person-2', name: 'Sam', avatarVersion: 1 },
});
const rings: View['rings'] = [
  { ringId: 'ring-2', uid: 'person-3', name: 'Kai', avatarVersion: null, status: 'ringing' },
  { ringId: 'ring-3', uid: 'person-4', name: 'Mio', avatarVersion: null, status: 'noAnswer' },
];
const helper = fixtures.responses['call.bot.list'].bots[0];
/** 通話にいる bot（View.bots）。選ぶ候補と違って available を持たない */
const inCall = (status: View['bots'][number]['status']) => {
  const { available: _available, ...bot } = helper;
  return { ...bot, generation: 1, status };
};

test('約束の見本の View をそのまま描く（題・枠・書き起こし・経過時間・書き起こしの状態）', () => {
  mount();
  const win = screen.getByRole('region', { name: 'Example の通話' });
  expect(within(win).getByRole('group', { name: 'あなた' })).toBeTruthy();
  const sam = within(win).getByRole('group', { name: 'Sam' });
  expect(sam.hasAttribute('data-talk')).toBe(true);
  expect(within(win).getByRole('timer').textContent).toBe('1:05');
  expect(within(win).getByRole('status').textContent).toBe('書き起こし中');
  const log = within(win).getByRole('log', { name: '書き起こし' });
  expect(log.textContent).toContain('Sam');
  expect(log.textContent).toContain('Hello');
  // 行の at は通話の開始からのミリ秒。時刻は開始の時刻に足して出す
  const at = new Date(START + 1200);
  const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  expect(log.querySelector('.cv-tm')?.textContent).toBe(hhmm);
  // ラベルが無い（外部の人）ときは訳語
  cleanup();
  mount({ label: undefined });
  expect(screen.getByRole('region', { name: '通話' }).querySelector('.cv-tb-t')?.textContent).toBe('通話');
});

test('操作の帯: マイク・カメラ・共有・最小化・閉じる・退出が、それぞれ 1 つの Action になる', () => {
  const { fakes } = mount();
  press('マイクをオフにする');
  press('カメラをオンにする');
  press('画面を共有する');
  press('小さくする');
  press('閉じる');
  press('退出');
  expect(sent(fakes)).toEqual([
    ['mic', false], ['camera', true], ['share', true], ['minimize', null], ['close', null], ['leave', null],
  ]);
});

test('マイク・カメラが切れているときは、押すとオンにする（ボタンの名前と data-off）', () => {
  const { fakes } = mount({ tiles: [tile('peer-1', 'Alex', { media: { audio: false, camera: true, screen: false } }), fixtures.view.tiles[1]] });
  const mic = screen.getByRole('button', { name: 'マイクをオンにする' });
  expect(mic.hasAttribute('data-off')).toBe(true);
  fireEvent.click(mic);
  press('カメラをオフにする');
  expect(sent(fakes)).toEqual([['mic', true], ['camera', false]]);
  // 自分の枠は「マイク オフ」の印
  expect(within(screen.getByRole('group', { name: 'あなた' })).getByRole('img', { name: 'マイク オフ' })).toBeTruthy();
});

test('同じ名前・同じ画像の版の人が 2 人いても、舞台の枠と参加者の行には、それぞれの uid の顔が出る', () => {
  act(() => setSelfPerson({ uid: 'owner', name: 'Alex', url: (uid, version) => `/avatar/${uid}?v=${version}` }));
  mount({
    tab: 'people',
    tiles: [fixtures.view.tiles[0], tile('peer-2', 'Sam', { uid: 'person-2', avatarVersion: 1 }), tile('peer-3', 'Sam', { uid: 'person-3', avatarVersion: 1 })],
    people: [...fixtures.view.people, { uid: 'person-3', name: 'Sam', avatarVersion: 1 }],
  });
  const faces = (root: Element) => [...root.querySelectorAll('img')].map(img => img.getAttribute('src'));
  const twins = ['/avatar/person-2?v=1', '/avatar/person-3?v=1'];
  expect(screen.getAllByRole('group', { name: 'Sam' }).flatMap(faces)).toEqual(twins);
  expect(faces(screen.getByRole('complementary', { name: '通話のパネル' }))).toEqual(twins);
});

test('メンバーとして見るとき、ホストのオーナーの枠（uid null）は見ている人の画像にせず名前の 1 字、自分の枠は見ている人の画像', () => {
  act(() => setSelfPerson({ uid: 'person-2', name: 'Sam', src: '/me.png', url: (uid, version) => `/avatar/${uid}?v=${version}` }));
  mount({
    tab: 'people',
    tiles: [tile('peer-1', 'Sam', { uid: 'person-2', avatarVersion: 1 }), tile('peer-9', 'Alex', { uid: null })],
  });
  const face = (root: Element) => root.querySelector('.account-face')!;
  const owner = face(screen.getByRole('group', { name: 'Alex' }));
  expect(owner.querySelector('img')).toBeNull();
  expect(owner.textContent).toBe('A');
  expect(face(screen.getByRole('group', { name: 'あなた' })).querySelector('img')?.getAttribute('src')).toBe('/me.png');
  const panel = screen.getByRole('complementary', { name: '通話のパネル' });
  const ownerRow = face(within(panel).getByText('Alex').closest('.cv-pr')!);
  expect(ownerRow.querySelector('img')).toBeNull();
  expect(ownerRow.textContent).toBe('A');
  expect([...panel.querySelectorAll('img')].map(img => img.getAttribute('src'))).toEqual(['/me.png']);
});

test('3 つのタブ: 帯の右のボタンで開け閉めし、パネルのタブで切り替える（選んでいるタブは送らない）', () => {
  const { fakes, update } = mount();
  const bar = screen.getByRole('toolbar', { name: '通話の操作' });
  const ghost = within(bar).getByRole('button', { name: '書き起こし' });
  expect(ghost.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(ghost);
  fireEvent.click(within(bar).getByRole('button', { name: 'チャット' }));
  fireEvent.click(within(bar).getByRole('button', { name: '参加者' }));
  const panel = screen.getByRole('complementary', { name: '通話のパネル' });
  fireEvent.click(within(panel).getByRole('tab', { name: 'チャット' }));
  fireEvent.click(within(panel).getByRole('tab', { name: '書き起こし' }));
  fireEvent.click(within(panel).getByRole('button', { name: 'パネルを閉じる' }));
  expect(sent(fakes)).toEqual([['tab', null], ['tab', 'chat'], ['tab', 'people'], ['tab', 'chat'], ['tab', null]]);
  // 参加者の数は帯のボタンとタブに出る
  expect(within(panel).getByRole('tab', { name: /参加者/ }).textContent).toContain('2');
  // パネルを閉じた View では、直近の書き起こしが舞台の下に出る
  update({ tab: null });
  expect(screen.queryByRole('complementary')).toBeNull();
  expect(screen.getByRole('log', { name: '書き起こし' }).textContent).toContain('Hello');
});

test('通話のチャットは投稿が拒否されたら理由と下書きを残す', async () => {
  const dispatch = vi.fn(async () => ({ ok: false, errorCode: 'INVALID' }));
  render(<CallScreen view={{ ...fixtures.view, tab: 'chat', chatRows: [] }} dispatch={dispatch} now={NOW} />);
  const input = screen.getByRole('textbox', { name: 'スレッドに返信' }) as HTMLInputElement;
  const draft = '文'.repeat(20001);
  fireEvent.change(input, { target: { value: draft } });
  await act(async () => fireEvent.submit(input.closest('form')!));
  expect(input.value.length).toBe(draft.length);
  expect(screen.getByRole('alert').textContent).toBeTruthy();
});

test('チャットのタブ: 書き込みを出し、空白を除いた文を chatSend で送る。メインの窓で開くは openChat', async () => {
  const author = { uid: 'person-2', name: 'Sam', avatarVersion: 1 };
  const { fakes, update } = mount({ tab: 'chat', chatRows: [] });
  expect(screen.getByText('まだ書き込みはありません')).toBeTruthy();
  const send = screen.getByRole('button', { name: '送る' }) as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  const input = screen.getByRole('textbox', { name: 'スレッドに返信' });
  fireEvent.change(input, { target: { value: '   ' } });
  expect(send.disabled).toBe(true);
  fireEvent.change(input, { target: { value: '  了解です  ' } });
  await act(async () => { fireEvent.click(send); });
  expect((input as HTMLInputElement).value).toBe('');
  // Enter（フォームの送信）でも送る
  fireEvent.change(input, { target: { value: 'もう 1 つ' } });
  fireEvent.submit(input.closest('form')!);
  press('メインの窓で開く');
  expect(sent(fakes)).toEqual([['chatSend', '了解です'], ['chatSend', 'もう 1 つ'], ['openChat', null]]);
  update({ tab: 'chat', chatRows: [{ id: 'c-1', at: START + 3000, author, text: '資料はこちら' }] });
  const log = screen.getByRole('log', { name: 'チャット' });
  expect(log.textContent).toContain('Sam');
  expect(log.textContent).toContain('資料はこちら');
});

test('チャットの権限が無ければ、チャットのタブとボタンを出さない', () => {
  mount({ permissions: { chat: false, invite: true, bots: true } });
  expect(screen.queryByRole('tab', { name: 'チャット' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'チャット' })).toBeNull();
});

test('参加者のタブ: 通話中・呼び出し中・応答なし・招待できる人・Bots と、それぞれのボタンの Action', () => {
  const { fakes } = mount({
    // 枠の並びで自分が後ろでも、参加者の一覧では自分を先頭に置く
    tab: 'people', rings, candidates: fixtures.responses['call.candidates'].people, tiles: [...fixtures.view.tiles].reverse(),
    bots: [inCall('listening')],
    botChoices: [helper, { botId: 'bot-2', name: 'Scribe', avatarVersion: null, available: true }],
  }, { hostId: HOST });
  const panel = screen.getByRole('complementary', { name: '通話のパネル' });
  const joined = within(panel).getByRole('region', { name: '通話中' });
  expect(within(panel).getByRole('tab', { name: /参加者/ }).textContent).toContain('3');
  // 自分（Alex・あなた）が Sam より先
  expect(joined.textContent).toMatch(/Alexあなた.*Sam/);
  fireEvent.click(within(within(panel).getByRole('region', { name: '呼び出し中' })).getByRole('button', { name: 'キャンセル' }));
  fireEvent.click(within(within(panel).getByRole('region', { name: '応答なし' })).getByRole('button', { name: 'もう一度呼ぶ' }));
  fireEvent.click(within(within(panel).getByRole('region', { name: '招待できる人' })).getByRole('button', { name: '呼ぶ' }));
  const bots = within(panel).getByRole('region', { name: 'Bots' });
  fireEvent.click(within(bots).getByRole('button', { name: '外す' }));
  fireEvent.click(within(bots).getByRole('button', { name: '追加' }));
  expect(sent(fakes)).toEqual([
    ['cancel', { hostId: HOST, ringId: 'ring-2' }],
    ['invite', 'person-4'],
    ['invite', 'person-2'],
    ['botRemove', 'bot-1'],
    ['botAdd', 'bot-2'],
  ]);
  // 名前で探す（手元で絞るだけ）
  fireEvent.change(within(panel).getByRole('searchbox', { name: '名前で探す' }), { target: { value: 'ka' } });
  expect(within(panel).queryByRole('region', { name: '応答なし' })).toBeNull();
  expect(within(panel).getByRole('region', { name: '呼び出し中' }).textContent).toContain('Kai');
});

test('参加者のタブ: hostId が無い（子の窓）なら取り消しを出さない。招待の権限が無ければ呼ぶ・もう一度呼ぶも出さない', () => {
  mount({ tab: 'people', rings, permissions: { chat: true, invite: false, bots: false } });
  const panel = screen.getByRole('complementary', { name: '通話のパネル' });
  expect(within(panel).queryByRole('button', { name: 'キャンセル' })).toBeNull();
  expect(within(panel).queryByRole('button', { name: 'もう一度呼ぶ' })).toBeNull();
  expect(within(panel).queryByRole('region', { name: 'Bots' })).toBeNull();
});

test('bot の小窓: 帯の bot のボタンで開き、追加は botAdd。使えない bot は理由の 1 行と押せない追加（鍵・設定の案内は出さない）。Escape で閉じる', () => {
  const { fakes, update } = mount({ botChoices: [helper] });
  const opener = screen.getByRole('button', { name: 'bot を追加' });
  expect(opener.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(opener);
  expect(opener.getAttribute('aria-expanded')).toBe('true');
  const dialog = screen.getByRole('dialog', { name: 'bot を追加' });
  expect(dialog.textContent).toContain('Helper');
  fireEvent.click(within(dialog).getByRole('button', { name: '追加' }));
  expect(sent(fakes)).toEqual([['botAdd', 'bot-1']]);
  // 理由は reason の値ごとの訳語。知らない値・無いときは「いまは使えません」
  update({ botChoices: [{ ...helper, available: false, reason: 'daily' }, { ...helper, botId: 'bot-9', name: 'Quiet', available: false }] });
  const again = screen.getByRole('dialog', { name: 'bot を追加' });
  for (const button of within(again).getAllByRole('button', { name: '追加' })) expect((button as HTMLButtonElement).disabled).toBe(true);
  expect(again.textContent).toContain('今日の bot の声の上限に達しました');
  expect(again.textContent).toContain('いまは使えません');
  expect(again.textContent).not.toMatch(/設定|鍵|キー|OpenRouter|通話に参加できる bot がありません/);
  expect(within(again).queryByRole('link')).toBeNull();
  // 選べる bot が 1 つも無いときだけ「ありません」の 1 行
  update({ botChoices: [] });
  expect(screen.getByRole('dialog', { name: 'bot を追加' }).textContent).toContain('通話に参加できる bot がありません');
  fireEvent.keyDown(screen.getByRole('dialog', { name: 'bot を追加' }), { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  // bot の権限が無ければボタンを出さない
  update({ permissions: { chat: true, invite: true, bots: false }, botChoices: undefined });
  expect(screen.queryByRole('button', { name: 'bot を追加' })).toBeNull();
});

test('通話で bot が返事できない間だけ理由とキーへの案内を表示する', () => {
  const bot = inCall('listening');
  const { fakes, update } = mount({ bots: [{ ...bot, fallback: { reason: 'key', resetAt: null } }] });
  fireEvent.click(screen.getByRole('button', { name: /通話の返事に使うキーがありません/ }));
  expect(sent(fakes)).toEqual([['replySettings', null]]);
  update({ bots: [{ ...bot, fallback: { reason: 'limit', resetAt: '2030-01-01T00:00:00Z' } }] });
  expect(screen.getByRole('button', { name: /Plus の今月の上限.*戻ります/ })).toBeTruthy();
  update({ bots: [bot] });
  expect(screen.queryByText('通話で bot が返事できません')).toBeNull();
});

test('舞台: bot（考え中）・呼び出し中・応答なしの枠。応答なしのもう一度呼ぶは invite', () => {
  const { fakes } = mount({
    tab: null, rings,
    bots: [inCall('thinking')],
  });
  const helper = screen.getByRole('group', { name: 'Helper 考え中' });
  expect(helper.textContent).toContain('考え中');
  expect(within(helper).getByRole('status', { name: '考え中' }).hasAttribute('data-think')).toBe(true);
  expect(screen.getByRole('group', { name: 'Kai 呼び出し中' }).getAttribute('data-wait')).toBe('ringing');
  const missed = screen.getByRole('group', { name: 'Mio 応答なし' });
  fireEvent.click(within(missed).getByRole('button', { name: 'もう一度呼ぶ' }));
  expect(sent(fakes)).toEqual([['invite', 'person-4']]);
  // 呼び出し中の人数は帯の左に出る
  expect(screen.getByRole('toolbar', { name: '通話の操作' }).textContent).toContain('1 人を呼び出し中');
});

test('一人の舞台から呼び、準備中は輪、失敗時は応答できませんを出す', () => {
  const { fakes, update } = mount({ tiles: [fixtures.view.tiles[0]], botChoices: [helper] });
  press('呼ぶ');
  expect(sent(fakes)).toEqual([['botAdd', helper.botId]]);
  update({ bots: [inCall('ringing')] });
  expect(screen.getByRole('group', { name: 'Helper 呼び出し中' }).querySelector('.cv-ring')).toBeTruthy();
  update({ bots: [{ ...inCall('error'), reason: 'prepare' }] });
  expect(screen.getByRole('group', { name: 'Helper 応答できません' }).dataset.wait).toBe('noAnswer');
});

test('書き起こしでは名前が空でも自分の顔と名前を出す', () => {
  act(() => setSelfPerson({ name: 'Alex', src: '/me.png' }));
  const own = row('own', 1, 'final', 'Hello');
  mount({ rows: [{ ...own, speaker: { ...own.speaker, id: 'owner', name: '' } }] });
  const line = document.querySelector('.cv-txr')!;
  expect(line.querySelector('b')?.textContent).toBe('あなた');
  expect(line.querySelector('img')?.getAttribute('src')).toBe('/me.png');
});

test('舞台: 声が出せない bot の枠は、reason の訳語を 1 行出す（無ければ「応答できません」）', () => {
  const { update } = mount({ tab: null, bots: [{ ...inCall('error'), reason: 'tts' }] });
  expect(screen.getByRole('group', { name: 'Helper bot の声を使うには、音声の設定で読み上げを使える状態にしてください' })).toBeTruthy();
  update({ bots: [inCall('error')] });
  expect(screen.getByRole('group', { name: 'Helper 応答できません' })).toBeTruthy();
});

test('映像: カメラの枠は stream から引いた流れを video に入れる（無ければ顔）', () => {
  const camera = { id: 'camera-stream' } as unknown as MediaStream;
  const stream = vi.fn((key: string, kind: 'camera' | 'screen') => (key === 'stream-2' && kind === 'camera' ? camera : null));
  mount({
    tiles: [fixtures.view.tiles[0], tile('peer-2', 'Sam', { uid: 'person-2', avatarVersion: 1, media: { audio: true, camera: true, screen: false }, streamKey: 'stream-2' })],
  }, { stream });
  const sam = screen.getByRole('group', { name: 'Sam' });
  const video = sam.querySelector('video') as HTMLVideoElement & { srcObject: unknown };
  expect(video).toBeTruthy();
  expect(video.srcObject).toBe(camera);
  expect(video.muted).toBe(true);
  expect(stream).toHaveBeenCalledWith('stream-2', 'camera');
  // カメラが切れている自分の枠は顔
  expect(screen.getByRole('group', { name: 'あなた' }).querySelector('video')).toBeNull();
});

test('共有: ほかの人の共有は大きな枠に出し、自分の共有ボタンは押せない。自分の共有は「共有をやめる」で share:false', () => {
  const screenStream = { id: 'screen-stream' } as unknown as MediaStream;
  const stream = vi.fn((_key: string, kind: 'camera' | 'screen') => (kind === 'screen' ? screenStream : null));
  const { fakes, update } = mount({
    sharing: 'peer-2',
    tiles: [fixtures.view.tiles[0], tile('peer-2', 'Sam', { uid: 'person-2', avatarVersion: 1, media: { audio: true, camera: false, screen: true }, streamKey: 'stream-2' })],
  }, { stream });
  const shared = screen.getByRole('group', { name: 'Sam の画面' });
  expect((shared.querySelector('video') as HTMLVideoElement & { srcObject: unknown }).srcObject).toBe(screenStream);
  expect((screen.getByRole('button', { name: 'ほかの人が画面を共有しています' }) as HTMLButtonElement).disabled).toBe(true);
  update({
    sharing: 'peer-1',
    tiles: [tile('peer-1', 'Alex', { media: { audio: true, camera: false, screen: true }, streamKey: 'stream-1' }), fixtures.view.tiles[1]],
  });
  expect(screen.getByRole('group', { name: 'あなたの画面' })).toBeTruthy();
  const stop = screen.getByRole('button', { name: '共有をやめる' });
  expect(stop.hasAttribute('data-sel')).toBe(true);
  fireEvent.click(stop);
  expect(sent(fakes)).toEqual([['share', false]]);
});

test('書き起こしの作業の札は同じ場所で更新し、スレッドと DM を開ける', () => {
  const { fakes, update } = mount();
  const target = { channelId: 'ch', threadId: 'root', postId: 'post' };
  const labels = { accepted: '受け付けました', working: '作業中', done: '終わりました', failed: '渡せませんでした' };
  for (const status of Object.keys(labels) as (keyof typeof labels)[]) {
    const rows = [{ ...row('task', 1, 'final', ''), task: { status, title: '調査', target } }];
    update({ rows });
    const log = screen.getByRole('log', { name: '書き起こし' });
    expect(log.querySelectorAll('.cv-task')).toHaveLength(1);
    expect(log.textContent).toContain(labels[status]);
    if (status === 'working') press('スレッドで開く');
    update({ rows, tab: null });
    expect(document.querySelector('.cv-task-in')?.textContent).toContain('調査');
  }
  update({ rows: [{ ...row('guest', 1, 'final', ''), task: { status: 'working', title: '調査' } }] });
  expect(screen.queryByRole('button', { name: 'スレッドで開く' })).toBeNull();
  const hidden = [{ ...row('hidden', 1, 'final', ''), task: { status: 'done' as const } }];
  update({ rows: hidden });
  expect(document.querySelector('.cv-task-b')?.textContent).toBe(labels.done);
  update({ rows: hidden, tab: null });
  expect(document.querySelector('.cv-task-in')?.textContent).toBe(labels.done);
  const dm = { ...target, threadId: null };
  update({ rows: [{ ...row('dm', 1, 'final', ''), task: { status: 'done', title: '返事', target: dm } }] });
  press('スレッドで開く');
  expect(sent(fakes)).toEqual([['openTask', target], ['openTask', dm]]);
});

test('書き起こしの行: 同じ id は rev の大きい 1 行。空の確定行は取り消しで、その id を出さない。空の途中行は話し始めの印', () => {
  const rows: Rows = [
    row('row-1', 1, 'partial', 'Hel', 1000),
    row('row-1', 2, 'final', 'Hello', 1000),
    row('row-2', 1, 'partial', 'えーと', 1500),
    row('row-2', 2, 'final', '', 1500),
    row('row-3', 1, 'partial', '', 2000),
  ];
  expect(shownRows(rows).map(item => [item.id, item.text])).toEqual([['row-1', 'Hello'], ['row-3', '']]);
  // 確定が先に届いても 1 行（rev の大きい方）
  expect(shownRows([row('row-1', 2, 'final', 'Hello'), row('row-1', 1, 'partial', 'Hel')]).map(item => item.text)).toEqual(['Hello']);
  const { update } = mount({ rows });
  const log = screen.getByRole('log', { name: '書き起こし' });
  expect(log.querySelectorAll('.cv-txr')).toHaveLength(2);
  expect(log.textContent).toContain('Hello');
  expect(log.textContent).not.toContain('えーと');
  expect(within(log).getByRole('img', { name: '話し始めました' })).toBeTruthy();
  // パネルを閉じたときの字幕も同じ扱い
  update({ rows, tab: null });
  const caps = screen.getByRole('log', { name: '書き起こし' });
  expect(caps.textContent).not.toContain('えーと');
  expect(within(caps).getByRole('img', { name: '話し始めました' })).toBeTruthy();
});

test('書き起こしの準備の間は字を出さない。帯の左は点だけ、パネルは空の案内の場所に光る帯だけで、言葉は読み上げ名にだけ', () => {
  const { update } = mount({ transcription: { status: 'starting', activePeerIds: [] }, rows: [] });
  const win = screen.getByRole('region', { name: 'Example の通話' });
  expect(win.textContent).not.toContain('書き起こしの準備中');
  expect(win.textContent).not.toContain('書き起こしを準備しています');
  const bar = screen.getByRole('toolbar', { name: '通話の操作' });
  const rec = within(bar).getByRole('status', { name: '書き起こしの準備中' });
  expect(rec.hasAttribute('data-wait')).toBe(true);
  expect(rec.textContent).toBe('');
  const dot = rec.querySelector('svg');
  expect(dot).toBeTruthy();
  const note = screen.getByRole('status', { name: '書き起こしを準備しています' });
  expect(note.textContent).toBe('');
  expect(note.querySelector('.cv-band')).toBeTruthy();
  // 始まったら、同じ点の後ろに「書き起こし中」、同じ場所に空の案内の 1 行
  update({ transcription: { status: 'active', activePeerIds: ['peer-1'] }, rows: [] });
  const live = within(bar).getByRole('status');
  expect(live.textContent).toBe('書き起こし中');
  expect(live.hasAttribute('aria-label')).toBe(false);
  expect(live.firstElementChild?.tagName.toLowerCase()).toBe('svg');
  expect(screen.queryByRole('status', { name: '書き起こしを準備しています' })).toBeNull();
  expect(screen.getByText('話すとここに書き起こしが出ます').className).toBe(note.className);
});

test('書き起こしの状態: 止まっている・始められない・一部だけのときは、パネルに案内を出す', () => {
  const { update } = mount({ transcription: { status: 'off', activePeerIds: [] }, rows: [] });
  expect(screen.getByText('書き起こしは止まっています。通話の声はそのまま届きます')).toBeTruthy();
  expect(screen.getByRole('toolbar', { name: '通話の操作' }).textContent).toContain('書き起こし停止中');
  update({ transcription: { status: 'error', activePeerIds: [] }, rows: [] });
  expect(screen.getByText('書き起こしを始められませんでした。通話の声はそのまま届きます')).toBeTruthy();
  update({ transcription: { status: 'partial', activePeerIds: ['peer-1'] }, rows: [] });
  expect(screen.getByText('一部の人の声だけを書き起こしています')).toBeTruthy();
  expect(screen.getByText('話すとここに書き起こしが出ます')).toBeTruthy();
});

test('狭い画面: 上の帯の最小化・参加者、操作の帯の書き起こし・チャット・その他（bot のシート）・退出', () => {
  narrow = true;
  const { fakes } = mount({ tab: null, botChoices: [helper] });
  expect(screen.queryByRole('timer')).toBeNull();
  press('小さくする');
  const people = screen.getByRole('button', { name: '参加者' });
  expect(people.textContent).toContain('2');
  fireEvent.click(people);
  press('書き起こし');
  press('チャット');
  fireEvent.click(screen.getByRole('button', { name: 'その他' }));
  fireEvent.click(within(screen.getByRole('dialog', { name: 'bot を追加' })).getByRole('button', { name: '追加' }));
  press('退出');
  expect(sent(fakes)).toEqual([
    ['minimize', null], ['tab', 'people'], ['tab', 'transcript'], ['tab', 'chat'], ['botAdd', 'bot-1'], ['leave', null],
  ]);
  // 1 対 1 では自分の枠を小さく浮かせる
  expect(screen.getByRole('group', { name: 'あなた' }).hasAttribute('data-float')).toBe(true);
});

test('小窓（mode:mini）: 話している人と最新の 1 行。戻す・マイク・カメラ・チャット・退出の Action', () => {
  const rows: Rows = [row('row-1', 2, 'final', 'Hello'), row('row-2', 2, 'final', ''), row('row-3', 1, 'partial', '')];
  const { fakes } = mount({ mode: 'mini', rows });
  const mini = screen.getByRole('region', { name: 'Example の通話' });
  expect(mini.classList.contains('cv-mini')).toBe(true);
  expect(within(mini).getByRole('group', { name: 'Sam' })).toBeTruthy();
  expect(mini.querySelector('.cv-cap1-x')?.textContent).toBe('SamHello');
  press('通話の窓に戻る');
  press('マイクをオフにする');
  press('カメラをオンにする');
  press('チャット');
  press('退出');
  expect(sent(fakes)).toEqual([['restore', null], ['mic', false], ['camera', true], ['openChat', null], ['leave', null]]);
});

test('狭い画面の小窓: 話している人の小さい枠と経過時間だけ。押すと窓に戻る', () => {
  narrow = true;
  const { fakes } = mount({ mode: 'mini' });
  const tile = screen.getByRole('region', { name: 'Example の通話' });
  expect(tile.classList.contains('cv-mtile')).toBe(true);
  expect(within(tile).getByRole('group', { name: 'Sam' })).toBeTruthy();
  expect(tile.textContent).toContain('1:05');
  // マイク・退出などは頭の下の帯で操作する（小さい枠には出さない）
  expect(within(tile).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['通話の窓に戻る']);
  press('通話の窓に戻る');
  expect(sent(fakes)).toEqual([['restore', null]]);
});

test('脇の通話のカード: 最新の 1 行と、マイク・カメラ・共有・窓に戻る・退出。狭い画面では会話の上の帯', () => {
  const fakes = createCallFakes();
  const view = { ...fixtures.view, tab: null } as View;
  const { rerender } = render(<CallCard view={view} dispatch={fakes.dispatch} now={NOW} />);
  const card = screen.getByRole('region', { name: 'Example の通話' });
  expect(card.textContent).toContain('1:05');
  expect(card.querySelector('.cv-ln')?.textContent).toBe('SamHello');
  press('マイクをオフにする');
  press('カメラをオンにする');
  press('画面を共有する');
  press('通話の窓に戻る');
  press('退出');
  narrow = true;
  rerender(<CallCard view={{ ...view }} dispatch={fakes.dispatch} now={NOW} />);
  const strip = screen.getByRole('region', { name: 'Example の通話' });
  expect(strip.classList.contains('cv-pstrip')).toBe(true);
  expect(strip.textContent).toContain('2 人');
  press('通話の窓に戻る');
  press('退出');
  expect(sent(fakes)).toEqual([
    ['mic', false], ['camera', true], ['share', true], ['restore', null], ['leave', null], ['restore', null], ['leave', null],
  ]);
});

test('着信のカード: 誰から・どこで。拒否と参加は hostId と ringId を付けて送る。ラベルが無ければ訳語', () => {
  const fakes = createCallFakes();
  const ring = fixtures.responses['call.pending'].rings[0] as Ring;
  const { rerender } = render(<IncomingCard ring={ring} hostId={HOST} dispatch={fakes.dispatch} />);
  const card = screen.getByRole('dialog', { name: 'Alex からの着信', description: 'Example で通話を始めました' });
  expect(card.textContent).toContain('Example で通話を始めました');
  press('拒否');
  press('参加');
  expect(sent(fakes)).toEqual([
    ['decline', { hostId: HOST, ringId: 'ring-1' }],
    ['accept', { hostId: HOST, ringId: 'ring-1' }],
  ]);
  rerender(<IncomingCard ring={{ ...ring, label: '' }} hostId={HOST} dispatch={fakes.dispatch} />);
  expect(screen.getByRole('dialog', { description: '通話を始めました' }).textContent).toContain('Alex通話を始めました');
});

test('着信が同時に来たら重ねずに積む。押した方の hostId と ringId だけを送り、無ければ何も出さない', () => {
  const fakes = createCallFakes();
  const ring = fixtures.responses['call.pending'].rings[0] as Ring;
  const other = { ...ring, ringId: 'ring-2', from: { uid: null, name: 'guest@example.com', avatarVersion: null }, label: '' };
  const { container, rerender } = render(<IncomingCards dispatch={fakes.dispatch}
    items={[{ ring, hostId: HOST }, { ring: other, hostId: 'host2zzzzzzzzzzzzzzkmxz64u' }]} />);
  const cards = screen.getAllByRole('dialog');
  expect(cards.map(card => card.getAttribute('aria-label'))).toEqual(['Alex からの着信', 'guest@example.com からの着信']);
  fireEvent.click(within(cards[1]).getByRole('button', { name: '参加' }));
  expect(sent(fakes)).toEqual([['accept', { hostId: 'host2zzzzzzzzzzzzzzkmxz64u', ringId: 'ring-2' }]]);
  rerender(<IncomingCards dispatch={fakes.dispatch} items={[]} />);
  expect(container.innerHTML).toBe('');
});

test('古い版のホストには「このホストの更新が必要です」だけを出す', () => {
  render(<HostUpdateNotice />);
  expect(screen.getByRole('note').textContent).toBe('このホストの更新が必要です');
});

test('つなぎ: 外した後は View が届いても描かない（subscribe が返す unsubscribe を呼ぶ）', () => {
  const { fakes, unmount } = mount();
  unmount();
  expect(() => fakes.emitView({ ...fixtures.view, revision: 2 })).not.toThrow();
  expect(screen.queryByRole('region')).toBeNull();
});

async function setupShare(callWindow: unknown, sources: () => Promise<unknown[]>) {
  const { createChannelCall } = await import('../../web/call/index.mjs');
  const arm = vi.fn(() => true);
  vi.stubGlobal('plyDesktop', { callWindow, callShare: { sources, arm } });
  const setHidden = vi.fn();
  const pick = vi.fn();
  const controller = createCallFakes();
  let options!: { prepareShare(): Promise<boolean>; onEnd(): void };
  const page = document.createElement('div');
  const calls = createChannelCall({
    callOptions: { page, createAttention: () => ({ dispose: vi.fn() }) },
  }, { getSelfPerson: vi.fn(), displays: () => ({ render: vi.fn(), pick, dispose: vi.fn() }), requestId: () => crypto.randomUUID() },
  (_host: unknown, deps: typeof options) => {
    options = deps;
    return { controller, setHidden, dispose: vi.fn() };
  }, {});
  return { calls, options, page, pick, arm, setHidden };
}

test('通話の窓を閉じた後はカードの共有ボタンから本体で選んだ画面を許可する', async () => {
  const ref = fixtures.windows['callWindow.ready'];
  const { sources } = fixtures.windows['callWindow.picker'];
  let receive!: (source: typeof ref, type: string) => void;
  const { calls, options, pick, arm, setHidden } = await setupShare({
    open: async () => ref, listen: (fn: typeof receive) => { receive = fn; },
  }, async () => sources);
  await Promise.resolve();
  receive(ref, 'closed');
  expect(setHidden).toHaveBeenCalledWith(true);
  render(<CallCard view={fixtures.view as View} now={NOW} dispatch={({ action, value }) => {
    if (action === 'share' && value) return options.prepareShare();
  }} />);
  press('画面を共有する');
  await vi.waitFor(() => expect(pick).toHaveBeenLastCalledWith(expect.objectContaining({ sources })));
  pick.mock.calls.at(-1)![0].onPick(sources[0]);
  await vi.waitFor(() => expect(arm).toHaveBeenCalledWith(sources[0].id));
  expect(pick).toHaveBeenLastCalledWith(null);
  calls.dispose();
});

test('別窓を開けないときは本体で選び、取り消し後に届いた一覧は表示しない', async () => {
  const late = Promise.withResolvers<unknown[]>();
  const { sources } = fixtures.windows['callWindow.picker'];
  const { calls, options, page, pick, arm } = await setupShare(
    { open: async () => null, listen: vi.fn() },
    vi.fn().mockReturnValueOnce(late.promise).mockResolvedValue(sources),
  );
  await vi.waitFor(() => expect(page.dataset.mode).toBe(fixtures.view.mode));
  const first = options.prepareShare();
  const second = options.prepareShare();
  expect(await first).toBe(false);
  const current = pick.mock.calls.at(-1)![0];
  expect(current.sources).toBe(sources);
  late.resolve([]);
  await Promise.resolve();
  expect(pick.mock.calls.at(-1)![0]).toBe(current);
  current.onPick(sources[0]);
  expect(await second).toBe(true);
  expect(arm).toHaveBeenCalledWith(sources[0].id);
  const third = options.prepareShare();
  options.onEnd();
  expect(await third).toBe(false);
  expect(pick).toHaveBeenLastCalledWith(null);
  expect(arm).toHaveBeenCalledTimes(1);
  calls.dispose();
});

test('通話の別窓に共有候補を出し、選んだ識別子だけを本体に返す', async () => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
  }
  const send = vi.fn();
  let receive!: (type: string, data: unknown) => void;
  const ref = fixtures.windows['callWindow.ready'];
  const { rerender, unmount } = render(<></>);
  presentCallWindow({ render: rerender, unmount }, {
    ref, send, listen: (fn: typeof receive) => { receive = fn; },
  }, document.documentElement);
  await act(async () => {
    receive('view', fixtures.windows['callWindow.view']);
    receive('picker', fixtures.windows['callWindow.picker']);
  });
  fireEvent.doubleClick(screen.getByRole('button', { name: 'Screen' }));
  expect(send).toHaveBeenLastCalledWith('picked', fixtures.windows['callWindow.picked']);
  await act(async () => receive('picker', null));
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('別窓の顔は届く前は頭文字で、届いた画像を読み終えたら表示する', () => {
  let receive!: (type: string, data: unknown) => void;
  const reset = connectCallDisplay({
    send: vi.fn(), listen: (fn: typeof receive) => { receive = fn; },
  }, vi.fn(), vi.fn(), setSelfPerson);
  mount();
  const faces = Array.from(document.querySelectorAll('.cv-av.account-face'));
  const self = faces.find(el => el.textContent === 'A')!;
  const other = faces.find(el => el.textContent === 'S')!;
  expect(self.querySelector('img')).toBeNull();
  expect(other.querySelector('img')).toBeNull();
  const src = 'data:image/png;base64,YQ==';
  act(() => receive('faces', [{ uid: null, version: 1, src }, { uid: 'person-2', version: 1, src }]));
  for (const face of [self, other]) {
    fireEvent.load(face.querySelector('img')!);
    expect(face.querySelector('img:not([data-pending])')?.getAttribute('src')).toBe(src);
  }
  reset();
  act(() => setSelfPerson({}));
});
