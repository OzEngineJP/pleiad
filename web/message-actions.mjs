// 発言の操作。
// 発言者の行の右に、コピー（時刻の左）と ⋯（操作の列）を置く。⋯ と右クリック（タッチは長押し）は同じメニューを開く。
// 「エージェントに渡した原文を見る」は、添付の一覧と同じ作りの <dialog> のモーダルで見せる。
import { el, svgEl } from './dom.mjs';
import { t } from './i18n.mjs';
import { writeClipboard } from './clipboard.mjs';
import { copyOrNotify } from './file-actions.mjs';
import { isComposingKey } from './keyboard.mjs';
import { openExternalLink } from './link-open.mjs';
import { copyIcon, selectTextIcon, jumpIcon, forkIcon, editIcon, editTextIcon, resendIcon, fileIcon, reportIcon, linkIcon, reactIcon, replyIcon, trashIcon } from './icons.mjs';
import { recentEmoji } from './emoji-picker.mjs';
import { attachmentMessageIndex } from './timeline.mjs';
import { PRESS_HINT, PRESS_HINT_END } from './long-press.mjs';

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

/** コピーできた印（1.2 秒の ✓）と読み上げ。button が無ければ読み上げだけ */
export function flashCopied(button, message = t('chat.message.copied')) {
  announce(message);
  if (!button) return;
  button.classList.add('done');
  clearTimeout(button.doneTimer);
  button.doneTimer = setTimeout(() => button.classList.remove('done'), COPIED_MS);
}

/** 写して印を出す。メニューの項目が使い、写せなければ false（その項目の行に「コピーできませんでした」と出る） */
export async function copyToClipboard(text, button = null) {
  if (!(await writeClipboard(text))) return false;
  flashCopied(button);
  return true;
}

