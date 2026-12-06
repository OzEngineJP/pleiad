// @vitest-environment jsdom
// Claude のアカウントの管理の面（ClaudeAccountsPanel + claude-accounts-store）の試験。
// 旧 tests/unit/claude-accounts-ui.mjs（web/claude-accounts.mjs を偽の DOM で検査）と同じ期待を、本物の DOM（jsdom）で移した。
// 期待値は origin/main（カードがその場で開く形にする前）の web/claude-accounts.mjs を読んで書いた（今の実装から写さない）。
// 流れは claude.ai のログイン（usage-login）だけ。追加で: onChange は一覧が変わった 3 か所でだけ呼ぶ・焦点・既定の印・Esc の層を検査する。
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ClaudeAccountsPanel } from '../../web/ui/agents/ClaudeAccountsPanel';
import { createClaudeAccountsStore } from '../../web/ui/data/connections/claude-accounts-store.mjs';

// jsdom では辞書（web/locales）を読めないので、鍵と値をそのまま並べる（鍵が同じなら文面も同じ）
vi.mock('../../web/i18n.mjs', () => ({
  t: (key: string, values: Record<string, string> = {}) => Object.keys(values).length ? `${key} ${JSON.stringify(values)}` : key,
}));

type Loose = Record<string, any>;
const A = 'acct-aaaaaaaaaaaa', B = 'acct-bbbbbbbbbbbb';
const deferred = () => { let resolve!: (value?: any) => void, reject!: (error: Error) => void; const promise = new Promise<any>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
// React の更新と、store の待ち（setTimeout 0・応答の連鎖）を流す
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await tick(); });
const go = async (fn: () => unknown) => { await act(async () => { await fn(); }); await settle(); };

afterEach(() => cleanup());

async function setup(options: Loose = {}) {
  cleanup();
  (window as Loose).plyDesktop = {};   // デスクトップ版（サーバーがブラウザーを開く。open: true）
  const s: Loose = {
    rows: [{ id: A, name: 'A', usageLogin: true }, { id: B, name: 'B', usageLogin: false }],
    calls: [] as Loose[], hold: new Set<string>(), held: [] as Loose[], loginSeq: 0, fail: {} as Record<string, Error>,
    changes: 0, addEnded: 0, madeDefault: [] as string[],
  };
  s.cmd = (name: string, args?: Loose) => {
    s.calls.push(args === undefined ? { name } : { name, args });
    const d = deferred();
    if (s.fail[name]) { const e = s.fail[name]; delete s.fail[name]; d.reject(e); }
    else if (s.hold.has(name)) s.held.push({ name, ...d });
    else if (name === 'claudeAccounts') d.resolve({ accounts: structuredClone(s.rows), storage: null });
    else if (name === 'claudeLoginStart') d.resolve({ loginId: 'L' + (++s.loginSeq) });
    else if (name === 'saveClaudeAccount') d.resolve({ id: args?.id ?? 'acct-added000000', accounts: structuredClone(s.rows), storage: null });
    else d.resolve({});
    return d.promise;
  };
  s.take = (name: string) => { const i = s.held.findIndex((h: Loose) => h.name === name); expect(i, `待たせた ${name} が無い`).toBeGreaterThanOrEqual(0); return s.held.splice(i, 1)[0]; };
  s.api = createClaudeAccountsStore({
    cmd: s.cmd, openSettings() {}, onChange() { s.changes++; }, onAddEnd() { s.addEnded++; },
    ...(options.defaultId ? { isDefault: (id: string) => id === options.defaultId, makeDefault: (id: string) => { s.madeDefault.push(id); } } : {}),
  });
  render(<ClaudeAccountsPanel store={s.api} />);
  s.q = (selector: string) => document.querySelector<HTMLElement>(selector);
  s.click = async (selector: string) => { const el = s.q(selector); expect(el, `押す物が無い: ${selector}`).toBeTruthy(); fireEvent.click(el!); await settle(); };
  s.type = async (selector: string, value: string) => { const el = s.q(selector); expect(el, `欄が無い: ${selector}`).toBeTruthy(); fireEvent.change(el!, { target: { value } }); await settle(); };
  s.key = async (selector: string, key: string) => { const el = s.q(selector); expect(el, `欄が無い: ${selector}`).toBeTruthy(); fireEvent.keyDown(el!, { key }); await settle(); };
  s.submit = async (selector: string) => { const el = s.q(selector); expect(el, `欄が無い: ${selector}`).toBeTruthy(); fireEvent.submit(el!); await settle(); };
  s.event = async (ev: Loose) => { await act(async () => { s.api.loginEvent(ev); }); await settle(); };
  s.card = (id: string) => {
    const c = s.q(`[data-account="${id}"]`);
    if (!c) return null;
    return { open: c.classList.contains('is-open'), edit: c.classList.contains('is-edit'), flow: Boolean(c.querySelector('[data-flowform]')), body: Boolean(c.querySelector('.mp-body')?.parentElement?.classList.contains('open')), el: c };
  };
  s.sent = () => s.calls.map((c: Loose) => c.name === 'claudeAccounts' ? c.name : [c.name, c.args]);
  s.cancels = () => s.calls.filter((c: Loose) => c.name === 'claudeLoginCancel');
  s.reset = () => { s.calls.length = 0; };
  await go(() => s.api.open());
  return s;
}
// claude.ai にログインし直す流れを A で始め、コードを待つ所まで進める
const fixA = `[data-account="${A}"] .mp-body [data-fix="${A}:lg"]`;
const reissueA = async (s: Loose) => {
  await s.click(fixA);
  await s.event({ loginId: 'L1', phase: 'url', url: 'https://claude.ai/oauth/x' });
};

