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
  'ui/side-tools/panel-host.mjs',
  'ui/data/frame-presentation.mjs',
  'ui/data/client-settings.mjs',
  'ui/data/settings-hosts.mjs',
  'ui/data/settings-connections.mjs',
  'ui/data-location/status.mjs',
  // conversation-panels.mjs が出し隠しの口として import する（配らないと 404 で画面が半分しか出ない）
  'ui/shown-state.mjs',
  // web/context-strip.mjs（conversation-context.mjs が読む）が、段に「あなた待ち」の札が出ているかを読む（何も読み込まない）
  'ui/composer/waits-strip.mjs',
  // core/plus/workspace-pages.mjs（デスクトップのページ）が、ブラウザー版と同じ読み手として直接 import する。配布物に無いとサーバーが起動前に落ちる
  'ui/data/plus-workspace.mjs',
  // web/agent-connections.mjs が ./ui/data/connections/ で直接読む、接続先の管理の状態（DOM に触らない。画面は React の束が同じ store を読む）
  'ui/data/connections/claude-accounts-store.mjs',
  'ui/data/connections/agent-accounts-store.mjs',
  'ui/data/connections/compat-endpoints-store.mjs',
  'ui/data/connections/connection-controller.mjs',
  'ui/data/connections/store-kit.mjs',
  'ui/data/connections/away-login.mjs',
];

/**
 * vite が束ねず、web/ のファイルをそのまま読むモジュール（vite.config.mjs の resolveId が外に出す）。
 * client.mjs と束（web/generated/）の両方が読み、モジュールの中に状態を持つものはここに書く。
 * 束ねると束の中に別の写しができ、client.mjs が入れた状態が束の側から見えない。
 */
export const SHARED_BROWSER_MODULES = [
  'chrome-control.mjs', 'file-actions.mjs', 'folder-upload.mjs', 'i18n.mjs', 'md-render.mjs', 'render.mjs',
  'present-lazy.mjs', 'server-clock.mjs', 'settings-trace.mjs', 'system-messages.mjs',
  'user-message.mjs', 'visualize-frame.mjs',
  // Plus ホストの通信。ワーカー（new Worker）と実行時の URL（/lib/host-cache.mjs）を持つので束ねず、
  // 普通のホストが配る web/ のファイルをそのまま読む（client.mjs が読むものと同じ実体）。
  'plus-host-transport.mjs',
  // エージェントのロゴと名前の表（client.mjs の loadBackends が setAgentBrands で入れる）と、mark 型ロゴの文書内シンボル。
  // 束ねると React の画面（設定の委譲の候補・文脈の表・作業の一覧など）が空の表を引き、ロゴが全部 ◇、名前が「いずれかのエージェント」になる
  'agent-brands.mjs', 'brand-marks.mjs',
  // 画面が今選んでいるワークスペース（workspace-client が写し、client.mjs 側の脇の fanout・状態の好みが読む）。
  // 束ねると束の中に別の写しができ、写した値が client.mjs から見えない
  'current-workspace.mjs',
  // 接続時に受け取った自分のホストの ID を、直接読み込む画面と React の束で共有する。
  'host-ref.mjs',
  // 直接読む添付画像と束の中の提示が、client-wire/hosts.mjs で登録した同じルーターから画像を取る。
  'host-media.mjs',
  // 発言へのリンクと引用カード（client-wire/frame.mjs が configureMessageRefs で口をつなぐ）。
  // user-message.mjs（束ねない）と React の束の両方が読むので、束ねると口のつながっていない写しが引用カードを出せない
  'message-refs.mjs',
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
