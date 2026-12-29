// ==================== 鍵付きの項目（変更できない理由）の吹き出し ====================
// 追補 1（2026-11-15 承認）。見た目は .tc-when-pop（web/tools.css）と同じ浮く面（--surface-paper + 影）。
// 対象（[data-tip]）へホバー（150ms）・キーボードのフォーカス（:focus-visible）・タップのいずれでも同じ吹き出しを出す。
// 設定の「？」（data-tip-help。web/ui/patterns/HelpTip.tsx）も同じ吹き出しを使う。通り過ぎただけで開かないよう少し遅らせ、名前の側（左）へ寄せて出す。
// 押しても状態は変えず（click を止める）、Esc（焦点を残す）・外を押す・フォーカスが外れる・スクロールで相手が見えなくなる・窓のリサイズで消す。
// Plus の設定の本文（Shadow DOM）の中の [data-tip] も同じように動く。吹き出しの要素は、色と形の届く外側（body か、外側の dialog）に置く。
import { el } from './dom.mjs';
import { t } from './i18n.mjs';

// nolinks: ユーザーの設定だけ止められるエージェント（Devin）で、この PC ではリンクを作れない（Windows の開発者モードが off）
// bundled: 止めると Hooks・プラグインも一緒に止まる（Antigravity の Skills）
// devinHooks: その場所では Pleiad が Devin へ Hook を渡すため、Devin の取り込みが止まって読まれない（段 2 のレビュー S2）
export const LOCK_REASONS = new Set(['own', 'workspace', 'relay', 'admin', 'linked', 'nolinks', 'bundled', 'devinHooks']);

// i18n-dynamic: context.lockReason.
/** セル（{ mode, reason? }）から理由のキーを選ぶ。reason が無ければ mode から決める */
export function lockReasonKey(cell) {
  if (LOCK_REASONS.has(cell?.reason)) return cell.reason;
  return cell?.mode === 'blocked' ? 'relay' : 'own';
}

/** エージェント名とセルから吹き出しの文を作る。cell.tip があればそれ（Hooks の表は理由の細目 detail ごとの文。web/ui/frame/settings/plugins/HooksSettings.tsx） */
export function lockReasonText(agentName, cell) {
  if (typeof cell?.tip === 'string' && cell.tip) return cell.tip;
  return t(`context.lockReason.${lockReasonKey(cell)}`, { agent: agentName });
}

/**
 * 理由が 2 つ以上あるとき、理由ごとに 1 行にした文字列（同じ文は 1 回）。無ければ null。
 * 吹き出し（.cx-tip の white-space: pre-line）はこの改行をそのまま行の区切りにする。「／」でつないで 1 文にはしない
 */
export function joinLockReasons(reasons) {
  const lines = [...new Set([].concat(reasons ?? []).map((s) => String(s ?? '').trim()).filter(Boolean))];
  return lines.length ? lines.join('\n') : null;
}

/**
 * 読み上げ用の理由。改行は読み上げでは区切りにならないので、理由が 2 つ以上なら 1 つずつ文として終える（「…。…。」）。
 * 1 つだけならそのまま。文の終わりの記号がすでにある行は足さない
 */
