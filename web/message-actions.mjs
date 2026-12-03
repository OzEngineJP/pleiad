// 発言の操作（docs/design-system.md「メインパネルの情報整理」10、ADR 0067）。
// 発言者の行の右に、コピー（時刻の左）と ⋯（操作の列）を置く。⋯ と右クリック（タッチは長押し）は同じメニューを開く。
// 「エージェントに渡した原文を見る」は、添付の一覧と同じ作りの <dialog> のモーダルで見せる。
import { el, svgEl } from './dom.mjs';
import { t } from './i18n.mjs';
import { isComposingKey } from './keyboard.mjs';
import { openExternalLink } from './link-open.mjs';
import { closeIcon, copyIcon, jumpIcon, forkIcon, editIcon, resendIcon, fileIcon, reportIcon } from './icons.mjs';
import { attachmentMessageIndex } from './timeline.mjs';

export const COPIED_MS = 1200;
export function aiReportUrl() {
  return 'https://github.com/OzEngineJP/pleiad/issues/new?' + new URLSearchParams({
    title: t('chat.message.reportTitle'), body: t('chat.message.reportBody'),
  });
}

export function reportAiContent() { return openExternalLink(aiReportUrl(), { external: true }); }

const svg = (paths, extra = {}) => {
  const s = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', ...extra });
  for (const p of paths) s.append(p);
  return s;
};
const path = (d) => svgEl('path', { d });

/** コピーの絵（重なった 2 枚）と、コピーできたときの ✓ */
export function copyGlyphs() {
  const copy = svg([svgEl('rect', { x: 8, y: 8, width: 12, height: 12, rx: 2.5 }), path('M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2')], { class: 'copy-glyph' });
  const ok = svg([path('M5 12.5l4.5 4.5L19 7.5')], { class: 'copied-glyph' });
  return [copy, ok];
}

/** 「…」の絵（縦の 3 点。点は塗り。docs/design-system.md「「…」の形」） */
function dots() {
  const s = svg([]);
  for (const cy of [5, 12, 19]) s.append(svgEl('circle', { cx: 12, cy, r: 1.3 }));
  return s;
}

/**
 * 発言者の行に置くボタン 2 つ。名前は「コピー」「この発言の操作」。押したときの中身は呼び手が付ける
 * @returns {{ copy: HTMLButtonElement, more: HTMLButtonElement }}
 */
export function actionButtons() {
  const copy = el('button', 'who-btn who-copy');
  copy.type = 'button';
  copy.setAttribute('aria-label', t('chat.message.copy'));
  copy.title = t('chat.message.copy');
  copy.append(...copyGlyphs());
  const more = el('button', 'who-btn who-more');
  more.type = 'button';
  more.setAttribute('aria-label', t('chat.message.more'));
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-expanded', 'false');
  more.title = t('chat.message.more');
  more.append(dots());
  return { copy, more };
}

// ---------------------------------------------------------------- コピー

let live = null;
/** 読み上げだけの知らせ（見た目には出さない） */
export function announce(text) {
  if (!live?.isConnected) {
    live = el('div', 'sr-live');
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    document.body.append(live);
  }
  live.textContent = '';
  // 同じ文が続けて来ても読み直されるよう、置き直しを 1 コマ遅らせる
  requestAnimationFrame(() => { live.textContent = text; });
}

/** 字をクリップボードへ写す。写せたら true */
export async function writeClipboard(text) {
  try { await navigator.clipboard.writeText(String(text ?? '')); return true; } catch { return false; }
}

/** コピーできた印（1.2 秒の ✓）と読み上げ。button が無ければ読み上げだけ */
export function flashCopied(button, message = t('chat.message.copied')) {
  announce(message);
  if (!button) return;
  button.classList.add('done');
  clearTimeout(button.doneTimer);
  button.doneTimer = setTimeout(() => button.classList.remove('done'), COPIED_MS);
}

/** 写して印を出す。button は ⋯ から開いたメニューの項目では null（読み上げだけ）、発言者の行のコピーではそのボタン */
export async function copyToClipboard(text, button = null) {
  if (!(await writeClipboard(text))) return false;
  flashCopied(button);
  return true;
}

// ---------------------------------------------------------------- メニューの中身

