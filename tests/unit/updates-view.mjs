// 設定 › バージョンと更新の画面（web/updates.mjs）: スイッチは操作中も disabled にせず（キーボードの居場所を保つ）押しだけ無視する・
// 状態の 1 行は role と aria-live を一緒に替える・進みの通知で一覧が外れても前の一覧を保つ（DOM の代役）
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { loadReactView } from '../lib/load-react-view.mjs';
import { makeEnv } from '../lib/window-env.mjs';
import { t as translate } from '../../web/i18n.mjs';
import { createUpdateSettings } from '../../web/ui/data/update-settings.mjs';

export const name = 'updates-view';
export const title = '設定 › バージョンと更新の画面: スイッチは操作中も disabled にしない・押しは無視する・α 版はダイアログで確かめてから・role と aria-live を揃える・進みの通知で一覧を保つ';

// 自動の確認とダウンロードは常にオンで、画面に残る切り替えは配布チャネル（正式版・ベータ）だけ
const SWITCHES = ['updateStable', 'updateBeta'];
const base = { version: '1.0.0', enabled: true, phase: 'current', autoCheck: true, autoDownload: true, channel: 'stable', lastChecked: null, releases: [] };
const walk = (n, fn) => { fn(n); for (const c of n.children ?? []) walk(c, fn); };
const found = (root, sel) => { const out = []; walk(root, n => { if (n.matches?.(sel)) out.push(n); }); return out; };

/** 案内を閉じる: 数えるのは、その時に描いていて、文が見えている行き先だけ（本物の部品を描き、押す） */
async function checkRowsClosing(t, env, desktop) {
  const { UpdateNotices } = await loadReactView(new URL('../../web/ui/conversation-support/UpdateNotices.tsx', import.meta.url));
  const { document } = env;
  const [host, rowsHost, cover] = Array.from({ length: 3 }, () => document.body.appendChild(document.createElement('div')));
  const root = createRoot(host);
  const text = () => document.getElementById('rowsPrivacyNoticeText');
  const close = () => flushSync(() => document.getElementById('dismissRowsPrivacy').click());
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
  const writes = [];
  let latest, covered = false;
  document.hasFocus = () => true;
  document.elementFromPoint = () => (covered ? cover : text());
  const source = createUpdateSettings({ desktop: { update: desktop.update }, open() {}, lock() {}, hasUpdate() {}, focusSettings() {},
    presentNotices: view => { latest = view; }, rowsPrivacy: { openLink() {}, shown: async destinations => { writes.push(destinations); } } });
  const paint = () => flushSync(() => root.render(createElement(UpdateNotices, { ...latest, rowsHost })));
  try {
    await settle();
    source.setRowsNotice(['relay']);
    paint();
    const drawn = text().textContent;
    source.setRowsNotice(['relay', 'plus-user']);
    t.ok('Closing the rows notice: the drawn text is still the relay one when Plus connects', latest.rows.text.includes('Pleiad Plus') && text().textContent === drawn && !drawn.includes('Pleiad Plus'));
    close();
    await settle();
    t.ok('Closing the rows notice before it is redrawn records only the destination that was drawn', JSON.stringify(writes) === '[["relay"]]', JSON.stringify(writes));
    t.ok('Closing the rows notice: the destination that was not drawn gets its own notice', latest.rows.visible && latest.rows.unseen && latest.rows.text.includes('Pleiad Plus') && !latest.rows.text.includes('自分の中継サーバー'), JSON.stringify(latest.rows));
    paint();
    covered = true;
    close();
    await settle();
    t.ok('Closing the rows notice while its text is covered records nothing', writes.length === 1 && !latest.rows.visible, JSON.stringify(writes));
  } finally {
    flushSync(() => root.unmount());
    source.dispose();
    delete document.hasFocus;
    delete document.elementFromPoint;
    for (const node of [host, rowsHost, cover]) node.remove();
  }
}

