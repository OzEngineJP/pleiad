// Plus のブラウザーの 設定 › リモート（web/remote-plus-hosts.mjs と、それへ渡す web/remote-settings-source.mjs）。
// Pleiad Plus の PC の一覧と「PC を追加」だけ。「この PC へ」の切り替えも、デスクトップの状態の問い合わせ（Session not found.）も無い。
import { createRemotePlusHosts } from '../../web/remote-plus-hosts.mjs';
import { createRemoteSettings } from '../../web/remote-settings-source.mjs';
import { makeEnv } from '../lib/window-env.mjs';

export const name = 'remote-plus-hosts';
export const title = 'Plus のブラウザーの 設定 › リモート（PC の一覧・行で窓を開く・PC を追加の案内・デスクトップの問い合わせをしない）';

const t = (key, params) => (params ? `${key}${JSON.stringify(params)}` : key);
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

const CLOUD = { id: 'cloud', kind: 'cloud', name: 'Pleiad Cloud', status: 'online' };
const PCS = [
  { id: 'a', kind: 'pc', name: 'Studio Mac', status: 'online', approved: true },
  { id: 'b', kind: 'pc', name: 'Desk PC', status: 'online', approved: false },
  { id: 'off', kind: 'pc', name: 'Sleeping', status: 'offline' },
  { id: 'old', kind: 'pc', name: 'Old Mac', status: 'online', updateRequired: true },
];

