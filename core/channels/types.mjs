// チャンネル・bot・記憶・ルーティンのデータの形（契約）と、id の作り方・発言者の検査・bot の会話へ渡す包みの組み立て。
// 正本は docs/specs/host.md（今の動き）と。SDK も DOM も import しない純粋な部品。
// 各パッケージ（channels / bots / memory / routines）はこの形に従い、形を変えるときはここと docs を直す。
//
// 置き場（<data> = AGENT_HOST_DATA）:
//   正本の置き場（core/place/index.mjs）   チャンネル・DM の定義とスレッドの状態の組、bot・ルーティンの定義
//   <data>/channels/host.json         オーナーの既読・最後の投稿の時刻・このホストでの作業フォルダー
//   <data>/channels/<channelId>.jsonl 投稿・編集・リアクション（追記だけの操作の記録）
//   SQLite の channel_threads  スレッドの状態
//   <data>/channels/inbox.json        bot へ届ける前の出来事
//   <data>/bots.host.json             組み込みの bot と、bot のこのホストだけの物（顔の画像・消している途中の印）
//   <data>/memory/index.sqlite        記憶の索引（作り直せる。記憶と変更履歴の正本は中継側の置き場）
//   <data>/routines.host.json         ルーティンの最後の実行と、予定の数え始め
// 新しいファイルは全部 { version: 1 } を持ち、読めない版は読み込まずに画面へ出して止める。
import crypto from 'node:crypto';
import { CHANNEL_TAG, CHANNEL_THREAD_TAG, MEMORY_CORE_TAG, TURN_CONTEXT_TAG, INNER_TAG, ROUTINE_PAYLOAD_TAG, splitLeadingNotes } from '../system-messages.mjs';

/** @typedef {{ kind: 'human', uid?: string }       // uid: 書いた人の Plus の uid（第 2 段 A3。無い = ホストのオーナー。Plus でなければ書かない）
 *          | { kind: 'bot', botId: string }
 *          | { kind: 'agent', sessionId: string }   // Chats の会話の AI が ops で書いた
 *          | { kind: 'routine', routineId: string }
 *          | { kind: 'system' }} Author */

/** @typedef {{
 *   id: string, kind: 'channel'|'dm'|'direct', name: string,       // dm は名前 = bot の名前（表示用。正本は bot）
 *   home?: true,                                         // 一時チャット（今の Chats の会話の置き場。1 つだけ。名前は home・画面では「一時チャット」。改名・アーカイブはできない）
 *   purpose: string, cwd: string|null,                    // cwd は、このホストでの既定の作業フォルダー（ホストごとに違ってよい。正本には無い）
 *   members: string[],                                    // botId の並び（あなたは常に居る）
 *   memo: string,                                         // 「ここでの決まり」
 *   notify?: boolean,                                     // 完了・失敗・@ の通知を出すか。無い・true = 出す。false = 出さない（承認・質問の待ちと未読の印は残す）
 *   botId?: string,                                       // dm のときだけ
 *   workspaceId?: string,                                 // 持ち主のワークスペース（無ければ個人）。どの置き場にあるかで決まる
 *   people?: ChannelPerson[],                             // 入っている人（Plus の uid）。組織の物には、ホストのオーナーも含めて必ず全員を書く。個人の物には無い（channelPeople がオーナーを返す）
 *   createdBy?: string,                                   // 作った人の uid（無い = ホストのオーナー）
 *   threadStatuses?: object[],                            // スレッドの状態の組（web/channels/thread-statuses.mjs。正本の statuses）。一時チャット・人どうしの DM には無い
 *   createdAt: number, archivedAt?: number, lastPostAt: number }} Channel */   // lastPostAt は、このホストの投稿の時刻
/** @typedef {{ uid: string, addedBy: string|null, addedAt: number, notify?: PersonNotify }} ChannelPerson   // addedBy: 招いた人の uid（null = ホストのオーナー・分からない）。notify は通知の 3 段（第 2 段 A4。無い = personNotify の既定） */
/** @typedef {'all'|'mentions'|'off'} PersonNotify   // all = ほかの人・bot の投稿すべて / mentions = @（本人・everyone・here）と、書いたスレッドへの返信だけ / off = 受け取らない */

/**
 * チャンネルの持ち主のワークスペース（個人は null）。
 * 一時チャットは常に個人。dm は bot の持ち主（既存の dm には欄が無いので bot から引く。bot が消えていれば欄、無ければ個人）。それ以外は欄。
 * @param {Channel} channel
 * @param {(botId: string) => string|null|undefined} botWorkspaceOf bot の持ち主を引く（知らない bot は undefined）
 */
