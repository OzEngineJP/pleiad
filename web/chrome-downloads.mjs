// 会話の Chrome のウィンドウで始まったダウンロードの画面（docs/specs/web.md「ダウンロード」）:
// 会話ごとの一覧の置き場・アドレスバーのボタン（PC）・一覧（PC は吹き出し、スマホは欄いっぱい）・会話の 1 行。
// 見た目は docs/design-system.md「会話のブラウザー」。一覧の中身はサーバーの 'tab:downloads'（新しい順の全量）の写しで、ここでは足し引きしない。
import { t } from './i18n.mjs';
import { el, svgEl } from './dom.mjs';
import { formatBytes } from './folder-upload.mjs';
import { browserButton } from './tab-strip.mjs';
import { hide as fadeOut } from './motion.mjs';
import { setShownOnChange } from './ui/shown-state.mjs';

/** 輪（半径 15）の円周。進み具合は stroke-dashoffset で描く */
const RING = 2 * Math.PI * 15;
const running = records => records.filter(record => record.state === 'downloading');
const folderOf = path => { const s = String(path ?? ''), at = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')); return at < 0 ? '' : s.slice(0, at); };
const sizeOf = record => formatBytes(record.received || record.total);

/** 進行中のもの全体の割合（0〜1）。全体の大きさが分からないものしか無ければ null */
export function downloadProgress(records) {
  const known = running(records).filter(record => record.total > 0);
  const total = known.reduce((sum, record) => sum + record.total, 0);
  return total > 0 ? Math.min(1, known.reduce((sum, record) => sum + (Number(record.received) || 0), 0) / total) : null;
}

/** 一覧の行の 2 行目。進行中は「受け取った量 / 全体」、終わったものは「大きさ · 保存先のフォルダー」か結果 */
export function downloadSubText(record) {
  if (record.state === 'downloading') return record.total > 0 ? `${formatBytes(record.received)} / ${formatBytes(record.total)}` : formatBytes(record.received);
  if (record.state === 'completed') return [sizeOf(record), folderOf(record.path)].filter(Boolean).join(' · ');
  return record.state === 'failed' ? t('tabs:downloads.failed') : t('tabs:downloads.stopped');
}

/**
 * 会話ごとのダウンロードの一覧と、まだ見ていない終わったものの印。
 * 印が付くのは、この画面が見ている間に終わったもの（前の一覧で進行中だった・前の一覧に無かった）だけ。
 * 読み込み直後や見始めたときに届く一覧の、もう終わっているものには付けない
 */
export function createDownloadStore() {
  const lists = new Map(), marks = new Map();
  const list = sessionId => lists.get(sessionId) ?? [];
  return {
    list,
    unseen: sessionId => (marks.get(sessionId)?.size ?? 0) > 0,
    set(sessionId, downloads) {
      const known = lists.has(sessionId), before = new Map(list(sessionId).map(record => [record.id, record.state]));
      const next = Array.isArray(downloads) ? downloads : [];
      const keep = new Set([...(marks.get(sessionId) ?? [])].filter(id => next.some(record => record.id === id)));
      if (known) for (const record of next) if (record.state !== 'downloading' && (before.get(record.id) ?? 'downloading') === 'downloading') keep.add(record.id);
      lists.set(sessionId, next); marks.set(sessionId, keep);
    },
    seen(sessionId) { marks.delete(sessionId); },
    /** 見始めた・つなぎ直した（'tab:info' の reset）。次に届く一覧を最初のものとして受ける */
    forget(sessionId) { lists.delete(sessionId); marks.delete(sessionId); },
  };
}

/**
 * ダウンロードの入口と一覧。
 * @param deps.cancelDownload ダウンロードを中止する操作
 * @param deps.session    () => 右の欄が映している会話
 * @param [deps.store]    一覧の置き場（createDownloadStore）
 * @param [deps.preview]  () => ファイルの入口（open・menu。web/file-preview.mjs）
 * @param [deps.phone]    () => スマホの幅か
 * @param [deps.notify]   止められなかったときの知らせ
 * @returns button（アドレスバーの ⋮ の左に置く）・pop と sheet（欄の枠に足す）・paint・set・forget・menuItem・close
 */
export function createDownloadsUi({ cancelDownload, mountRows, session, store = createDownloadStore(), preview = () => null, phone = () => false, notify = () => {} } = {}) {
  let open = null, openFor = null;   // open: 'pop'（PC の吹き出し）| 'sheet'（スマホの一覧）
  let content = null, leaving = null;   // leaving: 隠れ終わるまで残している中身
  const shownOf = (node, on) => setShownOnChange(node, on, { kind: 'fast' });
  const dropContent = () => { const old = leaving; leaving = null; old?.dispose(); };
  const button = browserButton('download', t('tabs:downloads.title'), () => (open ? close(true) : show()));
  button.classList.add('dl-btn'); button.setAttribute('aria-haspopup', 'dialog'); button.setAttribute('aria-expanded', 'false'); fadeOut(button);
  const ring = svgEl('svg', { class: 'dl-ring', viewBox: '0 0 34 34', 'aria-hidden': 'true' });
  const arc = svgEl('circle', { class: 'pg', cx: 17, cy: 17, r: 15, 'stroke-dasharray': RING.toFixed(2) });
  ring.append(svgEl('circle', { class: 'tr', cx: 17, cy: 17, r: 15 }), arc);
  const dot = el('span', 'dl-dot'), moreDot = el('span', 'dl-dot');
  fadeOut(ring); fadeOut(dot); fadeOut(moreDot); button.append(ring, dot);
  const pop = el('div', 'dl-pop'); pop.setAttribute('role', 'list'); pop.setAttribute('aria-label', t('tabs:downloads.title')); fadeOut(pop);
  const sheet = el('div', 'dl-sheet'); sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-label', t('tabs:downloads.title')); fadeOut(sheet);
  let sheetClose = null;
  const sheetControls = { close: () => close(true), closeButton: button => { sheetClose = button; } };
  /** スマホの入口（アドレスバーの ⋮）。ボタンと同じ行に居る */
  const more = () => button.parentElement?.querySelector?.('.bu-more') ?? null;
  const inMenu = node => Boolean(node?.closest?.('.pop.menu'));

  function fill(box, list) {
    const focused = box.contains(document.activeElement);
    const props = {
      records: list, subtext: downloadSubText, translate: t,
      onOpen(path, element) {
        preview()?.open?.({ path, line: null }, element);
        close(false);
      },
      onMenu(path, element) {
        // An absolute path resolves on the host. "Use in conversation" targets the current composer.
        const bounds = element.getBoundingClientRect();
        preview()?.menu?.(bounds.left, bounds.bottom + 4, { path, kind: 'file', element });
      },
      onStop: stop,
      sheet: box === sheet ? sheetControls : undefined,
    };
    if (content) content.update(props);
    else content = mountRows(box, props);
    if (focused && !box.contains(document.activeElement)) (box.querySelector('button:not(:disabled)') ?? (open === 'sheet' ? sheetClose : button)).focus({ preventScroll: true });
  }
  function stop(record) {
    if (!record || !openFor) return;
    cancelDownload({ sessionId: openFor, id: record.id })
      .then(result => { if (result?.stopped !== true) notify(t('files.actionFailed')); }, () => notify(t('files.actionFailed')));
  }
  function show() {
    const id = session();
    if (open || !id || !store.list(id).length) return;
    dropContent();
    const host = pop.parentElement?.getBoundingClientRect?.(), bar = button.parentElement?.getBoundingClientRect?.();
    openFor = id; open = phone() ? 'sheet' : 'pop';
    if (open === 'pop') {
      const at = button.getBoundingClientRect();
      if (host && bar) { pop.style.top = `${bar.bottom - host.top + 4}px`; pop.style.right = `${Math.max(8, host.right - at.right)}px`; }
      shownOf(pop, true); button.setAttribute('aria-expanded', 'true'); button.classList.add('on');
      document.addEventListener('pointerdown', onOutside, true);
    } else {
      // アドレスバーは残し、その下を覆う（スマホでは欄そのものが位置の基準。基準は出してからでないと測れない）
      shownOf(sheet, true);
      const base = sheet.offsetParent?.getBoundingClientRect?.();
      sheet.style.top = `${base && bar ? Math.max(0, bar.bottom - base.top) : 0}px`;
    }
    paint();
    (open === 'sheet' ? sheetClose : pop.querySelector('button:not(:disabled)'))?.focus?.({ preventScroll: true });
  }
  function hide(focusBack) {
    if (!open) return;
    const was = open; open = null; openFor = null;
    // 中身は隠れ終わってから外す（薄くなる間は見えたまま。その間に開き直したら、開く前に外す）
    dropContent(); leaving = content; content = null;
    Promise.all([shownOf(pop, false), shownOf(sheet, false)]).then(() => { if (!open) dropContent(); });
    button.setAttribute('aria-expanded', 'false'); button.classList.remove('on');
    document.removeEventListener('pointerdown', onOutside, true);
    if (focusBack) (was === 'pop' ? button : more())?.focus?.({ preventScroll: true });
  }
  function close(focusBack = false) { if (!open) return; hide(focusBack); paint(); }
  // 外を押したら閉じる。行の ⋯ のメニュー（body に出る）の中は外に数えない
  function onOutside(event) { if (open === 'pop' && !pop.contains(event.target) && !button.contains(event.target) && !inMenu(event.target)) close(false); }
  // フォーカスが一覧の外のものへ移ったら閉じる（行き先の無い blur ＝窓の切り替えなどでは閉じない）
  pop.addEventListener('focusout', event => { const next = event.relatedTarget; if (open === 'pop' && next && !pop.contains(next) && next !== button && !inMenu(next)) close(false); });
  for (const box of [pop, sheet]) box.addEventListener('keydown', event => { if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close(true); } });

  /** 映している会話の今の一覧で、ボタン・点・開いている一覧を描く。会話か幅が替わったら、開いていた一覧は閉じる */
  function paint() {
    const id = session(), list = id ? store.list(id) : [], active = running(list), small = phone();
    if (open && (openFor !== id || !list.length || (open === 'sheet') !== small)) hide(false);
    if (open) store.seen(id);
    const label = active.length ? t('tabs:downloads.running', { count: active.length }) : t('tabs:downloads.title');
    shownOf(button, list.length > 0); button.title = label; button.setAttribute('aria-label', label);
    shownOf(ring, active.length > 0);
    if (active.length) arc.setAttribute('stroke-dashoffset', (RING * (1 - (downloadProgress(list) ?? 0))).toFixed(2));
    const unseen = Boolean(id) && store.unseen(id);
    shownOf(dot, !(active.length > 0 || !unseen));
    const anchor = more();
    if (anchor && moreDot.parentElement !== anchor) anchor.append(moreDot);
    shownOf(moreDot, Boolean(small && !open && (active.length > 0 || unseen)));
    if (open) fill(open === 'pop' ? pop : sheet, list);
  }
  return {
    button, pop, sheet, store, paint, close,
    dispose() {
      hide(false); dropContent();
      for (const element of [button, pop, sheet, moreDot]) element.remove();
    },
    set(sessionId, downloads) { store.set(sessionId, downloads); },
    forget(sessionId) { store.forget(sessionId); },
    /** スマホの ⋮ のメニューの項目（ダウンロードのある会話でだけ）。右の値は進行中の全体の割合 */
    menuItem() {
      const id = session(), list = id ? store.list(id) : [];
      if (!list.length) return null;
      const progress = downloadProgress(list);
      return { label: t('tabs:downloads.title'), ...(progress == null ? {} : { hint: `${Math.round(progress * 100)}%` }), onClick: () => show() };
    },
  };
}
