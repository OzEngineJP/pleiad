import { describe, expect, test } from 'vitest';
import {
  daysUntil, keepOpen, noticeFor, settingsFor, windowFor, type DataLocationState, type MovePlan, type NoticeKind, type OpenWindow, type WindowView,
} from '../../web/ui/data-location/model';
import { dataLocationState as state, leftData as left, previousData as previous, type StatePatch } from '../lib/data-location-state';

const PLUS = { login: 'in', plan: 'active' } as const;
const SERVER = { name: 'pleiad.example.net', status: 'connected' } as const;
const EMPTY = { sessions: 0, channels: 0, bots: 0, pages: 0 };
const thisPc = left('this', 'this-pc'), plusData = left('plus', 'plus');
const macBook = left('mac', 'pc', { name: 'MacBook' }), macBookOff = left('mac', 'pc', { name: 'MacBook', online: false });

function planOf(view: WindowView | null): MovePlan {
  if (view?.type !== 'confirm') throw new Error(`expected a confirm window, got ${view?.type}`);
  return view.plan;
}
/** 窓を「聞く:移行」「聞く:追加」「聞く:まとめる」「移行中」などの短い字にする */
function asked(input: DataLocationState) {
  const view = windowFor(input, null);
  if (!view) return null;
  return view.type === 'confirm' && view.plan.asked ? view.plan.request.kind : view.type === 'moving' ? view.move.status : view.type;
}

