import { isDeepStrictEqual } from 'node:util';
import { frameHash, nativeViewForRoute, readFrameRoute, routeForNativeView } from '../../web/frame-routes.mjs';

export const name = 'frame-routes';
export const title = '共通画面枠で URL と既存の行き先を復元する';

export default function (t) {
  const route = { area: 'pages', path: ['設計 / 計画', 'summary#2', '100%'] };
  const hash = frameHash(route);
  t.ok('区切りの中の斜線と日本語を保持', isDeepStrictEqual(readFrameRoute(hash), route));
  t.ok('既存のハッシュと壊れた区切りを無視する', ['#thread', '#pleiad/%', '#pleiad/pages//id', '#pleiad/0']
    .every(value => readFrameRoute(value) === null));
  for (const [tab, address] of [
    ['chats', { sessionId: 'session' }],
    ['channels', { channelId: 'channel', threadId: 'thread' }],
    ['channels', { botId: 'bot' }],
    ['channels', { routineId: 'routine' }],
  ]) {
    t.ok('既存の対象を URL から往復できる: ' + Object.keys(address).join(', '),
      isDeepStrictEqual(nativeViewForRoute(readFrameRoute(frameHash(routeForNativeView(address, tab)))), address));
  }
  t.ok('追加された画面の URL は既存の選択へ渡さない', nativeViewForRoute(route) === null);
}
