// プレビューの種類。読み手（右パネルのページ・モーダル）が渡す粗い種類（image・text・table…）と拡張子から決める。
// サーバーの種類分けは変えない（json・diff・mermaid・動画は拡張子で見分ける）。

export type PvKind = 'image' | 'svg' | 'video' | 'html' | 'md' | 'mermaid' | 'code' | 'pdf' | 'csv' | 'json' | 'diff' | 'none';

/** 書き出しが PNG（書き込みごと）になる種類。ほかは元の文字をコピーする（動画は元のファイルを保存するだけ） */
export const SNAP_KINDS: readonly PvKind[] = ['image', 'pdf'];
/** 原文の表示（ソース）を持つ種類と、その表示の並び */
const VIEWS: Partial<Record<PvKind, readonly string[]>> = {
  html: ['render', 'source'], md: ['render', 'source'], mermaid: ['render', 'source'], svg: ['render', 'source'],
  csv: ['render', 'source'], json: ['render', 'source'], diff: ['render', 'split', 'source'],
};
/** 文字が元になっている種類（コピーは原文、⋮ に「画像としてコピー」） */
export const TEXT_KINDS: readonly PvKind[] = ['html', 'md', 'mermaid', 'code', 'svg', 'csv', 'json', 'diff'];

/**
 * coarse: ページの種類（text・markdown・table・image・html・pdf・unsupported）。
 * JSON の木・差分・mermaid の図・動画は次の段で足す。今は文字はコード、動画は未対応として見せる。
 */
export function kindOf(coarse: string, name: string): PvKind {
  if (coarse === 'image') return /\.svg$/i.test(name) ? 'svg' : 'image';
  if (coarse === 'pdf') return 'pdf';
  if (coarse === 'html') return 'html';
  if (coarse === 'markdown') return 'md';
  if (coarse === 'table') return 'csv';
  if (coarse === 'text') return 'code';
  return 'none';
}

export const viewsOf = (kind: PvKind) => VIEWS[kind] ?? [];
/** 行番号つきの文字として見せる表示か（ソース・コード）。拡大はほかの種類と同じ（面ごと拡大する） */
export const isLines = (kind: PvKind, view: string) => kind === 'code' || view === 'source';
/** 絵として真ん中に置き、全体を表示で収める種類 */
export const isPicture = (kind: PvKind, view: string) => !isLines(kind, view) && ['image', 'svg', 'video', 'mermaid'].includes(kind);

/** 種類の印（見出しの左） */
export function kindIcon(kind: PvKind) {
  switch (kind) {
    case 'image': case 'svg': return 'image';
    case 'video': return 'film';
    case 'code': return 'code';
    case 'md': return 'doc';
    case 'mermaid': return 'flow';
    case 'pdf': return 'pdf';
    case 'html': return 'globe';
    case 'csv': return 'table';
    case 'json': return 'braces';
    case 'diff': return 'diff';
    default: return 'file';
  }
}