describe('ログイン・契約・接続の直後に聞くこと', () => {
  const afterPlus = (patch: StatePatch) => state({ ask: 'plus', account: PLUS, ...patch });
  const cases: [string, DataLocationState, string | null][] = [
    ['この PC にデータが無い・行き先にも無い', afterPlus({ current: { contents: EMPTY } }), null],
    ['この PC にデータが無い・行き先にある', afterPlus({ current: { contents: EMPTY }, left: [plusData] }), null],
    ['この PC に記憶だけある', afterPlus({ current: { contents: { ...EMPTY, memories: 1 } } }), 'move'],
    ['行き先の読み取りを待っている', afterPlus({ unreadable: ['plus'] }), null],
    ['この PC にある・行き先に無い', afterPlus({}), 'move'],
    ['この PC にある・行き先にもある', afterPlus({ left: [plusData] }), 'add'],
    ['自分のサーバーを使用中・行き先に無い', afterPlus({ current: { kind: 'server', name: SERVER.name }, server: SERVER }), 'move'],
    ['自分のサーバーを使用中・行き先にもある', afterPlus({ current: { kind: 'server', name: SERVER.name }, server: SERVER, left: [plusData] }), 'add'],
    ['個人の Plus が無い（チームの席だけ）', afterPlus({ account: { login: 'in', plan: 'none', team: 'Acme' } }), null],
    ['個人の Plus が終わっている', afterPlus({ account: { login: 'in', plan: 'ended' } }), null],
    ['個人の Plus が読むだけ', afterPlus({ account: { login: 'in', plan: 'grace' } }), null],
    ['停止されたアカウント', afterPlus({ account: { login: 'stopped', plan: 'active' } }), null],
    ['もう Plus を使っている', afterPlus({ current: { kind: 'plus' } }), null],
    ['スマホ', afterPlus({ device: 'phone', current: { kind: 'pc', name: 'Windows PC' } }), null],
    ['ブラウザー', afterPlus({ device: 'browser', current: { kind: 'pc', name: 'Windows PC' } }), null],
    ['もう答えた', state({ account: PLUS }), null],
    ['サーバーにつないだ・行き先に無い', state({ ask: 'server', server: SERVER }), 'move'],
    ['サーバーにつないだ・行き先にもある', state({ ask: 'server', server: SERVER, left: [left('server', 'server', { name: SERVER.name })] }), 'add'],
    ['サーバーにつないだ・この PC にデータが無い', state({ ask: 'server', server: SERVER, current: { contents: EMPTY } }), null],
    ['Plus を使っている人がサーバーにつないだ', state({ ask: 'server', server: SERVER, account: PLUS, current: { kind: 'plus' } }), null],
    ['前からの利用者の最初の起動（Plus）', state({ ask: 'plus', split: 'plus', account: PLUS, left: [plusData, macBook] }), 'merge'],
    ['前からの利用者の最初の起動（自分のサーバー）', state({ ask: 'server', split: 'server', server: SERVER, left: [macBook] }), 'merge'],
    ['移行している間は、聞く窓を重ねない', afterPlus({ move: { kind: 'move', from: { kind: 'this-pc', name: '' }, to: { kind: 'plus', name: '' }, status: 'running' } }), 'running'],
  ];
  test.each(cases)('%s', (_, input, expected) => { expect(asked(input)).toBe(expected); });

  test('移るものは 4 種類の件数、移らないものは中身の残る所', () => {
    const plan = planOf(windowFor(afterPlus({}), null));
    expect(plan.moves).toEqual({ sessions: 128, channels: 4, bots: 6, pages: 24 });
    expect(plan.stays).toEqual([{ kind: 'chat', host: { kind: 'this-pc', name: '' } }]);
    expect(plan.request).toEqual({ kind: 'move', from: 'current', to: 'plus' });
    expect(plan.note).toBe('stored-on-plus');
  });
  test('止まる bot の行は、この PC から追加する時に、動いている bot がある時だけ', () => {
    const bots = (patch: StatePatch) => planOf(windowFor(afterPlus(patch), null)).stoppingBots;
    expect(bots({ current: { activeBots: 1 }, left: [plusData] })).toBe(1);
    expect(bots({ current: { activeBots: 0 }, left: [plusData] })).toBe(0);
    expect(bots({ current: { activeBots: 1 } })).toBe(0);
    expect(bots({ current: { kind: 'server', activeBots: 1 }, server: SERVER, left: [plusData] })).toBe(0);
    expect(bots({ current: { activeBots: 1 }, left: [plusData], split: 'plus' })).toBe(0);
  });
  test('まとめる窓は、つながる所を並べ、つながらない PC は残る物に出す', () => {
    const plus = planOf(windowFor(state({ ask: 'plus', split: 'plus', account: PLUS, left: [macBookOff, plusData] }), null));
    expect(plus.sources.map(source => source.kind)).toEqual(['plus', 'this-pc']);
    expect(plus.stays).toEqual([{ kind: 'chat', host: null }, { kind: 'offline', place: macBookOff, count: 18 }]);
    const own = planOf(windowFor(state({ ask: 'server', split: 'server', server: SERVER, left: [macBook] }), null));
    expect(own.sources.map(source => source.kind)).toEqual(['this-pc', 'pc']);
    expect(own.stays).toEqual([{ kind: 'chat', host: null }, { kind: 'pc-settings', place: macBook }]);
    expect(own.requiredVersion).toBeNull();
  });
  test('サーバーの版が古ければ、まとめる前に更新を案内する', () => {
    const plan = planOf(windowFor(state({ ask: 'server', split: 'server', server: { name: SERVER.name, status: 'outdated', requiredVersion: '0.49.5' }, left: [macBook] }), null));
    expect(plan.requiredVersion).toBe('0.49.5');
  });
});