// ============================================================ 流れごとの並び（origin/main と同じ）
test('追加（claude.ai にログイン）: claudeLoginStart { kind: usage-login, name, open } → claudeLoginCode → 済んだら claudeAccounts', async () => {
  const s = await setup(); s.reset();
  await go(() => s.api.add());   // 一覧の［＋ 接続先を追加］→ 公式
  await s.type('[data-name="new1"]', '新しいアカウント');
  await s.click('[data-account="new1"] [data-fix="new1:lg"]');
  await s.event({ loginId: 'L1', phase: 'url', url: 'https://claude.ai/oauth/x' });
  fireEvent.change(s.q('[data-account="new1"] [data-code]')!, { target: { value: 'code-123' } });
  await s.submit('[data-account="new1"] [data-flowform]');
  s.rows.push({ id: 'acct-cccccccccccc', name: '新しいアカウント', usageLogin: false });
  await s.event({ loginId: 'L1', phase: 'done', accountId: 'acct-cccccccccccc' });
  // origin: startLogin → cmd('claudeLoginStart', { kind, name, open: desktop() })、submitCode → cmd('claudeLoginCode', { loginId, code })、done → load(true)
  expect(s.sent()).toEqual([
    ['claudeLoginStart', { kind: 'usage-login', name: '新しいアカウント', open: true }],
    ['claudeLoginCode', { loginId: 'L1', code: 'code-123' }],
    'claudeAccounts',
  ]);
  expect(s.changes, '済んだら一覧が変わった合図を 1 回').toBe(1);
  expect(s.card('acct-cccccccccccc'), '追加のカードが本物のアカウントになる').toBeTruthy();
  expect(s.card('new2'), '新しい追加のカードが用意される').toBeTruthy();
});

test('claude.ai にログインし直す: claudeLoginStart { kind: usage-login, accountId, open }', async () => {
  const s = await setup(); s.reset();
  await s.click(fixA);
  expect(s.sent()).toEqual([['claudeLoginStart', { kind: 'usage-login', accountId: A, open: true }]]);
});

test('名前の変更: saveClaudeAccount { id, name } → claudeAccounts（保存のあとに一覧が変わった合図）', async () => {
  const s = await setup(); s.reset();
  await s.click(`[data-toggle="${A}"]`);
  await s.type(`[data-name="${A}"]`, 'A2');
  expect(s.changes, '打っている間は合図を出さない').toBe(0);
  await s.click(`[data-toggle="${A}"]`);
  // origin: フォームの submit → cmd('saveClaudeAccount', { id, name }) → load(true)
  expect(s.sent()).toEqual([['saveClaudeAccount', { id: A, name: 'A2' }], 'claudeAccounts']);
  expect(s.changes).toBe(1);
});

