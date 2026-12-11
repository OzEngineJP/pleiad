// 共有ホストのメンバーの画面へ流すチャンネルの出来事（第 2 段 B1-5 の残り。docs/specs/remote-relay.md）。
//
// チャンネルの出来事（新しい投稿・スレッド・リアクション・チャンネルの変更）は会話を持たない（sessionId なし）ので、
// オーナーのリモートの窓にだけ全部流れ、メンバーの会話の範囲の窓には届かなかった（開き直すまで出ない）。
// ここでは、メンバーが people に居るチャンネルの出来事だけを、命令の絞り（core/ops/workspace-scope.mjs の
// createBelongingsScope。#823 と同じ channelVisible）で 1 件ずつ確かめてから流す。
//   ・入っていないチャンネル・DM・一時チャット・ほかの組織のチャンネルの出来事は、名前も中身も id も流さない
//   ・people から外れたら、その後の出来事は流さない。前に見えていたチャンネルなら、中身の無い「消えた」（removed）だけを送る
//   ・uid の分からないメンバーには何も流さない
//   ・オーナーの既読（channelRead）は流さない（メンバーの既読はその人の表で、画面は自分で読み直す）
import { createBelongingsScope } from '../ops/workspace-scope.mjs';
import { browserWorkspaceKey } from './browser-workspace.mjs';

/** メンバーへ、名指したチャンネルが見えるときだけ流す出来事 */
export const MEMBER_CHANNEL_EVENTS = Object.freeze(['channelPost', 'channelThread', 'channelReaction', 'channelsChanged', 'botNextActionsChanged']);
/** メンバーへ流さないチャンネルの出来事（キーだけを使う。理由は各行のコメント） */
export const MEMBER_WITHHELD_CHANNEL_EVENTS = Object.freeze({
  // オーナーの既読。メンバーの既読はその人の表で進み、出来事を出さない
  channelRead: true,
  // 会話（sessionId）の出来事。会話の範囲の確かめ（browserCanUseSession）で配る
  channelEvent: true,
});
const DELIVERED = new Set(MEMBER_CHANNEL_EVENTS);
/** メンバーの画面が読み直しに使う、チャンネルを名指さない命令の結果から覚える（removed を送れるように） */
const REMEMBER_OPS = new Set(['channels.list', 'channels.get', 'channels.read']);

/** 出来事が名指すチャンネルの id（無ければ null） */
export function eventChannelId(event) {
  if (event?.type === 'channelsChanged') {
    const id = event.channel?.id ?? event.removed;
    return typeof id === 'string' && id ? id : null;
  }
  return typeof event?.channelId === 'string' && event.channelId ? event.channelId : null;
}

/**
 * メンバーの接続 1 本の、チャンネルの見え方（命令の絞りと同じ: そのワークスペースの、people に名前で居るチャンネルだけ）
 * @param {object} scope ブラウザーの接続の範囲（owner: false・uid・tenantId・workspaceKind）
 * @param {object} belongings opsBelongings（channelVisible は使わないが、部品の形に合わせて渡す）
 */
export function memberChannelVisible(scope, belongings = {}) {
  const uid = typeof scope?.uid === 'string' ? scope.uid : '';
  return createBelongingsScope({ workspaceId: scope ? browserWorkspaceKey(scope) : null, enforce: true, belongings, memberUid: uid }).channelVisible;
}

/**
 * 1 つの出来事を、1 本のメンバーの接続へ送るか決める。
 * @param {object} event
 * @param {{ visible: (channel: object) => boolean, info: object|null, seen: Set<string> }} o
 *   info は名指したチャンネルの今の持ち物（opsBelongings.channel。無い・読めなければ null）。seen はこの接続に見えるとして渡したチャンネルの id（書き換える）
 * @returns {object|null} 送る出来事（そのまま・または中身の無い removed）。送らないなら null
 */
export function memberChannelEvent(event, { visible, info, seen }) {
  if (!DELIVERED.has(event?.type)) return null;
  // 中身の無い取り直しの合図（ワークスペースの切り替え）。画面は自分の範囲の一覧を読み直すだけ
  if (event.type === 'channelsChanged' && event.channel == null && event.removed == null) return { type: 'channelsChanged' };
  const id = eventChannelId(event);
  if (!id) return null;
  const removal = event.type === 'channelsChanged' && event.channel == null;
  if (!removal && info && visible(info)) { seen.add(id); return event; }
  // 見えていたチャンネルが消えた・people から外れた: 名前も中身も持たない「消えた」だけ
  if (seen.delete(id)) return { type: 'channelsChanged', removed: id };
  return null;
}

/**
 * メンバーの接続へチャンネルの出来事を配る部品。接続ごとに順を保ち（前の出来事の確かめが済んでから次）、見えたチャンネルを覚える。
 * @param {{ lookup: (channelId: string) => Promise<object|null>, belongings?: object, log?: (line: string) => void }} o
 *   lookup は opsBelongings.channel（{ workspaceId, kind, people } か { workspaceId: null, home: true }、無ければ null）
 */
export function createMemberChannelFeed({ lookup, belongings = {}, log = () => {} }) {
  const seenOf = new WeakMap();
  const chainOf = new WeakMap();
  const seen = (key) => {
    let s = seenOf.get(key);
    if (!s) seenOf.set(key, (s = new Set()));
    return s;
  };
  return {
    /** メンバーへ流しうる出来事か（同期。配信の振り分けに使う） */
    handles: (event) => DELIVERED.has(event?.type),
    /**
     * @param {object} event
     * @param {Array<{ key: object, scope: object, send: (event: object) => void, current: () => boolean }>} targets
     *   key は接続（覚えと順の単位）、current は送る直前に、接続が開いていて範囲が替わっていないか
     */
    deliver(event, targets) {
      if (!targets.length || !DELIVERED.has(event?.type)) return Promise.resolve();
      const id = eventChannelId(event);
      // 出来事 1 件につき 1 回だけ引く（同期の例外も、読めないのも「見えない」）
      const info = id ? Promise.resolve().then(() => lookup(id)).catch(() => null) : Promise.resolve(null);
      return Promise.all(targets.map(({ key, scope, send, current }) => {
        const run = (chainOf.get(key) ?? Promise.resolve()).then(async () => {
          const out = memberChannelEvent(event, { visible: memberChannelVisible(scope, belongings), info: await info, seen: seen(key) });
          if (out && current()) send(out);
        }).catch((e) => log(`member channel event: ${String(e?.message ?? e)}`));
        chainOf.set(key, run);
        return run;
      }));
    },
    /**
     * メンバーの画面が通った命令で読んだチャンネルを覚える（後で people から外れたとき removed を送れるように）。
     * 結果は命令の絞りを通ったもの（入っていないチャンネルは返らない）
     */
    remember(key, op, args, result) {
      if (!REMEMBER_OPS.has(op)) return;
      const s = seen(key);
      const add = (id) => { if (typeof id === 'string' && id && id !== 'home') s.add(id); };
      if (op === 'channels.list') for (const c of Array.isArray(result?.channels) ? result.channels : []) add(c?.id);
      else add(op === 'channels.get' ? (result?.id ?? args?.channelId) : args?.channelId);
    },
  };
}