/** 道具のボタン（発言者の行・投稿の道具・原文の面）のコピー。写せなければ知らせを出す */
export async function copyFromButton(text, button = null) {
  if (!(await copyOrNotify(text))) return false;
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
 * link: 「リンクをコピー」を置く（コピーの上。使えるかは呼び手が disabled で決める）。confirm は ✓ を見せてから閉じる項目
 * reply: 返信の項目の字（先頭。チャンネル「スレッドで返信」・スレッド「この投稿に返信」・チャット「引用して返信」）。空なら置かない
 * select: 「テキストを選択」をコピーのすぐ下に置く（シートで出すメニューだけ。マウスでは本文をそのまま選べる）
 * inline: 「編集」（その場で本文を直す。Channels の自分の投稿）を、直す・送り直すの組の先頭に置く
 * remove: 「削除」を最後に置く（danger。自分の発言は区切りの後、返答は報告と同じ組）。チャットは置かない（既定 false）
 * @returns {{ key: string, label: string, icon?: string, sep?: boolean, confirm?: boolean, danger?: boolean }[]}
 */
export function messageMenuPlan({ kind = 'user', part = false, canFork = true, shell = false, source = false, editable = true, link = false, reply = '', select = false, inline = false, remove = false } = {}) {
  const items = [];
  if (reply) items.push({ key: 'reply', label: reply, icon: replyIcon });
  if (link) items.push({ key: 'linkCopy', label: t('chat.message.copyLink'), icon: linkIcon, confirm: true });
  items.push({ key: 'copy', label: kind === 'ai' ? t('chat.message.copyReply') : t('chat.message.copy'), icon: copyIcon, ...(link ? { confirm: true } : {}) });
  if (select) items.push({ key: 'selectText', label: t('chat.message.selectText'), icon: selectTextIcon });
  if (shell) items.push({ key: 'toComposer', label: t('chat.system.copyToComposer'), icon: jumpIcon });
  if (canFork) items.push({ key: 'fork', label: part ? t('chat.message.forkPart') : t('chat.message.fork'), icon: forkIcon });
  if (kind === 'user') {
    const fix = [];
    if (inline) fix.push({ key: 'editPost', label: t('chat.message.edit'), icon: editTextIcon });
    // 編集して再送信・再送信は、保存済み（uuid が分かっている）の発言だけ
    if (editable) fix.push({ key: 'edit', label: t('chat.message.editResend'), icon: editIcon }, { key: 'resend', label: t('chat.message.resend'), icon: resendIcon });
    if (source) fix.push({ key: 'source', label: t('chat.message.showSource'), icon: fileIcon });
    if (fix.length) items.push({ key: 'sep', sep: true }, ...fix);
  }
  if (kind === 'ai') items.push({ key: 'sep', sep: true }, { key: 'report', label: t('chat.message.reportAi'), icon: reportIcon });
  if (remove) items.push(...(kind === 'ai' ? [] : [{ key: 'sep', sep: true }]), { key: 'delete', label: t('chat.message.delete'), icon: trashIcon, danger: true });
  return items;
}

/**
 * 作業のダイアログの子の会話の発言のメニューに足す絞り込み（messageMenuPlan の引数）。この会話の発言ではないので、
 * 分岐・編集して再送信・再送信は出さない（子から分岐は作らせない）。コピー・原文を見る（自分の発言）・報告（返答）は本体と同じ項目
 */
export const CHILD_MENU = Object.freeze({ canFork: false, editable: false });

/** 触れる手段が押すことしか無い端末（ホバーが無い）か */
export const hoverless = () => typeof matchMedia === 'function' && matchMedia('(hover:none)').matches;

/** 発言のメニューを下からのシートで出すか（タッチと幅 700px 以下。docs/specs/remote-relay.md の狭い画面と同じ境） */
export const menuAsSheet = () => hoverless() || (typeof matchMedia === 'function' && matchMedia('(max-width:700px)').matches);

/** シート・タッチのメニューの見出し「時刻 · 送った人」（3 か所で同じ形）。マウスの浮きメニューは pointer（今のまま） */
export function messageMenuTitle({ time = '', name = '', pointer }) {
  return menuAsSheet() && time ? `${time} · ${name}` : pointer;
}

// よく使う絵文字: 絵文字の一覧が覚えている「最近」の先頭 5 つ。足りない分はこの順で埋める
const QUICK_FALLBACK = ['👍', '✅', '👀', '🎉', '🙏'];
const QUICK_COUNT = 5;

/**
 * メニューの頭の絵文字の列（よく使う 5 つ ＋ ほかの絵文字）。絵文字を付ける先がある所だけが置く（チャットの発言は置かない）
 * @param {{ pick: (emoji: string) => void, more: () => void }} o
 */
export function reactionTools({ pick, more }) {
  const list = [...new Set([...recentEmoji(), ...QUICK_FALLBACK])].slice(0, QUICK_COUNT);
  return { tools: [
    ...list.map(emoji => ({ label: t('chat.message.reactWith', { emoji }), icon: emoji, onClick: () => pick(emoji) })),
    { label: t('chat.message.reactMore'), icon: reactIcon, onClick: () => more() },
  ] };
}

// ---------------------------------------------------------------- 右クリック・キーボード

// 今までのメニュー（ブラウザーの、リンク・ファイル・コードなどの）を優先する場所。引用カードの本文（.ref-body）は字を選べるので、
// 長押し・右クリックはブラウザーのメニュー（投稿のメニューは、本文の外と ⋮ から出す）
const OWN_MENU = 'a, [data-file-path], [data-file-menu], pre, code, .code-block, img, input, textarea, select, summary, .tc-details, .ref-body';
// 表は、マウスではブラウザーのメニュー（選んだ字のコピー）、指の長押しでは本文と同じ発言のメニュー
const TABLE = '.table-wrap';
// 押しても縮めない所（道具・リアクション・発言のカード。押せば別のことが起きる）
const PRESS_SKIP = 'button, .more-btn, .msg-ref, .reactions, [contenteditable="true"]';

/**
 * 会話の列（root）の発言の右クリック・長押し・キーボード（Shift+F10・メニューキー）を受ける。
 * resolve(target) は { m, part } か null（メニューを出さない場所）、open(hit, at) がメニューを開く。
 * at は { x, y } と、キーボードなら key: true（⋯ の位置に出す）
 */
export function setupMessageMenu(root, { resolve, open }) {
  const own = (target, finger = false) => Boolean(target?.closest?.(finger ? OWN_MENU : `${OWN_MENU}, ${TABLE}`)) && !target.closest('.who-btn');
  // 長押しの contextmenu は web/long-press.mjs が起こしたものか、Android の OS のもの
  const byFinger = (e) => !e.isTrusted || e.pointerType === 'touch';
  root.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented || own(e.target, byFinger(e))) return;
    // 字を選んでいるとき（マウス）はブラウザーのメニュー。長押し（合成の contextmenu）は OS が語を選ぶことがあるので見ない
    if (e.isTrusted && String(getSelection?.() ?? '').trim()) return;
    const hit = resolve(e.target);
    if (!hit) return;
    e.preventDefault();
    const keyboard = !e.clientX && !e.clientY;
    open(hit, { x: e.clientX, y: e.clientY, key: keyboard });
  });
  // 長押しの手応え（タッチ）: 指を止めて少し経つと（web/long-press.mjs の合図。スクロールの指には来ない）、発言がゆっくり縮んで
  // 色が付く（.pressing）。合図の終わり（離した・動かした・スクロールした）と、開いたとき（contextmenu）に外す。
  // 開いた後の色は呼び手の .menu-open が残す（シートの下でどの発言か分かるように）
  let pressed = null;
  const release = () => {
    pressed?.classList.remove('pressing');
    pressed = null;
  };
  root.addEventListener(PRESS_HINT, (e) => {
    release();
    if (own(e.target, true) || e.target?.closest?.(PRESS_SKIP)) return;
    const node = resolve(e.target)?.m;
    if (!node?.classList) return;
    pressed = node;
    node.classList.add('pressing');
  });
  root.addEventListener(PRESS_HINT_END, release);
  root.addEventListener('contextmenu', release, true);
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

