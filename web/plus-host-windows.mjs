// Plus のブラウザーで、PC のホストを窓のように浮かべる管理（docs/design-system.md「PC の窓」）。
// 土台は、クラウドのホスト（Pleiad Agent の環境）の会話の画面。ほかのホスト（PC）は、この上に窓として開く。
//   窓の状態（位置・大きさ・最小化・最大化・重なり順・上限 4）は web/window-model.mjs、窓の描画は web/window-frame.mjs、
//   脇の行と PC の一覧は web/plus-host-rows.mjs、つなぎ方は web/plus-host-transport.mjs の openWindow（窓ごとに別の接続）が持つ。
//   ここは、それらをつなぐ: 窓を開く・閉じる・最小化したまま接続を保つ・読み込み直しで戻す・つながり方の案内を窓の中央に出す。
//
// 窓の中身は、その PC のホストの画面（iframe）。前に出ていない窓も接続は保ち、描画だけを止める（window-frame の data-paused）。
// 閉じても PC の作業は続く（接続を切るだけ）。開き直すと、前の会話を開く。
// クラウドを使えないアカウント（許可の一覧の外・クレジット切れ・止まっていて起動もできない）は、土台に今までの案内が出て、
// PC があれば、その PC の窓が最大で自動で開く（開くのは、ページを開いてから 1 回だけ）。
import { t as translate } from './i18n.mjs';
import { el } from './dom.mjs';
import { createWindowModel } from './window-model.mjs';
import { createWindowLayer } from './window-frame.mjs';
import { createHostRows } from './plus-host-rows.mjs';
import { noticeOf } from './plus-host-link.mjs';
import { paintWindowNotice, windowView } from './window-notice.mjs';
import { PAGES_ASK, PAGES_OPEN, PAGES_REPLY } from './remote/browser-view.mjs';

/** 土台の案内のうち、クラウドを使えない（待っても使えるようにならない・自分では起動できない）もの */
export const CLOUD_BLOCKED = new Set(['cloudPending', 'cloudOff', 'credit', 'hostLimit', 'capacity', 'unavailable']);
/** PC が起きるのを待つ間、見に行く間隔 */
const POLL_MS = 10_000;
const SAVE_MS = 400;

/**
 * 自動で開く PC を選ぶ。最後に使った PC → 許可済みで起動中 → 起動中 → ほか（オフライン・古い版）の順
 * @param {{ id: string, kind: string, status?: string, approved?: boolean, updateRequired?: boolean }[]} hosts
 * @param {string} [last]
 */
export function pickAutoHost(hosts, last) {
  const pcs = hosts.filter(host => host.kind === 'pc');
  const online = pcs.filter(host => host.status !== 'offline' && !host.updateRequired);
  return pcs.find(host => host.id === last) ?? online.find(host => host.approved) ?? online[0] ?? pcs[0] ?? null;
}

/**
 * @param {object} o
 * @param {ReturnType<typeof import('./plus-host-transport.mjs').createPlusHostTransport>} o.plusHost
 * @param {HTMLElement} [o.side]  行を付ける脇（#sidebar）
 * @param {(text: string) => void} [o.notify]  短い知らせ（上限の案内）
 * @param {{ available(): boolean, open(): Promise<boolean> }} [o.pages]
 * @param {{ matches: boolean, addEventListener: Function, removeEventListener: Function }} [o.narrow]
 */
