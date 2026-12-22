import assert from 'node:assert/strict';
import { makeEnv } from '../lib/window-env.mjs';
import { loadReactView } from '../lib/load-react-view.mjs';
import { createRoot } from 'react-dom/client';
import { setupHeaderUsage, usagePopBounds } from '../../web/header-usage.mjs';
import { createUsageSource } from '../../web/usage.mjs';
import { fmt, t as tr } from '../../web/i18n.mjs';
import { dismissPopup } from '../../web/dismiss-popup.mjs';

export const name = 'header-usage-ui';
export const title = '使用量の入口: 取得中・枠なし・失敗・互換の接続先からも一覧を開く';
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

export default async function(t) {
  const events = {}, entry = { focus() { focused = entry; } }, surface = {};
  const popupDocument = {
    addEventListener(type, fn) { events[type] = fn; },
    removeEventListener(type, fn) { if (events[type] === fn) delete events[type]; },
  };
  let opened = true, focused, max = false, editing = false;
  dismissPopup({ doc: popupDocument,
    isOpen: () => opened, surfaces: () => [surface], opener: entry,
    outside: () => !max, close: () => { opened = false; },
    escape: () => { if (editing) { editing = false; return false; } } });
  const press = path => events.pointerdown({ composedPath: () => path });
  press([surface]); assert.equal(opened, true);
  press([entry]); assert.equal(opened, true);
  max = true; press([]); assert.equal(opened, true);
  max = false; press([]); assert.equal(opened, false); assert.equal(focused, entry);
  opened = true; editing = true;
  events.keydown({ key: 'Escape', isComposing: true }); assert.equal(editing, true);
  events.keydown({ key: 'Escape' }); assert.equal(editing, false); assert.equal(opened, true);
  events.keydown({ key: 'Escape' }); assert.equal(opened, false); assert.equal(focused, entry);
  popupDocument.body = entry; opened = true; press([entry]); assert.equal(opened, false);
  t.ok('共通の閉じ方: 面と入口は除外・大きく表示は外押しを無視・編集と IME を優先・Esc は入口へ戻す', true);
  const { mountHeaderUsage } = await loadReactView(new URL('../../web/ui/composer/HeaderUsage.tsx', import.meta.url));
  const env = makeEnv({ height: 900 });
  const { document, window } = env;
  const chip = document.createElement('button'), pop = document.createElement('div');
  document.body.append(chip, pop);
  chip.hidden = true; pop.hidden = true;
  chip.getBoundingClientRect = () => ({ left: 12, top: 600 });
  Object.defineProperty(document.documentElement, 'clientWidth', { value: 1280 });
  const escape = () => document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
  const initial = { current: deferred(), other: deferred() };
  const replies = new Map(Object.entries(initial).map(([id, task]) => [id, () => task.promise]));
  const source = createUsageSource((_command, args) => replies.get(args.backend ?? args.args.backend)());
  const backends = [{ id: 'current', label: 'Current' }, { id: 'other', label: 'Other' }];
  const quota = used => ({ windows: [{ label: '5h', usedPercent: used,
    resetsAt: new Date(Date.now() + 3600_000).toISOString() }], checkedAt: Date.now() });
  const logins = [];
  const ui = setupHeaderUsage({ $: id => id === 'usageChip' ? chip : pop, source, mount: (...hosts) => mountHeaderUsage(createRoot, ...hosts),
    getBackends: () => backends, onUsageLogin: id => logins.push(id), openSettings() {} });
  const open = () => chip.click();
  const sections = () => pop.querySelectorAll('.usage-agent');
  const unknownChip = () => {
    assert.equal(chip.hidden, false);
    assert.equal(chip.querySelector('.lb').textContent, tr('usage.header.title'));
    assert.equal(chip.querySelector('.pc').textContent, '—');
    assert.equal(chip.querySelector('.usage-mini').children[0].style.width, '0%');
    assert.ok(chip.querySelector('.caret'));
  };
  try {
    ui.show({}); unknownChip();
    ui.show({ backend: 'current' }); unknownChip(); open();
    assert.equal(sections().length, 2);
    assert.equal(pop.querySelector('.usage-other-agents').hasAttribute('open'), false);
    assert.equal(pop.getAttribute('aria-label'), tr('usage.header.title'));
    assert.match(sections()[0].textContent, /Current/);
    assert.ok(sections()[0].textContent.includes(tr('usage.loading')));
    initial.current.reject(new Error('offline')); await tick();
    unknownChip();
    assert.ok(sections()[0].textContent.includes(tr('usage.header.unavailable')));
    const summary = pop.querySelector('.usage-other-agents').querySelector('summary');
    summary.focus();
    assert.ok(!sections()[0].textContent.includes(tr('usage.loading')));
    assert.ok(sections()[1].textContent.includes(tr('usage.loading')));
    initial.other.resolve({ label: 'Other', quota: quota(38) }); await tick();
    assert.equal(document.activeElement, pop.querySelector('.usage-other-agents').querySelector('summary'));
    unknownChip();
    assert.equal(pop.hidden, false);
    assert.match(sections()[1].textContent, /38%/);
    assert.doesNotMatch(chip.textContent, /38%/);
    assert.equal(pop.hidden, false);
    assert.ok(sections()[0].textContent.includes(tr('usage.header.unavailable')));
    assert.ok(!sections()[0].textContent.includes(tr('usage.loading')));
    t.ok('初回取得の失敗でも入口と一覧を保ち、取得済みの別エージェントを確認できる', true);

    replies.set('current', () => Promise.resolve({ label: 'Current', quota: { windows: [] } }));
    ui.turnEnded('current'); await tick(); unknownChip();
    assert.equal(sections().length, 2);
    assert.ok(sections()[0].textContent.includes(tr('usage.header.unavailable')));
    replies.set('current', () => Promise.resolve({ label: 'Current', quota: quota(91) }));
    ui.turnEnded('current'); await tick();
    assert.match(chip.textContent, /91%/);
    replies.set('current', () => Promise.reject(new Error('offline')));
    ui.turnEnded('current'); await tick();
    assert.match(chip.textContent, /91%/);
    assert.ok(chip.classList.contains('dim'));
    t.ok('枠の無い応答後も一覧に残し、取得済みの率は失敗時に保つ', true);

    ui.show({ backend: 'current', endpoint: 'gateway' }); unknownChip();
    assert.ok(sections()[0].textContent.includes(tr('usage.header.endpointUnavailable')));
    assert.doesNotMatch(sections()[0].textContent, /91%/);
    assert.deepEqual([...sections()[0].querySelectorAll('.usage-note')].map(node => node.textContent), [tr('usage.header.endpointUnavailable')]);
    assert.equal(chip.getAttribute('title'), tr('usage.header.endpointUnavailable'));
    assert.match(sections()[1].textContent, /38%/);
    escape();
    assert.equal(pop.hidden, true);
    assert.equal(document.activeElement, chip);
    open(); assert.equal(pop.hidden, false);
    let stopped = true;
    const outside = new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true });
    document.body.addEventListener('pointerdown', () => { stopped = false; }, { once: true });
    document.body.dispatchEvent(outside);
    assert.equal(pop.hidden, true); assert.equal(document.activeElement, chip);
    assert.equal(outside.defaultPrevented, true); assert.equal(stopped, true);
    const click = new window.MouseEvent('click', { bubbles: true, cancelable: true });
    document.body.dispatchEvent(click);
    assert.equal(click.defaultPrevented, true); await tick();
    t.ok('互換の接続先にはサブスクの率を出さず、一覧を開いて Esc・外側で閉じられる', true);

    const otherAgents = () => pop.querySelector('[data-usage-section="agents"]');
    open(); await tick(); otherAgents().querySelector('summary').focus();
    replies.set('current', () => Promise.resolve({ quota: { windows: [], accounts: [
      { label: 'Default', ...quota(63) },
      { label: 'Work', windows: [], needsUsageLogin: true, accountId: 'work' },
    ] } }));
    ui.turnEnded('current'); await tick(); ui.show({ backend: 'current', account: 'work' });
    unknownChip();
    const authorize = sections()[0].querySelector('button');
    assert.ok(authorize);
    assert.equal(document.activeElement, otherAgents().querySelector('summary'));
    authorize.focus();
    ui.show({ backend: 'current' });
    assert.equal(document.activeElement, pop.querySelector('.usage-pop-body'));
    ui.show({ backend: 'current', account: 'work' });
    sections()[0].querySelector('button').click();
    assert.deepEqual(logins, ['work']); assert.equal(pop.hidden, true);
    await tick();
    ui.show({ backend: 'current' });
    assert.match(chip.textContent, /63%/);
    t.ok('未認可は同じ形の札からアカウントの認可へ進める', true);

    // 短い間隔の上限で止まっている枠（Issue #111）。日次・週次が 0% でも、札と一覧に止まっていることと解除の見込みを出す
    const heldUntil = new Date(Date.now() + 3 * 60_000).toISOString();
    replies.set('current', () => Promise.resolve({ label: 'Current', quota: quota(0),
      held: [{ model: 'swe-2-high', account: '', reason: 'recently_limited', until: heldUntil }] }));
    ui.turnEnded('current'); await tick();
    ui.show({ backend: 'current', model: 'swe-2-high' });
    assert.equal(chip.querySelector('.lb').textContent, tr('usage.header.heldLabel'));
    assert.ok(chip.classList.contains('high') && !chip.classList.contains('dim'));
    assert.doesNotMatch(chip.textContent, /0%/);
    assert.match(chip.getAttribute('title'), /swe-2-high/);
    open();
    const heldBox = sections()[0].querySelector('.usage-held');
    assert.ok(heldBox && heldBox.textContent.startsWith('swe-2-high'), sections()[0].textContent);
    escape();
    ui.show({ backend: 'current', model: 'swe-1-6' });
    assert.notEqual(chip.querySelector('.lb').textContent, tr('usage.header.heldLabel'));
    assert.match(chip.textContent, /0%/);
    t.ok('会話の枠が短い上限で止まっていれば、0% の率の代わりに止まっていることを札に出し、一覧に解除の見込みを出す（別のモデルの会話には出さない）', true);

    // 5 時間の枠の上限（モデルを問わないアカウントの枠）。札は枠の名前で出し、「この会話」の一覧は会話のアカウントの枠だけ（2026-10-21、
    // 別のアカウントの枠や「opus」「既定のモデル」が 3 行並んだ）
    const fiveUntil = new Date(Date.now() + 2 * 3600_000).toISOString();
    await tick(); // 前の一覧を開いたときの取り直しが済んでから、返す値を替える
    replies.set('current', () => Promise.resolve({ label: 'Current', quota: quota(0),
      held: [{ model: null, account: '', reason: 'recently_limited', until: fiveUntil, resetsAt: fiveUntil, window: 'five_hour' },
        { model: null, account: 'work', reason: 'recently_limited', until: fiveUntil, resetsAt: null }] }));
    ui.turnEnded('current'); await tick();
    ui.show({ backend: 'current', model: 'opus' });
    assert.equal(chip.querySelector('.lb').textContent, tr('usage.held.windows.five_hour'));
    assert.ok(chip.classList.contains('high'));
    assert.match(chip.getAttribute('title'), new RegExp(tr('usage.held.windows.five_hour')));
    open();
    const fiveBox = sections()[0].querySelector('.usage-held');
    assert.equal(fiveBox.querySelectorAll('p').length, 1, fiveBox.textContent);
    assert.ok(fiveBox.textContent.startsWith(tr('usage.held.allModels')), fiveBox.textContent);
    escape();
    t.ok('5 時間・週の枠の上限は札に枠の名前で出し、「この会話」の一覧には会話のアカウントの枠だけを 1 行で出す', true);
    await tick();
    const cached = { ...quota(91), accountId: 'private', reason: 'timeout', staleSince: Date.now() - 60_000 };
    replies.set('current', () => Promise.resolve({
      label: 'Current', quota: { accounts: [{ ...quota(33), accountId: null }, cached,
        { ...quota(100), accountId: 'work', reason: 'timeout', staleSince: cached.staleSince }] },
      held: [{ model: null, account: 'work', reason: 'recently_limited', until: fiveUntil, window: 'five_hour' }],
    }));
    ui.turnEnded('current'); await tick();
    ui.show({ backend: 'current', account: 'private' });
    assert.match(chip.textContent, /91%/, 'A timeout must not hide a retained account quota');
    assert.ok(chip.classList.contains('dim'));
    const freshNote = tr('usage.header.stale', { when: fmt.relative(cached.staleSince) });
    assert.ok(!chip.getAttribute('title').includes(freshNote));
    open();
    assert.match(sections()[0].textContent, /91%/);
    assert.ok(!sections()[0].textContent.includes(freshNote));
    escape();
    await tick();
    cached.staleSince = Date.now() - 16 * 60_000;
    ui.turnEnded('current'); await tick();
    const staleNote = tr('usage.header.stale', { when: fmt.relative(cached.staleSince) });
    assert.ok(chip.getAttribute('title').includes(staleNote), chip.getAttribute('title'));
    open();
    assert.ok(sections()[0].textContent.includes(staleNote), sections()[0].textContent);
    escape();
    ui.show({ backend: 'current', account: 'work' });
    assert.equal(chip.querySelector('.lb').textContent, tr('usage.held.windows.five_hour'));
    ui.show({ backend: 'current', account: 'missing' }); unknownChip();
    ui.show({ backend: 'other' }); assert.match(chip.textContent, /38%/);
    ui.show({ backend: 'current' });
    assert.match(chip.textContent, /33%/, 'Switching back must restore the CLI account quota');
    t.ok('アカウントごとの時間切れでも前回の値と上限を表示し、切り替え先の枠と混ぜない', true);
    await tick();
    const expired = { label: '5h', usedPercent: 96, resetsAt: new Date(Date.now() - 1000).toISOString() };
    const weekly = { label: 'week', usedPercent: 27, resetsAt: new Date(Date.now() + 7 * 86400_000).toISOString() };
    const staleResult = { label: 'Current', quota: { windows: [expired, weekly] }, held: [] };
    replies.set('current', () => Promise.resolve(staleResult));
    ui.turnEnded('current'); await tick();
    const updating = deferred(); replies.set('current', () => updating.promise);
    open(); await tick();
    assert.match(chip.textContent, /27%/); assert.doesNotMatch(chip.textContent, /96%/);
    assert.ok(sections()[0].textContent.includes(tr('usage.refreshing')));
    assert.equal(sections()[0].querySelector('.v').textContent, '—');
    assert.equal(pop.getAttribute('aria-busy'), 'true');
    assert.ok(pop.querySelector('.usage-refresh-icon'));
    assert.ok(chip.getAttribute('aria-label').includes(tr('usage.header.windowRefreshing', { window: '5h' })));
    updating.reject(new Error('offline')); await tick();
    assert.equal(pop.getAttribute('aria-busy'), 'false');
    assert.equal(pop.querySelector('.rf').getAttribute('aria-disabled'), 'false');
    assert.equal(pop.querySelector('.usage-refresh-icon'), null);
    assert.ok(sections()[0].textContent.includes(tr('usage.refreshFailed')));
    assert.equal(sections()[0].querySelectorAll('.usage-note').length, 0, '失敗理由を重ねて出さない');
    assert.match(chip.textContent, /27%/);
    const fresh = deferred(); replies.set('current', () => fresh.promise);
    const refreshButton = pop.querySelector('.rf');
    refreshButton.focus();
    pop.querySelector('.usage-other-agents').open = true;
    pop.querySelector('.usage-pop-body').scrollTop = 45;
    pop.querySelector('.rf').click(); await tick();
    assert.ok(sections()[0].textContent.includes(tr('usage.refreshing')));
    fresh.resolve({ label: 'Current', quota: { windows: [quota(4).windows[0], weekly] }, held: [] }); await tick();
    assert.equal(sections()[0].querySelector('.v').textContent, '4%');
    assert.equal(pop.getAttribute('aria-busy'), 'false'); assert.match(chip.textContent, /27%/);
    assert.equal(pop.querySelector('.rf'), refreshButton);
    assert.equal(document.activeElement, refreshButton);
    assert.equal(pop.querySelector('.usage-other-agents').hasAttribute('open'), true);
    assert.equal(pop.querySelector('.usage-pop-body').scrollTop, 45);
    const meter = sections()[0].querySelector('.usage-bar');
    assert.equal(meter.getAttribute('role'), 'meter');
    assert.equal(meter.getAttribute('aria-valuenow'), '4');
    assert.ok(meter.getAttribute('aria-description'));
    assert.equal(sections()[0].querySelector('.v').getAttribute('aria-hidden'), 'true');
    t.ok('更新中も更新ボタンとフォーカス・展開・本文のスクロールを保ち、枠の率を一度だけ読み上げる', true);
    replies.set('current', () => Promise.resolve(staleResult));
    ui.turnEnded('current'); await tick();
    assert.ok(sections()[0].textContent.includes(tr('usage.retryWait')));
    assert.equal(pop.querySelector('.usage-refresh-icon'), null);
    assert.doesNotMatch(sections()[0].textContent, /96%/);
    t.ok('リセット後は —・更新中・失敗を区別し、↻ で実測値へ戻す。同じ過去時刻でも回転は止まる', true);
    replies.set('current', () => Promise.resolve({ label: 'Current', quota: { ...quota(64), generation: 1, revision: 9 }, held: [] }));
    ui.turnEnded('current'); await tick(); assert.match(chip.textContent, /64%/);
    replies.set('current', () => Promise.resolve({ label: 'Current', quota: { generation: 2, revision: 1, windows: [], reason: 'no-login' }, held: [] }));
    ui.turnEnded('current'); await tick(); unknownChip();
    assert.equal(sections()[0].querySelector('.v'), null);
    assert.doesNotMatch(sections()[0].textContent, /64%/);
    t.ok('認可や世代が変わった後の空応答へ、前の対象の値を持ち越さない', true);
    const goWindows = [3, 6, 3].map((used, i) => ({ ...quota(used).windows[0], provider: 'opencode-go',
      label: ['Go 5h', 'Go week', 'Go month'][i], minutes: [300, 10080, null][i] }));
    const go = { provider: 'opencode-go', identity: 'go', state: 'ready', windows: goWindows, checkedAt: Date.now() };
    const chat = { provider: 'openai', identity: 'chat', state: 'ready', windows: [{ ...quota(24).windows[0], provider: 'openai', label: 'ChatGPT 5h' }] };
    const sendConnections = async connections => {
      replies.set('current', () => Promise.resolve({ label: 'Current', quota: { connections, windows: connections.flatMap(c => c.windows), generation: 3 }, held: [] }));
      ui.turnEnded('current'); await tick();
    };
    await sendConnections([go, chat]);
    ui.show({ backend: 'current', model: '', models: { '': { resolvesTo: 'opencode-go/kimi-k2.5' } } });
    assert.match(chip.textContent, /6%/); assert.doesNotMatch(chip.textContent, /24%/);
    assert.equal(sections()[0].querySelectorAll('.usage-provider')[0].textContent, 'Go');
    assert.match(sections()[0].querySelector('summary').textContent, /1/);
    ui.show({ backend: 'current', model: 'openai/gpt-6-sol' });
    assert.match(chip.textContent, /24%/);
    assert.equal(sections()[0].querySelectorAll('.usage-provider')[0].textContent, 'ChatGPT');
    ui.show({ backend: 'current', model: 'openrouter/model' }); unknownChip();
    assert.ok(sections()[0].textContent.includes(tr('usage.connection.unavailable')));
    ui.show({ backend: 'current', model: 'opencode-go/kimi-k2.5' });
    for (const [state, key] of [['expired', 'expired'], ['no-login', 'noLogin'], ['not-subscribed', 'notSubscribed'], ['failed', 'failed']]) {
      await sendConnections([{ ...go, state, windows: [], identity: state }]); unknownChip();
      assert.ok(sections()[0].textContent.includes(tr(`usage.connection.${key}`)));
    }
    await sendConnections([{ ...go, state: 'failed', staleSince: Date.now() - 600000 }]);
    assert.match(chip.textContent, /6%/); assert.ok(chip.classList.contains('dim'));
    assert.ok(chip.getAttribute('aria-label').includes(tr('usage.connection.failed')));
    t.ok('Go default resolves provider; current connection leads, others fold, states and stale chip stay distinct', true);

    // ほかのホストの会話: 使用量は手元の PC のものしか読めないので、札も明細も出さない（web/composer/main-controls.mjs）
    ui.open(); assert.equal(pop.hidden, false);
    ui.show({ hidden: true });
    for (let i = 0; i < 5; i++) await tick();
    assert.equal(chip.hidden, true, 'ほかのホストの会話では札を隠す');
    assert.equal(pop.hidden, true, '開いていた明細も閉じる');
    assert.equal(ui.currentPercent(), null);
    assert.equal(ui.hidden(), true);
    ui.show({ backend: 'current', model: 'opencode-go/kimi-k2.5' });
    for (let i = 0; i < 5; i++) await tick();
    assert.equal(chip.hidden, false, '手元の会話に戻ると札を出す');
    assert.equal(ui.hidden(), false);
    t.ok('ほかのホストの会話では使用量の札と明細を隠し、手元の会話に戻ると出す', true);

    const lateBalance = deferred();
    ui.show({ backend: 'current', credits: { key: 'old', balance: () => lateBalance.promise, cost: async () => 1 } });
    ui.show({ backend: 'current', credits: { key: 'new', balance: async () => ({ remaining: 5_740_000, used: 1_260_000, creditsPerUsd: 3 }), cost: async () => 0.01 } });
    ui.open();
    lateBalance.resolve({ remaining: 7_000_000, used: 0 });
    await tick();
    assert.ok(chip.textContent.includes(tr('usage.header.remaining', { amount: '5.74' })));
    assert.equal(ui.currentPercent(), 18);
    assert.ok(pop.textContent.includes(tr('usage.header.conversationCost', { amount: '0.03' })));
    assert.equal(sections().length, 1);
    ui.show({ backend: 'current', credits: { key: 'legacy', balance: async () => ({ remaining: 13_999_999, used: 0 }), cost: async () => 1 } });
    await tick();
    assert.ok(chip.textContent.includes('13.99'));
    assert.ok(pop.textContent.includes(tr('usage.header.costUnknown')));
    ui.show({ hidden: true });
    await tick();
    assert.equal(ui.hidden(), true);
    t.ok('クレジットは前の会話の遅い応答で上書きせず、残高と会話の目安だけを出す', true);

    // 同じ PC の WSL の会話: そのホストの使用量の口（scopeOf）を読む。手元の値は混ぜず、答えられないホストは隠す
    const wslChip = document.createElement('button'), wslPop = document.createElement('div');
    document.body.append(wslChip, wslPop);
    wslChip.getBoundingClientRect = () => ({ left: 12, top: 600 });
    const wslReads = [];
    const ownSource = createUsageSource(() => Promise.resolve({ label: 'Claude', quota: quota(10) }));
    const wslSource = createUsageSource((_command, args) => { wslReads.push(args.backend); return Promise.resolve({ label: 'Claude', quota: quota(70) }); });
    const claude = [{ id: 'claude', label: 'Claude' }];
    const scoped = setupHeaderUsage({ $: () => null, chip: wslChip, pop: wslPop, source: ownSource, managedLifecycle: true,
      mount: (...hosts) => mountHeaderUsage(createRoot, ...hosts), getBackends: () => claude, openSettings() {},
      scopeOf: hostId => hostId === 'wsl' ? { source: wslSource, getBackends: () => claude } : null });
    try {
      scoped.show({ backend: 'claude' });
      for (let i = 0; i < 5; i++) await tick();
      assert.match(wslChip.textContent, /10%/);
      scoped.show({ backend: 'claude', hostId: 'wsl' });
      for (let i = 0; i < 5; i++) await tick();
      assert.match(wslChip.textContent, /70%/, 'WSL の会話はそのホストの使用量');
      assert.deepEqual(wslReads, ['claude']);
      assert.equal(scoped.hidden(), false);
      wslChip.click();
      for (let i = 0; i < 3; i++) await tick();
      assert.equal(wslPop.querySelector('[data-usage-focus="settings"]'), null, '手元の設定の「使用量」へは送らない');
      scoped.show({ backend: 'claude', hostId: 'other' });
      for (let i = 0; i < 5; i++) await tick();
      assert.equal(scoped.hidden(), true, '使用量を読めないホストは隠す');
      scoped.show({ backend: 'claude' });
      for (let i = 0; i < 5; i++) await tick();
      assert.match(wslChip.textContent, /10%/, '手元の会話に戻ると手元の値');
    } finally { scoped.dispose(); }
    t.ok('WSL の会話はそのホストの使用量を出し、読めないホストでは隠す', true);

    const view = { left: 0, top: 0, right: 1280, bottom: 900 };
    assert.deepEqual(usagePopBounds({ left: 648, top: 780 }, { left: 292, right: 806, top: 0 }, view),
      { left: 458, width: 340, bottom: 774, maxHeight: 560 });
    assert.deepEqual(usagePopBounds({ left: 648, top: 235 }, { left: 292, right: 652, top: 0 }, { ...view, bottom: 360 }, 32),
      { left: 304, width: 340, bottom: 229, maxHeight: 189 });
    assert.deepEqual(usagePopBounds({ left: 400, top: 200 }, { left: 292, right: 580, top: 40 }, view),
      { left: 300, width: 272, bottom: 194, maxHeight: 146 });
    assert.equal(usagePopBounds({ left: 400, top: 300 }, { left: 292, right: 806, top: 0 }, { ...view, top: 100, bottom: 450 }).maxHeight, 186);
    t.ok('会話列・上端の帯・表示ビューポートの内側に幅と高さを収める', true);
  } finally {
    ui.dispose();
    await tick();
    env.restore();
  }
}
