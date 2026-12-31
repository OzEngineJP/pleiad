// ファイルの操作メニュー。
// ⋯ ボタン・右クリック・Shift+F10 のどれでも同じ中身を開く。場所（右パネルの頭・ツリー・画像・会話のリンク）で変えない。
// 開くのは web/client.mjs の showMenu（会話一覧と同じ 1 つのメニュー。2 つ持つと同時に開きうる）。
// OS の操作（エクスプローラー・ブラウザー）はサーバーのある PC の画面から見ているときだけ出す。
// 出さないだけでなく、サーバーも断る（core/server.mjs の revealPath / openPath）。
import { el } from './dom.mjs';
import { t } from './i18n.mjs';
import { writeClipboard } from './clipboard.mjs';
import { setShownOnChange } from './ui/shown-state.mjs';
import { hide } from './motion.mjs';
import { folderIcon, openInBrowserIcon, copyIcon, downloadIcon, fileIcon, closeIcon } from './icons.mjs';

const isHtml = path => /\.html?$/i.test(String(path ?? ''));

/**
 * メニューの項目。run(action) が実際の操作をする（file-preview.mjs）。開くのは Pleiad のページ（クリック）なので、ここには OS の操作と写す・持ち出すだけを並べる。
 * @param {{ path:string, kind?:'file'|'directory'|null }} target
 * @param {{ osActions:boolean, canUse?:boolean, defaultAppAllowed?:boolean, run:(action:string)=>void }} env
 *   defaultAppAllowed はサーバーが既定のアプリで開いてよいと返した種類の実体か（core/server.mjs の resolvePath）
 */
export function fileMenuItems(target, { osActions, canUse = true, run, defaultAppAllowed = false, platform = globalThis.navigator?.platform ?? '' }) {
  const directory = target.kind === 'directory';
  const item = (label, action) => {
    const icon = ({ reveal:folderIcon, external:openInBrowserIcon, default:openInBrowserIcon,
      copy:copyIcon, copyRelative:copyIcon, save:downloadIcon, use:fileIcon })[action];
    return { label, icon, onClick: () => run(action) };
  };
  const mac = /Mac|darwin/i.test(platform);
  const groups = [
    [
      osActions && item(mac ? t('files.menu.revealFinder') : directory ? t('files.menu.revealFolder') : t('files.menu.revealFile'), 'reveal'),
      osActions && (directory || isHtml(target.path)) && item(t('browser.openExternal'), 'external'),
      osActions && !directory && defaultAppAllowed && item(t('files.menu.openDefault'), 'default'),
    ],
    [item(t('files.menu.copyPath'), 'copy'), item(t('files.menu.copyRelative'), 'copyRelative')],
    [!directory && item(t('files.menu.save'), 'save'), canUse && item(t('files.menu.use'), 'use')],
  ].map(group => group.filter(Boolean)).filter(group => group.length);
  return groups.flatMap((group, i) => i ? [{ sep: true }, ...group] : group);
}

/**
 * パスをクリップボードへ写し、短い知らせを出す。relative は相対パスか（知らせの文言だけが違う）。
 * 右パネルの ⋯・会話の可視化のカードが同じものを使う（挙動と文言をそろえる）
 */
export async function copyPathText(text, relative = false) {
  if (await writeClipboard(text)) notify(relative ? t('files.copiedRelative') : t('files.copiedPath'));
  else notify(relative ? t('files.copyRelativeFailed') : t('files.copyPathFailed'));
}

/** 写せたときの印は呼び手がボタンに出し、写せなかったときだけここで知らせる。写せたら true */
export async function copyOrNotify(text) {
  const copied = await writeClipboard(text);
  if (!copied) notify(t('timeline.code.copyFailed'));
  return copied;
}