export function setupPlusHostWindows({ plusHost, doc = document, win = globalThis.window, side = doc.querySelector('#sidebar'),
  notify = () => {}, pages, narrow = win.matchMedia('(max-width:700px)'),
  setTimer = setTimeout, clearTimer = clearTimeout, t = translate }) {
  const root = el('div');
  root.id = 'plusWindows';
  doc.body.append(root);
  const model = createWindowModel({ bounds: () => ({ w: root.clientWidth || win.innerWidth, h: root.clientHeight || win.innerHeight }) });
  /** @type {Map<string, { id: string, frame: HTMLIFrameElement, overlay: HTMLElement, handle: ReturnType<typeof plusHost.openWindow>, state: string, timer: any, label: string }>} */
  const records = new Map();
  let key = null;            // 覚える欄（アカウント・ワークスペース）。決まるまでは窓を覚えない
  let autoOpened = false;
  let saveTimer = null;
  let disposed = false;
  const isNarrow = () => narrow.matches;

  const layer = createWindowLayer({ model, root, narrow: isNarrow, t, onClose: id => closeHost(id) });
  const rows = side ? createHostRows({ doc, side, model, hosts: () => plusHost.hosts,
    updatesRequired: () => plusHost.updatesRequired ?? plusHost.status?.updatesRequired ?? [],
    workspace: () => plusHost.status?.tenant ?? null,
    narrow: isNarrow, t,
    stateOf: id => records.get(id)?.label ?? '',
    onToggle: id => model.toggleMin(id),
    onOpenHost: id => openHost(id),
    onOpenList: () => void plusHost.refreshHosts() }) : null;

  // ---------------------------------------------------------------- 覚える

  function flush() {
    clearTimer(saveTimer);
    saveTimer = null;
    if (!key) return;
    plusHost.memory.saveWindows(key[0], key[1], model.snapshot());
  }
  function scheduleSave() {
    if (!key || saveTimer !== null) return;
    saveTimer = setTimer(flush, SAVE_MS);
  }
  const unsubscribeModel = model.subscribe(scheduleSave);

  // ---------------------------------------------------------------- 窓の接続

  function paintState(record, event) {
    const view = windowView(event, t);
    record.state = event.state;
    record.label = view.label;
    layer.setState(record.id, view.label);
    const body = layer.body(record.id);
    if (body) paintWindowNotice(record.overlay, view.overlay, action => act(record.id, action));
    clearTimer(record.timer);
    record.timer = null;
    // PC が起きていない間は、案内は替えずに見に行く（PC が起きれば自動でつながる）
    if (event.state === 'host-offline') record.timer = setTimer(() => { record.timer = null; void record.handle?.retry({ quiet: true }); }, POLL_MS);
    if (event.host?.name) model.rename(record.id, event.host.name);
    rows?.paint();
  }

  function act(id, action) {
    const record = records.get(id);
    if (action === 'reload') win.location.reload();
    else if (action === 'approve') record?.handle?.approve();
    else if (action === 'retry') void record?.handle?.retry();
  }

  /** 窓に接続を張る。窓の面（layer.body）がまだ無い・接続の元（Plus のセッション）がまだ決まっていなければ、何もしない */
  function attach(id) {
    if (records.has(id)) return true;
    const body = layer.body(id);
    if (!body) return false;
    const frame = el('iframe', 'win-frame');
    frame.title = model.get(id)?.label ?? id;
    const overlay = el('div', 'win-notice');
    const record = { id, frame, overlay, handle: null, state: 'connecting', timer: null, label: '' };
    body.prepend(frame, overlay);
    paintState(record, { state: 'connecting' });
    const handle = plusHost.openWindow(id, { frame, onState: event => paintState(record, event) });
    if (!handle) {
      frame.remove();
      overlay.remove();
      return false;
    }
    record.handle = handle;
    records.set(id, record);
    return true;
  }

  function closeHost(id) {
    const record = records.get(id);
    if (record) {
      clearTimer(record.timer);
      record.handle?.close();
      record.frame.remove();
      record.overlay.remove();
      records.delete(id);
    }
    model.close(id);
  }

  // ---------------------------------------------------------------- 開く・戻す

  /** PC の窓を開く（開いていれば前に出す）。上限を超えるときは、知らせて false */
  function openHost(hostId, { max = false } = {}) {
    const host = plusHost.hosts.find(item => item.id === hostId && item.kind === 'pc');
    const result = model.open(hostId, { label: host?.name || hostId, max });
    if (!result.ok) {
      notify(t('app.hostWindow.limit', { count: model.limit }));
      return false;
    }
    attach(hostId);
    return true;
  }

  /**
   * クラウドの土台を前に出す。窓から押されたとき（fromId）は、その窓を最小化する。
   * 最大の窓は土台を覆うので、それも最小化する（小さい窓は土台の上に浮いたまま）
   */
  function openCloud(fromId) {
    if (fromId) model.minimize(fromId);
    for (const item of model.list()) if (item.max && !item.min) model.minimize(item.id);
    model.showBase();
  }

  function restore(status) {
    const next = [status.accountId, status.tenant.id];
    if (key && key[0] === next[0] && key[1] === next[1]) return;
    // 別のアカウント・ワークスペース: 前の窓の接続は plusHost が閉じている。画面の窓も片付ける（初めて決まったときは、何も無い）
    if (key) {
      flush(); // 前のアカウントの窓の最後の形は、閉じる前に覚える
      for (const id of [...records.keys()]) closeHost(id);
      model.load({ windows: [] });
    }
    key = next;
    autoOpened = false;
    const saved = plusHost.memory.read(next[0], next[1]).windows;
    if (saved) model.load(saved);
    // 一覧が読めているとき、一覧に無い PC の窓は捨てる（読めていないときは、窓が自分で状態を出す）
    if (status.hosts.length) {
      const known = new Set(status.hosts.filter(host => host.kind === 'pc').map(host => host.id));
      for (const item of model.list()) if (!known.has(item.id)) model.close(item.id);
    }
    for (const item of model.list()) {
      const host = status.hosts.find(h => h.id === item.id);
      if (host?.name) model.rename(item.id, host.name);
      attach(item.id);
    }
  }

  function maybeAutoOpen(status) {
    if (autoOpened || model.size) return;
    const notice = noticeOf(status);
    if (!notice || !CLOUD_BLOCKED.has(notice.id)) return;
    const host = pickAutoHost(status.hosts, plusHost.memory.read(key[0], key[1]).last);
    if (!host) return;
    autoOpened = true;
    openHost(host.id, { max: true });
  }

  const unsubscribeStatus = plusHost.subscribeStatus(status => {
    if (disposed || !status.accountId || !status.tenant?.id) return;
    restore(status);
    // 接続の元が決まる前に開こうとして、つなげなかった窓
    for (const item of model.list()) if (!records.has(item.id)) attach(item.id);
    maybeAutoOpen(status);
    rows?.paint();
  });
  // 起動の時点で、すでに状態が決まっているとき（このモジュールの開始が接続より遅いとき）
  if (plusHost.status.accountId && plusHost.status.tenant?.id) {
    restore(plusHost.status);
    maybeAutoOpen(plusHost.status);
  }
  const unsubscribeHosts = plusHost.subscribeHosts(hosts => {
    for (const item of model.list()) {
      const host = hosts.find(h => h.id === item.id);
      if (host?.name) model.rename(item.id, host.name);
    }
    rows?.paint();
  });

  // 窓の中の画面（PC のホストの画面）からの知らせ: 「クラウドで開く」（Pleiad Agent は PC に無い）
  const hostCloud = () => plusHost.status.cloudEnabled || plusHost.hosts.some(host => host.kind === 'cloud');
  function onMessage(event) {
    const type = event.data?.type;
    if (type === PAGES_ASK || type === PAGES_OPEN) {
      // The host UI is the loader's child, on the loader's origin.
      const record = event.source && [...records.values()].find(({ frame }) => frame.src && frame.contentWindow?.frames[0] === event.source &&
        new URL(frame.src).origin === event.origin);
      if (!record) return;
      const available = pages?.available() === true;
      if (type === PAGES_OPEN && available) {
        void pages.open().then(opened => { if (opened) openCloud(record.id); }).catch(console.error);
      } else {
        event.source.postMessage({ type: PAGES_REPLY, available }, event.origin);
      }
      return;
    }
    if (type !== 'pleiad:open-cloud' && type !== 'pleiad:cloud-ask') return;
    const record = [...records.values()].find(item => item.frame.contentWindow === event.source);
    if (!record) return;
    if (type === 'pleiad:open-cloud') { if (hostCloud()) openCloud(record.id); return; }
    event.source.postMessage({ type: 'pleiad:cloud', available: hostCloud() }, event.origin);
  }
  win.addEventListener('message', onMessage);

  const onNarrow = () => { layer.refresh(); rows?.paint(); };
  narrow.addEventListener?.('change', onNarrow);
  const onPageHide = () => flush();
  win.addEventListener('pagehide', onPageHide);

  return {
    model, layer, rows, records,
    openHost, openCloud, closeHost,
    /** クラウドの土台を使えるか（PC の窓の中の「クラウドで開く」を出すか） */
    cloudAvailable: hostCloud,
    dispose() {
      disposed = true;
      flush();
      unsubscribeStatus();
      unsubscribeHosts();
      unsubscribeModel();
      win.removeEventListener('message', onMessage);
      win.removeEventListener('pagehide', onPageHide);
      narrow.removeEventListener?.('change', onNarrow);
      for (const record of records.values()) { clearTimer(record.timer); record.handle?.close(); }
      records.clear();
      rows?.dispose();
      layer.dispose();
      root.remove();
    },
  };
}