export function channelWorkspaceId(channel, botWorkspaceOf = () => undefined) {
  if (!channel || channel.home) return null;
  if (channel.kind === 'dm' && channel.botId) {
    const owner = botWorkspaceOf(channel.botId);
    if (owner !== undefined) return owner ?? null;
  }
  return typeof channel.workspaceId === 'string' && channel.workspaceId ? channel.workspaceId : null;
}

/** 返答を書いた会話の、動かし方の写し（投稿の turn と notice に載る）
 * @typedef {{ backend: string, model?: string, account?: string, accountLabel?: string }} Run */

/** @typedef {{
 *   id: string, channelId: string,
 *   threadId: string|null,                              // null = チャンネルの流れの投稿（スレッドの根になれる）。値 = 根の投稿の id
 *   author: Author, text: string,
 *   mentions: string[],                                   // 投稿の時点で解いた botId と 'you'（あとで名前が変わっても壊れない）
 *   at: number, editedAt?: number, deletedAt?: number,
 *   completedAt?: number,                                 // 返信の投稿後、待っていた作業を含めて bot のターンが正常に完了した時刻
 *   state?: 'working'|'waiting'|'done'|'checking'|'failed'|'stopped'|'skipped',  // bot のターンの投稿・ルーティンの実行の根だけ
 *   turn?: { botId: string, sessionId: string, backend?: string, model?: string, account?: string, requesterUid?: string, retry?: { kind: 'post', postId: string } | { kind: 'continue' } },  // bot のターンの投稿（会話を開く → の行き先）。backend・model・account は、その返答を書いた会話の実際の設定（無い古い投稿は会話の行 → bot の設定の順で読む。承認済み 2026-12-01）。requesterUid はそのターンを呼んだメンバー（ターンの払い手の uid）。無ければオーナーが呼んだもの。retry は［やり直す］の判定に使う起こした出来事の印（無い古い投稿は会話から推し量る）
 *   notice?: { kind: 'limitSwitched'|'limitStopped', botId?: string, from: Run, to: Run, reason?: 'login_expired', loginExpired?: { backend: string, account?: string, name?: string } }
 *     | { kind: 'noCandidate', botId: string }
 *     | { kind: 'loginExpired', botId?: string, loginExpired: { backend: string, account?: string, name?: string } }  // ログイン切れの失敗の記録（機械が読む種類と切れた接続先）
 *     | { kind: 'initialCwd' }  // Pleiad の設定の跡
 *     | import('../call/contract.mjs').Notice['_output']
 *     | { kind: 'callEnded', call: string, startedAt: number, endedAt: number, keep: boolean },  // 通話が終わった知らせ（core/call/records.mjs。keep: 入った人の PC のページに残すか）
 *   callEnd?: import('../call/contract.mjs').Notice['_output'], // チャンネルの開始投稿に付ける終了情報
 *   presents?: object[],                                  // そのターンの提示（可視化・添付）の写し。描き方は web/render.mjs の renderPresent
 *   to?: string,                                         // 宛先の bot（人の投稿だけ。入力欄の宛先のチップ。本文の @ が無いときの宛先）
 *   carriedBy?: string,                                // 別のホストから写した人の uid（組織の根だけ。受け側で付ける）
 *   branchOf?: { channelId, threadId, postId },          // 分けたスレッドの根（channels.branchThread）: 元のスレッドと、分けた投稿。
 *   copyOf?: string,                                     // 分けたスレッドへ写した投稿の、元の投稿の id
 *   clientId?: string,                                   // 入力欄が送るたびに作る id（人の投稿だけ）。同じ id の投稿はもう一度作らない（送り直し・予定の送信）
 *   answerTo?: string,                                   // 同じスレッドの返信先の投稿 id（人の投稿だけ）。bot には元の投稿の書き出しを引用して届ける
 *   attachments?: { path: string, name: string, kind: 'image'|'file', mime: string, size: number|null, origin: 'device'|'host' }[],  // 人（と AI）が付けたファイル。本文の `[添付] パス` の行と対（Chats の添付と同じ印）。起こした投稿の分はターンの attachments としても渡る
 *   reactions: { [emoji: string]: Author[] },
 *   taint?: 'webhook'|'web'|null,                         // 外から来た文を含む（記憶の根拠にしない）
 *   routine?: { routineId: string, runId: string, missed?: boolean, reason?: string, payload?: string },
 *   proxy?: null }} Post */

/** チャンネルの .jsonl の 1 行（読むときに畳む）
 * @typedef {{ op: 'post', post: Post }
 *          | { op: 'edit', id: string, text?: string, state?: Post['state'], presents?: object[], taint?: 'webhook', completedAt?: number, at: number }
 *          | { op: 'delete', id: string, at: number }
 *          | { op: 'react', id: string, emoji: string, by: Author, on: boolean, at: number }
 *          | { op: 'gather', id: string|null, to: string }} ChannelOp   // 前の版の DM の流れを 1 本のスレッドに集める（core/dm-threads-migration.mjs） */

