// @vitest-environment jsdom
// Claude 以外の公式アカウントの管理の面（AgentAccountsPanel + agent-accounts-store）の試験。
// 旧 tests/unit/agent-accounts-ui.mjs（web/agent-accounts.mjs を偽の DOM で検査）のうち、この面に関わる所を同じ期待で移した。
// 移していない所: main-controls・session-store・auth-expired の検査（面とは別の部品。旧の試験に残る）、composerAccount（web/account-utils.mjs へ移った。親が扱う）
// TODO(親): 旧の試験が使っていた endpointOf（web/agent-connections.mjs）は main-controls の検査だけが使う。import の直しは親が行う
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { readFile } from 'node:fs/promises';
import { useSyncExternalStore } from 'react';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { AgentAccountsPanel } from '../../web/ui/agents/AgentAccountsPanel';
import { createAgentAccountsStore } from '../../web/ui/data/connections/agent-accounts-store.mjs';
import { createAccountRequestCache } from '../../web/account-utils.mjs';
import { t as tr } from '../../web/i18n.mjs';

// jsdom では辞書（web/locales）を読めないので、鍵と値をそのまま並べる（鍵が同じなら文面も同じ）
vi.mock('../../web/i18n.mjs', () => ({
  t: (key: string, values: Record<string, string> = {}) => Object.keys(values).length ? `${key} ${JSON.stringify(values)}` : key,
}));

type Loose = Record<string, any>;
type Call = { verb: string; args: Loose; resolve: (value?: any) => void; reject: (error: Error) => void; promise: Promise<any> };