export function spokenLockReason(reason) {
  const lines = String(reason ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
  if (lines.length < 2) return lines[0] ?? '';
  return lines.map((l) => (/[。．.!?！？]$/.test(l) ? l : t('context.lockAriaSentence', { reason: l }))).join(' ');
}

/** 読み上げ名「{元の名前}（{理由}）」を作る。理由が複数行なら文として区切って読ませる */
export function lockAriaLabel(baseLabel, reason) {
  return t('context.lockAria', { label: baseLabel, reason: spokenLockReason(reason) });
}

const HOVER_MS = 150, HELP_HOVER_MS = 200;
/** ？の左端から、吹き出しの左端までの寄せ */
const HELP_INSET = 24;
const isHelp = node => Boolean(node?.hasAttribute?.('data-tip-help'));
const hoverDelay = node => (isHelp(node) ? HELP_HOVER_MS : HOVER_MS);

let bound = false, tip = null, who = null, tapped = null, tm = null, lastPointer = '', watch = null, watched = null;
let roots = new WeakSet();

function resetState() {
  clearTimeout(tm);
  tm = null;
  who = null;
  tapped = null;
  lastPointer = '';
  if (tip) {
    tip.classList.remove('on');
    if (tip.style) tip.style.transform = '';
    if (tip.isConnected === false) tip = null;
  }
}

function isFocusVisible(node) {
  try { return Boolean(node?.matches?.(':focus-visible')); } catch { return false; }
}

// リンク（<a>）も host（URL の文字）を持つので、種類（11 = DocumentFragment）でも見る
const isShadowRoot = node => node?.nodeType === 11 && Boolean(node.host);
/** node がいる Shadow DOM。外側の文書の中なら null */
const shadowOf = node => { const root = node?.getRootNode?.(); return isShadowRoot(root) ? root : null; };
/** 親の要素。Shadow DOM の一番上なら、その外側の要素（host） */
const parentOf = node => node.parentElement ?? shadowOf(node)?.host ?? null;
/** Shadow DOM の外側で見た node の位置（入れ子なら一番外まで） */
function outsideOf(node) {
  let at = node;
  for (let root = shadowOf(at); root; root = shadowOf(at)) at = root.host;
  return at;
}

function clipRectOf(node) {
  const vw = globalThis.innerWidth || 0, vh = globalThis.innerHeight || 0;
  let top = 0, bottom = vh, left = 0, right = vw;
  // スクロール枠と固定のタブ帯（.cx-tabs）の重なりを差し引き、隠れた相手には出さない
  let p = parentOf(node);
  while (p && p !== document.documentElement) {
    const oy = globalThis.getComputedStyle?.(p)?.overflowY;
    if (oy === 'auto' || oy === 'scroll' || oy === 'clip' || oy === 'hidden') {
      const pr = p.getBoundingClientRect?.();
      if (pr) {
        top = Math.max(top, pr.top);
        bottom = Math.min(bottom, pr.bottom);
        left = Math.max(left, pr.left);
        right = Math.min(right, pr.right);
      }
    }
    p = parentOf(p);
  }
  const tabs = node.closest?.('.cx, .scx')?.querySelector?.('.cx-tabs');
  if (tabs && globalThis.getComputedStyle?.(tabs)?.position === 'sticky') {
    const tr = tabs.getBoundingClientRect?.();
    if (tr && tr.height > 0) top = Math.max(top, tr.bottom);
  }
  return { top, bottom, left, right, vw, vh };
}

/** 出ている吹き出しを消す */
export function hideLockTip() {
  clearTimeout(tm);
  tm = null;
  who = null;
  tapped = null;
  watch?.disconnect?.();
  tip?.classList?.remove('on');
}

/** 出ている間だけ、相手が描き直しで外されていないかを見る（外されたら消す。マウスがまだ同じ鍵の上なら出し直す） */
function watchAnchor(anchor) {
  if (typeof MutationObserver !== 'function' || !document.body) return;
  watched = shadowOf(anchor);
  watch ??= new MutationObserver(() => {
    if (!who || who.isConnected !== false) return;
    hideLockTip();
    let again = null;
    try { again = (watched?.isConnected ? watched : document).querySelector('[data-tip]:hover'); } catch { /* :hover を使えない環境では出し直さない */ }
    if (again) tm = setTimeout(() => { if (again.isConnected !== false) show(again); }, hoverDelay(again));
  });
  watch.disconnect();
  watch.observe(document.body, { childList: true, subtree: true });
  if (watched) watch.observe(watched, { childList: true, subtree: true });   // 外側からは、Shadow DOM の中の描き直しが見えない
}

function place(anchor) {
  if (!tip || !anchor || anchor.isConnected === false) { hideLockTip(); return; }
  const r = anchor.getBoundingClientRect?.();
  if (!r || r.width === 0 || r.height === 0) { hideLockTip(); return; }
  const clip = clipRectOf(anchor);
  if (r.bottom <= clip.top || r.top >= clip.bottom || r.right <= clip.left || r.left >= clip.right) { hideLockTip(); return; }
  const tr = tip.getBoundingClientRect?.();
  const tw = tr?.width ?? 0, th = tr?.height ?? 0;
  const want = isHelp(anchor) ? r.left + r.width / 2 - HELP_INSET : r.right - tw;
  const x = Math.max(8, Math.min(want, (clip.vw || 9999) - tw - 8));
  let y = r.top - th - 8;
  if (y < clip.top + 4) y = r.bottom + 8;
  tip.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
}

function show(anchor) {
  if (!anchor?.dataset?.tip || anchor.isConnected === false) return;
  const host = outsideOf(anchor).closest?.('dialog') ?? document.body ?? document.documentElement;
  if (!host?.append) return;
  if (!tip) {
    tip = el('div', 'cx-tip');
    tip.setAttribute('aria-hidden', 'true');
  }
  if (tip.parentElement !== host) host.append(tip);
  who = anchor;
  tip.textContent = anchor.dataset.tip;
  tip.classList.toggle('help', isHelp(anchor));
  place(anchor);
  if (who === anchor) { tip.classList.add('on'); watchAnchor(anchor); }
}

/** 1 回だけ文書へリスナーを付ける（Node の DOM スタブなど addEventListener が無いときは何もしない） */
export function ensureLockTips() {
  if (bound || typeof document?.addEventListener !== 'function') return;
  bound = true;
  // 文書の側では、Shadow DOM の中の出来事の target が外側の要素に付け替わるので、本当の相手を通り道の先頭から取る
  const originOf = e => e.composedPath?.()[0] ?? e.target;
  const targetOf = e => originOf(e)?.closest?.('[data-tip]') ?? null;
  // 全体のスイッチの中の鍵（data-tip-pass）。スイッチにフォーカスが来たら、その鍵の理由を出す（押す動きは止めない）
  const passOf = node => { try { return node?.querySelector?.(':scope > [data-tip-pass]') ?? null; } catch { return null; } };
  const focusTargetOf = e => targetOf(e) ?? passOf(originOf(e));
  const onOver = e => {
    const tNode = targetOf(e);
    if (!tNode || e.pointerType === 'touch') return;
    if (e.relatedTarget?.closest?.('[data-tip]') === tNode) return;
    if (who === tNode && tip?.classList?.contains('on')) { clearTimeout(tm); return; }
    clearTimeout(tm);
    tm = setTimeout(() => { if (tNode.isConnected !== false) show(tNode); }, hoverDelay(tNode));
  };
  const onOut = e => {
    const tNode = targetOf(e);
    if (!tNode) return;
    if (e.relatedTarget?.closest?.('[data-tip]') === tNode) return;
    clearTimeout(tm);
    if (who === tNode && !isFocusVisible(tNode) && tapped !== tNode) hideLockTip();
  };
  const onFocusIn = e => {
    const tNode = focusTargetOf(e);
    if (!tNode) return;
    clearTimeout(tm);
    if (isFocusVisible(tNode.hasAttribute?.('data-tip-pass') ? originOf(e) : tNode)) { tapped = null; show(tNode); }
  };
  const onFocusOut = e => {
    const tNode = focusTargetOf(e);
    if (tNode && who === tNode) hideLockTip();
  };
  const listen = root => {
    root.addEventListener('pointerover', onOver);
    root.addEventListener('pointerout', onOut);
    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', onFocusOut);
  };
  // Shadow DOM の中どうしの移り（文字の上 → 「？」、欄 → 「？」）は外へ伝わらない。初めて中へ入ったときに、その中でも聞き始める
  const enter = e => {
    for (const node of e.composedPath?.() ?? []) {
      if (!isShadowRoot(node) || roots.has(node)) continue;
      roots.add(node);
      listen(node);
    }
  };
  document.addEventListener('pointerover', enter, true);
  document.addEventListener('focusin', enter, true);
  listen(document);
  document.addEventListener('pointerdown', e => {
    lastPointer = e.pointerType || '';
    if (!targetOf(e)) hideLockTip();
  }, true);
  document.addEventListener('click', e => {
    const tNode = targetOf(e);
    if (!tNode) return;
    const touch = lastPointer === 'touch' || e.pointerType === 'touch';
    // 全体のスイッチの中の鍵は、マウス・キーボードの押しは通す（スイッチとして押せる）。タッチで鍵そのものを押したときだけ理由を出す
    if (tNode.hasAttribute?.('data-tip-pass') && !touch) { hideLockTip(); return; }
    e.preventDefault();
    e.stopPropagation();
    if (touch) {
      if (tapped === tNode && who === tNode && tip?.classList?.contains('on')) hideLockTip();
      else { tapped = tNode; show(tNode); }
    } else {
      tapped = null;
      show(tNode);
    }
  }, true);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && who && tip?.classList?.contains('on')) {
      e.preventDefault();
      e.stopPropagation();
      hideLockTip();
    }
  }, true);
  globalThis.window?.addEventListener?.('scroll', () => { if (who) place(who); }, { passive: true, capture: true });
  globalThis.window?.addEventListener?.('resize', hideLockTip, { passive: true });
}

/** テスト間で状態を初期化する */
export const _resetLockTipForTest = () => {
  watch?.disconnect?.();
  watch = watched = null;
  roots = new WeakSet();
  tip?.remove?.();
  tip = null;
  bound = false;
  resetState();
};
