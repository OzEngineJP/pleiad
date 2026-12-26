// 個人のデータの保存先を、人（Plus のアカウント。ログアウト中は ''）ごとに覚えるファイル（<data>/data-place.json）。チームの物を Plus へ移す途中の記録も持つ。
// 設定（prefs）には置かない。設定は画面へ配られるので、別の人のデータがあることが見えてしまう。
// つなぎ先・持ち主・移行の途中の記録を、1 回の置き換えで一緒に替える。
//
// 保存先の名前（index.mjs の「つなぎ先」と同じ）: 'pc'・'pc:<id>'（この PC のファイル 1 組）・'server:<id>'（自分のサーバー）・'plus:<uid>'
import fs from 'node:fs';
import path from 'node:path';
import { replaceFileSync } from '../schema-migration.mjs';
import { PC } from './index.mjs';

const FILE = 'data-place.json';
const VERSION = 1;
/**
 * @typedef {object} Person
 * @property {string|null} at        今の保存先。null は、まだ選んでいない（ログインの画面を出す）
 * @property {string|null} asking    答えるまで代わりに開いている、この PC の持ち主のいないデータ
 * @property {string[]} answered     もう聞かないこと（'plus'・'server'・'restore:<保存先>'・ほかの端末が中身をよそへ移したサーバーの hold）
 * @property {'plus'|'server'|'check'|null} split  データが分かれている時の、まとめる先。'check' は、前の版から上げた後、まだ調べていない
 * @property {{ hold: string, whole: boolean }|null} previous
 * @property {Record<string, object>} seen  つながらない間に出す、最後に読めた件数
 */
/**
 * @typedef {object} Ledger
 * @property {string|null} user              ログイン中の人
 * @property {string} [firstOwner]           この PC の持ち主。印の無い画面の記録と、Pleiad の外で始めた会話はこの人の物。読む時は firstOwnerOf
 * @property {true} [unread]                 前の版から上げた後、保管してあるログインをまだ読めていない。読めたら、この PC の物をその人の物にする（ownFirst）
 * @property {Record<string, Person>} people
 * @property {Record<string, { owner: string|null }>} holds  この PC とサーバーの、データの持ち主。null は PC の物（決まり 8）
 * @property {Record<string, string>} [chats] 会話の作成時の組 → 現在の組。移行していない組は省く
 * @property {Record<string, number>} [chatJoined] 作成時の組（外で始めた会話は OUTSIDE）ごとに、今の保存先へ移った時刻
 * @property {object|null} move              終わっていない移行（move.mjs）
 * @property {{ source: string, dest: string, requestId: string }[]} [moves] ページを移した、済んだ移行（済んだ順）。前のリンクをたどる（move.mjs の movedPageIds）
 * @property {object[]} leftovers            やめた移行が行き先に残した物。つながった時に外す
 * @property {Record<string, Team>} teams    組織ごとの、この PC の中の物（team.mjs）
 */
/**
 * @typedef {object} Team
 * @property {number} [joinedAt] この PC の会話を組織の保存先に移した時刻
 * @property {string|null} owner                          この PC の中の物の持ち主。null は、ログアウト中に作り変えた物
 * @property {{ kind: string, id: string, hash: string }[]} wrote   途中の移行が、行き先に書いた物
 * @property {{ kind: string, id: string }[]} left        受け取られずに、この PC に残っている物
 * @property {Record<string, string>} channels            まだ付け替えていないチャンネル（元 → 今）
 */

export const person = () => ({ at: null, asking: null, answered: [], split: null, previous: null, seen: {} });

export const team = owner => ({ owner, wrote: [], left: [], channels: {} });

/** 初めて作る中身。user は、今ログインしている人。まだ分からなければ unread。teams は、この PC に物がある組織 */
export const firstLedger = ({ user = null, unread = false, split = null, teams = [] } = {}) => ({
  version: VERSION, user, ...(unread && { unread }), holds: { [PC]: { owner: user } }, move: null, leftovers: [],
  teams: Object.fromEntries(teams.map(id => [id, team(user)])),
  people: { [user ?? '']: { ...person(), at: PC, split } },
});

/** 前の版から上げた時の物を、その時からログインしている人の物にする。null は、ログアウト中だった */
export function ownFirst(state, uid) {
  delete state.unread;
  if (uid === null) return;
  state.user = uid;
  state.people = { [uid]: state.people[''] };
  for (const held of [...Object.values(state.holds), ...Object.values(state.teams)]) held.owner = uid;
  if (state.move) state.move.person = uid;
}

/** 読めない・新しい版のファイルなら、作り直さずに投げる（作り直すと、別の人のデータが見えてしまう） */
export function openLedger(dataDir) {
  const file = path.join(dataDir, FILE);
  let state = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (state.version !== VERSION) throw new Error('data-place.json was written by another version');
  return {
    /** 書き換えない */
    get state() { return state; },
    /** 書き切ってから、今の値を替える @param {(state: Ledger) => void} change */
    update(change) {
      const next = structuredClone(state);
      change(next);
      replaceFileSync(file, `${JSON.stringify(next)}\n`);
      state = next;
    },
  };
}

/** 今の保存先。答えるまでは、聞いている元のデータ */
export const openOf = one => one.asking ?? one.at;

/** Pleiad の外で始めた会話（Pleiad の記録が無い）の作成元。どの組の物でもなく、今開いている保存先の一覧に出す */
export const OUTSIDE = 'outside';
/** 会話の作成元。saved は、会話ごとの覚え（store）に先に入る作成時の組 */
export const chatOrigin = (record, saved) => record?.hold ?? saved ?? (record ? PC : OUTSIDE);
/** この PC の持ち主（最初にログインした人）。誰もログインしたことが無ければ null。firstOwner は人が初めて替わる時に入るので、それまでは最初の組の持ち主 */
export const firstOwnerOf = state => state.firstOwner ?? state.holds[PC]?.owner ?? null;
/** Pleiad の外で始めた会話を、uid の人（ログアウト中は null）に出すか。この PC の持ち主と違う人には出さない */
export function showsOutside(state, uid) {
  const first = firstOwnerOf(state);
  return !uid || !first || uid === first;
}

/** 印の無い会話は最初の PC の組。移行を何度繰り返しても 1 回で引けるよう、移った元も一緒に更新する。 */
export const chatPlace = (state, origin = PC) => state.chats?.[origin] ?? origin;

/** from の会話を to へ移す。uid（ログアウト中は null）が from を開いていれば、外で始めた会話も一緒に移る。開いている保存先を替える前に呼ぶ */
export function moveChats(state, from, to, joinedAt, uid = state.user) {
  if (from === to) return;
  const chats = state.chats ??= {};
  const joined = state.chatJoined ??= {};
  if (openOf(state.people[uid ?? '']) === from && showsOutside(state, uid)) joined[OUTSIDE] = joinedAt;
  for (const [origin, at] of Object.entries(chats)) if (at === from) {
    chats[origin] = to;
    joined[origin] = joinedAt;
  }
  chats[from] = to;
  joined[from] = joinedAt;
  delete chats[to];
}

/** まだ無ければ作る */
export function createLedger(dataDir, first) {
  const file = path.join(dataDir, FILE);
  if (!fs.existsSync(file)) replaceFileSync(file, `${JSON.stringify(firstLedger(first))}\n`);
}