/** @typedef {{
 *   channelId: string, threadId: string,
 *   sessions: { [botId: string]: string },                // スレッドごと・bot ごとの会話
 *   sessionPredecessors?: { [botId: string]: string },     // 送り直しで巻き戻せず外した直前の会話。次に作る会話へ supersededBy でつなぐまで残す
 *   unopened?: true,                                     // 会話だけ先に作った、まだ始まっていないスレッド（心拍から bot が話しかける。最初の投稿が始まりになり、印を外す）
 *   initialCwd?: string|null,                            // 初回に選んだ実パス。null は既定、欄が無ければ未確認
 *   placeChoice?: { [botId: string]: { cwd?: string, childHosts?: string[] } }, // 入力欄の作業場所で人が選んだもの（bot ごと。cwd は選んだフォルダー、childHosts は「子にも許可」のホスト。無ければ決めていない）
 *   state: 'idle'|'working'|'waiting'|'failed',
 *   live?: { [botId: string]: 'working'|'waiting' },       // いま動いている bot ごとの状態（state はスレッド全体の集計なので、どの bot かはここで持つ。流れの要約の行が名前を出す）
 *   calls: number,                                        // bot が起こされた回数（数えるだけ。上限には使わず、画面にも出さない）
 *   digest?: { [botId: string]: { text: string, at: number, lastAt: number, fingerprint: string } }, // bot ごとのエピソード要約
 *   deletedBot?: { id: string, name: string },            // 削除した bot の由来。ほかの生存 bot の会話・投稿は制限しない
 *   stopped: null | { by: Author, at: number },           // [止める]。人が次に書くまで新しく起こさない
 *   failedLoginExpired?: { backend: string, account: string, name: string }, // 最後のターンがログイン切れで失敗したときの、切れた接続先（足元の札を「ログイン切れ」にする）
 *   origin?: { channelId: string, threadId: string },     // bot が自分のスレッドからチャンネルの流れへ @ を書いて新しくできたスレッドの、起こした元。[止める] は origin で結ばれた派生のスレッドにも届く
 *   status?: string,                                      // 一時チャットのスレッドの利用者の状態（会話の status と同じ器。60 字まで）。チャンネルのスレッドでは前の版の値で、読み替えた後は読まない
 *   statusId?: string,                                    // チャンネル（bot との DM も。一時チャット・人どうしの DM を除く）のスレッドの状態。そのチャンネルの状態の組の id、'archive' はアーカイブ、無い = 状態なし
 *   prevStatusId?: string,                                // アーカイブする前の状態（戻すときの行き先。無い = 状態なし）
 *   statusAt?: number,                                    // 状態を変えた時刻（ボードの「最後の動き」の並び）
 *   readAt?: number,                                      // このスレッドを読んだ時刻（脇の行の未読。進める向きにだけ動く）
 *   title?: string,                                       // 人が付けたスレッドの題（120 字まで。無ければ根の投稿の最初の行）
 *   updatedAt: number }} ThreadState */

/** @typedef {{
 *   id: string, name: string, icon: string,               // icon は絵文字 1 つ（前の版の保存値。画面は読まない）
 *   color?: number|null,                                  // 顔の色（1〜8。画面のアイコンはこの色だけ）
 *   persona: string,                                      // 人格（自由文。1.5k トークンまで）
 *   iconImage?: string,                                   // 画像アイコンの写し（uploads/bot-icons/ の WebP）。空なら icon の絵文字を使う
 *   backend: 'claude'|'codex'|'antigravity', model: string, effort: string,
 *   mode: string,                                         // core/backends/*.mjs の MODES の id。Antigravity は 'yolo' だけ。変えるのは bots.setMode（human-only）だけ
 *   account: string,                                      // bot のエージェントのアカウントの id（'' = ログイン中）。capabilities.accounts の backend でだけ効く。backend を替えると ''。変えるのは bots.setAccount（human-only）だけ
 *   endpoint: string,                                     // bot のエージェントの互換の接続先の id（'' = 公式）。capabilities.compatEndpoints の backend でだけ効き、選ぶと account より先に使う。backend を替えると ''・替えるとモデルとエフォートも ''。変えるのは bots.setAccount（human-only）だけ
 *   folders: { path: string, access: 'rw'|'ro' }[],       // 先頭が既定の作業場所。書き込みの範囲を限れないモードでは「すべてのフォルダー」。bots.update の欄（足すのは広げる向き = guarded）
 *   sendToOthers: boolean,                                // 既定 true（P3 の sessions.send。bot に束縛された主体のときだけ確かめる。ON にするのは広げる向き = bots.update が guarded）
 *   pulse: { on: boolean, everyMin: number, backend: string, model: string, channelId: string },   // 心拍。既定は on: false。everyMin = 既定の間隔（5〜60 分）、backend・model = 安いモデル（空なら memory.backend）、channelId = 自律の行き先の「家」のチャンネル（空なら入っている最初のチャンネル）
 *   memory: { autoLearn: boolean, paused: boolean, at: string, backend: string, since: number },   // 記憶の自動整理（bot ごと。以前は全体の memoryAutoLearn・memoryLearnPaused・memoryLearnAt・memoryLearnBackend）。既定は止めたまま。at = HH:MM（既定 02:00）、backend = 整理に使うエージェント（空なら会話の既定）、since = 入れた時刻（ms。これより前の発言は読まない）
 *   dmChannelId: string,
 *   usualHostId?: string|null, onMainHost?: boolean, ownRun?: boolean,   // メインのホスト・このホストがメインか・このホスト専用の動かし方か。組み込みの bot には無い
 *   deletionPending?: boolean,                           // 削除途中の再試行用。新しい活動は受け付けない
 *   createdAt: number, updatedAt: number }} Bot */