test('名前の欄の Enter も同じく保存して閉じ、［編集］へ焦点が戻る', async () => {
  const s = await setup(); s.reset();
  await s.click(`[data-toggle="${A}"]`);
  await s.type(`[data-name="${A}"]`, 'A3');
  await s.key(`[data-name="${A}"]`, 'Enter');
  expect(s.sent()).toEqual([['saveClaudeAccount', { id: A, name: 'A3' }], 'claudeAccounts']);
  expect(s.card(A)!.edit).toBe(false);
  expect(document.activeElement).toBe(s.q(`[data-toggle="${A}"]`));
});

test('削除: deleteClaudeAccount { id } → claudeAccounts（畳んだあとに一覧から外れる）', async () => {
  const s = await setup(); s.reset();
  await s.click(`[data-del="${A}"]`);
  expect(document.activeElement, '確かめの［やめる］へ焦点').toBe(s.q('[data-confirm="no"]'));
  s.rows.shift();
  await s.click('[data-confirm="yes"]');
  expect(s.sent()).toEqual([['deleteClaudeAccount', { id: A }], 'claudeAccounts']);
  expect(s.card(A)).toBeNull();
  expect(s.changes).toBe(1);
});

test('［やめる］: claudeLoginCancel { loginId }', async () => {
  const s = await setup(); await reissueA(s); s.reset();
  await s.click(`[data-account="${A}"] [data-flow="cancel"]`);
  expect(s.sent()).toEqual([['claudeLoginCancel', { loginId: 'L1' }]]);
  expect(s.card(A)!.flow).toBe(false);
});

// ============================================================ 流れを閉じない決まり
test('流れの途中の［完了］・Esc・ほかのカードを開く・面を閉じて開き直す では取り消しを送らず、流れが見えたまま', async () => {
  const s = await setup(); await reissueA(s);
  await s.type(`[data-account="${A}"] [data-code]`, '打ちかけ');
  s.reset();
  await s.click(`[data-toggle="${A}"]`);   // ［完了］
  expect(s.cancels(), '［完了］').toEqual([]);
  expect(s.card(A)!.flow, '［完了］のあとも流れが見える').toBe(true);
  expect(s.card(A)!.edit).toBe(false);
  expect((s.q(`[data-account="${A}"] [data-code]`) as HTMLInputElement).value, '打ちかけのコードが残る').toBe('打ちかけ');
  await s.click(`[data-toggle="${A}"]`);   // ［編集］
  await s.key(`[data-name="${A}"]`, 'Escape');
  expect(s.cancels(), 'Esc').toEqual([]);
  expect(s.card(A)!.flow, 'Esc のあとも流れが見える').toBe(true);
  await s.key(`[data-account="${A}"] [data-code]`, 'Escape');   // 何も開いていなくても流れは止めない
  expect(s.card(A)!.flow).toBe(true);
  await s.click(`[data-toggle="${B}"]`);
  expect(s.cancels(), 'ほかのカードを開く').toEqual([]);
  expect(s.card(A)!.flow, '流れのカードも開いたまま').toBe(true);
  expect(s.card(A)!.body).toBe(true);
  expect(s.card(B)!.edit, 'B も開く（流れの間だけの例外）').toBe(true);
  await go(() => s.api.close());   // カードの［接続先］で畳む
  expect(s.q('#claudeAccountsPanel'), '閉じると何も描かない').toBeNull();
  await go(() => s.api.open());
  expect(s.cancels(), '面を閉じる').toEqual([]);
  expect(s.card(A)!.flow, '開き直すと流れの続きが見える（origin: close は flow に触らず、open で drawFlow）').toBe(true);
  expect(s.calls.some((c: Loose) => c.name === 'saveClaudeAccount'), '名前は変えていないので保存もしない').toBe(false);
});

test('［やめる］で流れが閉じると、開いているのは書き換え中の 1 枚に戻る', async () => {
  const s = await setup(); await reissueA(s);
  await s.click(`[data-toggle="${B}"]`);
  s.reset();
  await s.click(`[data-account="${A}"] [data-flow="cancel"]`);
  expect(s.sent()).toEqual([['claudeLoginCancel', { loginId: 'L1' }]]);
  expect(s.card(A)!.open).toBe(false);
  expect(s.card(B)!.edit).toBe(true);
});