/**
 * メニューの項目の並び（順と有無。押したときの動きは呼び手が key で決める）。
 * kind: 'user' 自分の発言 / 'ai' エージェントの返答 / 'cmd' スラッシュコマンド・! の行
 * part: 続きの発言（見出しの行の無い、同じ返答の後ろの部分）を右クリックしたとき。分岐の文言が「この発言から分岐」になる
 * touch: 時刻の行を先頭に置く（ホバーが無く、時刻を出す手段が押すことしか無いので）
 * icon は項目の左の絵（<svg> の字。メニューが描く）。メニューに出す側は項目へ icon を写す
 * @returns {{ key: string, label: string, icon?: string, sep?: boolean }[]}
 */
export function messageMenuPlan({ kind = 'user', part = false, canFork = true, shell = false, source = false, editable = true } = {}) {
  const items = [{ key: 'copy', label: kind === 'ai' ? t('chat.message.copyReply') : t('chat.message.copy'), icon: copyIcon }];
  if (shell) items.push({ key: 'toComposer', label: t('chat.system.copyToComposer'), icon: jumpIcon });
  if (canFork) items.push({ key: 'fork', label: part ? t('chat.message.forkPart') : t('chat.message.fork'), icon: forkIcon });
  if (kind === 'user') {
    // 編集・再送信は、保存済み（uuid が分かっている）の発言だけ
    if (editable) items.push({ key: 'sep', sep: true }, { key: 'edit', label: t('chat.message.editResend'), icon: editIcon }, { key: 'resend', label: t('chat.message.resend'), icon: resendIcon });
    if (source) items.push(...(editable ? [] : [{ key: 'sep', sep: true }]), { key: 'source', label: t('chat.message.showSource'), icon: fileIcon });
  }
  if (kind === 'ai') items.push({ key: 'sep', sep: true }, { key: 'report', label: t('chat.message.reportAi'), icon: reportIcon });
  return items;
}

/**
 * 作業のダイアログの子の会話の発言のメニューに足す絞り込み（messageMenuPlan の引数）。この会話の発言ではないので、
 * 分岐・編集して再送信・再送信は出さない（子から分岐は作らせない）。コピー・原文を見る（自分の発言）・報告（返答）は本体と同じ項目
 */
export const CHILD_MENU = Object.freeze({ canFork: false, editable: false });

/** 触れる手段が押すことしか無い端末（ホバーが無い）か */
export const hoverless = () => typeof matchMedia === 'function' && matchMedia('(hover:none)').matches;

// ---------------------------------------------------------------- 右クリック・キーボード

// 今までのメニュー（ブラウザーの、リンク・ファイル・コードなどの）を優先する場所
const OWN_MENU = 'a, [data-file-path], [data-file-menu], pre, code, .code-block, img, input, textarea, select, summary, .tc-details, .table-wrap';

/**
 * 会話の列（root）の発言の右クリック・長押し・キーボード（Shift+F10・メニューキー）を受ける。
 * resolve(target) は { m, part } か null（メニューを出さない場所）、open(hit, at) がメニューを開く。
 * at は { x, y } と、キーボードなら key: true（⋯ の位置に出す）
 */
export function setupMessageMenu(root, { resolve, open }) {
  const own = (target) => Boolean(target?.closest?.(OWN_MENU)) && !target.closest('.who-btn');
  root.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented || own(e.target)) return;
    // 字を選んでいるとき（マウス）はブラウザーのメニュー。長押し（合成の contextmenu）は OS が語を選ぶことがあるので見ない
    if (e.isTrusted && String(getSelection?.() ?? '').trim()) return;
    const hit = resolve(e.target);
    if (!hit) return;
    e.preventDefault();
    const keyboard = !e.clientX && !e.clientY;
    open(hit, { x: e.clientX, y: e.clientY, key: keyboard });
  });
  // Shift+F10・メニューキーは、ブラウザーが contextmenu を起こさないことがあるので自分でも受ける
  root.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || isComposingKey(e)) return;
    if (!(e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) return;
    if (own(e.target)) return;
    const hit = resolve(e.target);
    if (!hit) return;
    e.preventDefault();
    open(hit, { x: 0, y: 0, key: true });
  });
}

