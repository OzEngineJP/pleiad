// 右パネルの枠（docs/design-system.md「右パネルの枠」）。ファイル・会話のコンテキスト・git・会話の Chrome の窓が同じ 1 つの枠を使う。
// どのモードで何を出すかは、ここの *Slots だけが決める。枠（applySlots）は渡された部品だけを並べ、
// **渡されなかった部品は必ず隠す**。モードごとに出したり消したりを書き足すと、前のモードの部品が残る
// （docs/design-system.md「右パネル」）。
// 部品は名前（id）で指す。右パネルが 1 度だけ作ったボタンをここへ渡す。
import { t } from './i18n.mjs';

/**
 * ファイル。取得の前後で呼び直す（⋯・エクスプローラーで表示・保存は取得できてから）。
 * HTML は原文だけを見せる（描画は Pleiad のページが受け持つ）ので、プレビュー / 原文の切り替えは出さない。
 * @param {{ file?:object|null, osActions?:boolean }} s
 */
export function fileSlots({ file = null, osActions = false } = {}) {
  const local = osActions && !!file;
  return {
    mode: 'file',
    label: t('filePreview.panel'),
    kind: t('filePreview.mode.file'),
    head: ['tree', file && 'more', 'wide', 'close'].filter(Boolean),
    views: !!file && typeof file.text === 'string' && file.kind !== 'text' && file.kind !== 'directory' && file.kind !== 'html',
    toolbar: ['path', 'reload'],
    aside: true,
    footer: ['reveal', 'save', 'use'].filter(id => (id === 'reveal' ? local : id === 'save' ? !!file?.downloadable : true)),
  };
}

/**
 * 会話の Chrome の窓の映像（web/chrome-panel.mjs）。見出しの行は広げると閉じるだけ、道具の列は窓の側が渡す
 */
export function chromeSlots({ label = '', toolbar = [] } = {}) {
  return { mode: 'browser', label, kind: '', head: ['wide', 'close'], views: false, toolbar, aside: false, note: '', footer: null };
}

/** ファイル以外の中身（この会話のコンテキスト）。見出しと本文と閉じるだけ */
export function customSlots({ label = '' } = {}) {
  return { mode: 'custom', label, kind: '', head: ['close'], views: false, toolbar: [], aside: false, footer: null };
}

/**
 * git（会話のブランチ・したこと・変更）。見出し（git・ルートのパス）と本文、下の行（取得時刻・再読み込み・会話で使う）と閉じるだけ。
 * footer は下の行に並べるボタンの名前の列（web/file-preview.mjs の openPanel が作る）
 */
export function gitSlots({ label = '', footer = null, head = null, toolbar = null, wide = false } = {}) {
  // head・toolbar は部品の名前の列。git パネルは頭に再読み込みと広げる、道具の列にタブを置く。
  // wide は、頭にほかの部品が無くても「広げる」を出す（Chrome の窓の映像は広げると字が読みやすくなる）
  return { mode: 'custom', label, kind: '', head: head ? [...head, 'wide', 'close'] : wide ? ['wide', 'close'] : ['close'], views: false, toolbar: toolbar ?? [], aside: false, footer };
}

/**
 * 右パネルを別ウィンドウへ切り出す・戻すボタンを見出しの行へ足す（docs/design-system.md「右パネルの枠」）。
 * popout は「広げる」の左（無ければ「閉じる」の左）。dock は別ウィンドウの中で「広げる」の位置に置き、
 * 別ウィンドウは窓ごと閉じるので「閉じる」も外す。mode が無ければ設定のまま
 * @param {object} config *Slots の結果
 * @param {'popout'|'dock'|null} mode
 */
export function withWindowButton(config, mode) {
  if (!mode) return config;
  const head = (config.head ?? []).filter(id => id !== 'popout' && id !== 'dock');
  if (mode === 'dock') {
    const kept = head.filter(id => id !== 'close');
    const at = kept.indexOf('wide');
    return { ...config, head: at < 0 ? [...kept, 'dock'] : kept.map(id => (id === 'wide' ? 'dock' : id)) };
  }
  const at = head.includes('wide') ? head.indexOf('wide') : head.includes('close') ? head.indexOf('close') : head.length;
  return { ...config, head: [...head.slice(0, at), 'popout', ...head.slice(at)] };
}

/**
 * 見出しの下の行。作業ディレクトリの中なら相対、外ならそのまま（区切りは / にそろえる。ファイルと同じ）。
 * パスが無ければ fallback
 */
export function subtitleFor(path, cwd, fallback = '') {
  if (!path) return fallback;
  const normalized = String(path).replaceAll('\\', '/');
  const base = String(cwd ?? '').replaceAll('\\', '/').replace(/\/+$/, '');
  if (!base) return normalized;
  const windows = /^[a-z]:\//i.test(normalized);
  const head = normalized.slice(0, base.length + 1);
  const inside = windows ? head.toLowerCase() === `${base}/`.toLowerCase() : head === `${base}/`;
  return inside ? normalized.slice(base.length + 1) : normalized;
}

/**
 * 設定を枠に当てる。parts は枠の要素と、id ごとのボタン（parts.buttons）。
 * config = 上の *Slots の結果 + { body }
 * 並びは設定の順。設定に無い部品は DOM から外すか隠す
 */
export function applySlots(parts, config) {
  const pick = ids => (ids ?? []).map(id => parts.buttons[id]).filter(Boolean);
  parts.panel.dataset.mode = config.mode;
  parts.panel.classList.toggle('custom', config.mode === 'custom');
  parts.panel.setAttribute('aria-label', config.label ?? '');
  parts.actions.replaceChildren(...pick(config.head));
  parts.tools.replaceChildren(...pick(config.toolbar));
  // パスの行は「パス」を押したときだけ開く。「パス」が無いモードでは必ず閉じる
  if (!config.toolbar?.includes('path')) parts.location.hidden = true;
  parts.footActions.replaceChildren(...pick(config.footer));
  if (config.body && parts.content.firstChild !== config.body) parts.content.replaceChildren(config.body);
  return {
    kind: config.kind ?? '', views: Boolean(config.views),
    toolbarVisible: Boolean(config.views || config.toolbar?.length),
    treeVisible: Boolean(config.aside), footerVisible: Boolean(config.footer),
    browser: config.mode === 'browser',
  };
}
