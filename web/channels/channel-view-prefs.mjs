// チャンネルの表示の記憶（docs/design-system.md「チャンネルのボード」）。DOM を持たない。
// localStorage 'pleiad-channel-view' = { view: 'posts'|'board', layout: 'cols'|'list', fold: string[] }。
//   その機械（窓のある PC・スマホ）に 1 つ。すべてのチャンネルで共有し、再起動しても残る。ほかの窓は次にチャンネルを開いたときに読む。
//   リモートの窓も見ている機械の localStorage だけを使う（リモートのホストへは書かない）。
//   layout を選んだことが無ければ、幅で決める（狭い = 縦の一覧、広い = 列）。
//   fold は畳んだ節の状態の名前（状態の組はワークスペースに 1 つなので、どのチャンネルでも同じ節が畳まれる。'' は状態なし）。
//   アーカイブの節はいつも畳んで始め、覚えない。
export const CHANNEL_VIEW_KEY = 'pleiad-channel-view';

/**
 * @param {Storage|undefined} [storage]
 * @returns {{ view: 'posts'|'board', layout: 'cols'|'list'|null, fold: string[] }}
 */
export function readChannelView(storage = globalThis.localStorage) {
  let raw = {};
  try {
    const v = JSON.parse(storage?.getItem(CHANNEL_VIEW_KEY) ?? '{}');
    if (v && typeof v === 'object' && !Array.isArray(v)) raw = v;
  } catch { /* 読めなければ既定 */ }
  return {
    view: raw.view === 'board' ? 'board' : 'posts',
    layout: raw.layout === 'cols' || raw.layout === 'list' ? raw.layout : null,
    fold: Array.isArray(raw.fold) ? raw.fold.filter((x) => typeof x === 'string') : [],
  };
}

/**
 * 一部だけ書き換える（書けない機械では覚えないだけ）
 * @param {{ view?: 'posts'|'board', layout?: 'cols'|'list', fold?: string[] }} patch
 * @param {Storage|undefined} [storage]
 */
export function writeChannelView(patch, storage = globalThis.localStorage) {
  const cur = readChannelView(storage);
  const next = { view: patch.view ?? cur.view, ...((patch.layout ?? cur.layout) ? { layout: patch.layout ?? cur.layout } : {}), fold: patch.fold ?? cur.fold };
  try { storage?.setItem(CHANNEL_VIEW_KEY, JSON.stringify(next)); } catch { /* 覚えないだけ */ }
  return next;
}

/** 並べ方。選んだことが無ければ、狭い幅では縦の一覧 */
export const layoutOf = (pref, narrow) => pref.layout ?? (narrow ? 'list' : 'cols');

/**
 * 畳んだ節の名前の一覧を、この組の分だけ書き換える（ほかのワークスペースの状態の名前は残す）
 * @param {string[]} fold 今覚えている名前
 * @param {string[]} names この組の節の名前（'' は状態なし）
 * @param {string[]} folded この組で畳んでいる節の名前
 */
export function nextFold(fold, names, folded) {
  const mine = new Set(names);
  return [...fold.filter((n) => !mine.has(n)), ...folded.filter((n) => mine.has(n))];
}
