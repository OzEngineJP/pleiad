// 画面として配る web/ の範囲（ふつうのホスト・リモートの束・vite の standalone 出力・配布物が同じ範囲を使う）。
//
// web/ui/ は、ビルド（vite）が束ねて web/generated/ に出す元のソースなので配らない。web/generated/.vite も配らない。
// ただし web/client.mjs が ./ui/… で直接読む .mjs は、束ねずにそのまま配る。ここに書いたものだけが例外。
// 足したら electron-builder.yml の files にも同じ行を足す（tests/unit/published-web.mjs が突き合わせる）。
export const SERVED_UI_MODULES = [
  'ui/side-tools/conversation-context.mjs',
  'ui/data/connector-login.mjs',
  'ui/side-tools/browser-windows.mjs',
  'ui/side-tools/conversation-panels.mjs',
  'ui/data/frame-presentation.mjs',
  'ui/data/client-settings.mjs',
  // core/plus/workspace-pages.mjs（デスクトップのページ）が、ブラウザー版と同じ読み手として直接 import する。配布物に無いとサーバーが起動前に落ちる
  'ui/data/plus-workspace.mjs',
];

const served = new Set(SERVED_UI_MODULES);
const unpublished = /^(ui|generated\/\.vite)(\/|$)/;

/** rel は web/ からの相対パス（/ 区切り）。配るなら true */
export const publishedWebFile = rel => served.has(rel) || !unpublished.test(rel);

const servedDirectories = new Set(SERVED_UI_MODULES.flatMap(file => {
  const parts = file.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}));

/**
 * vite の standalone 出力が web/ から写すもの（generated は vite 自身が出すので写さない）。
 * rel は web/ からの相対パス（区切りは / でも \）。cp はディレクトリにも尋ねるので、例外のファイルへ続くディレクトリも通す。
 */
export function copiedToStandalone(rel) {
  const r = rel.split('\\').join('/');
  return served.has(r) || servedDirectories.has(r) || !/^(ui|generated)(\/|$)/.test(r);
}