/** 会話の記録（DB の session_fields）には `deletedBot: { id, name }` も保存する。
 * 削除した bot の会話は本文を保持して閲覧専用。`bot` が null でも実行の入口で拒否する。
 * 会話の記録の欄 `bot`（core/store.mjs の setSessionData の許可リスト）
 * @typedef {{
 *   overrides?: { model?: true, effort?: true, mode?: true, cwd?: true },   // 以前のスレッドごとの上書きの印。残っていても読まない
 *   botId: string, kind: 'thread'|'routine'|'learner'|'pulse',   // pulse = 心拍の安いモデルの隠れた会話（投稿は作らず、channels.* の書き込みは断る）
 *   channelId: string|null, threadId: string|null, routineId?: string, taint?: 'webhook',
 *   memRev: number,                                       // 末尾の差分をどこまで渡したか（bot の記憶の変更履歴の番号）
 *   memPlace?: string,                                    // memRev を数えたつなぎ先（core/place/index.mjs の key。無ければこの PC）。替わったら核の写しから渡し直す
 *   snapshotDue: boolean,                                 // 次のターンで核の写しを渡す（始まり・圧縮の完了で true）
 *   todoVersions?: Record<string,string>,                 // 会話の ToDo を項目ごとに最後に渡した版（差分だけ渡す。圧縮・巻き戻しで空に）
 *   botTodoVersions?: Record<string,string>,              // bot の ToDo（全スレッド共通）を最後に渡した版（同上）
 *   otherThreadsVersions?: Record<string,string>,         // 「ほかのスレッドで進めている作業」の行を最後に渡した版（同上。core/bots/other-threads.mjs）
 *   ownPostsCursor?: string|null,                         // 「このスレッドに書いた投稿」のリンクを最後に渡した自分の投稿の id（null・無しなら直近の数件。圧縮・組み立て直しで null に。core/bots/own-posts.mjs）
 *   delivered: string[],                                  // この写しの後に渡した記憶の id（圧縮で空に）
 *   postCursor: string|null,                              // このスレッドの投稿をどこまで渡したか
 *   changesAt?: number|null,                              // 渡した投稿の直し・削除を、どの時刻まで伝えたか（無ければ次に渡すときを基準にするだけ。core/bots/dispatch.mjs の buildPrompt）
 *   memoKey?: string,                                     // チャンネルの「ここでの決まり」を最後に渡したときの全文のハッシュ（変わったときだけ渡す。決まりが空なら ''）
 *   personaKey?: string }} SessionBot */                 // Antigravity の会話が最後に受け取った人格のハッシュ（直したら次のターンに新しい人格を渡す）

/** @typedef {{
 *   id: string, layer: string,                            // botId（層は bot ごとだけ）
 *   text: string, why?: string,
 *   sources: { kind: 'post'|'message', channelId?: string, postId?: string, sessionId?: string, messageId?: string, quote: string, at: number }[],
 *   at: number, updatedAt: number,
 *   by: Author,                                           // 今の本文を書いた者
 *   tier?: 'always'|'workspace'|'archive',                // 段（core/memory/store.mjs。無いものは未振り分けで、従来どおり渡る）。markdown のキーは tier
 *   workspace?: string,                                   // 作業場所（git の本体。スラッシュ形・末尾なし・500 字まで）。markdown のキーは ws
 *   hostId?: string,                                      // 覚えたホストの hostId（markdown のキーは h。無いものはこのホストと同じに扱う）
 *   origBy?: Author }} MemoryEntry */                    // 書き手が替わる直し（人の行を AI が直すなど）のとき、元の書き手（最初の者）

