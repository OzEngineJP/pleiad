import { isDeepStrictEqual } from 'node:util';
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { currentSettingsPath, frameHash, nativeViewForRoute, readFrameRoute, routeForNativeView } from '../../web/frame-routes.mjs';
import { settingsGroups } from '../../web/frame-settings.mjs';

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
    ['#pleiad/account', ['profile']],
    ['#pleiad/account/local-account', ['profile']],
    ['#pleiad/account/profile', ['profile']],
    ['#pleiad/account/billing', ['profile']],
    ['#pleiad/account/organization-billing', ['profile']],
    ['#pleiad/account/operator', ['profile']],
    ['#pleiad/account/plus/inbox', ['profile', 'inbox']],
    ['#pleiad/account/integrations', ['integrations']],
    ['#pleiad/settings/profile', ['profile']],
    ['#pleiad/settings/billing', ['profile']],
    ['#pleiad/settings/plus', ['profile']],
  ]) {
    t.ok(`なくなったアカウントの入口の住所はプロフィールへ読み替える: ${old}`,
      isDeepStrictEqual(readFrameRoute(old), { area: 'settings', path: current }));
  }
  // 設定の前の項目の住所（履歴・ブックマーク・通知の行き先）は、同じ中身のページ・タブを開く
  for (const [old, current] of [
    ['appearance', 'general'], ['input', 'general'], ['memory', 'general'], ['updates', 'about'],
    ['chatDefaults', 'chat'], ['autoCompaction', 'chat'],
    ['setup', 'connections/agents'], ['setup/claude', 'connections/agents/claude'], ['setup/claude/update', 'connections/agents/claude/update'], ['setup/usage', 'connections/usage'], ['usage', 'connections/usage'],
    ['browser', 'access/browser'], ['computer', 'access/computer'],
    ['instructions', 'plugins/instructions'], ['skills', 'plugins/skills'], ['mcp', 'plugins/mcp'], ['hooks', 'plugins/hooks'], ['services', 'plugins/outside'],
    ['mcp/folder/work', 'plugins/mcp/folder/work'],
    ['apiKeys', 'secrets'], ['sync', 'data'], ['sharing', 'remote/share'], ['remote/workspaces', 'remote/share/workspaces'],
  ]) {
    t.ok(`設定の前の住所は、今のページ・タブへ読み替える: ${old}`,
      isDeepStrictEqual(readFrameRoute('#pleiad/settings/' + old), { area: 'settings', path: current.split('/') }));
  }
  const now = settingsGroups.flatMap(([, , rows]) => rows).flatMap(([id, , , , , tabs = []]) => [[id], ...tabs.map(([tab]) => [id, tab, 'folder', 'work'])]);
  t.ok('今のページ・タブの住所は、どれも読み替えない', now.every(path => isDeepStrictEqual(currentSettingsPath(path), path)));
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