function fakeHost(hosts = [CLOUD, ...PCS]) {
  const listeners = new Set();
  const host = {
    current: hosts, refreshed: 0, listeners,
    get hosts() { return host.current; },
    subscribeHosts(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async refreshHosts() { host.refreshed++; },
    publish(next) { host.current = next; for (const listener of listeners) listener(next); },
  };
  return host;
}

export default async function (test) {
  const env = makeEnv();
  try {
    await list(test, env);
    await adding(test, env);
    await source(test, env);
  } finally {
    env.restore();
  }
}

async function list(test, env) {
  const host = fakeHost();
  const opened = [];
  const windows = { openHost: id => { opened.push(id); return true; } };
  const page = createRemotePlusHosts({ plusHost: host, windows: () => windows, t });
  const panel = env.document.createElement('div');
  env.document.body.append(panel);
  const detach = page.attach(panel);

  const rows = () => [...panel.querySelectorAll('button.rm-row')];
  test.ok('「Pleiad Plus」のまとまりの見出しがある', panel.querySelector('.rm-gh')?.textContent.startsWith('settings.remote.groups.plus'));
  test.ok('PC だけが並ぶ（クラウドのホストは出ない）', rows().map(row => row.dataset.fk).join() === 'host-a,host-b,host-off,host-old');
  test.ok('名前が出る', rows()[0].querySelector('.rm-nm')?.textContent === 'Studio Mac');
  test.ok('許可済みで起動中の PC には補足が無い', !rows()[0].querySelector('.rm-sub'));
  test.ok('許可が要る PC の補足', rows()[1].querySelector('.rm-sub')?.textContent === 'app.hostRows.approve');
  test.ok('オフラインの PC の補足', rows()[2].querySelector('.rm-sub')?.textContent === 'app.hostRows.offline');
  test.ok('更新が要る PC の補足', rows()[3].querySelector('.rm-sub')?.textContent === 'app.hostRows.update');
  test.ok('「この PC へ」の切り替えは出ない', !panel.querySelector('.rm-seg') && !panel.querySelector('[role="switch"]'));
  test.ok('開いたとき一覧を読み直す', host.refreshed === 1);
  test.ok('一覧を見ている間だけ購読する', host.listeners.size === 1);

  rows()[1].click();
  test.ok('行を押すと、その PC の窓を開く', opened.join() === 'b');
  rows()[2].click();
  test.ok('オフラインの PC も押せる（窓が案内を出す）', opened.join() === 'b,off');

  host.publish([CLOUD, { ...PCS[0], name: 'Renamed' }, PCS[1]]);
  test.ok('一覧が変わったら描き直す', rows().map(row => row.dataset.fk).join() === 'host-a,host-b' && rows()[0].querySelector('.rm-nm').textContent === 'Renamed');

  host.publish([CLOUD]);
  test.ok('PC が無いときは、案内の一行（行は無い）', rows().length === 0 && panel.querySelector('.rm-weak')?.textContent === 'settings.remote.groups.plusEmpty');

  const lazy = createRemotePlusHosts({ plusHost: fakeHost(), windows: () => null, t });
  const lazyPanel = env.document.createElement('div');
  lazy.attach(lazyPanel);
  let threw = false;
  try { lazyPanel.querySelector('button.rm-row').click(); } catch { threw = true; }
  test.ok('窓の管理がまだ無くても、押して壊れない', !threw);
  lazy.dispose();

  detach();
  test.ok('面を離れたら購読をやめる', host.listeners.size === 0);
  host.publish([CLOUD, ...PCS]);
  test.ok('離れたあとは描かない', panel.querySelectorAll('button.rm-row').length === 0);
  page.dispose();
  panel.remove();
}

async function adding(test, env) {
  const host = fakeHost();
  const page = createRemotePlusHosts({ plusHost: host, windows: () => null, t });
  const panel = env.document.createElement('div');
  env.document.body.append(panel);
  page.attach(panel);
  const button = () => panel.querySelector('[data-fk="add"]');

  test.ok('見出しに「PC を追加」がある', button()?.textContent === 'settings.remote.addHost');
  test.ok('はじめは案内を閉じている', !panel.querySelector('[data-fk="guide"]') && button().getAttribute('aria-expanded') === 'false');
  button().click();
  const guide = panel.querySelector('[data-fk="guide"]');
  test.ok('押すと、Pleiad を入れてログインする案内が開く', Boolean(guide) && button().getAttribute('aria-expanded') === 'true');
  test.ok('案内に、アプリの入れ方（pleiad.dev）とログインの一文がある', Boolean(guide.querySelector('.rm-inst')) && guide.querySelector('.rm-weak')?.textContent === 'settings.remote.plusHosts.addHint');
  test.ok('案内は一覧の行より前（見出しの下）に出る', panel.querySelector('.rm-group').children[1] === guide);
  test.ok('案内を開いても PC の行はそのまま', panel.querySelectorAll('button.rm-row').length === 4);
  button().click();
  test.ok('もう一度押すと閉じる', !panel.querySelector('[data-fk="guide"]') && button().getAttribute('aria-expanded') === 'false');
  page.dispose();
  panel.remove();
}

/** 設定の面の入口（remote-settings-source）: ブラウザーでは、デスクトップの状態を尋ねずに PC の一覧を出す */
async function source(test, env) {
  const host = fakeHost();
  const opened = [];
  const asked = [];
  const settings = createRemoteSettings({
    request: async command => { asked.push(command); throw new Error('Session not found.'); },
    open: () => {},
    plusHosts: { plusHost: host, windows: () => ({ openHost: id => { opened.push(id); return true; } }), t },
  });
  const panel = env.document.createElement('div');
  env.document.body.append(panel);
  const detach = settings.attachLegacy(panel);
  await settings.prepare();
  await settings.refresh();
  for (let i = 0; i < 5 && !panel.querySelector('button.rm-row'); i++) await tick();

  test.ok('PC の一覧が出る', panel.querySelectorAll('button.rm-row').length === 4);
  test.ok('デスクトップの状態（remoteStatus・plusStatus）を尋ねない（Session not found. が出ない）', asked.length === 0);
  test.ok('エラーの文は出ない', !panel.textContent.includes('Session not found'));
  settings.setReviewMode(true);
  settings.setHostScreen(true);
  settings.event({ type: 'remoteStatus', status: { enabled: true } });
  test.ok('デスクトップ向けの知らせが来ても、面は変わらない', panel.querySelectorAll('button.rm-row').length === 4 && asked.length === 0);
  panel.querySelector('[data-fk="host-a"]').click();
  test.ok('行から窓が開く', opened.join() === 'a');
  detach();
  settings.dispose();
  test.ok('片付けると購読が残らない', host.listeners.size === 0);
  panel.remove();
}