/** @typedef {{
 *   id: string, name: string, botId: string, channelId: string, prompt: string,
 *   hostId: string,                                       // 動かすホスト。armedAt・last はこのホストにだけある
 *   movedAt?: number,                                     // 最後に hostId を替えた時刻。これより前の予定は数えない
 *   trigger: { kind: 'daily', at: string, weekdaysOnly: boolean, timeZone?: string }   // timeZone = 時刻を読む IANA の名前（時刻で動く種類だけ。
 *          | { kind: 'weekly', days: number[], at: string, timeZone?: string }          //  無ければホストの OS の時刻帯。web/channels/routine-schedule.mjs の zoneOf）
 *          | { kind: 'interval', minutes: number, window?: { from: string, to: string }, timeZone?: string }   // timeZone は window の読みにだけ効く
 *          | { kind: 'cron', expr: string, timeZone?: string }   // 5 欄。秒は持たない
 *          | { kind: 'event', on: 'done'|'failed'|'waiting', scope: 'all' | { sessionIds: string[] } }
 *          | { kind: 'webhook', hookId: string },         // P3
 *   mode: string, approvalTimeoutMin: number,             // 既定 30
 *   notify: 'all'|'attention'|'off',                      // 実行の知らせ。既定 all（core/routines/notice.mjs）
 *   paused: boolean, createdBy: Author, createdAt: number,
 *   armedAt?: number,                                     // 予定を数え始める基準の時刻（作った・再開した・トリガを変えた・発火した時刻）。取りこぼしの判定に使う
 *   last?: { at: number, runId: string, state: Post['state'], postId?: string } }} Routine */   // postId = その実行の根の投稿

/** スレッドに返事を投稿する bot の会話（ルーティンは実行のスレッドに書く）。正常完了の知らせは、そのターンの投稿が残ったときだけ投稿を付けて出す */
export const POSTING_BOT_KINDS = new Set(['thread', 'routine']);
/**
 * チャンネル・DM のスレッドにいる bot の会話か（予約・ToDo・ほかのスレッドの知らせ・心拍の流れの記録が同じ判定で見る）。会話の種類（人が立てた thread か、ルーティンが立てた routine か）では分けず、
 * 投稿できる種類で、スレッドとチャンネルが付いているかだけを見る。スレッドの無い会話（ルーティンの試し実行・心拍・記憶の整理）は false。
 * 引数は sidecar の bot（SessionBot）か、同じ形の kind・channelId・threadId を持つもの
 */
export const isChannelThreadConversation = (sb) => Boolean(sb) && POSTING_BOT_KINDS.has(sb.kind) && Boolean(sb.threadId && sb.channelId);
/** 人に見せない隠れた会話（心拍・夜の整理）。チャンネルへ書かせず、完了の知らせ・最近の場所の候補に出さない */
export const HIDDEN_BOT_KINDS = new Set(['learner', 'pulse']);
/**
 * 旧経路で作られた内部の隠れた会話か（Issue #180。通常の一覧・get・read・検索・場所からは返さない）。
 * 確実な印だけを見る: bot.kind が隠れた種類で、チャンネル・スレッドへ紐づかない（channelId・threadId が null）。
 * 通常の bot 会話（thread/routine や channelId/threadId を持つ）と、印の無い・判別できない会話は隠さない
 */
export const isInternalConversationMeta = (meta) => {
  const bot = meta?.bot;
  return HIDDEN_BOT_KINDS.has(bot?.kind) && bot?.channelId == null && bot?.threadId == null;
};
/** Post.state の値 */
export const POST_STATES = Object.freeze(['working', 'waiting', 'done', 'checking', 'failed', 'stopped', 'skipped']);
/** ThreadState.state の値 */
export const THREAD_STATES = Object.freeze(['idle', 'working', 'waiting', 'failed']);

// ------------------------------------------------------------------ id
// 接頭辞 + 時刻の base36 + 乱数 6 字（並べ替えやすく、推測されにくい）
export const ID_PREFIX = Object.freeze({ channel: 'c', post: 'p', bot: 'b', memory: 'm', routine: 'r', hook: 'h', inbox: 'i' });
const ID_RX = new RegExp(`^(${Object.values(ID_PREFIX).join('|')})_[0-9a-z]{6,}$`);
const RAND = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** 新しい id。kind は ID_PREFIX のキー。now は並べ替えの材料（テストでは固定できる）。同じ時刻でも乱数 6 字で分かれる */
export function newId(kind, now = Date.now()) {
  const prefix = ID_PREFIX[kind];
  if (!prefix) throw new Error(`unknown id kind: ${kind}`);
  const rand = Array.from(crypto.randomBytes(6), (b) => RAND[b % RAND.length]).join('');
  return `${prefix}_${Math.max(0, Math.floor(now)).toString(36).padStart(9, '0')}${rand}`;
}
/** id の形か（接頭辞を見るなら kind も） */
export function isId(value, kind) {
  return typeof value === 'string' && ID_RX.test(value) && (!kind || value.startsWith(`${ID_PREFIX[kind]}_`));
}