export default async function (t) {
  const { UpdateSettings } = await loadReactView(new URL('../../web/ui/frame/settings/UpdateSettings.tsx', import.meta.url));
  const env = makeEnv();
  // α 版の確かめのダイアログ（共通の Dialog）が使う。jsdom には modal の dialog が無い
  env.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  env.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const savedElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
  Object.defineProperty(globalThis, 'HTMLElement', { value: env.window.HTMLElement, configurable: true });
  const host = env.side;
  const root = createRoot(host);
  const oldFetch = globalThis.fetch;
  let push, release, notices, next = base, refuse = null;
  const calls = [], opened = [], rowsShownWrites = [];
  let rowsSaved = true;
  const desktop = {
    onUpdate: fn => { push = state => flushSync(() => fn(state)); },
    update: (name, value) => {
      calls.push([name, value]);
      if (refuse) { const error = refuse; refuse = null; return Promise.reject(error); }
      return name === 'status' ? Promise.resolve(base) : new Promise(resolve => { release = () => resolve(next); });
    },
  };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ version: '1.0.0', releases: [] }) });
  const source = createUpdateSettings({ desktop, open() {}, lock() {}, hasUpdate() {}, focusSettings() {}, presentNotices: view => { notices = view; },
    rowsPrivacy: { openLink() {}, shown: async destinations => { rowsShownWrites.push(destinations); if (!rowsSaved) throw new Error('not connected'); } },
    openConversation: sessionId => opened.push(sessionId) });
  const click = node => flushSync(() => node.click());
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
    flushSync(() => {});
  };
  try {
    flushSync(() => root.render(createElement(UpdateSettings, { source, t: translate })));
    await settle();
    const nodes = {
      appVersion: host.querySelector('.t-ver'),
      releaseHistory: host.querySelector('.t-sec:not(.t-exp)'),
      updateStatusRow: host.querySelector('.t-status'),
      updateStable: host.querySelector('[data-channel="stable"]'),
      updateBeta: host.querySelector('[data-channel="beta"]'),
      channelRow: host.querySelector('.t-prefs .rm-mrow'),
    };
    t.ok('The channel is a pair of buttons, not a switch', nodes.updateStable && nodes.updateBeta && host.querySelectorAll('.t-prefs [role="switch"]').length === 0);
    t.ok('Stable is the pressed one at first', nodes.updateStable.getAttribute('aria-pressed') === 'true' && nodes.updateBeta.getAttribute('aria-pressed') === 'false');
    t.ok('The first status is painted', nodes.appVersion.textContent === 'Pleiad 1.0.0' && calls[0]?.[0] === 'status');

    // ---- 一覧の行のプライバシー案内: 書いたあとに行き先が空になっても、閉じるまでは残す
    t.ok('Rows notice: nothing is shown before a destination arrives', notices.rows.visible === false);
    source.setRowsNotice(['relay']);
    t.ok('Rows notice: a connected destination shows the notice', notices.rows.visible === true && notices.rows.text.includes('自分の中継サーバー'));
    t.ok('Rows notice: the window is asked to watch until it is seen', notices.rows.unseen === true);
    notices.onRowsShown(notices.rows.targets);
    await settle();
    t.ok('Rows notice: appearing writes only the displayed destination', rowsShownWrites.length === 1 && rowsShownWrites[0].join() === 'relay' && notices.rows.unseen === false);
    source.setRowsNotice(['plus-user']);
    t.ok('Rows notice: a destination that connects later is added to the same notice', notices.rows.visible === true && notices.rows.text.includes('Pleiad Plus') && notices.rows.text.includes('自分の中継サーバー'));
    rowsSaved = false;
    notices.onRowsShown(notices.rows.targets);
    await settle();
    t.ok('Rows notice: only the newly displayed destination is written the second time', rowsShownWrites.length === 2 && rowsShownWrites[1].join() === 'plus-user', JSON.stringify(rowsShownWrites));
    rowsSaved = true;
    source.setRowsNotice(['plus-user']);
    await settle();
    t.ok('Rows notice: a failed write is tried again when the status arrives after reconnecting', rowsShownWrites.length === 3 && rowsShownWrites[2].join() === 'plus-user', JSON.stringify(rowsShownWrites));
    source.setRowsNotice([]);
    t.ok('Rows notice: an empty status after the write does not hide it', notices.rows.visible === true);
    notices.onRowsShown(notices.rows.targets);
    await settle();
    t.ok('Rows notice: showing the same notice again does not write twice', rowsShownWrites.length === 3);
    notices.onRowsDismiss(notices.rows.targets);
    t.ok('Rows notice: the close button hides it', notices.rows.visible === false);
    await checkRowsClosing(t, env, desktop);

    // ---- スイッチ: 押している間は止まって見えるが、disabled にはしない（居場所が外れない）
    const beta = nodes.updateBeta;
    t.ok('Idle switches are enabled', SWITCHES.every(id => nodes[id].getAttribute('aria-disabled') === 'false' && !nodes[id].disabled));
    next = { ...base, channel: 'beta' };
    click(beta);
    t.ok('A switch pressed shows the busy state with aria-disabled and stays focusable', SWITCHES.every(id => nodes[id].getAttribute('aria-disabled') === 'true' && !nodes[id].disabled));
    t.ok('The rows are dimmed while it saves', nodes.channelRow.classList.contains('off'));
    click(nodes.updateBeta); click(nodes.updateStable);
    t.ok('Presses during the round trip are ignored', calls.filter(c => c[0] === 'preferences').length === 1);
    release();
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
    t.ok('After the save the switches are usable again and show the new value', SWITCHES.every(id => nodes[id].getAttribute('aria-disabled') === 'false') && beta.getAttribute('aria-pressed') === 'true');
    t.ok('The saved preferences carry the toggled channel', calls.find(c => c[0] === 'preferences')?.[1]?.channel === 'beta');

    // ダウンロード済みの待機中もスイッチを操作でき、クリックで preferences を送る
    const dlState = { ...base, phase: 'downloaded', target: '1.1.0' };
    source.setPageOpen(false);
    push(dlState);
    t.ok('Downloaded: the conversation shows the ready prompt and can defer it', notices.prompt.visible && !notices.prompt.progressing);

    // ---- 更新の前の知らせ（docs/specs/host.md）: running のターンの updateStops を数え、文字ではなく印（ラベルは読み上げと title）で出す
    t.ok('Update stops: nothing is flagged without running turns that would stop', notices.prompt.stops === '');
    source.setRunningTurns([{ sessionId: 'a', updateStops: 'unheld' }, { sessionId: 'b' }, { sessionId: 'c', updateStops: 'card' }]);
    const turnsLabel = translate('updates.stopsTurns', { count: 2 });
    t.ok('Update stops: turns that would stop are counted into the prompt label', notices.prompt.stops === turnsLabel && turnsLabel !== 'updates.stopsTurns');
    source.setRunningTurns([{ sessionId: 'a', updateStops: 'truncated' }, { sessionId: 'c', updateStops: 'card' }]);
    const truncatedLabel = translate('updates.stopsTruncated', { count: 1 });
    t.ok('Update stops: a truncated record wins the label (it cannot be fixed by waiting for a reconnect)', notices.prompt.stops === truncatedLabel && truncatedLabel !== turnsLabel);
    const serverStops = { count: 2, truncated: 0, reasons: [
      { id: 'approvals', count: 1, sessionIds: ['a'] },
      { id: 'background', count: 1, sessionIds: ['b'] },
    ] };
    flushSync(() => source.setRunningTurns([], serverStops));
    const serverLabel = `${translate('updates.stopsApprovals', { count: 1 })} / ${translate('updates.stopsBackground', { count: 1 })}`;
    t.ok('Update stops: server-side prenotice reasons are shown before install (approvals and background work)', notices.prompt.stops === serverLabel,
      `${notices.prompt.stops} != ${serverLabel}`);
    flushSync(() => source.setRunningTurns([{ sessionId: 'a', updateStops: 'truncated' }, { sessionId: 'c', updateStops: 'card' }]));
    const present = notices;
    source.setRunningTurns([{ sessionId: 'c', updateStops: 'card' }, { sessionId: 'a', updateStops: 'truncated' }]);
    t.ok('Update stops: the same counts do not repaint', notices === present);
    notices.onLater();
    t.ok('The defer action hides the ready prompt', !notices.prompt.visible);
    source.setPageOpen(true);
    await settle();
    const icon = host.querySelector('#updateStops');
    t.ok('Update stops: the settings page shows an icon beside the install button with the label for screen readers',
      icon?.getAttribute('role') === 'img' && icon.getAttribute('aria-label') === truncatedLabel && icon.getAttribute('title') === truncatedLabel
      && icon.closest('.t-acts') && !icon.textContent.trim());
    flushSync(() => source.setRunningTurns([]));
    t.ok('Update stops: the icon goes away when nothing would stop', !host.querySelector('#updateStops') && notices.prompt.stops === '');
    const beforeDl = calls.length;
    t.ok('Downloaded: all switches are enabled and rows are not dimmed', SWITCHES.every(id => nodes[id].getAttribute('aria-disabled') === 'false' && !nodes[id].disabled) && !nodes.channelRow.classList.contains('off'));
    next = { ...base, phase: 'idle', target: null, channel: 'beta', autoDownload: true };
    click(nodes.updateBeta);
    t.ok('Downloaded: clicking beta sends preferences with channel beta', calls.length === beforeDl + 1 && calls.at(-1)?.[0] === 'preferences' && calls.at(-1)?.[1]?.channel === 'beta');
    release();
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
    t.ok('Downloaded: after switching channel, beta is checked and switches remain enabled', SWITCHES.every(id => nodes[id].getAttribute('aria-disabled') === 'false') && nodes.updateBeta.getAttribute('aria-pressed') === 'true');

    // checking / downloading / installing 中は aria-disabled="true"・親に .off・押しを無視
    for (const lockedPhase of ['checking', 'downloading', 'installing']) {
      push({ ...base, phase: lockedPhase, target: '1.1.0', progress: lockedPhase === 'downloading' ? 40 : null });
      const before = calls.length;
      t.ok(`${lockedPhase}: switches are aria-disabled and rows have .off`, SWITCHES.every(id => nodes[id].getAttribute('aria-disabled') === 'true' && !nodes[id].disabled) && nodes.channelRow.classList.contains('off'));
      click(nodes.updateBeta);
      t.ok(`${lockedPhase}: a press does nothing`, calls.length === before);
    }
    const beforeIdle = calls.length;
    push(base);
    t.ok('Back to idle: rows drop .off and switches re-enable', SWITCHES.every(id => nodes[id].getAttribute('aria-disabled') === 'false') && !nodes.channelRow.classList.contains('off'));
    next = { ...base, channel: 'beta' };
    click(nodes.updateBeta);
    t.ok('Back to idle: a press saves again', calls.length === beforeIdle + 1);
    release?.();
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));

    // ---- α 版を受け取る: オンは確かめのダイアログから（閉じたら何も変えない）、オフは確かめず先行版に戻る
    push({ ...base, channel: 'beta' });
    const alphaSwitch = host.querySelector('.t-exp [role="switch"]');
    const dialog = () => env.document.querySelector('#alphaConfirm');
    const saved = () => calls.filter(c => c[0] === 'preferences').length;
    t.ok('The alpha switch sits under its own heading and is off on beta', alphaSwitch?.getAttribute('aria-label') === translate('settings.updates.alpha')
      && alphaSwitch.closest('.t-exp')?.querySelector('h3')?.textContent === translate('settings.updates.experimental') && alphaSwitch.getAttribute('aria-checked') === 'false');
    let before = saved();
    click(alphaSwitch);
    t.ok('Turning alpha on opens the dialog and saves nothing yet', dialog()?.open === true && saved() === before);
    const lines = [...dialog().querySelectorAll('.confirm-dialog-message')].map(n => n.textContent);
    t.ok('The dialog says it is unstable, how leaving works, that data stays readable, and asks for reports',
      ['unstable', 'leave', 'data', 'report'].every(key => lines.includes(translate(`settings.updates.alphaConfirm.${key}`)))
      && dialog().querySelector('button[type="submit"]').textContent === translate('settings.updates.alphaConfirm.accept'));
    click(dialog().querySelector('.dialog-close'));
    t.ok('Closing the dialog changes nothing', !dialog() && saved() === before && alphaSwitch.getAttribute('aria-checked') === 'false');
    click(alphaSwitch);
    next = { ...base, channel: 'alpha' };
    click(dialog().querySelector('button[type="submit"]'));
    t.ok('Accepting saves the alpha channel and closes the dialog', !dialog() && saved() === before + 1 && calls.at(-1)?.[1]?.channel === 'alpha');
    release();
    await settle();
    t.ok('On alpha the alpha switch is on and the beta button stays pressed', alphaSwitch.getAttribute('aria-checked') === 'true' && nodes.updateBeta.getAttribute('aria-pressed') === 'true');
    before = saved();
    next = { ...base, channel: 'beta' };
    click(alphaSwitch);
    t.ok('Turning alpha off asks nothing and goes back to prereleases', !dialog() && saved() === before + 1 && calls.at(-1)?.[1]?.channel === 'beta');
    release();
    await settle();
    t.ok('After leaving alpha the beta button stays pressed', alphaSwitch.getAttribute('aria-checked') === 'false' && nodes.updateBeta.getAttribute('aria-pressed') === 'true');
    push({ ...base, channel: 'alpha' });
    next = { ...base, channel: 'stable' };
    click(nodes.updateStable);
    t.ok('Choosing stable while on alpha goes to stable', calls.at(-1)?.[1]?.channel === 'stable' && !dialog());
    release();
    await settle();

    // ---- 状態の 1 行: 失敗は alert + assertive、ふだんは status + polite
    const row = nodes.updateStatusRow;
    push({ ...base, phase: 'error', error: '確認できませんでした' });
    t.ok('A failure is an alert with assertive live region', row.getAttribute('role') === 'alert' && row.getAttribute('aria-live') === 'assertive');
    push({ ...base, phase: 'current' });
    t.ok('Back to normal it is a status with a polite live region', row.getAttribute('role') === 'status' && row.getAttribute('aria-live') === 'polite');

    // ---- 進みの通知で一覧が外れても、前の一覧を保つ
    const rel = { version: '1.1.0', date: '2026-11-01', title: '新しい版', body: '本文' };
    push({ ...base, phase: 'available', target: '1.1.0', releases: [rel] });
    const heads = () => found(nodes.releaseHistory, '.rn-head').length;
    t.ok('An offered update lists its notes', heads() >= 1 && found(nodes.releaseHistory, '.rn-gh').length >= 1);
    const progress = { ...base, phase: 'downloading', target: '1.1.0', progress: 40 };
    delete progress.releases;
    source.setPageOpen(false);
    push(progress);
    t.ok('Downloading: the conversation shows the progress and the settings entry', notices.prompt.visible && notices.prompt.progressing && notices.prompt.progress === 40 && !notices.prompt.applying);
    t.ok('A progress notification without the list keeps the previous list', found(nodes.releaseHistory, '.rn-gh').length >= 1 && found(nodes.releaseHistory, '.rn-title').some(n => n.textContent === '新しい版'));
    push({ ...base, phase: 'current', releases: [] });
    t.ok('An explicit empty list drops it', found(nodes.releaseHistory, '.rn-title').every(n => n.textContent !== '新しい版'));

    // ---- 更新を断ったときに止めていた会話（docs/specs/host.md）: 断りの文の下に題名を並べ、押すとその会話を開く
    const blockers = [{ sessionId: 'child-1', title: 'エミュレータを待つ子' }, { sessionId: 'child-2' }];
    const reason = '委譲した作業か、その完了の知らせを親の会話へ届ける処理が終わっていません';
    push({ ...base, phase: 'downloaded', target: '1.1.0', blockers });
    t.ok('Blockers: nothing is listed before an install is refused', !host.querySelector('#updateBlockers'));
    refuse = new Error(`Error invoking remote method 'pleiad:update': Error: ${reason}`);
    await source.action('install');
    await settle();
    const list = host.querySelector('#updateBlockers');
    const titles = [...host.querySelectorAll('#updateBlockers .t-blocker')];
    t.ok('Blockers: a refused install shows the reason and lists the conversations that stop it',
      row.textContent.includes(reason) && list?.querySelector('ul')?.getAttribute('aria-labelledby') === 'updateBlockersLabel'
      && host.querySelector('#updateBlockersLabel')?.textContent === translate('settings.updates.blockers') && translate('settings.updates.blockers') !== 'settings.updates.blockers');
    t.ok('Blockers: each one shows its title, or the default name when it has none',
      titles.length === 2 && titles[0].textContent === 'エミュレータを待つ子' && titles[1].textContent === translate('settings.updates.blockerUntitled')
      && translate('settings.updates.blockerUntitled') !== 'settings.updates.blockerUntitled');
    click(titles[0]);
    t.ok('Blockers: pressing a title opens that conversation', opened.length === 1 && opened[0] === 'child-1');
    // ほかの操作の失敗には添えない（前の断りの一覧が、関係のない失敗の下に残らない）
    refuse = new Error('確認できませんでした');
    await source.action('check');
    await settle();
    t.ok('Blockers: a failure of another action does not list them', row.textContent.includes('確認できませんでした') && !host.querySelector('#updateBlockers'));

    // ---- サーバーが本体と違う版のまま、切り替えが断られて待っている: 「最新バージョンです」と出さず、理由・止めている会話・今すぐ切り替える口を出す
    const waiting = { state: 'waiting', reason: '承認を待つ会話があります', blockers: [{ sessionId: 'child-9', title: '承認を待つ会話' }], nextRetryAt: Date.UTC(2026, 0, 1, 3, 4), retryable: true };
    const current = translate('updates.phase.current');
    // 前の失敗（check）の文が残っているので、次の操作で消す
    await source.action('status');
    await settle();
    push({ ...base, phase: 'current', serverSwitch: null });
    t.ok('Switch pending: with no pending switch the current version is shown as latest', row.textContent.includes(current) && current !== 'updates.phase.current');
    push({ ...base, phase: 'current', serverSwitch: waiting });
    const switchLabel = translate('settings.updates.switchNow');
    const switchButton = [...host.querySelectorAll('.t-acts button')].find(button => button.textContent === switchLabel);
    t.ok('Switch pending: the status says it is waiting to switch the server, with the reason, instead of "latest"',
      !row.textContent.includes(current) && row.textContent.includes(waiting.reason)
      && row.textContent.includes(translate('updates.switch.waiting', { reason: '' }).trim()) && translate('updates.switch.waiting', { reason: '' }) !== 'updates.switch.waiting');
    t.ok('Switch pending: the conversations that block the switch are listed and open on press',
      host.querySelectorAll('#updateBlockers .t-blocker').length === 1 && host.querySelector('#updateBlockers .t-blocker').textContent === '承認を待つ会話');
    t.ok('Switch pending: a Switch now button is offered and sends the switch action',
      Boolean(switchButton) && switchLabel !== 'settings.updates.switchNow' && (click(switchButton), calls.at(-1)?.[0] === 'switch'));
    release?.();
    await settle();
    // 更新が見つかっている・ダウンロード済みのときは、切り替えの待ちを補足の行に出し、更新の案内を消さない
    push({ ...base, phase: 'downloaded', target: '1.1.0', serverSwitch: { ...waiting, retryable: false } });
    t.ok('Switch pending: a downloaded update keeps its own status and the switch wait goes in the note',
      row.textContent.includes(translate('updates.phase.downloaded')) && host.querySelector('.t-note').textContent.includes(waiting.reason));
    push({ ...base, phase: 'current', serverSwitch: null });
    t.ok('Switch pending: once the server has switched, the wait and its list go away',
      row.textContent.includes(current) && !host.querySelector('#updateBlockers'));
    // 更新の確認が通信エラーで失敗しても、切り替えの待ち（理由・止めている会話・今すぐ切り替える口）は消えない
    push({ ...base, phase: 'current', serverSwitch: waiting });
    refuse = new Error('通信できませんでした');
    await source.action('check');
    await settle();
    const switchAgain = [...host.querySelectorAll('.t-acts button')].find(button => button.textContent === switchLabel);
    t.ok('Switch pending: a failed update check still shows the error and keeps the switch wait (reason, conversations, Switch now)',
      row.textContent.includes('通信できませんでした') && host.querySelector('.t-note').textContent.includes(waiting.reason)
      && host.querySelectorAll('#updateBlockers .t-blocker').length === 1 && Boolean(switchAgain) && !switchAgain.disabled
      && (click(switchAgain), calls.at(-1)?.[0] === 'switch'));
    refuse = null;
    await source.action('status');
    await settle();
    push({ ...base, phase: 'current', serverSwitch: null });
  } finally {
    flushSync(() => root.unmount());
    source.dispose();
    globalThis.fetch = oldFetch;
    await new Promise(resolve => setImmediate(resolve));
    if (savedElement) Object.defineProperty(globalThis, 'HTMLElement', savedElement);
    else delete globalThis.HTMLElement;
    env.restore();
  }
}
