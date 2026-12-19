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

/** ドライブ文字・UNC のある Windows パスだけ区切りをそろえる。Unix では逆斜線もファイル名の一部。 */
export const fileKey = (id: string) => /^(?:[a-z]:[\\/]|\\\\)/i.test(id) ? id.replaceAll('\\', '/') : id;

const extOf = (name: string) => /\.([^.\\/]+)$/.exec(name)?.[1].toLowerCase() ?? '';
const VIDEO_EXT = ['mp4', 'm4v', 'webm', 'mov', 'ogv'];

/**
 * coarse: ページの種類（text・markdown・table・image・html・pdf・unsupported）。
 * 文字は拡張子で JSON・差分・mermaid を見分ける。動画は読み手が「見せられない」と返すものの中から拡張子で拾う
 * （見せられるかは読み手が決める: 元のファイルを読めるときだけ動画として渡す）。
 */
export function kindOf(coarse: string, name: string): PvKind {
  if (coarse === 'image') return /\.svg$/i.test(name) ? 'svg' : 'image';
  if (coarse === 'pdf') return 'pdf';
  if (coarse === 'html') return 'html';
  if (coarse === 'markdown') return 'md';
  if (coarse === 'table') return 'csv';
  if (coarse === 'text') {
    const ext = extOf(name);
    if (ext === 'json') return 'json';
    if (ext === 'diff' || ext === 'patch') return 'diff';
    if (ext === 'mmd' || ext === 'mermaid') return 'mermaid';
    return 'code';
  }
  if (coarse === 'unsupported' && VIDEO_EXT.includes(extOf(name))) return 'video';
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