export function createHistoryMessageActions(dependencies) {
  const { openMessageMenu, historyBodies } = dependencies;
  const headers = new WeakMap();
  function spine() {
    return svgEl("svg", { class: "spine", "aria-hidden": "true" });   // 線は layoutBranchSpine が引く
  }

  // ---------------------------------------------------------------- 発言

  // 発言の操作（10）。発言者の行のコピーと ⋯、⋯ と右クリック（タッチは長押し）が開く同じメニュー、キーボード（Shift+F10・メニューキー）。
  // コピーは自分の発言なら原文、エージェントの返答なら次の自分の発言までの本文の Markdown（ツールは含めない）。
  // 「ここから分岐」は、返答では ⋯ からその返答の終わりから、続きの発言を右クリックしたときはその発言から。

  function messageHeader(m, who, time, deferred) {
    const paint = historyBodies.messageHeader(who, deferred);
    const labels = { copy: t('chat.message.copy'), more: t('chat.message.more') };
    paint({
      time, labels,
      onCopy: (button) => copyFromButton(messageCopyText(m), button),
      onMore: (button) => openMessageMenu({ m, part: false }, { via: button }),
    });
    who.classList.add('acts');
    headers.set(m, () => {
      paint({ time, labels });
      who.classList.remove('acts');
    });
  }

  /** 読むだけの筋（委譲の詳細）のシステム行から操作を外す。 */
  function stripActions(m) {
    headers.get(m)?.();
    headers.delete(m);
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

  /** コピーする範囲の発言。自分の発言は 1 つ、返答は頭から終わりまで */
  const copiedMessages = (m) => (m.dataset.role === 'user' ? [m] : replyMessages(replyHead(m)));

  /** コピーする字。自分の発言は原文、返答は本文の Markdown をつなげたもの（ツール・考え中は含めない） */
  function messageCopyText(m) {
    if (m.dataset.role === 'user') return m.classList.contains('cmd') ? (m.commandText?.() ?? '') : dependencies.userRaw(m);
    return copiedMessages(m)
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
        mime: p.mime ?? p.file?.mime ?? /^data:([^;,]+)/.exec(p.dataUri ?? '')?.[1] ?? '', kind: p.kind, dataUri: p.dataUri,
        // 出どころと大きさも引き継ぐ（入力欄の一覧が出す）
        ...(p.origin === 'host' || p.origin === 'device' ? { from: p.origin } : {}), ...(Number.isFinite(p.size) ? { size: p.size } : {}) }));
  }

  return {
    spine, messageHeader, stripActions, replyHead, copiedMessages, messageCopyText, forkAtReplyEnd, messageAttachments,
  };
}