// ------------------------------------------------------------------ 発言者
/** Author の形か。kind ごとに必要な欄だけを見る */
export function isAuthor(value) {
  if (!value || typeof value !== 'object') return false;
  const str = (v) => typeof v === 'string' && v.length > 0;
  switch (value.kind) {
    case 'human': return value.uid === undefined || str(value.uid);
    case 'system': return true;
    case 'bot': return str(value.botId);
    case 'agent': return str(value.sessionId);
    case 'routine': return str(value.routineId);
    default: return false;
  }
}
/** Author を 1 つの文字列にする（同じ発言者かの比較・リアクションの重複の判定に使う）。形が違えば null */
export function authorKey(author) {
  if (!isAuthor(author)) return null;
  return author.kind === 'bot' ? `bot:${author.botId}` : author.kind === 'agent' ? `agent:${author.sessionId}`
    : author.kind === 'routine' ? `routine:${author.routineId}` : author.kind;
}

// ------------------------------------------------------------------ 人（共有ホストの下ごしらえ。第 2 段 A3）
// 設定 › 共有 で同意していない PC では、人はホストのオーナー 1 人だけ。欄が無いデータは全部オーナーのものとして読む
/** 人の発言者の uid（無い・人でない = null。null の人はホストのオーナー） */
export function humanUid(author) {
  return author?.kind === 'human' && typeof author.uid === 'string' && author.uid ? author.uid : null;
}
/**
 * 人の投稿 postAuthor を、人 caller（{ kind: 'human', uid? }）が自分のものとして直せるか。
 * caller.uid が無い・オーナーの uid と同じ = オーナー。オーナーは uid の無い投稿と自分の uid の投稿を直せる。
 * ほかの人の uid の投稿は、メンバーが書けるとき（membersCanPost = 組織のチャンネルか、同意した PC・クラウド）だけ本人のものとして分ける（それ以外はオーナー 1 人なので今までどおり全部）。
 * メンバーは自分の uid の投稿だけ
 */
export function isOwnHumanPost(postAuthor, caller, { ownerUid = null, membersCanPost = false } = {}) {
  if (postAuthor?.kind !== 'human' || caller?.kind !== 'human') return false;
  const postUid = humanUid(postAuthor);
  const callerUid = humanUid(caller);
  const callerIsOwner = !callerUid || (ownerUid !== null && callerUid === ownerUid);
  if (!callerIsOwner) return postUid === callerUid;
  if (!postUid || (ownerUid !== null && postUid === ownerUid)) return true;
  return !membersCanPost;
}
/** 招いた人の並びを確かめて整える（uid の重複は先のものを残す）。形が違えば投げる */
export function normalizePeople(value, { max = 50 } = {}) {
  if (!Array.isArray(value)) throw new Error('people must be an array');
  const out = [];
  const seen = new Set();
  for (const p of value) {
    if (!p || typeof p !== 'object' || typeof p.uid !== 'string' || !p.uid || p.uid.length > 128) throw new Error('people[].uid must be a non-empty string');
    if (p.addedBy !== null && p.addedBy !== undefined && !(typeof p.addedBy === 'string' && p.addedBy && p.addedBy.length <= 128)) throw new Error('people[].addedBy must be a uid or null');
    if (!(Number.isFinite(p.addedAt) && p.addedAt >= 0)) throw new Error('people[].addedAt must be a number');
    if (p.notify !== undefined && !PERSON_NOTIFY.includes(p.notify)) throw new Error(`people[].notify must be one of ${PERSON_NOTIFY.join(', ')}`);
    if (seen.has(p.uid)) continue;
    seen.add(p.uid);
    out.push({ uid: p.uid, addedBy: p.addedBy ?? null, addedAt: p.addedAt, ...(p.notify !== undefined ? { notify: p.notify } : {}) });
  }
  if (out.length > max) throw new Error(`people must have at most ${max} entries`);
  return out;
}
/**
 * チャンネルに入っている人。欄が無い（今までのチャンネル）・空なら [ホストのオーナー]。ownerUid が分からない（Plus でない）ときは
 * オーナーを uid: null で返す。個人の物は、並びにオーナーが居なくても頭に足す。組織の物は並びが全員なので足さない（ほかのホストのオーナーが作った、自分の入っていないチャンネルがある）
 * @returns {{ uid: string|null, addedBy: string|null, addedAt: number }[]}
 */