/** 作業ディレクトリからの相対パス。外にあれば null */
export function relativeTo(path, cwd) {
  if (!path || !cwd) return null;
  const norm = s => String(s).replaceAll('\\', '/').replace(/\/+$/, '');
  const p = norm(path), base = norm(cwd);
  const windows = /^[a-z]:\//i.test(p);
  const same = (a, b) => (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (same(p, base)) return '.';
  if (!same(p.slice(0, base.length + 1), `${base}/`)) return null;
  const rel = p.slice(base.length + 1);
  return windows ? rel.replaceAll('/', '\\') : rel;
}

/** 同じファイルか（区切りの違い、Windows の大文字小文字を無視する） */
export function samePath(a, b) {
  if (!a || !b) return false;
  const norm = s => String(s).replaceAll('\\', '/').replace(/\/+$/, '');
  const x = norm(a), y = norm(b);
  return /^[a-z]:\//i.test(x) ? x.toLowerCase() === y.toLowerCase() : x === y;
}

const TOAST_MS = 4000;
// いま出している知らせが消えるまでの時間（notify の ms で変える。次の notify は既定の 4 秒に戻る）
let toastMs = TOAST_MS;
// toastHover はポインターが載っている間、toastFocus はフォーカスが中にある間。toastBack はフォーカスが入る前に居た所
let toastTimer, toastHover = false, toastFocus = false, toastBack = null;
// いま出している知らせが、ボタンを押されずに閉じたとき（時間切れ・✕・次の知らせに替わった）に呼ぶもの（notify の onClose）
let toastClose = null;
/** 閉じた合図を 1 度だけ送る（ボタンを押したときは送らない） */
function settleToast() {
  const done = toastClose; toastClose = null;
  if (done) try { done(); } catch (e) { console.error(e); }
}
function hideToast(box) {
  clearTimeout(toastTimer); toastHover = toastFocus = false; setShownOnChange(box, false, { kind: 'fast' });
  box.classList.remove('has-action');
  box.querySelector('.file-toast-action')?.remove();
  settleToast();
}
/** 消えるまでの時間を数え直す。ポインターが載っている・フォーカスが中にある間は数えない */
function armToast(box) {
  clearTimeout(toastTimer);
  if (!toastHover && !toastFocus) toastTimer = setTimeout(() => hideToast(box), toastMs);
}
function createToast() {
  const box = el('div', 'file-toast');
  hide(box);   // 出すのは notify（作った直後は隠れていて、出すときに動く）
  // 読み上げるのは文だけ（✕ の名前まで読ませない）ので、role は文の側に付ける
  const text = el('span', 'file-toast-text'); text.setAttribute('role', 'status');
  const close = el('button', 'btn btn-icon file-toast-close'); close.type = 'button'; close.innerHTML = closeIcon;
  close.title = t('files.toastClose'); close.setAttribute('aria-label', t('files.toastClose'));
  close.onclick = () => {
    // キーボードで来て閉じたときは、来る前に居た所へフォーカスを返す
    const back = box.contains(document.activeElement) ? toastBack : null;
    hideToast(box);
    if (back?.isConnected) back.focus();
  };
  // タッチは指を置いている間だけ pointerenter〜pointerleave になる（mouseenter だと、ほかを触るまで載ったままになる）
  box.addEventListener('pointerenter', () => { toastHover = true; armToast(box); });
  box.addEventListener('pointerleave', () => { toastHover = false; armToast(box); });
  box.addEventListener('focusin', event => { if (!toastFocus) toastBack = event.relatedTarget ?? null; toastFocus = true; armToast(box); });
  box.addEventListener('focusout', event => { toastFocus = !!event.relatedTarget && box.contains(event.relatedTarget); armToast(box); });
  box.append(text, close);
  return box;
}

/**
 * 短い知らせ（コピーした・開けなかった）。4 秒で消える。右端の ✕ でも消せる。
 * ポインターが載っている・フォーカスが中にある間は消さず、離れたら 4 秒を数え直す。
 * 拡大表示（モーダルの dialog）が開いていればその中に出す（外に出すと背景の幕の下に隠れる）
 * @param {string} text
 * @param {{ label: string, onClick: () => void } | null} [action] 文の横に出すボタン（「元に戻す」など）
 * @param {{ ms?: number, onClose?: () => void }} [options] ms: 消えるまでの時間（既定 4000。ゴミ箱の「元に戻す」は 6000）。
 *   onClose: ボタンを押されずに閉じたとき（時間切れ・✕・次の知らせに替わった）に 1 度だけ呼ぶ（投稿の削除は、ここでホストへ送る）
 */
export function notify(text, action = null, { ms = TOAST_MS, onClose = null } = {}) {
  // 前の知らせは、ここで替わって閉じる（待っていたものを先に片付ける）
  settleToast();
  toastClose = typeof onClose === 'function' ? onClose : null;
  toastMs = Number.isFinite(ms) && ms > 0 ? ms : TOAST_MS;
  const doc = document;
  const host = doc.querySelector('dialog[open]') ?? doc.body;
  const box = doc.querySelector('.file-toast') ?? createToast();
  // 置き場所を移すと「離れた」が届かないことがあるので、載っている扱いをやめる
  if (box.parentNode !== host) { toastHover = toastFocus = false; host.append(box); }
  const label = box.querySelector('.file-toast-text');
  label.textContent = text;
  box.querySelector('.file-toast-action')?.remove();
  box.classList.remove('has-action');
  box.classList.remove('wrap');
  if (action && typeof action.label === 'string' && typeof action.onClick === 'function') {
    const act = el('button', 'btn file-toast-action');
    act.type = 'button';
    act.textContent = action.label;
    act.onclick = () => {
      const handler = action.onClick;
      toastClose = null;   // ボタンで閉じたときは onClose を呼ばない（「元に戻す」で削除を送らない）
      hideToast(box);
      handler();
    };
    box.insertBefore(act, box.querySelector('.file-toast-close'));
    box.classList.add('has-action');
  }
  setShownOnChange(box, true, { kind: 'fast' });
  // 1 行の丸い形に収まる文はそのまま。… で切れてしまう文だけ（理由と次にすることまで読めるよう）折り返す
  if (label.scrollWidth > label.clientWidth) box.classList.add('wrap');
  armToast(box);
}

/** ダウンロードを始める（<a download> を押すのと同じ）。殻でもブラウザーでも既定のダウンロードになる */
export function download(href, name = '') {
  const a = el('a'); a.href = href; a.download = name; a.hidden = true;
  document.body.append(a); a.click(); a.remove();
}