test('別の流れを始めると、前の流れに取り消しを送ってから始める', async () => {
  const s = await setup(); await reissueA(s); s.reset();
  await s.click(`[data-account="${B}"] [data-fix="${B}:lg"]`);
  // origin: startLogin は flow.loginId があり done/error でなければ claudeLoginCancel を待ってから claudeLoginStart
  expect(s.sent()).toEqual([['claudeLoginCancel', { loginId: 'L1' }], ['claudeLoginStart', { kind: 'usage-login', accountId: B, open: true }]]);
  expect(s.card(A)!.open, '止めた流れのカードは閉じる').toBe(false);
});

test('流れのあるアカウントを削除すると、その流れに取り消しを送る', async () => {
  const s = await setup(); await reissueA(s); s.reset();
  await s.click(`[data-del="${A}"]`);
  s.rows.shift();
  await s.click('[data-confirm="yes"]');
  expect(s.sent()).toEqual([['deleteClaudeAccount', { id: A }], ['claudeLoginCancel', { loginId: 'L1' }], 'claudeAccounts']);
  expect(s.card(A)).toBeNull();
});

test('失敗した流れを閉じても取り消しは送らない（origin のエラーの［閉じる］と同じ）', async () => {
  const s = await setup(); await reissueA(s);
  await s.event({ loginId: 'L1', phase: 'error', message: '失敗しました' });
  s.reset();
  await s.click(`[data-account="${A}"] [data-flow="cancel"]`);
  expect(s.sent()).toEqual([]);
});

// ============================================================ 途中の状態
test('応答より先に届いたイベントを、応答が来てから当てる', async () => {
  const s = await setup(); s.hold.add('claudeLoginStart');
  await s.click(fixA);
  await s.event({ loginId: 'L9', phase: 'url', url: 'https://claude.ai/oauth/early' });
  await go(() => s.take('claudeLoginStart').resolve({ loginId: 'L9' }));
  expect(s.card(A)!.flow).toBe(true);
  expect(s.q(`[data-account="${A}"] a`)!.getAttribute('href')).toBe('https://claude.ai/oauth/early');
});

test('古い試みの応答・イベントを、新しい試みに当てない', async () => {
  const s = await setup(); s.hold.add('claudeLoginStart');
  await s.click(fixA);
  await s.click(fixA);   // 応答の前に別の流れ
  await s.click(fixA);   // もう一度
  const [first, second, third] = [s.take('claudeLoginStart'), s.take('claudeLoginStart'), s.take('claudeLoginStart')];
  await go(() => first.reject(new Error('古い失敗')));
  expect(s.card(A)!.el.textContent, '古い失敗を出さない').not.toContain('古い失敗');
  await go(() => second.resolve({ loginId: 'L2' }));
  await s.event({ loginId: 'L2', phase: 'url', url: 'https://claude.ai/oauth/old' });
  await go(() => third.resolve({ loginId: 'L3' }));
  expect(s.card(A)!.flow, '古い応答・イベントで進まない').toBe(false);
  expect(s.q(`[data-slot="flow:${A}:lg"] [data-step="starting"]`), '新しい試みは始まったところ').toBeTruthy();
  await s.event({ loginId: 'L3', phase: 'url', url: 'https://claude.ai/oauth/new' });
  expect(s.q(`[data-slot="flow:${A}:lg"] a`)?.getAttribute('href')).toBe('https://claude.ai/oauth/new');
});

