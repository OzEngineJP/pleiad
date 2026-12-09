// 通話モードの部品（DOM）。承認済みの形（docs/design-system.md「通話モード」）: 背景と聞き取れなかった行。
// 状態は持たない。index.mjs が engine の状態から paint を呼ぶ。字は辞書（ui:voice.*）から引く。
import { el } from '../dom.mjs';
import { t } from '../i18n.mjs';
import { setShownOnChange } from '../ui/shown-state.mjs';

const NS = 'http://www.w3.org/2000/svg';
const svg = (inner, cls = 'i', box = 24) => {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('class', cls);
  s.setAttribute('viewBox', `0 0 ${box} ${box}`);
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = inner;
  return s;
};
const WARN = '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.01"/>';
export const MIC_OFF_PATHS = [
  'M3 3l18 18',
  'M9 9v2a3 3 0 0 0 5 2.2M15 10V6a3 3 0 0 0-5.6-1.5',
  'M5 11a7 7 0 0 0 11 5.7M19 11a7 7 0 0 1-.6 2.8M12 18v3',
];
/** 通話の受話器。頭の行の通話ボタン（VoiceControls.tsx）と ⋮ の［通話を始める］（web/conversation-usage.mjs の conversationIcon('call')）で同じ形にする */
export const PHONE_PATH = 'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z';

/** 「聞き取れなかった」の行頭の印（斜線のマイク。送られた発言ではないと分かる） */
export function micOffMark(label) {
  const mark = el('span', 'vmark');
  mark.title = label;
  mark.setAttribute('role', 'img');
  mark.setAttribute('aria-label', label);
  mark.append(svg(MIC_OFF_PATHS.map(d => `<path d="${d}"/>`).join(''), 'i s'));
  return mark;
}

/**
 * 聞き取れなかった行（会話の末尾。声の吹き出しが出るはずだった場所。承認済み 2026-10-07）。吹き出しではなく、面を塗らない 1 行（警告の記号＋字）。
 * 続けて失敗したら同じ行を更新する（sub = 手がかり、［設定を開く］）。畳むのは次に話し始めたとき・通話を終えたとき。出入りは 240ms（動きを減らす設定では瞬時）。
 * @param {object} o
 * @param {() => { el: HTMLElement, body: HTMLElement }} o.createRow  この場所の発言の行（吹き出しと同じ入れ物。見た目はこの行の CSS が吹き出しでなくす）
 * @param {(row: HTMLElement) => void} o.place
 * @param {(row: HTMLElement) => HTMLElement | null} o.markHost  行頭の印を足す所
 * @param {string} o.label  斜線のマイクの名前（聞き取れなかった発話）
 * @param {() => boolean} o.reduced
 * @param {() => void} o.follow
 * @param {() => void} o.onSettings
 */
export function createListenFail({ createRow, place, markHost, label, reduced = () => false, follow = () => {}, onSettings }) {
  let row = null, textEl = null, subEl = null, open = null;
  const OUT_MS = 240;
  function build() {
    const made = createRow();
    row = made.el;
    row.classList.add('vc-ghost');
    row.dataset.vcGhost = '';
    const body = made.body;
    body.classList.add('vc-ghost-body');
    const line = el('div', 'vc-gl');
    line.setAttribute('role', 'status');
    textEl = el('span');
    subEl = el('span', 'vc-gsub');
    open = el('button', 'vc-nb', t('voice.openSettings'));
    open.type = 'button';
    open.onclick = onSettings;
    const wrapEl = el('span', 'vc-gx');
    const bwrap = el('span', 'vc-gb');
    bwrap.append(open);
    wrapEl.append(textEl, subEl, bwrap);
    line.append(svg(WARN), wrapEl);
    body.append(line);
    const host = markHost(row);
    if (host) host.append(micOffMark(label));
    place(row);
    if (!reduced()) row.classList.add('in');
    follow();
  }
  return {
    get row() { return row; },
    get shown() { return row !== null; },
    /** 出す・更新する。同じ行のまま字だけが替わる（積まない） */
    show({ text, sub = '', settings = false }) {
      const fresh = row === null;
      if (fresh) build();
      // 読み上げ領域（role=status）は、出たあとに字を入れると確実に読まれる
      const apply = () => {
        if (!row) return;
        textEl.textContent = text;
        subEl.textContent = sub;
        setShownOnChange(subEl, Boolean(sub), { kind: 'fast' });
        setShownOnChange(open, Boolean(settings), { kind: 'fast' });
      };
      if (fresh) requestAnimationFrame(apply); else apply();
      if (!fresh && !reduced()) { row.classList.remove('settle'); void row.offsetWidth; row.classList.add('settle'); }
      follow();
    },
    /** 畳む（高さごと 240ms）。動きを減らす設定では瞬時 */
    hide() {
      const r = row;
      row = null; textEl = subEl = open = null;
      if (!r) return;
      if (reduced()) { r.remove(); return; }
      r.style.height = `${r.offsetHeight}px`;
      void r.offsetHeight;
      r.classList.add('out');
      r.style.height = '0px';
      setTimeout(() => r.remove(), OUT_MS + 40);
    },
  };
}

/** 背景（案 D: 話している間だけ）。通話中だけ 600ms でふわっと出入りする */
export function createGlow() {
  const root = el('div', 'vc-aurora');
  root.setAttribute('aria-hidden', 'true');
  const inner = el('div', 'vc-aurora-in');
  for (const n of ['b1', 'b2', 'b3']) inner.append(el('i', `vc-blob ${n}`));
  root.append(inner);
  return root;
}