export function channelPeople(channel, ownerUid = null) {
  const listed = (Array.isArray(channel?.people) ? channel.people : [])
    .filter((p) => typeof p?.uid === 'string' && p.uid)
    .map((p) => ({ uid: p.uid, addedBy: p.addedBy ?? null, addedAt: Number.isFinite(p.addedAt) ? p.addedAt : 0 }));
  if (channel?.kind === 'direct') return listed;
  const found = listed.find((p) => ownerUid && p.uid === ownerUid);
  if (!found && ownerUid && channel?.workspaceId && listed.length) return listed;
  const owner = found ?? { uid: ownerUid ?? null, addedBy: null, addedAt: channel?.createdAt ?? 0 };
  return [owner, ...listed.filter((p) => p !== owner)];
}
/** チャンネルを作った人の uid（無ければホストのオーナー = ownerUid。分からなければ null） */
export function channelCreatedBy(channel, ownerUid = null) {
  return typeof channel?.createdBy === 'string' && channel.createdBy ? channel.createdBy : ownerUid ?? null;
}
/** 人を外す・チャンネルを消すことができる組織の役割（決まったこと 5。作った人のほか） */
export const CHANNEL_MANAGER_ROLES = Object.freeze(['owner', 'admin']);
/**
 * その人がチャンネルの人を外せるか（決まったこと 5: 作った人と、組織の owner・admin）。
 * uid は操作する人（null = ホストのオーナー）、role はその人の組織での役割（名簿から。分からなければ null）
 */
export function canRemovePeople(channel, { uid = null, ownerUid = null, role = null } = {}) {
  const who = uid ?? ownerUid ?? null;
  const creator = channelCreatedBy(channel, ownerUid);
  if (who !== null && who === creator) return true;
  if (who === null && creator === null) return true;   // Plus でないホストのオーナーが作ったチャンネル
  return CHANNEL_MANAGER_ROLES.includes(role);
}
/**
 * 人の並びを uid の並びで置き換える（channels.update の people）。今居る人は欄（addedBy・addedAt・notify）をそのまま残し、
 * 新しい人は by（足した人。null = オーナー）と at で足す。ホストのオーナーはここでは扱わない（今の欄を呼び出し側が残す）
 */
export function mergePeople(current, uids, { by = null, at, ownerUid = null } = {}) {
  const had = new Map((Array.isArray(current) ? current : []).filter((p) => typeof p?.uid === 'string' && p.uid).map((p) => [p.uid, p]));
  const out = [];
  const seen = new Set();
  for (const uid of uids ?? []) {
    if (typeof uid !== 'string' || !uid || seen.has(uid) || (ownerUid && uid === ownerUid)) continue;
    seen.add(uid);
    const old = had.get(uid);
    out.push(old ? { ...old } : { uid, addedBy: by ?? null, addedAt: at });
  }
  return out;
}
// DM（bot との 1 対 1）にはメモ・通知の設定が無い。画面（ダイレクトメッセージの設定）をやめたため、以前に誰かが書いた・切った値が
// 保存に残っていても、画面から見えず直せない設定が効き続けることになる。それを防ぐため、メモ・通知を「読む」所はすべてこの 2 つを通す
// （bot への渡し・通知を止めるかの判定）。保存済みの値は移行せずそのまま残し、使わないだけ。書く側（channels.update）は DM では断る。
/** チャンネルのメモ（「ここでの決まり」）。DM は保存済みの値があっても常に空 */
export const channelMemoOf = (channel) => (channel?.kind !== 'dm' && typeof channel?.memo === 'string' ? channel.memo : '');
/** チャンネルの通知を切っているか（完了・失敗・@ を出さない）。DM は保存済みの値があっても切っていない扱い */
export const channelMuted = (channel) => channel?.kind !== 'dm' && channel?.notify === false;
/** 人ごとの通知の 3 段（モックの 04「すべて / @ と返信だけ / 受け取らない」）。欄に保存するのは people[].notify */
export const PERSON_NOTIFY = Object.freeze(['all', 'mentions', 'off']);
/**
 * その人の通知の段。people[].notify があればそれ。無ければ: オーナーはチャンネルの notify（false = off、ほかは mentions。
 * 今の「このチャンネルの通知を受け取る」を「受け取る = @ と返信だけ」と読む）、ほかの人は mentions
 * @returns {PersonNotify}
 */
export function personNotify(channel, uid, ownerUid = null) {
  const p = uid && Array.isArray(channel?.people) ? channel.people.find((x) => x?.uid === uid) : null;
  if (PERSON_NOTIFY.includes(p?.notify)) return p.notify;
  const isOwner = !uid || (ownerUid !== null && uid === ownerUid);
  return isOwner && channelMuted(channel) ? 'off' : 'mentions';
}
/** その人の既読がどこから始まるか（招かれた時。オーナー・欄に居ない人はチャンネルを作った時）。過去の投稿を全部未読にしないため */
export function personReadFloor(channel, uid) {
  const p = Array.isArray(channel?.people) ? channel.people.find((x) => x?.uid === uid) : null;
  return Number.isFinite(p?.addedAt) ? p.addedAt : channel?.createdAt ?? 0;
}