test('失敗のあとの［やり直す］: origin と同じ引数で始め直し、前の試みのイベントは当てない', async () => {
  const s = await setup(); await reissueA(s);
  await s.event({ loginId: 'L1', phase: 'error', message: '失敗しました' });
  expect(document.activeElement, '失敗したら［やり直す］へ焦点').toBe(s.q('[data-flow="retry"]'));
  s.reset(); s.hold.add('claudeLoginStart');
  await s.click(`[data-account="${A}"] [data-flow="retry"]`);
  // origin: startLogin({ kind: flow.kind, accountId: flow.accountId, name: flow.name })。失敗の流れには取り消しを送らない
  expect(s.sent()).toEqual([['claudeLoginStart', { kind: 'usage-login', accountId: A, open: true }]]);
  await s.event({ loginId: 'L1', phase: 'code', message: '' });
  await go(() => s.take('claudeLoginStart').resolve({ loginId: 'L2' }));
  expect(s.q(`[data-slot="flow:${A}:lg"] [data-step="starting"]`), '前の試みのイベントで進まない').toBeTruthy();
});

test('流れの途中の claudeAccountsChanged: 流れと打ちかけのコードが残り、名前は新しくなる', async () => {
  const s = await setup(); await reissueA(s);
  await s.type(`[data-account="${A}"] [data-code]`, '打ちかけ');
  s.rows[0] = { ...s.rows[0], name: 'A（別の窓で変更）' };
  await go(() => s.api.invalidate());
  expect(s.card(A)!.flow).toBe(true);
  expect((s.q(`[data-account="${A}"] [data-code]`) as HTMLInputElement).value).toBe('打ちかけ');
  expect(s.q(`[data-account="${A}"] strong`)!.textContent).toBe('A（別の窓で変更）');
  expect(s.changes, '別の窓の変更では合図を出さない').toBe(0);
});

test('流れの途中で別の窓から削除: 消えたカードに書かず、遅れたイベントで止まらない', async () => {
  const s = await setup(); await reissueA(s);
  s.rows.shift();
  await go(() => s.api.invalidate());
  expect(s.card(A)).toBeNull();
  await s.event({ loginId: 'L1', phase: 'error', message: '失敗しました' });
  await s.event({ loginId: 'L1', phase: 'done' });
  expect(s.card(A), '消えたカードを作り直さない').toBeNull();
  expect(s.card(B)).toBeTruthy();
});

test('済んだ直後（一覧の取り直しの間）もコードの欄は入力できない', async () => {
  const s = await setup(); await reissueA(s);
  s.hold.add('claudeAccounts');
  await s.event({ loginId: 'L1', phase: 'done' });
  const input = s.q(`[data-account="${A}"] [data-code]`) as HTMLInputElement | null;
  expect(input, '取り直しの間はまだ流れの欄がある').toBeTruthy();
  expect(input!.disabled).toBe(true);
  await go(() => s.take('claudeAccounts').resolve({ accounts: structuredClone(s.rows), storage: null }));
  expect(s.card(A)!.flow).toBe(false);
});

// ============================================================ 名前の保存
test('名前を打ちかけてほかのカードを開くと、保存を 1 回だけ送る', async () => {
  const s = await setup(); s.reset();
  await s.click(`[data-toggle="${A}"]`);
  await s.type(`[data-name="${A}"]`, 'A2');
  await s.click(`[data-toggle="${B}"]`);
  await s.click(`[data-toggle="${B}"]`);   // B を［完了］（変えていない）
  expect(s.calls.filter((c: Loose) => c.name === 'saveClaudeAccount').map((c: Loose) => c.args)).toEqual([{ id: A, name: 'A2' }]);
  expect(s.card(B)!.edit).toBe(false);
});

test('切り替えの保存がサーバーで失敗したら、切り替えず誤りを出す（空の名前は戻して切り替える）', async () => {
  const s = await setup(); s.reset();
  s.fail.saveClaudeAccount = new Error('通信できませんでした');
  await s.click(`[data-toggle="${A}"]`);
  await s.type(`[data-name="${A}"]`, 'A2');
  await s.click(`[data-toggle="${B}"]`);
  expect(s.calls.filter((c: Loose) => c.name === 'saveClaudeAccount').length).toBe(1);
  expect(s.card(A)!.edit, '元のカードを開いたまま').toBe(true);
  expect(s.card(B)!.edit, '切り替えない').toBe(false);
  expect(s.card(A)!.el.textContent).toMatch(/通信できませんでした/);
  expect(s.changes).toBe(0);
  await s.type(`[data-name="${A}"]`, '');
  await s.click(`[data-toggle="${B}"]`);
  expect(s.calls.filter((c: Loose) => c.name === 'saveClaudeAccount').length, '空の名前は送らない').toBe(1);
  expect(s.card(B)!.edit).toBe(true);
  expect(s.q(`[data-account="${A}"] strong`)!.textContent).toBe('A');
});

