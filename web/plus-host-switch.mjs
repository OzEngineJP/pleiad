// Plus のブラウザーで、いまつないでいるホストを見せ、別のホストを選び直す入口（web/plus-host-transport.mjs の plusHost）。
// 置き場所はリモートの窓の印（web/remote-badge.mjs）と同じ:
//   脇のいちばん下の 1 行「⇄ ホスト名 · 状態」、畳んだレールの ⇄、700px 以下ではタイトルの下の行の「⇄ ホスト名」。
// 押すと、このワークスペースのホストの一覧（クラウド → PC）がメニューで開く。各行に状態（起動中・許可済み・オフライン・
// 止まっています・更新が要ります）を添える。別のホストを選ぶと、そのホストを覚えてページを読み込み直す（前のホストの会話や
// 画面の状態を混ぜないため。ワークスペースの切り替えと同じ）。いまのホストを選んだときは、つながっていなければやり直す。
// ホストにつなぐ前（ページの画面だけを開いている間。状態が idle）は、入口を出さない（data-state を見て style.css が隠す）。
import { t as translate } from './i18n.mjs';
import { el, icon } from './dom.mjs';

const ARROWS = 'M4 8h13l-3-3M20 16H7l3 3';
/** つないでいる途中（状態を添えない） */
const PENDING = new Set(['idle', 'loading-hosts', 'connecting']);

/** ホストの呼び名（クラウドは「クラウド」） */
function nameOf(host, t) {
  if (!host) return t('app.hostSwitch.none');
  return host.kind === 'cloud' ? t('app.hostSwitch.cloud') : host.name || String(host.id ?? '').slice(0, 8);
}

/** 一覧の行に添える状態 */
export function hostNote(host, t = translate) {
  if (host.kind === 'cloud') return host.status === 'offline' ? t('app.hostSwitch.stopped') : t('app.hostSwitch.ready');
  if (host.updateRequired) return t('app.hostSwitch.update');
  if (host.status !== 'ready') return t('app.hostSwitch.offline');
  return host.approved ? t('app.hostSwitch.readyApproved') : t('app.hostSwitch.ready');
}

/**
 * 入口に出すもの（今のホストの名前と、つながっていないときに添える状態）とメニューの行
 * @param {any} status plusHost.status
 */
export function hostSwitchView(status, t = translate) {
  const current = status?.host;
  const hosts = [...(status?.hosts ?? [])].sort((a, b) => (a.kind === 'cloud' ? 0 : 1) - (b.kind === 'cloud' ? 0 : 1));
  const listed = current && hosts.find(host => host.id === current.id);
  // 添える状態は、つながっていない間だけ。一覧の行の状態のうち、つながらない訳（オフライン・止まっています・更新が要ります）を使う。
  // 起動中なのにつながらない（許可が要る・エラー）ときは添えない（訳は入口の案内が出す）
  const note = !current || status.state === 'ready' || PENDING.has(status.state) ? '' : hostNote({ ...current, ...listed }, t);
  const suffix = [t('app.hostSwitch.ready'), t('app.hostSwitch.readyApproved')].includes(note) ? '' : note;
  return {
    name: nameOf(current, t),
    suffix,
    rows: [
      ...hosts.map(host => ({ id: host.id, label: nameOf(host, t), note: hostNote(host, t), checked: host.id === current?.id })),
      // 組織の古い版の PC は、Plus が一覧から外して名前だけ返す。選べない行として、更新が要ることを見せる
      ...(status?.updatesRequired ?? []).map(name => ({ id: null, label: name, note: t('app.hostSwitch.update'), disabled: true })),
    ],
  };
}

/**
 * @param {object} o
 * @param {any} o.plusHost  Plus のホストの接続（無ければ何もしない）
 * @param {(x: number, y: number, items: any[], title: string, opts?: object) => void} o.showMenu
 * @param {() => void} [o.reload]  選び直したあと、ページを読み込み直す
 */