// ---------------------------------------------------------------- 原文のモーダル

let openDialog = null;

/**
 * 「エージェントに渡した原文」のモーダル。添付の一覧の面（web/attachment-list.mjs）と同じ作り。
 * 700px 以下は下からのシート。Esc・閉じる・背後の押下で閉じ、フォーカスは opener（⋯）へ戻す。
 * variants を渡すと、頭に切り替え（チャンネルのスレッドで bot ごとに渡した原文。web/channels/thread.mjs）
 * @param {{ text?: string, at?: string, opener?: HTMLElement | null, variants?: { label: string, text: string, at?: string }[] }} o
 */
export function openSourceDialog({ text = '', at = '', opener = null, variants = null }) {
  if (variants?.length) ({ text, at = '' } = variants[0]);
  openDialog?.close();
  const dialog = el('dialog', 'src-dlg');
  const titleId = `srcTitle${Math.random().toString(36).slice(2, 8)}`;
  dialog.setAttribute('aria-labelledby', titleId);
  const inner = el('div', 'src-in');
  const head = el('div', 'src-head');
  const heading = el('h3', null, t('chat.message.sourceTitle'));
  heading.id = titleId;
  head.append(heading);
  if (at) head.append(el('span', 'src-time', at));
  const copy = el('button', 'btn btn-quiet src-btn');
  copy.type = 'button';
  const [glyph, done] = copyGlyphs();
  const copyLabel = el('span', null, t('chat.message.copy'));
  copy.append(glyph, done, copyLabel);
  const close = el('button', 'btn btn-icon');
  close.type = 'button';
  close.innerHTML = closeIcon;
  close.setAttribute('aria-label', t('dialog.close'));
  close.title = t('dialog.closeWithEscape');
  head.append(copy, close);
  const body = el('pre', 'src-body', String(text ?? ''));
  body.tabIndex = 0;
  const time = head.querySelector('.src-time');
  let tabs = null;
  if (variants?.length > 1) {
    tabs = el('div', 'src-tabs');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', t('chat.message.sourceFor'));
    variants.forEach((v, i) => {
      const b = el('button', 'src-tab', v.label);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(i === 0));
      b.onclick = () => {
        text = v.text;
        body.textContent = v.text;
        if (time) time.textContent = v.at ?? '';
        for (const x of tabs.children) x.setAttribute('aria-pressed', String(x === b));
      };
      tabs.append(b);
    });
  }
  inner.append(el('div', 'src-handle'), head, ...(tabs ? [tabs] : []), body);
  dialog.append(inner);

  let timer = 0;
  copy.onclick = async () => {
    if (!(await writeClipboard(text))) return;
    announce(t('chat.message.copied'));
    copyLabel.textContent = t('chat.message.copied');
    copy.classList.add('done');
    clearTimeout(timer);
    timer = setTimeout(() => { copyLabel.textContent = t('chat.message.copy'); copy.classList.remove('done'); }, COPIED_MS);
  };
  const shut = () => { if (dialog.open) dialog.close(); };
  close.onclick = shut;
  // ダイアログ自身が click の対象になるのは背後の覆いを押したときだけ（中身は inner が覆う）
  dialog.addEventListener('click', (e) => { if (e.target === dialog) shut(); });
  dialog.addEventListener('close', () => {
    clearTimeout(timer);
    if (openDialog?.dialog === dialog) openDialog = null;
    dialog.remove();
    if (opener?.isConnected) opener.focus?.({ preventScroll: true });
  });
  document.body.append(dialog);
  dialog.showModal();
  body.focus({ preventScroll: true });
  openDialog = { dialog, close: shut };
  return openDialog;
}

