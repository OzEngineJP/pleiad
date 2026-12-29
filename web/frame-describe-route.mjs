// 戻る・進むの履歴（web/frame-nav-history.mjs）に出す、場所の題と種類を決める。
// 画面の要素（チャンネルの見出し・ページの本文の枠と題）は、配線（web/client-wire/frame.mjs）が探して screen で渡す。
// DOM を探すのは配線の役目（tests/fixtures/react-legacy-dom-inventory.md の「残す」）で、ここは渡された要素から題を読むだけ。
import { frameHash } from './frame-routes.mjs';

/**
 * describeRoute(route) を作る。返す値は { kind, title }。kind は chat/channel/thread/page/settings/area。
 * 題がまだ読めない（描かれていない・前の場所の見出しが残っている）ときは title を返さない。履歴は前に覚えた題か種類の名前を出す。
 * app は共有の表（web/client-app.mjs）で、会話の一覧・脇・ストアは呼ばれた時に読む。
 * @param {{
 *   app: any,
 *   t: (key: string) => string,
 *   settingsPages: readonly import('./frame-settings.mjs').SettingsPageRow[],
 *   screen: {
 *     channelHeading: () => HTMLElement | null,
 *     pageBody: () => HTMLElement | null,
 *     pageTitle: (body: HTMLElement) => string,
 *   },
 * }} deps
 * @returns {(route: { area: string, path: string[] }) => { kind: string, title: string | undefined }}
 */
export function createDescribeRoute({ app, t, settingsPages, screen }) {
  return (route) => {
    if (route.area === 'chats') {
      // 名前は脇の会話の一覧と同じ（題の無い会話・bot の会話の扱いも脇のもの）
      const id = route.path.at(-1);
      const session = id ? app.state?.sessions?.find((row) => row.id === id) : null;
      return { kind: 'chat', title: session ? app.side?.sessionName?.(session) : undefined };
    }
    if (route.area === 'channels') {
      const kind = route.path[2] ? 'thread' : 'channel';
      // 見出しは描いたチャンネルの id を持つ。別のチャンネルへ移った直後は、読み終わるまで前のチャンネルの名前が残っている
      const head = screen.channelHeading();
      const title = route.path[0] === 'channel' && head?.dataset.channel === route.path[1] ? head.textContent?.trim() : '';
      return { kind, title: title || undefined };
    }
    if (route.area === 'settings') {
      const entry = app.uiStore.getState().frame.settings.find((row) => row.id === route.path[0]);
      const fixed = settingsPages.find((row) => row[0] === route.path[0]);
      const section = entry?.sections?.find((row) => row.id === route.path[1]);
      return { kind: 'settings', title: section?.label || (fixed ? t(fixed[3]) : entry?.label) || t('app.nav.kind.settings') };
    }
    if (route.area === 'pages') {
      // 本文の枠は描いた場所の住所を持つ。移った直後（まだ描いていない間）は前のページの見出しが残っている
      const body = screen.pageBody();
      const title = body?.dataset.route === frameHash(route) ? screen.pageTitle(body)?.trim() : '';
      return { kind: 'page', title: title || undefined };
    }
    const area = app.uiStore.getState().frame.areas.find((row) => row.id === route.area);
    return { kind: 'area', title: area?.label || undefined };
  };
}