describe('隅の知らせ', () => {
  /** states.md の決まり 6。「データが分かれています」は、承認済みのモックで未移行のデータの前に置いた物 */
  const ORDER: NoticeKind[] = ['link-down', 'login-expired', 'account-stopped', 'plan-ended', 'payment-failed', 'team-login', 'split', 'left'];
  type Condition = (input: DataLocationState) => void;
  const shared: Partial<Record<NoticeKind, Condition>> = {
    'link-down': s => { s.current.link = 'down'; },
    'payment-failed': s => { s.account.paymentFailed = true; },
    split: s => { s.split = 'plus'; },
    left: s => { s.left = [thisPc]; },
  };
  const expired: Condition = s => { s.account.login = 'expired'; s.account.team = 'Acme'; };
  /** 保存先ごとに、同時に起こせる条件の組。1 つの欄を取り合う物（期限切れと停止）は別の組にする */
  const groups: [string, StatePatch, Partial<Record<NoticeKind, Condition>>][] = [
    ['Plus', { account: PLUS, current: { kind: 'plus' } }, { ...shared, 'login-expired': expired, 'plan-ended': s => { s.account.plan = 'grace'; } }],
    ['自分のサーバー・期限切れ', { account: PLUS, current: { kind: 'server' } }, { ...shared, 'team-login': expired }],
    ['自分のサーバー・停止', { account: PLUS, current: { kind: 'server' } }, { ...shared, 'account-stopped': s => { s.account.login = 'stopped'; } }],
  ];
  test.each(groups)('%s: 重なり方の全部で、順の一番上の 1 つだけを出す', (_, base, conditions) => {
    const kinds = Object.keys(conditions) as NoticeKind[];
    for (let bits = 0; bits < 1 << kinds.length; bits++) {
      const on = kinds.filter((_kind, index) => bits & 1 << index);
      const input = state(base);
      for (const kind of on) conditions[kind]!(input);
      expect(noticeFor(input), on.join('+')).toBe(ORDER.find(kind => on.includes(kind)) ?? null);
    }
  });
  test('3 つの組を合わせると、順にある知らせを全部通る', () => {
    expect(new Set(groups.flatMap(([, , conditions]) => Object.keys(conditions)))).toEqual(new Set(ORDER));
  });

  const cases: [string, DataLocationState, NoticeKind | null][] = [
    ['解約の予定は出さない', state({ account: { ...PLUS, endsAt: '2026-12-20' }, current: { kind: 'plus' } }), null],
    ['確かめている間も、つながらないまま', state({ account: PLUS, current: { kind: 'plus', link: 'checking' } }), 'link-down'],
    ['つながらない PC が残っているだけでは出さない', state({ account: PLUS, current: { kind: 'plus' }, left: [macBookOff] }), null],
    ['ほかの PC と Plus の未移行は、設定にだけ出す', state({ account: PLUS, left: [macBook, plusData] }), null],
    ['× で消した未移行の知らせ', state({ account: PLUS, current: { kind: 'plus' }, left: [thisPc], dismissed: ['left'] }), null],
    ['× で消した、分かれている知らせ', state({ account: PLUS, split: 'plus', left: [plusData], dismissed: ['split'] }), null],
    ['× で消しても、順の上の知らせは出る', state({ account: { ...PLUS, paymentFailed: true }, current: { kind: 'plus' }, left: [thisPc], dismissed: ['left'] }), 'payment-failed'],
    ['チームを開いている間は、未移行を出さない', state({ account: PLUS, workspace: 'team', current: { kind: 'plus' }, left: [thisPc] }), null],
    ['チームを開いている間は、分かれていると出さない', state({ account: PLUS, workspace: 'team', split: 'plus', left: [plusData] }), null],
    ['スマホには、分かれていると出さない', state({ device: 'phone', account: PLUS, split: 'plus', left: [plusData] }), null],
    ['ログアウト中は、前の人の未移行のデータを見せない', state({ left: [thisPc] }), null],
    ['チームが無ければ、ログインの期限切れだけでは出さない', state({ account: { login: 'expired', plan: 'none' } }), null],
    ['保存先が Plus でログアウト中は、ログインの画面だけ', state({ current: { kind: 'plus' }, left: [thisPc] }), null],
    ['保存先が Plus で停止中は、停止の画面だけ', state({ account: { login: 'stopped', plan: 'active' }, current: { kind: 'plus' } }), null],
    ['保存先が Plus で契約の終わりから 30 日の後は、再開の画面だけ', state({ account: { login: 'in', plan: 'ended' }, current: { kind: 'plus', link: 'down' } }), null],
  ];
  test.each(cases)('%s', (_, input, expected) => { expect(noticeFor(input)).toBe(expected); });
});

