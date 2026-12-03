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
export const title = '設定 › バージョンと更新の画面: スイッチは操作中も disabled にしない・押しは無視する・role と aria-live を揃える・進みの通知で一覧を保つ';

const SWITCHES = ['updateCheckAutomatic', 'updateAutomatic', 'updateBeta'];
const base = { version: '1.0.0', enabled: true, phase: 'current', autoCheck: true, autoDownload: false, channel: 'stable', lastChecked: null, releases: [] };
const walk = (n, fn) => { fn(n); for (const c of n.children ?? []) walk(c, fn); };
const found = (root, sel) => { const out = []; walk(root, n => { if (n.matches?.(sel)) out.push(n); }); return out; };

export default async function (t) {
  const { UpdateSettings } = await loadReactView(new URL('../../web/ui/frame/settings/UpdateSettings.tsx', import.meta.url));
  const env = makeEnv();
  const host = env.side;
  const root = createRoot(host);
  const oldFetch = globalThis.fetch;
  let push, release, notices, next = base;
  const calls = [];
  const desktop = {
    onUpdate: fn => { push = state => flushSync(() => fn(state)); },
    update: (name, value) => { calls.push([name, value]); return name === 'status' ? Promise.resolve(base) : new Promise(resolve => { release = () => resolve(next); }); },
  };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ version: '1.0.0', releases: [] }) });
  const source = createUpdateSettings({ desktop, open() {}, lock() {}, hasUpdate() {}, focusSettings() {}, presentNotices: view => { notices = view; } });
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
      releaseHistory: host.querySelector('.t-sec'),
      updateStatusRow: host.querySelector('.t-status'),
      ...Object.fromEntries(SWITCHES.map((key, index) => [key, host.querySelectorAll('[role="switch"]')[index]])),
    };
    t.ok('The first status is painted', nodes.appVersion.textContent === 'Pleiad 1.0.0' && calls[0]?.[0] === 'status');

    // ---- スイッチ: 押している間は止まって見えるが、disabled にはしない（居場所が外れない）
    const beta = nodes.updateBeta;
    t.ok('Idle switches are enabled', SWITCHES.every(id => nodes[id].getAttribute('aria-disabled') === 'false' && !nodes[id].disabled));
    next = { ...base, channel: 'beta' };
    click(beta);
    t.ok('A switch pressed shows the busy state with aria-disabled and stays focusable', SWITCHES.every(id => nodes[id].getAttribute('aria-disabled') === 'true' && !nodes[id].disabled));
    t.ok('The rows are dimmed while it saves', nodes.updateBeta.parentElement.classList.contains('off'));
    click(nodes.updateAutomatic); click(nodes.updateBeta);
    t.ok('Presses during the round trip are ignored', calls.filter(c => c[0] === 'preferences').length === 1);
    release();
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
    t.ok('After the save the switches are usable again and show the new value', SWITCHES.every(id => nodes[id].getAttribute('aria-disabled') === 'false') && beta.getAttribute('aria-checked') === 'true');
    t.ok('The saved preferences carry the toggled channel', calls.find(c => c[0] === 'preferences')?.[1]?.channel === 'beta');

    // ダウンロード済みの待機中は 3 スイッチとも操作でき、クリックで preferences を送る
    const dlState = { ...base, phase: 'downloaded', target: '1.1.0' };
    source.setPageOpen(false);
    push(dlState);
    t.ok('Downloaded: the conversation shows the ready prompt and can defer it', notices.prompt.visible && !notices.prompt.progressing);
    notices.onLater();
    t.ok('The defer action hides the ready prompt', !notices.prompt.visible);
    source.setPageOpen(true);
    const beforeDl = calls.length;
    t.ok('Downloaded: all switches are enabled and rows are not dimmed', SWITCHES.every(id => nodes[id].getAttribute('aria-disabled') === 'false' && !nodes[id].disabled && !nodes[id].parentElement.classList.contains('off')));
    next = { ...dlState, autoDownload: true };
    click(nodes.updateAutomatic);
    t.ok('Downloaded: clicking autoDownload sends preferences', calls.length === beforeDl + 1 && calls.at(-1)?.[0] === 'preferences' && calls.at(-1)?.[1]?.autoDownload === true);
    release();
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
    t.ok('Downloaded: after saving autoDownload, switches stay enabled with updated value', SWITCHES.every(id => nodes[id].getAttribute('aria-disabled') === 'false') && nodes.updateAutomatic.getAttribute('aria-checked') === 'true');
    next = { ...base, phase: 'idle', target: null, channel: 'beta', autoDownload: true };
    click(nodes.updateBeta);
    t.ok('Downloaded: clicking beta sends preferences with channel beta', calls.length === beforeDl + 2 && calls.at(-1)?.[0] === 'preferences' && calls.at(-1)?.[1]?.channel === 'beta');
    release();
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
    t.ok('Downloaded: after switching channel, beta is checked and switches remain enabled', SWITCHES.every(id => nodes[id].getAttribute('aria-disabled') === 'false') && nodes.updateBeta.getAttribute('aria-checked') === 'true');

    // checking / downloading / installing 中は aria-disabled="true"・親に .off・押しを無視
    for (const lockedPhase of ['checking', 'downloading', 'installing']) {
      push({ ...base, phase: lockedPhase, target: '1.1.0', progress: lockedPhase === 'downloading' ? 40 : null });
      const before = calls.length;
      t.ok(`${lockedPhase}: switches are aria-disabled and rows have .off`, SWITCHES.every(id => nodes[id].getAttribute('aria-disabled') === 'true' && !nodes[id].disabled && nodes[id].parentElement.classList.contains('off')));
      click(nodes.updateAutomatic);
      t.ok(`${lockedPhase}: a press does nothing`, calls.length === before);
    }
    const beforeIdle = calls.length;
    push(base);
    t.ok('Back to idle: rows drop .off and switches re-enable', SWITCHES.every(id => nodes[id].getAttribute('aria-disabled') === 'false' && !nodes[id].parentElement.classList.contains('off')));
    next = { ...base, autoDownload: true };
    click(nodes.updateAutomatic);
    t.ok('Back to idle: a press saves again', calls.length === beforeIdle + 1);
    release?.();
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));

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
  } finally {
    flushSync(() => root.unmount());
    source.dispose();
    globalThis.fetch = oldFetch;
    await new Promise(resolve => setImmediate(resolve));
    env.restore();
  }
}