test('［完了］で名前が空・重複なら保存せず、開いたまま誤りを出して名前の欄へ焦点を戻す', async () => {
  const s = await setup(); s.reset();
  await s.click(`[data-toggle="${A}"]`);
  await s.type(`[data-name="${A}"]`, 'B');
  await s.click(`[data-toggle="${A}"]`);
  expect(s.calls.some((c: Loose) => c.name === 'saveClaudeAccount')).toBe(false);
  expect(s.card(A)!.edit).toBe(true);
  expect(s.q(`[data-name="${A}"]`)!.getAttribute('aria-invalid')).toBe('true');
  expect(s.q(`[data-account="${A}"] [role="alert"]`)!.textContent).toBe('accounts.name.duplicate');
  expect(document.activeElement).toBe(s.q(`[data-name="${A}"]`));
  await s.type(`[data-name="${A}"]`, 'B2');
  expect(s.q(`[data-name="${A}"]`)!.getAttribute('aria-invalid'), '打ち直すと誤りが消える').toBeNull();
});

test('新しいカードの発行の失敗: 名前の誤り（code: bad-name）だけ名前の欄、ほかは流れの所に［やり直す］', async () => {
  const s = await setup();
  await go(() => s.api.add());
  await s.type('[data-name="new1"]', 'Z');
  s.fail.claudeLoginStart = Object.assign(new Error('同じ名前があります'), { code: 'bad-name' });
  await s.click('[data-account="new1"] [data-fix="new1:lg"]');
  expect(s.q('[data-account="new1"] [data-name][aria-invalid="true"]'), '名前の欄に出す').toBeTruthy();
  expect(s.q('[data-slot="flow:new1:lg"] [data-flow="retry"]')).toBeNull();
  s.fail.claudeLoginStart = new Error('起動できませんでした');
  await s.click('[data-account="new1"] [data-fix="new1:lg"]');
  expect(s.q('[data-slot="flow:new1:lg"] [data-flow="retry"]'), '流れの所に［やり直す］').toBeTruthy();
  expect(s.q('[data-account="new1"] [data-name][aria-invalid="true"]')).toBeNull();
});

test('追加のカードが登録されたあとの流れも、その行へフォーカスが行く（札の引き継ぎ）', async () => {
  const s = await setup();
  await go(() => s.api.add());
  await s.type('[data-name="new1"]', 'N');
  await s.click('[data-account="new1"] [data-fix="new1:lg"]');
  s.rows.push({ id: 'acct-nnnnnnnnnnnn', name: 'N', usageLogin: false });
  await s.event({ loginId: 'L1', phase: 'done', accountId: 'acct-nnnnnnnnnnnn' });
  await s.click('[data-account="acct-nnnnnnnnnnnn"] .mp-body [data-fix="acct-nnnnnnnnnnnn:lg"]');
  expect(document.activeElement?.getAttribute('data-slot')).toBe('flow:new1:lg');
});

// ============================================================ 画面の決まり（焦点・層・既定の印）
test('追加のカードの［やめる］は閉じて、焦点の行き先を持ち主（onAddEnd）へ渡す', async () => {
  const s = await setup();
  await go(() => s.api.add());
  expect(s.api.adding).toBe(true);
  expect(document.activeElement, '追加のカードは名前の欄から').toBe(s.q('[data-name="new1"]'));
  await s.click('[data-toggle="new1"]');
  expect(s.api.adding).toBe(false);
  expect(s.addEnded).toBe(1);
});