export function setupPlusHostSwitch({ plusHost, showMenu, doc = globalThis.document, reload = () => location.reload(), t = translate }) {
  if (!plusHost || !doc?.body) return null;
  doc.documentElement.classList.add('plus-host');

  const badge = el('button', 'plus-host-badge');
  badge.type = 'button';
  badge.id = 'plusHostBadge';
  badge.setAttribute('aria-haspopup', 'menu');
  badge.setAttribute('aria-expanded', 'false');
  const label = el('span', 'lbl', t('app.hostSwitch.label')), host = el('span', 'host'), suffix = el('span', 'state');
  badge.append(icon(ARROWS), label, host, suffix);

  const rail = el('button', 'btn btn-icon plus-host-rail');
  rail.type = 'button';
  rail.id = 'plusHostRail';
  rail.setAttribute('aria-haspopup', 'menu');
  rail.setAttribute('aria-expanded', 'false');
  rail.append(icon(ARROWS));

  // 700px 以下: タイトルの下の行の先頭に「⇄ ホスト名」（リモートの窓の .host-sub と同じ形）
  const col = doc.querySelector?.('.title-col');
  let sub = null, subHost = null, subState = null;
  if (col) {
    sub = el('button', 'host-sub plus-host-sub');
    sub.type = 'button';
    sub.id = 'plusHostSub';
    sub.setAttribute('aria-haspopup', 'menu');
    sub.setAttribute('aria-expanded', 'false');
    subHost = el('span', 'host');
    subState = el('span', 'state');
    const arrows = icon(ARROWS);
    arrows.setAttribute('aria-hidden', 'true');
    sub.append(arrows, subHost, subState);
    const line = col.querySelector('.title-sub');
    if (line) line.insertBefore(sub, line.children[0] ?? null); else col.append(sub);
  }

  let view = hostSwitchView(plusHost.status, t);
  function paint(status = plusHost.status) {
    view = hostSwitchView(status, t);
    host.textContent = view.name;
    suffix.textContent = view.suffix ? `· ${view.suffix}` : '';
    suffix.hidden = !view.suffix;
    const name = `${t('app.hostSwitch.label')} ${view.name}${view.suffix ? ` · ${view.suffix}` : ''}`;
    const title = t('app.hostSwitch.open', { host: view.name });
    for (const button of [badge, rail, sub]) {
      if (!button) continue;
      button.title = title;
      button.setAttribute('aria-label', name);
      button.dataset.state = status?.state ?? 'idle';
    }
    if (sub) {
      subHost.textContent = view.name;
      subState.textContent = view.suffix ? ` · ${view.suffix}` : '';
      subState.hidden = !view.suffix;
    }
  }

  function pick(row) {
    if (row.checked) {
      // いまのホスト: つながっていれば何もしない。つながっていなければ、やり直す
      if (plusHost.status?.state !== 'ready') void Promise.resolve(plusHost.retry?.()).catch(console.error);
      return;
    }
    if (plusHost.choose(row.id)) reload();
  }

  let opener = badge;
  function setExpanded(open) {
    for (const button of [badge, rail, sub]) button?.setAttribute('aria-expanded', String(open));
  }
  function open(event) {
    event.stopPropagation();
    opener = event.currentTarget ?? badge;
    const rows = view.rows;
    const items = rows.length ? rows.map(row => ({ label: row.label, note: row.note, radio: !row.disabled, checked: row.checked,
      disabled: row.disabled, onClick: row.disabled ? undefined : () => pick(row) }))
      : [{ label: t('app.hostNotice.noHost.title'), disabled: true }];
    const r = opener.getBoundingClientRect?.() ?? { left: 0, top: 0, right: 0, bottom: 0 };
    setExpanded(true);
    // タイトルの下の行からは下へ、畳んだレールからは横へ、脇のいちばん下の行からは上へ開く。
    // メニューは画面に収まるよう寄せられる（Popover）ので、上へ開くときは行の数からおおよその高さを引いておく
    // （状態を添えた行は 1 行およそ 46px、見出しと余白で 40px。少し大きめに見て、入口の行を隠さない）
    const [x, y] = opener === sub ? [r.left, r.bottom + 4]
      : opener === rail ? [r.right + 6, r.top]
        : [r.left, Math.max(8, r.top - 4 - (items.length * 48 + 40))];
    showMenu(x, y, items, t('app.hostSwitch.menu'), { opener, onClose: () => setExpanded(false) });
  }
  badge.onclick = open;
  rail.onclick = open;
  if (sub) sub.onclick = open;

  const side = doc.querySelector('#sidebar');
  if (side) side.append(badge); else doc.body.append(badge);
  const railTools = doc.querySelector('#railTools');
  railTools?.append(rail);
  paint();
  const stop = plusHost.subscribeStatus(status => paint(status));
  return { badge, rail, sub, paint, view: () => view, dispose: stop };
}