export function createHistoryMessageActions(dependencies) {
  const {
    openMessageMenu,
  } = dependencies;
  function spine() {
    const svg = svgEl("svg", { class: "spine", "aria-hidden": "true" });
    svg.append(svgEl("path", { d: "M20,0 L20,0" }));
    return svg;
  }

  // ---------------------------------------------------------------- 発言

  // 発言の操作（10）。発言者の行のコピーと ⋯、⋯ と右クリック（タッチは長押し）が開く同じメニュー、キーボード（Shift+F10・メニューキー）。
  // コピーは自分の発言なら原文、エージェントの返答なら次の自分の発言までの本文の Markdown（ツールは含めない）。
  // 「ここから分岐」は、返答では ⋯ からその返答の終わりから、続きの発言を右クリックしたときはその発言から。

  /** 発言者の行の操作を付ける（コピー・⋯）。ボタンは whoLine が置いてある。読むだけの筋（委譲の詳細）では、システム側の行だけ stripActions で外す（人の発言と返答は本体と同じ操作を持つ） */
  function wireActions(m) {
    const who = m.querySelector(':scope > .who');
    const copy = who?.querySelector('.who-copy'), more = who?.querySelector('.who-more');
    if (copy) copy.onclick = (e) => { e.stopPropagation(); copyToClipboard(messageCopyText(m), copy); };
    if (more) more.onclick = (e) => { e.stopPropagation(); openMessageMenu({ m, part: false }, { via: more }); };
  }

  /** 読むだけの筋（委譲の詳細）の発言から、操作を外す */
  function stripActions(m) {
    const who = m.querySelector(':scope > .who');
    who?.querySelectorAll('.who-btn').forEach(b => b.remove());
    who?.classList.remove('acts');
    return m;
  }

  /** 返答の頭（見出しの行のある発言）。続きの発言から前へ辿る */
  function replyHead(m) {
    if (!m.classList.contains('cont')) return m;
    for (let w = m.closest('.mw')?.previousElementSibling; w; w = w.previousElementSibling) {
      const x = w.querySelector?.(':scope .m.ai');
      if (x && !x.classList.contains('cont')) return x;
      if (w.querySelector?.(':scope .m.user:not(.cmd)')) break;
    }
    return m;
  }

  /** 返答（頭から、次の自分の発言・次の返答の前まで）の発言 */
  function replyMessages(head) {
    const out = [head];
    for (let w = head.closest('.mw')?.nextElementSibling; w; w = w.nextElementSibling) {
      const x = w.querySelector?.(':scope .m[data-role]');
      if (!x) continue;
      if (x.dataset.role === 'user' && !x.classList.contains('cmd')) break;
      if (x.classList.contains('ai')) { if (!x.classList.contains('cont')) break; out.push(x); }
    }
    return out;
  }

  /** コピーする字。自分の発言は原文、返答は本文の Markdown をつなげたもの（ツール・考え中は含めない） */
  function messageCopyText(m) {
    if (m.dataset.role === 'user') return m.classList.contains('cmd') ? (m.commandText?.() ?? '') : dependencies.userRaw(m);
    return replyMessages(replyHead(m))
      .flatMap(x => [...x.querySelectorAll(':scope > .body')].map(b => b.dataset.raw ?? b.textContent ?? ''))
      .filter(Boolean).join('\n\n');
  }

  /** ⋯ から返答の終わりへ分岐するときの発言。uuid のある最後の発言（走っている最中の末尾は uuid がまだ無い） */
  function forkAtReplyEnd(head) {
    return replyMessages(head).reverse().find(x => x.dataset.uuid) ?? null;
  }

  /** 発言（data.messages[index]）に人が付けた添付を、入力欄の添付の形にする（再送信・↑ の呼び出し） */
  function messageAttachments(data, index) {
    return (data.presents ?? []).filter(p => attachmentMessageIndex(data.messages, p) === index)
      // 名前は captionParams.name（新しい記録）。無い過去の記録は保存された見出し「添付: 名前」から取る
      .map(p => ({ path: p.path, name: p.captionParams?.name || p.caption?.replace(/^添付:\s*/, '') || p.path.split(/[\\/]/).at(-1),
        mime: p.mime ?? /^data:([^;,]+)/.exec(p.dataUri ?? '')?.[1] ?? '', kind: p.kind, dataUri: p.dataUri,
        // 出どころと大きさも引き継ぐ（入力欄の一覧が出す）
        ...(p.origin === 'host' || p.origin === 'device' ? { from: p.origin } : {}), ...(Number.isFinite(p.size) ? { size: p.size } : {}) }));
  }

  return {
    spine, wireActions, stripActions, replyHead, messageCopyText, forkAtReplyEnd, messageAttachments,
  };
}