test('Esc は 1 回に 1 層: 削除の確認 → カード。確認を閉じると［削除］へ、カードを閉じると［編集］へ焦点が戻る', async () => {
  const s = await setup();
  await s.click(`[data-toggle="${A}"]`);
  await s.type(`[data-name="${A}"]`, 'A9');
  await s.click(`[data-del="${B}"]`);
  expect(s.q('[data-confirm="yes"]')).toBeTruthy();
  await s.key('[data-confirm="no"]', 'Escape');
  expect(s.q('[data-confirm="yes"]')).toBeNull();
  expect(document.activeElement).toBe(s.q(`[data-del="${B}"]`));
  expect(s.card(A)!.edit, '確認の Esc ではカードを閉じない').toBe(true);
  await s.key(`[data-name="${A}"]`, 'Escape');
  expect(s.card(A)!.edit).toBe(false);
  expect(s.q(`[data-account="${A}"] strong`)!.textContent, 'Esc は名前を戻す').toBe('A');
  expect(s.calls.some((c: Loose) => c.name === 'saveClaudeAccount')).toBe(false);
  expect(document.activeElement).toBe(s.q(`[data-toggle="${A}"]`));
});

test('既定の印と［既定にする］: 既定のカードに印、ほかのカードに［既定にする］（開くと畳む）', async () => {
  const s = await setup({ defaultId: A });
  expect(s.q(`[data-account="${A}"] .def`), '既定の印').toBeTruthy();
  expect(s.q(`[data-account="${B}"] .def`)).toBeNull();
  expect(s.q(`[data-mkdef="${A}"]`)!.parentElement!.parentElement!.classList.contains('open'), '既定のカードには［既定にする］を出さない').toBe(false);
  expect(s.q(`[data-mkdef="${B}"]`)!.parentElement!.parentElement!.classList.contains('open')).toBe(true);
  await s.click(`[data-mkdef="${B}"]`);
  expect(s.madeDefault).toEqual([B]);
  await s.click(`[data-toggle="${B}"]`);
  expect(s.q(`[data-mkdef="${B}"]`)!.parentElement!.parentElement!.classList.contains('open'), '開いたカードでは畳む').toBe(false);
});

test('直すボタン: ログインがまだのカードに［ログイン］、切れたカードに［ログインし直す］、開くと畳む', async () => {
  const s = await setup();
  s.rows[0] = { ...s.rows[0], usageExpired: true };
  await go(() => s.api.invalidate());
  const head = (id: string) => s.q(`[data-account="${id}"] .mp-head .mp-card-actions [data-fix]`);
  expect(head(A)!.textContent).toBe('conn.relogin');
  expect(head(B)!.textContent).toBe('conn.login');
  expect(head(B)!.parentElement!.parentElement!.classList.contains('open')).toBe(true);
  await s.click(`[data-toggle="${B}"]`);
  expect(head(B)!.parentElement!.parentElement!.classList.contains('open'), '開くと畳む').toBe(false);
  expect(head(B)!.textContent, '畳み終わるまで文字を残す').toBe('conn.login');
});

test('open({ usageLogin }): そのアカウントのログインし直しを始め、無ければ一言出す。open({ focus }): ［編集］へ焦点', async () => {
  const s = await setup(); s.reset();
  await go(() => s.api.close());
  await go(() => s.api.open({ usageLogin: A }));
  expect(s.sent()).toEqual(['claudeAccounts', ['claudeLoginStart', { kind: 'usage-login', accountId: A, open: true }]]);
  await go(() => s.api.open({ usageLogin: 'acct-zzzzzzzzzzzz' }));
  expect(s.q('#claudeAccountsPanel > .mp-state')!.textContent).toBe('accounts.loginMissing');
  await go(() => s.api.close());
  await go(() => s.api.open({ focus: B }));
  expect(document.activeElement).toBe(s.q(`[data-toggle="${B}"]`));
});

test('コードが空のまま送ると送らずに誤りを出し、打つと消える。コードの欄へ焦点が戻る', async () => {
  const s = await setup(); await reissueA(s); s.reset();
  await s.submit(`[data-account="${A}"] [data-flowform]`);
  expect(s.sent()).toEqual([]);
  expect(s.q(`[data-account="${A}"] [data-code]`)!.getAttribute('aria-invalid')).toBe('true');
  expect(s.q('[data-slot="cerr"]')!.textContent).toBe('accounts.flow.codeRequired');
  expect(document.activeElement).toBe(s.q(`[data-account="${A}"] [data-code]`));
  await s.type(`[data-account="${A}"] [data-code]`, 'x');
  expect(s.q('[data-slot="cerr"]')!.textContent).toBe('');
});
