import { isDeepStrictEqual } from 'node:util';
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { frameHash,nativeViewForRoute, readFrameRoute, routeForNativeView } from '../../web/frame-routes.mjs';

export const name = 'frame-routes';
export const title = '共通画面枠で URL と既存の行き先を復元する';

const OWN = 'ownhostownhostownhoqgp5zic';
const CLOUD = 'cloudzzzzzzzzzzzzzzsuqzjlw'; // 組織のクラウドのホストの実 ID（/^[a-z2-7]{26}$/）

export default function (t) {
  setOwnHostSource(() => OWN);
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
  for (const [old, current] of [
    ['#pleiad/account', ['settings', 'plus']],
    ['#pleiad/account/local-account', ['settings', 'plus']],
    ['#pleiad/account/profile', ['settings', 'plus']],
    ['#pleiad/account/billing', ['settings', 'plus']],
    ['#pleiad/account/organization-billing', ['settings', 'plus']],
    ['#pleiad/account/operator', ['settings', 'plus']],
    ['#pleiad/account/plus/inbox', ['settings', 'plus', 'inbox']],
    ['#pleiad/account/integrations', ['settings', 'integrations']],
    ['#pleiad/settings/profile', ['settings', 'plus']],
    ['#pleiad/settings/billing', ['settings', 'plus']],
    ['#pleiad/settings/plus', ['settings', 'plus']],
  ]) {
    t.ok(`なくなったアカウントの入口の住所は Pleiad Plus のページへ読み替える: ${old}`,
      isDeepStrictEqual(readFrameRoute(old), { area: current[0], path: current.slice(1) }));
  }
  t.ok('設定 › この PC の古い住所は、ホストと端末の「この PC への接続」へ読み替える',
    isDeepStrictEqual(readFrameRoute('#pleiad/settings/general'), { area: 'settings', path: ['remote'] }));
  t.ok('設定の左の「使用量」の古い住所は、設定 › エージェントの使用量へ読み替える',
    isDeepStrictEqual(readFrameRoute('#pleiad/settings/usage'), { area: 'settings', path: ['setup', 'usage'] }));
  t.ok('読み替えた先の住所はそのまま読める', isDeepStrictEqual(readFrameRoute('#pleiad/settings/setup/usage'), { area: 'settings', path: ['setup', 'usage'] }));
  // 組織のリンクは持ち主のホストを住所に持つ（会話もチャンネルも同じ形）
  for (const [address, tab, hash] of [
    [{ hostId: CLOUD, sessionId: 's-1' }, 'chats', `#pleiad/chats/${CLOUD}/s-1`],
    [{ hostId: CLOUD, channelId: 'ch-1' }, 'channels', `#pleiad/channels/host/${CLOUD}/channel/ch-1`],
    [{ hostId: CLOUD, channelId: 'ch-1', threadId: 'th-1' }, 'channels', `#pleiad/channels/host/${CLOUD}/channel/ch-1/th-1`],
    [{ hostId: OWN, sessionId: 's-1' }, 'chats', '#pleiad/chats/s-1'],
    [{ hostId: OWN, channelId: 'ch-1' }, 'channels', '#pleiad/channels/channel/ch-1'],
  ]) {
    const { hostId, ...rest } = address;
    const expected = hostId === OWN ? rest : address;
    t.ok(`ホスト付きの住所を作り、読み戻せる: ${hash}`, frameHash(routeForNativeView(address, tab)) === hash
      && isDeepStrictEqual(nativeViewForRoute(readFrameRoute(hash)), expected), frameHash(routeForNativeView(address, tab)));
  }
  t.ok('ホスト付きのチャンネルの住所で、チャンネルが欠けていれば読まない',
    nativeViewForRoute(readFrameRoute(`#pleiad/channels/host/${CLOUD}`)) === null && nativeViewForRoute(readFrameRoute(`#pleiad/channels/host/${CLOUD}/bot/b-1`)) === null);
}