const deferred = () => { let resolve!: (value?: any) => void, reject!: (error: Error) => void; const promise = new Promise<any>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const account = (id: string, name = id): Loose => ({ id, name, hasCredential: false });

const calls: Call[] = [];
const popups: Loose[] = [];
const changes: string[] = [];
const addEnded: string[] = [];
let autoLists = true;
let rows = new Map<string, Loose[]>();

const cmd = (name: string, { op, args }: { op: string; args: Loose }) => {
  expect(name).toBe('invoke');
  const response = deferred(), verb = op.slice('accounts.'.length);
  calls.push({ verb, args, ...response });
  if (verb === 'list' && autoLists) response.resolve({ accounts: rows.get(args.backend) ?? [] });
  return response.promise;
};

// 面は store の openAgent に従って出し入れする（実際は設定のカードの接続の面が持つ）
function Host({ store }: { store: Loose }) {
  useSyncExternalStore(store.subscribe, () => store.state.version);
  return <AgentAccountsPanel store={store as any} agentId={store.state.openAgent} onAddEnd={() => { addEnded.push('end'); }} />;
}

function fresh() {
  cleanup();
  popups.length = 0; calls.length = 0; changes.length = 0; autoLists = true;
  rows = new Map([['codex', [account('A'), account('B'), account('C')]], ['opencode', [account('O')]]]);
  window.open = (() => { const popup = { location: { href: '' }, closed: 0, close() { this.closed++; } }; popups.push(popup); return popup; }) as any;
  const store = createAgentAccountsStore({ cmd, labelOf: (id: string) => id, onChange: (id: string) => changes.push(id) });
  render(<Host store={store} />);
  return store;
}

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const requests = (verb: string) => calls.filter(c => c.verb === verb);
// React の更新と、store の待ち（setTimeout 0）を流す
async function go(fn: () => void) { await act(async () => { fn(); await tick(); await tick(); }); }
const settle = () => go(() => {});
const card = (id: string) => [...document.querySelectorAll<HTMLElement>('#aaList [data-account]')].find(node => node.dataset.account === id)!;
// カードの本体の操作の組（確かめの［やめる］［削除］は含めない）
const actionsOf = (id: string) => [...card(id).querySelectorAll<HTMLButtonElement>('.mp-head .mp-card-actions button')];
const labels = (id: string) => actionsOf(id).map(b => b.textContent);
const press = (button: Element | undefined | null) => { expect(button).toBeTruthy(); fireEvent.click(button as Element); };
const pressIn = (id: string, text: string) => press(actionsOf(id).find(b => b.textContent === text));
const confirmYes = (id: string) => press(card(id).querySelector('[data-confirm="yes"]'));
const login = async (id: string) => { pressIn(id, tr('conn.login')); await settle(); };
const cancel = async () => { press([...$('aaFlowBody').querySelectorAll('button')].find(b => b.textContent === tr('agentAccounts.cancel'))); await settle(); };
const nameInput = () => $('aaName') as HTMLInputElement;
const typeName = (value: string) => fireEvent.change(nameInput(), { target: { value } });
const beginForm = async (store: Loose, value: string) => { await go(() => store.add()); typeName(value); };
const submit = async () => { fireEvent.submit($('aaForm')); await settle(); };

afterEach(() => cleanup());

test('cancel and same-ID retry serialize; old results and missing/wrong nonce events cannot repaint or close the new popup', async () => {
  const store = fresh(); await go(() => { void store.open('codex'); }); await login('A');
  const old = requests('login')[0], oldPopup = popups[0];
  await go(() => store.authEvent({ backend: 'codex', accountId: 'A', loginId: old.args.attempt, phase: 'url', url: 'https://auth.example.invalid/old' }));
  expect(oldPopup.location.href.endsWith('/old')).toBe(true);
  await cancel();
  await login('A');
  expect(requests('login').length, 'same-ID retry waits for cancellation acknowledgment').toBe(1);
  requests('cancel')[0].resolve({ cancelled: true }); await settle();
  const current = requests('login')[1], currentPopup = popups[1];
  expect(old.args.attempt).not.toBe(current.args.attempt);
  expect(requests('cancel')[0].args.attempt).toBe(old.args.attempt);
  old.reject(new Error('old login failed')); await settle();
  await go(() => store.authEvent({ backend: 'codex', accountId: 'A', phase: 'url', url: 'https://auth.example.invalid/missing-nonce' }));
  await go(() => store.authEvent({ backend: 'codex', accountId: 'A', loginId: old.args.attempt, phase: 'url', url: 'https://auth.example.invalid/stale' }));
  expect(currentPopup.location.href).toBe(''); expect(currentPopup.closed).toBe(0);
  expect($('aaFlowBody').textContent).toContain(tr('agentAccounts.flow.starting'));
  await go(() => store.authEvent({ backend: 'codex', accountId: 'A', loginId: current.args.attempt, phase: 'url', url: 'https://auth.example.invalid/current' }));
  expect(currentPopup.location.href.endsWith('/current')).toBe(true);
  current.resolve({ label: 'new identity' }); await settle();
  // 済んだ流れは「ログインしました」の一言だけ。ログインした名前（メール）はカードの状態の行に出る
  expect($('aaFlowBody').textContent).toContain(tr('conn.loggedInNote'));
});

test('overlapping A-to-B-to-C cancellation starts only C; an already committed old login updates only its backend cache', async () => {
  const store = fresh(); await go(() => { void store.open('codex'); }); await login('A');
  const old = requests('login')[0];
  await login('B'); await login('C');
  expect(requests('login').length).toBe(1);
  await go(() => { void store.open('codex'); });
  requests('cancel')[0].resolve({ cancelled: false }); await settle();
  expect(requests('login').map(r => r.args.id)).toEqual(['A', 'C']);
  expect(popups[1].closed).toBeGreaterThan(0); expect(popups[2].closed).toBe(0);
  old.resolve({ label: 'old success' }); await settle();
  expect($('aaFlowTitle').textContent).toContain('C'); expect(popups[2].closed).toBe(0);
  requests('login')[1].resolve({ label: 'C done' }); await settle();
});

test('backend changes cancel before dispatch, and old backend login completion cannot repaint the new flow', async () => {
  const store = fresh(); await go(() => { void store.open('codex'); }); await login('A');
  const old = requests('login')[0];
  await go(() => { void store.open('opencode'); }); await login('O');
  expect(requests('login').length).toBe(1);
  requests('cancel')[0].resolve({ cancelled: true }); await settle();
  old.resolve({ label: 'old backend identity' }); await settle();
  expect(store.openAgent).toBe('opencode'); expect($('aaFlowTitle').textContent).toContain('O');
  expect(popups[1].closed).toBe(0); expect(requests('list').at(-1)!.args.backend).toBe('codex');
  const current = requests('login')[1];
  await go(() => store.authEvent({ backend: 'codex', accountId: 'O', loginId: current.args.attempt, phase: 'url', url: 'https://auth.example.invalid/wrong-backend' }));
  expect(popups[1].location.href).toBe('');
  current.resolve({ label: 'O' }); await settle();
});

test('a failed cancellation retains attempt ownership and must be retried before another login can start', async () => {
  const store = fresh(); await go(() => { void store.open('codex'); }); await login('A');
  await cancel(); requests('cancel')[0].reject(new Error('cancel failed')); await settle();
  expect($('aaState').textContent).toContain('cancel failed');
  await login('A');
  expect(requests('login').length).toBe(1); expect(requests('cancel').length).toBe(2);
  requests('cancel')[1].resolve({ cancelled: true }); await settle();
  requests('login')[0].reject(new Error('cancelled old attempt')); requests('login')[1].resolve({ label: 'A' }); await settle();
});

test('older panel-open response cannot repaint or reset another backend view', async () => {
  const store = fresh(); autoLists = false;
  let openingA!: Promise<void>, openingB!: Promise<void>;
  await go(() => { openingA = store.open('codex'); });
  await go(() => { openingB = store.open('opencode'); });
  requests('list')[1].resolve({ accounts: [account('O')] }); await act(async () => { await openingB; });
  await beginForm(store, 'keep B form');
  requests('list')[0].resolve({ accounts: [account('A')] }); await act(async () => { await openingA; });
  expect(store.openAgent).toBe('opencode');
  expect(nameInput().value).toBe('keep B form'); expect($('aaForm').hidden).toBe(false);
  expect($('aaList').querySelector('strong')!.textContent).toBe('O');
});

for (const action of ['create', 'rename', 'remove']) {
  test(`delayed ${action} refreshes its original backend and preserves the new view's form without starting a hidden login`, async () => {
    const store = fresh(); await go(() => { void store.open('codex'); });
    if (action === 'remove') {
      pressIn('A', tr('conn.delete')); confirmYes('A');
    } else {
      if (action === 'rename') pressIn('A', tr('conn.edit')); else await beginForm(store, 'new A');
      typeName('changed A'); fireEvent.submit($('aaForm'));
    }
    await settle();
    await go(() => { void store.open('opencode'); }); await beginForm(store, 'keep O');
    requests(action)[0].resolve({ id: 'new-A', name: 'changed A' }); await settle();
    expect(nameInput().value).toBe('keep O'); expect($('aaForm').hidden).toBe(false);
    expect(requests('login').length).toBe(0);
    expect(requests('list').at(-1)!.args.backend).toBe('codex');
    expect(changes).toEqual(['codex']);
  });
}

test('refused deletion preserves visible login status and exposes the deletion error', async () => {
  const store = fresh(); await go(() => { void store.open('codex'); }); await login('A');
  pressIn('A', tr('conn.delete')); confirmYes('A');
  requests('remove')[0].reject(new Error('account busy')); await settle();
  expect($('aaFlow').hidden).toBe(false); expect($('aaFlowTitle').textContent).toContain('A');
  expect($('aaState').textContent).toContain('account busy');
  requests('login')[0].resolve({ label: 'A' }); await settle();
});

test('old and invalidated list responses cannot restore deleted accounts or stale credential flags', async () => {
  const store = fresh(); autoLists = false;
  const old = store.load('codex', true); await tick();
  const newer = store.load('codex', true); await tick();
  requests('list')[1].resolve({ accounts: [{ ...account('A'), hasCredential: true }] }); await newer;
  requests('list')[0].resolve({ accounts: [account('deleted')] }); await old;
  expect(store.list('codex').map((a: Loose) => a.id)).toEqual(['A']); expect(store.list('codex')[0].hasCredential).toBe(true);
  const pending = store.load('codex', true); await tick(); store.invalidate();
  requests('list')[2].resolve({ accounts: [account('invalidated')] }); await pending;
  expect(store.list('codex')).toEqual([]);
});

test('model-cache generations reject stale success/error writes and preserve newer in-flight requests', async () => {
  const reads: Array<Loose> = [];
  const cache = createAccountRequestCache({ read: (key: string) => { const value = deferred(); reads.push({ key, ...value }); return value.promise; } });
  const old = cache.get('codex:A'); await tick(); cache.invalidate();
  const current = cache.get('codex:A', { force: true }); await tick();
  reads[1].resolve({ models: ['current'] }); await current;
  reads[0].reject(new Error('stale model request')); await old;
  expect(cache.cache.get('codex:A')).toEqual({ models: ['current'] });
  const one = cache.get('codex:A', { force: true }); await tick();
  const two = cache.get('codex:A', { force: true }); await tick();
  reads[2].reject(new Error('older failed')); await tick();
  const shared = cache.get('codex:A', { force: false });
  reads[3].resolve({ models: ['newer'] }); await Promise.all([one, two, shared]);
  expect(reads.length).toBe(4); expect(cache.cache.get('codex:A')).toEqual({ models: ['newer'] });
});

test('adding an account opens the name form at once for every agent, Antigravity included (no notice modal)', async () => {
  for (const id of ['codex', 'antigravity']) {
    const store = fresh(); await go(() => { void store.open(id); });
    await go(() => store.add());
    expect($('aaForm').hidden, `${id}: the name form opens at once`).toBe(false);
    expect($('agentAccountsPanel').querySelector('dialog'), `${id}: no modal in between`).toBeNull();
    expect(requests('create').length).toBe(0);
  }
});

test('a message-only login step shows the message and cancel (no link, no empty command), and a later URL still becomes a link', async () => {
  const store = fresh(); await go(() => { void store.open('codex'); }); await login('A');
  const current = requests('login')[0];
  await go(() => store.authEvent({ backend: 'codex', accountId: 'A', loginId: current.args.attempt, phase: 'url', message: 'Sign in to Google in your browser' }));
  expect($('aaFlowBody').textContent).toContain('Sign in to Google in your browser');
  expect($('aaFlowBody').querySelectorAll('code').length, 'no empty command line').toBe(0);
  expect($('aaFlowBody').querySelectorAll('a').length, 'no link without a URL').toBe(0);
  expect([...$('aaFlowBody').querySelectorAll('button')].some(b => b.textContent === tr('agentAccounts.cancel')), 'the cancel button stays').toBe(true);
  await go(() => store.authEvent({ backend: 'codex', accountId: 'A', loginId: current.args.attempt, phase: 'url', url: 'https://accounts.example.invalid/x', message: 'Sign in' }));
  expect($('aaFlowBody').querySelectorAll('a').length, 'a later https URL upgrades the step to a link').toBe(1);
  current.resolve({ label: 'A' }); await settle();
});

test('Antigravity stop messages exist in ja/en and a logged-out account keeps the same login button as the other agents', async () => {
  // 3 つの止め方（server.json の文面）が ja・en の両方にあり、ログインが要るときは［ログインする］の道が出る
  for (const lang of ['ja', 'en']) {
    const dict = JSON.parse(await readFile(path.resolve(process.cwd(), 'web/locales', lang, 'server.json'), 'utf8'));
    const a = dict.antigravity.accounts;
    expect(a.fileStorageUnsupported && a.appDataUnreachable && a.loginTokenMissing, `${lang}: Antigravity account stop messages`).toBeTruthy();
    expect(/\{\{agent\}\}/.test(dict.accounts.backend.notLoggedIn), `${lang}: notLoggedIn names the agent`).toBe(true);
  }
  const store = fresh(); rows.set('antigravity', [account('G'), { ...account('H'), hasCredential: true }]);
  await go(() => { void store.open('antigravity'); });
  expect(labels('G'), 'a logged-out Antigravity account offers the login button').toContain(tr('conn.login'));
  expect(labels('H'), 'a logged-in one does not').not.toContain(tr('conn.login'));
});

// ---- 以下は旧の試験にはなかった、面の見た目と焦点の確かめ（旧 DOM の挙動の写し）
test('the form: add title, name required, edit title, Escape cancels, and focus returns to the right place', async () => {
  const store = fresh(); addEnded.length = 0;
  await go(() => { void store.open('codex'); });
  await go(() => store.add());
  expect($('aaFormTitle').textContent).toBe(tr('agentAccounts.form.addTitle', { agent: 'codex' }));
  expect($('aaSubmit').textContent).toBe(tr('agentAccounts.form.addAndLogin'));
  expect(document.activeElement).toBe(nameInput());
  fireEvent.submit($('aaForm')); await settle();
  expect($('aaFormState').textContent).toBe(tr('agentAccounts.form.nameRequired'));
  fireEvent.keyDown($('aaForm'), { key: 'Escape' }); await settle();
  expect($('aaForm').hidden).toBe(true); expect(addEnded.length, 'cancelling an add calls onAddEnd').toBe(1);
  pressIn('B', tr('conn.edit'));
  expect($('aaFormTitle').textContent).toBe(tr('agentAccounts.form.editTitle', { name: 'B' }));
  expect(nameInput().value).toBe('B'); expect($('aaSubmit').textContent).toBe(tr('agentAccounts.form.save'));
  press($('aaCancel')); await settle();
  expect($('aaForm').hidden).toBe(true);
  expect(document.activeElement).toBe(actionsOf('B')[0]);
});