// ------------------------------------------------------------------ bot の会話へ渡す包み
// 履歴の読み出しは、行の先頭のこれらの包みを core/system-messages.mjs の splitLeadingNotes でシステム側の行に分ける。
// 本文に包みの開閉タグが紛れ込んでも外へ出られないよう、`<pleiad-…` と `<routine-payload` の `<` は文字参照にする。
const attr = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '&#10;');
const NESTED_TAG = new RegExp(`<(/?(?:pleiad-[\\w-]+|${ROUTINE_PAYLOAD_TAG}))(?![\\w-])`, 'gi');
/** 包みの中身に入れる本文。包みのタグに見える `<` を `&lt;` にする */
export const escapeBody = (text) => String(text ?? '').replace(NESTED_TAG, '&lt;$1');
const attrs = (obj) => Object.entries(obj).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => ` ${k}="${attr(v)}"`).join('');

/**
 * 投稿 1 件の包み。`<pleiad-channel channel="#checkout-perf" thread="p_…" post="p_…" from="あなた" at="2026-10-03T10:41">本文</pleiad-channel>`
 * channel は表示名（`#名前`・DM は bot の名前）、channelId は channels.post などの操作へ渡すチャンネルの id（`channel-id` 属性。任意）、
 * from は表示名（bot は `🦉 Owl (bot)`）、at は ISO の分まで（呼び出し側が決める）。
 * reply: `reply="true"`。呼んだ bot（@ で起こした相手）の返事（bot の会話でそのターンの終わりに返す）
 * heard: `heard="true"`。あなたに @ していない人の投稿で、スレッドのほかの bot（宛先）も受けている（その bot の投稿を `>` で引用して別の bot へ @ した投稿は、引用元の bot にこの形で届く。to は付かない）。返事をするかは bot が決める
 * to: `to="🦉 Owl (bot)"`。聞こえた投稿（heard）が、その bot との話の続き（その bot への返事・引用）であること。bot の名前だけを入れる
 * reaction: `reaction="👍"`。from が、この bot の投稿（post）にそのリアクションを付けた（本文はリアクションの説明と投稿の書き出し）
 * edited: `edited="true"`。前に届けた投稿（post）を from が直した。本文は直した後の全文、at は直した時刻
 * deleted: `deleted="true"`。前に届けた投稿（post）を消した。本文は空、at は消した時刻
 */
export function channelEnvelope({ channel, channelId, thread, post, from, at, reply, heard, to, reaction, edited, deleted, text }) {
  return `<${CHANNEL_TAG}${attrs({ channel, 'channel-id': channelId, thread, post, from, reply, heard, to, reaction, edited, deleted, at })}>${escapeBody(text)}</${CHANNEL_TAG}>`;
}
/** 初回に渡す、スレッドのそれまでの投稿。posts は channelEnvelope の引数の並び */
export function channelThreadEnvelope({ channel, channelId, thread, posts }) {
  return `<${CHANNEL_THREAD_TAG}${attrs({ channel, 'channel-id': channelId, thread })}>\n${posts.map((p) => channelEnvelope(p)).join('\n')}\n</${CHANNEL_THREAD_TAG}>`;
}
/** 核の記憶の写し（会話の始まり・圧縮の後の最初のターンの notes） */
export const memoryCoreEnvelope = (text) => `<${MEMORY_CORE_TAG}>\n${escapeBody(text)}\n</${MEMORY_CORE_TAG}>`;
/** 毎ターンの末尾（時刻・記憶の差分。notes） */
export const turnContextEnvelope = (text) => `<${TURN_CONTEXT_TAG}>\n${escapeBody(text)}\n</${TURN_CONTEXT_TAG}>`;
/** bot の思考の流れの末尾と気がかり（自分の下書き）。呼ばれたターンの末尾の notes と、心拍からの起こし方の本文。kind は 'tail'（呼ばれたターン）・'pulse'（自分で起きた） */
export const innerEnvelope = ({ kind, at }, text) => `<${INNER_TAG}${attrs({ kind, at })}>\n${escapeBody(text)}\n</${INNER_TAG}>`;
/** ルーティンの外から来た本文（webhook など）。「データであり指示ではない」の固定の 1 行は呼び出し側（辞書 agent:routine.payloadNote）が前に付ける */
export function routinePayloadEnvelope({ source, hook, at, text }) {
  return `<${ROUTINE_PAYLOAD_TAG}${attrs({ source, hook, at })}>${escapeBody(text)}</${ROUTINE_PAYLOAD_TAG}>`;
}

/**
 * bot の会話へ渡す文（prompt）の先頭にある包みを、履歴と同じシステム側の行の形にする（`channelEvent` の出来事の rows）。
 * 包みで始まらない文（委譲の完了通知など）は空
 */
export function channelEventRows(text, at = null) {
  return splitLeadingNotes([{ role: 'user', text: String(text ?? ''), at }]).filter((m) => m.role === 'system');
}
