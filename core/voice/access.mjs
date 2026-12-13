import { inputs as callInputs } from '../call/contract.mjs';

// クラウドの音声は通話の席と別に、bot の現在の DM の閲覧・送信権限を確かめる。
export async function cloudDmSession({ room }, { channels, bots }) {
  if (room?.kind !== 'dm') return null;
  const { channelId } = room;
  const channel = await channels.get({ channelId });
  if (channel?.kind !== 'dm' || !channel.botId || channel.archivedAt || channel.deletedAt) return null;
  const bot = await bots.get({ botId: channel.botId });
  return bot?.dmChannelId === channelId ? bot.dmSessionId : null;
}

/** 署名を検証したブラウザーの接続と、このホストの起動情報を照合する。 */
export function cloudChatAllowed(scope, runtime, review, ready = () => false) {
  return !review && scope?.deviceKind === 'browser' && scope.owner !== false &&
    scope.workspaceKind === 'organization' && scope.hostKind === 'cloud' &&
    ['owner', 'admin', 'member'].includes(scope.workspaceRole) &&
    typeof runtime?.tenantId === 'string' && !!runtime.tenantId && scope.tenantId === runtime.tenantId.toLowerCase() &&
    typeof runtime.uid === 'string' && !!runtime.uid && scope.uid === runtime.uid &&
    Number.isSafeInteger(runtime.generation) && runtime.generation >= 0 && scope.cloudGeneration === runtime.generation &&
    ready() === true;
}

/**
 * 通話（/voice-ws と、/ws の ready.voice）を受ける接続か。ホストの画面の入口（core/server.mjs）が同じ判定を 2 か所で使う。
 *  - local: この PC の画面
 *  - via: 中継越しのペアリング済み端末（スマホ・リモートの窓）。端末の登録情報があれば truthy
 *  - browserLevel: Plus のブラウザーの接続の範囲（'remote' | 'conversation'。ブラウザーの接続でなければ undefined）。
 *    conversation は 1 つの会話だけを見る範囲なので、通話は出さない
 * 鍵はホストが持ったまま、音声だけが中継を通る（端末・ブラウザーへ鍵は渡らない）。
 */
export function voiceAllowed({ local = false, via = null, browserLevel } = {}) {
  if (browserLevel !== undefined) return browserLevel === 'remote';
  return Boolean(local || via);
}

/**
 * 通話画面の操作。新方式の契約と、従来の記録設定の操作を受ける。
 */
export const CALL_SIGNAL_OPS = new Set([...Object.keys(callInputs), 'call.pagesPolicy', 'call.setPagesPolicy']);

/**
 * チャンネルの通話の合図の op を受ける接続か（第 2 段 B1-5）。ブラウザーの接続は、会話の範囲（conversation。
 * 共有ホストのメンバー・組織の窓）でも受ける。どの通話に入れるかは op がチャンネルの people で確かめる（call.mjs の admit）。
 * 音声（/voice-ws）は voiceAllowed のまま変えない
 */
export function callSignalAllowed({ browserLevel, op } = {}) {
  if (!CALL_SIGNAL_OPS.has(op)) return false;
  return browserLevel === undefined || browserLevel === 'remote' || browserLevel === 'conversation';
}

/**
 * ノートテイカー（/voice-ws?mode=notes）を受ける接続か。この PC のページだけで使い、払い先はいつも個人なので、
 * ブラウザーの接続（browserLevel があるもの。組織のクラウドの PC に入った owner・admin も含む）は断る。
 * 受けるのは、この PC の画面（local）と、ペアリング済みの端末（via）だけ。voiceAllowed を通った後に重ねて使う
 */
export function notesAllowed({ local = false, via = null, browserLevel } = {}) {
  if (browserLevel !== undefined) return false;
  return Boolean(local || via);
}