describe('設定の行', () => {
  const plusHome = (patch: StatePatch = {}) => state({ account: PLUS, current: { kind: 'plus' }, ...patch });
  /** 行を「名前・理由・右のボタン」にする */
  const rows = (input: DataLocationState) => settingsFor(input).left.map(({ data, lock, action }) => [data.id, lock, action]);
  const cases: [string, DataLocationState, [string, string | null, string | null][]][] = [
    ['［あとで］を選んだ PC', plusHome({ left: [thisPc] }), [['this', null, 'add']]],
    ['つながるほかの PC', plusHome({ left: [macBook] }), [['mac', null, 'add']]],
    ['つながらない PC は、次に接続したときに追加できる', plusHome({ left: [macBookOff] }), [['mac', 'offline', 'remove']]],
    ['まとめる前は、見出しの［まとめる］だけ', state({ account: PLUS, split: 'plus', left: [plusData, macBook, macBookOff] }), [['plus', null, null], ['mac', null, null], ['mac', 'offline', 'remove']]],
    ['契約が終わった Plus は開けない行', state({ account: { login: 'in', plan: 'ended' }, left: [plusData] }), [['plus', 'plan-ended', 'resume']]],
    ['停止された Plus は開けない行', state({ account: { login: 'stopped', plan: 'active' }, left: [plusData] }), [['plus', 'account-stopped', 'support']]],
    ['ログインの期限が切れた Plus', state({ account: { login: 'expired', plan: 'active' }, split: 'plus', left: [plusData] }), [['plus', 'login-expired', 'login']]],
    ['ログアウト中は、前の人の物があることも見せない', state({ left: [thisPc, plusData] }), []],
    ['自分のサーバーなら、ログインしていなくても見せる', state({ server: SERVER, current: { kind: 'server' }, left: [thisPc] }), [['this', null, 'add']]],
  ];
  test.each(cases)('%s', (_, input, expected) => { expect(rows(input)).toEqual(expected); });

  test('［まとめる］は、まとめる前だけ', () => {
    expect(settingsFor(state({ account: PLUS, split: 'plus', left: [plusData] })).merge).toBe(true);
    expect(settingsFor(plusHome({ left: [macBook] })).merge).toBe(false);
  });
  test('契約の様子は Plus の行にだけ添える', () => {
    const plan = (patch: StatePatch) => settingsFor(state(patch)).plan;
    expect(plan({ account: { ...PLUS, endsAt: '2026-12-20' }, current: { kind: 'plus' } })).toBe('ends');
    expect(plan({ account: { login: 'in', plan: 'grace', endsAt: '2026-12-20', readableUntil: '2027-01-19' }, current: { kind: 'plus' } })).toBe('grace');
    expect(plan({ account: { ...PLUS, endsAt: '2026-12-20' } })).toBeNull();
    expect(settingsFor(state({ account: { ...PLUS, endsAt: '2026-12-20' }, left: [plusData] })).left[0].plan).toBe('ends');
  });
  test('つなぎ直しは、自分のサーバーにつながらない時だけ', () => {
    const view = (patch: StatePatch) => { const { down, reconnect } = settingsFor(state(patch)); return { down, reconnect }; };
    expect(view({ server: SERVER, current: { kind: 'server', link: 'down' } })).toEqual({ down: true, reconnect: true });
    expect(view({ account: PLUS, current: { kind: 'plus', link: 'down' } })).toEqual({ down: true, reconnect: false });
    expect(view({ server: SERVER, current: { kind: 'server' } })).toEqual({ down: false, reconnect: false });
  });
  test('以前の保存先は、丸ごと移した控えだけ元に戻せる', () => {
    const canRestore = (patch: StatePatch) => settingsFor(state(patch)).previous?.canRestore;
    expect(canRestore({ account: PLUS, current: { kind: 'plus' }, previous: previous('this-pc') })).toBe(true);
    expect(canRestore({ account: PLUS, current: { kind: 'plus' }, previous: previous('this-pc', { whole: false }) })).toBe(false);
    expect(canRestore({ account: PLUS, previous: previous('plus') })).toBe(true);
    expect(canRestore({ account: { login: 'in', plan: 'grace' }, previous: previous('plus') })).toBe(false);
    expect(settingsFor(state()).previous).toBeNull();
  });
});

describe('人が開いた窓', () => {
  const choose = (choice: 'plus' | 'server' | 'pc', go = false): OpenWindow => ({ type: 'choose', choice, go });
  /** 選ぶ窓なら主ボタン、ほかは窓の種類 */
  const step = (input: DataLocationState, open: OpenWindow) => { const view = windowFor(input, open); return view?.type === 'choose' ? view.next : view?.type ?? null; };
  const cases: [string, DataLocationState, OpenWindow, string | null][] = [
    ['今と同じ保存先', state(), choose('pc'), 'in-use'],
    ['ログインしていない', state(), choose('plus'), 'login'],
    ['ログインの期限切れ', state({ account: { login: 'expired', plan: 'active' } }), choose('plus'), 'login'],
    ['ログイン待ち', state({ account: { loggingIn: true } }), choose('plus', true), 'login'],
    ['ログインした', state({ account: PLUS }), choose('plus', true), 'confirm'],
    ['ログイン済みで、選んだだけ', state({ account: PLUS }), choose('plus'), 'next'],
    ['契約が無い', state({ account: { login: 'in' } }), choose('plus', true), 'subscribe'],
    ['契約が終わっている', state({ account: { login: 'in', plan: 'ended' } }), choose('plus', true), 'resume'],
    ['停止されている', state({ account: { login: 'stopped' } }), choose('plus', true), 'support'],
    ['サーバーをまだつないでいない', state(), choose('server'), 'connect'],
    ['サーバーにつないでいる途中', state({ server: { name: '', status: 'connecting' } }), choose('server', true), 'connecting'],
    ['サーバーにつながらない', state({ server: { name: '', status: 'unreachable' } }), choose('server', true), 'retry'],
    ['前につながらなかったサーバーは、押すまで理由を出さない', state({ server: { name: '', status: 'unreachable' } }), choose('server'), 'connect'],
    ['サーバーにつながった', state({ server: SERVER }), choose('server', true), 'confirm'],
    ['この PC に戻す', state({ account: PLUS, current: { kind: 'plus' } }), choose('pc', true), 'confirm'],
    ['消えた行の窓', state({ account: PLUS }), { type: 'add', id: 'mac' }, null],
  ];
  test.each(cases)('%s', (_, input, open, expected) => { expect(step(input, open)).toBe(expected); });

  test('この PC に戻すと、ほかのホストで始めた会話は一覧から外れる', () => {
    const plan = planOf(windowFor(state({ account: PLUS, current: { kind: 'plus', otherHostSessions: 12 } }), choose('pc', true)));
    expect(plan.moves.sessions).toBe(116);
    expect(plan.stays).toEqual([{ kind: 'other-hosts', count: 12 }]);
    expect(plan.note).toBe('plan-continues');
    expect(planOf(windowFor(state({ account: PLUS, current: { kind: 'plus' }, left: [thisPc] }), choose('pc', true))).request.kind).toBe('add');
  });
  test('サーバーから戻すときは手元の件数を減らさず、他の PC の件数が不明なら 0 と出さない', () => {
    const plan = (otherHostSessions: number | null) => planOf(windowFor(state({
      server: SERVER, current: { kind: 'server', otherHostSessions },
    }), choose('pc', true)));
    expect(plan(2).moves.sessions).toBe(128);
    expect(plan(2).stays).toEqual([{ kind: 'other-hosts', count: 2 }]);
    expect(plan(0).stays).toEqual([]);
    expect(plan(null).stays).toEqual([{ kind: 'other-hosts', count: null }]);
    for (const count of [null, 0, 2]) {
      expect(planOf(windowFor(state({ account: PLUS, current: { kind: 'plus', otherHostSessions: count } }), choose('pc', true))).stays).toEqual(plan(count).stays);
    }
  });
  test('クラウドで始めた分の行は、契約が終わってから移す時だけ', () => {
    const stays = (plan: 'active' | 'grace', choice: 'server' | 'pc') => planOf(windowFor(state({
      account: { login: 'in', plan }, server: SERVER, current: { kind: 'plus', cloudSessions: 8, otherHostSessions: 12 },
    }), choose(choice, true))).stays;
    expect(stays('grace', 'pc')).toEqual([{ kind: 'other-hosts', count: 12 }, { kind: 'cloud', count: 8 }]);
    expect(stays('grace', 'server')).toEqual([{ kind: 'chat', host: null }, { kind: 'cloud', count: 8 }]);
    expect(stays('active', 'server')).toEqual([{ kind: 'chat', host: null }]);
  });
  test('未移行の行の［追加する］は、その PC の分だけを今の保存先に加える', () => {
    const plan = planOf(windowFor(state({ account: PLUS, current: { kind: 'plus' }, left: [macBook] }), { type: 'add', id: 'mac' }));
    expect(plan.request).toEqual({ kind: 'add', from: 'mac', to: 'plus' });
    expect(plan.moves).toEqual(macBook.contents);
    expect(plan.asked).toBe(false);
  });
  test('ブラウザーでつながる PC が無ければ、この PC に戻す選択肢を出さない', () => {
    const view = windowFor(state({ device: 'browser', account: PLUS, current: { kind: 'plus' }, pc: null }), choose('plus'));
    expect(view?.type === 'choose' && view.options.map(option => option.choice)).toEqual(['plus', 'server']);
  });
  test('写しから戻す窓は、つなぎ直したサーバーが空の時だけ', () => {
    const down = { server: SERVER, current: { kind: 'server', link: 'down' } } as const;
    expect(windowFor(state(down), { type: 'reconnect', go: false })).toEqual({ type: 'reconnect', connecting: false, problem: null });
    expect(windowFor(state({ ...down, restore: EMPTY }), null)?.type).toBe('restore');
  });
  test('用が済んだ窓は閉じ、後で勝手に開かない', () => {
    const reconnect: OpenWindow = { type: 'reconnect', go: true };
    expect(keepOpen(state({ server: SERVER, current: { kind: 'server', link: 'down' } }), reconnect)).toBe(reconnect);
    expect(keepOpen(state({ server: SERVER, current: { kind: 'server' } }), reconnect)).toBeNull();
    expect(keepOpen(state({ account: PLUS, current: { kind: 'plus' }, left: [macBook] }), { type: 'add', id: 'mac' })).not.toBeNull();
    expect(keepOpen(state({ account: PLUS, current: { kind: 'plus' } }), { type: 'add', id: 'mac' })).toBeNull();
    expect(keepOpen(state({ account: PLUS }), { type: 'merge' })).toBeNull();
    const running = state({ move: { kind: 'move', from: { kind: 'this-pc', name: '' }, to: { kind: 'plus', name: '' }, status: 'running' } });
    expect(keepOpen(running, choose('plus', true))).toBeNull();
    expect(keepOpen(state(), choose('plus'))).toEqual(choose('plus'));
  });
});

test('残りの日数は、時刻ではなく日付で数える', () => {
  expect(daysUntil('2027-01-19T00:00:00', new Date('2026-12-24T23:59:00'))).toBe(26);
  expect(daysUntil('2027-01-19T00:00:00', new Date('2027-01-19T18:00:00'))).toBe(0);
  expect(daysUntil('2027-01-19T00:00:00', new Date('2027-01-20T01:00:00'))).toBe(0);
});
