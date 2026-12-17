// bot を起こす・配る（S4）。投稿の @ から会話を決め、途中送信・ターンの投稿の更新・止める・トークンの集計までを持つ。
// core/bots-host.mjs がこれを束ね、core/server.mjs のつなぎ目（turnExtras・onTurnEvent・onTurnEnd・onPermission・onCompacted・start）はここへ届く。
//
// i18n-dynamic: agent:brain.line.
// createDispatcher({ channels, bots, memory, host, emit, now }) → Dispatcher
//   channels / bots / memory … 各サービス（core/channels/service.mjs ほか）
//   host … core/server.mjs が createBotHost に渡す道具の束（core/bots-host.mjs の HostTools）。会話を走らせる・止める・途中送信するのに使う
//   emit … 全接続へ出す（sessionId: null）。会話ごとの出来事は host.emitSession
//
// Dispatcher（どれも例外を外へ出さない）:
//   start(): Promise<void>                                          … 届ける前の出来事の戻し（delivering → unknown、pending を配り直す）・前の起動で残った作業中の印の片付け
//   stop(): void
//   onPosted(post, channel, extra?): Promise<void>                  … channels.post の後。@ で bot を起こす（ChannelService.hooks.posted）。extra は { hold?, checked?, origin? }（ops の channels.post が渡す）
//   onReacted(post, channel, { emoji, on, by }): Promise<void>       … bot の投稿のリアクションが変わった（ChannelService.hooks.reacted）。次に起きたときに渡し、問いへの答えなら起こす
//   claimPost({ channelId, threadId, botId, sessionId }): { postId } | undefined   … bot が channels.post で書く前（ChannelService.hooks.botPost）。
//        そのターンの会話が自分のスレッドへ書くなら、最初の 1 件はターンの投稿に入れ（postId）、2 件目からは新しい投稿（postId: null）。会話が分からなければ undefined
//   stopThread({ channelId, threadId }, author): Promise<void>      … [止める]（ChannelService.hooks.stopThread）。origin で結ばれた派生のスレッド（bot が起こして新しくできたもの）も止める
//   stopTargets({ channelId, threadId, turns }): Promise<boolean>    … 確かめている間に、止めるものが無くなった・別の応答に替わったか（false なら止めない。ChannelService.hooks.stopTargets）
//   wakePost({ channelId, postId, botId }): Promise<{ woken, reason? }>   … 承認された起こし方（channels.wake の本体）。止めたスレッド・@ していない投稿は起こさない
//   wake({ botId, channel, threadId, post }): Promise<void>         … 1 体の bot を起こす（onPosted と、ルーティンの実行が使う）
//   turnExtras(turn): Promise<{ botInstructions: null, notes: string[] }>   … bot の会話のターンの始まり。末尾（memory.turnContext の notes）とターンの投稿の作成
//   onTurnEvent(turn, event): void                                  … bot の会話の分だけ。本文の積み上げ・usage・present・渡った合図
//   onTurnEnd(turn, { outcome, interrupted, requeued }): Promise<void>   … ターンの投稿を確定し、返事の @ で次の bot を起こし、たまった出来事をまとめて渡す
//   onPermission(card, phase): void                                 … 承認待ちの開始・決着（phase: 'open' | 'settled'）
//   onCompacted(sessionId): Promise<void>                           … 圧縮が終わった → snapshotDue = true・delivered = []
//   onFree(sessionId?): void                                        … 始められなかった理由（会話が塞がっていた・更新のリース）が解けた。持っていた配りを始める（時間・回数では配り直さない）。sessionId を省くと、持っているすべて
//   currentSessionOf(sessionId): Promise<string>                    … 置き換えられた会話（sidecar `bot` の supersededBy）の、鎖の末尾（今の会話）。置き換えられていなければ自分（#261）
//   supersededThread(sessionId): Promise<{ channelId, threadId, current } | null>   … 置き換えられた会話なら、置き換えられたスレッドとスレッドの今の会話。そうでなければ null。明示の channels.post が、そのスレッドへの書き込みを断るのに使う（#261。判定は turnExtras・restoreTurn と同じ supersededState）
//
// 置き換えられた会話（#261。supersede.mjs）: 候補の切り替えで sessionFor が新しい会話を作り、スレッドの参照先を書き換えたとき、古い会話の sidecar に supersededBy を残す。
//   スレッドの会話は 1 つ。置き換えられた会話は消えない（履歴は読める）が、turnExtras はその会話のターンでスレッドへ投稿せず（ターンの投稿・失敗・上限の知らせ）、
//   スレッドの sessions[bot] も書き換えない。切り替えの時点で古い会話に待っていた入力は新しい会話へ移し、その後に古い会話へ向く入力（古い投稿へのリアクション）も今の会話へ回す（#523。liveSessionOf・movePending）。sessions.send と子の完了の知らせは、宛先がこの会話なら今の会話へ転送する（core/ops/conversations.mjs・core/agent-tasks.mjs）。
//   置き換えは動いていない会話だけ（sessionFor の choose が、動いている・始めかけの会話は残す）。動いているターンは終わるまで止めない。
//
// 起こす規則（承認済み。docs/specs/host.md）:
//   - 投稿の本文の明示的な @ だけで起こす（自分自身への @ は、書いた会話のスレッドの中では数えない。別のスレッドへ書いたものは、そのスレッドの自分の会話を起こす）。
//     チャンネルの流れの投稿で @ されたら、その投稿を根にスレッドを作る。
//   - DM は人の投稿がすべてその bot 宛て（@ 不要）。スレッドは作らず、会話は bot ごとに 1 本（Bot.dmSessionId）。DM の中の他の bot への @ は起こさない。
//   - スレッドで何も @ していない人の投稿は、宛先の 1 体が受ける: 投稿の `>` の引用がスレッドの bot の投稿と一致すればその bot、
//     当たらなければ、今作業中（始めかけを含む）の bot が 1 体だけならそれ、そうでなければそのスレッドで最後に話した bot
//     （いちばん新しい bot の投稿の bot）、bot の投稿がまだ無ければスレッドの会話を持つ bot が 1 体だけならそれ。
//     スレッドの会話を持つほかの bot には、聞こえた投稿（包みに heard="true"）として届く。宛先がこの投稿で新しいターンを始めたら、その返事が
//     書き終わってから、返事も添えて届ける。返事をするかは各 bot が決め、文章を書かずに終えたら投稿は残らない（聞こえただけのターンは、見せるものができるまで「…」を作らない）。
//     休憩中の bot には知らせずに届けない。
//     聞こえた投稿の包みには、誰との話の続きかを to="<宛先の bot の名前>" で付ける（引用した bot か、最後に話した bot）。
//     足すのは bot の名前だけ（bot の思考は渡さない）。
//     人だけを @ した人の投稿（bot の @ も宛先の指定 `to` も無い）は、どの bot も宛先にせず、スレッドの会話を持つ bot 全員に聞こえた投稿としてすぐ届ける（to は付けない）。
//     bot の @ がある投稿は @ の相手が受け、引用では宛先を変えない。
//     ただし bot の @ がある人の投稿が、@ の相手でない bot の投稿を引用しているなら、引用元の bot に聞こえた投稿として、宛先のターンを待たずにすぐ届ける（to は付けない。docs/decisions/quoted-bot-hears-mentioned-post.md）。
//     bot・Chats の AI の @ の無い投稿は誰も起こさない（暗黙の宛先は人の投稿だけ。bot 同士が起こし合わない）。
//   - ThreadState.stopped があれば、人が次に書くまで起こさない。ThreadState.calls は数えるだけ。
//   - bot の投稿へのリアクションは、その bot の会話へ渡す（包みに reaction="👍"）。人が付けたものは、絵文字・投稿の中身によらずその bot を起こす
//     （返すか黙るかは bot が決める。docs/decisions/human-reaction-wakes-bot.md）。同じ人の同じ投稿への続きは短い間（REACTION_WAKE_WINDOW_MS）まとめて 1 回。
//     休憩中・止めた/アーカイブのスレッド・人でない者（bot・Chats の AI）のリアクションは起こさず、次に起きたときに渡す。外したら、まだ渡していない同じリアクションを取り消す。
//   - bot が bot を起こす（返事・channels.post の @、呼んだ bot へ返す返事）のに、回数・使用量の上限は置かない（bot 専用の予算は無い）。
//   - 使用量の上限に当たった bot は休憩中（core/bots/resting.mjs）。休憩中の @ は送信待ちにし、休みが明けたら配る。
//   - bot の投稿で bot を呼ぶのは行頭の半角の @名前 だけ（mentions.mjs の strict）。人は全角の ＠ も文中も数える。どちらも括弧・コード・引用の中は数えない。
//   - 動く承認モードが投稿した bot より強い bot（範囲・自律のどちらかが上）は、bot の返事の @ では起こさない（起こさなかったことをスレッドの投稿で知らせる。人が @ すると起きる）。
//     channels.post の @ は ops が決め済み（extra.hold・checked）で、承認（channels.wake）が出る。人の投稿は確認しない。
// 配る: inbox.json（core/bots/inbox.mjs）へ pending で保存してから、走っているターンがあり途中送信できれば control.steer、
//   無ければ新しいターン、途中送信できない（圧縮・人の送信待ち）・忙しいときはターンの終わりにまとめて渡す。結果不明は自動では送り直さない。
// ターンの投稿: ターンが始まると、そのスレッドに bot の投稿を 1 つ作り（state: working）、本文を 1 秒に 1 回まで書き換える。
//   終わりにターン中の assistant の文章を順番どおりまとめ、提示と state を決める。
//   ターンの中で bot が channels.post で自分のスレッドへ書いたら、最初の 1 件はターンの投稿に入り、2 件目からは新しい投稿。
//   assistant の文章は道具や Stop フックを挟んでも、順番どおりにターンの投稿へまとめる。
//   途中送信のうち、人がスレッドへ投稿して（聞こえただけでない）走っているターンへ届くものは、そこまでの投稿を確定し、続きは人の投稿の下の新しい投稿に出す
//   （見せる文ができてから作る）。bot・ルーティンの途中送信・リアクション・聞こえた投稿では分けない。
//   保存は今のまま（1 秒に 1 回・文の切れ目まで）。生の流れ（text.delta）は全接続へは流さず、そのスレッドを開いている接続（server.mjs の「スレッド」の枠）にだけ、
//   開いているスレッドの画面の書きかけとして流す。
import path from 'node:path';
import crypto from 'node:crypto';
import { onlyAccountChanged } from '../../web/channels/switch-labels.mjs';
import { agentT } from '../i18n.mjs';
import { authorKey, channelEnvelope, channelThreadEnvelope, channelEventRows, turnContextEnvelope, innerEnvelope, POSTING_BOT_KINDS, HIDDEN_BOT_KINDS, isChannelThreadConversation, isThreadOrDmConversation, humanUid, channelMemoOf } from '../channels/types.mjs';
import { actorArgs, actorFromArgs, sameActor } from '../remote/shared-host.mjs';
import { todoContext, WORK_NOTES_VERSION } from '../brain/inner.mjs';
import { collectRows, otherThreadsContext } from './other-threads.mjs';
import { isOwnPost, ownPostsContext } from './own-posts.mjs';
import { todoScopeOf } from './todo-scope.mjs';
import { createInboxStore } from './inbox.mjs';
import { strongerMode, wakeHoldReason, formatChildHosts } from './approval.mjs';
import { createResting } from './resting.mjs';
import { botCandidates, botRoutingSettings } from './routing.mjs';
import { currentSessionOf, supersededByOf } from './supersede.mjs';
import { LIMITS as CHANNEL_LIMITS } from '../channels/service.mjs';
import { isBotMention, isPersonMention } from '../channels/mentions.mjs';
import { isSilentReply, speakingParts, stripSilentMark } from './silence.mjs';
import { excerpt } from './reactions.mjs';
import { quotedPost } from './quotes.mjs';
import { isNextActionTarget, nextActionRequest } from './next-actions.mjs';
import { modeFor, realDirectory, threadCwdAllowed } from './sessions.mjs';
import { suggestThreadCwd } from './thread-cwd.mjs';
import { antigravityRefusal } from '../backends/antigravity-limit.mjs';
import { readEffectiveChildHosts as readChildHosts } from '../remote/agent-protocol.mjs';

/** ターンの投稿の本文を書き換える間隔の下限（ms）。全接続へ配る間隔と同じ */
export const PROGRESS_INTERVAL_MS = 1000;
/** 新しい会話・再開に渡す、スレッドのそれまでの投稿の上限 */
export const CONTEXT_POSTS = 30;
export const CONTEXT_CHARS = 20000;
/** ターンの投稿を作った直後の本文（言語を持たない印。本文が出たら置き換わる） */
export const PLACEHOLDER = '…';
/** 途中経過の本文に出す最小の長さ（文字数）。これより短い文・断片（`a`・`12`・短い独り言）は、最終の返事で置き換わるまで本文に出さない */
export const PROGRESS_MIN_CHARS = 40;
// 途中経過に出す区切り: 文の終わり（。！？ . ! ?）か改行。書きかけの文は出さない（1 秒おきの更新が文の途中に当たって、1 文字の断片が一瞬出るため）
const SENTENCE_END = /^[\s\S]*(?:[。．！？!?]|\n|\.(?=\s))/;
const postText = (value) => {
  const text = String(value ?? '').trim();
  if (text.length <= CHANNEL_LIMITS.text) return text;
  let end = CHANNEL_LIMITS.text - 1;
  if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
  return `${text.slice(0, end)}…`;
};
/**
 * ターンの投稿の途中経過。書き終えた文章と、今書いている文の切れ目までを出す。
 * 短い断片は途中では表示せず、ターンの終わりに全ての文章を入れる。
 */
export function progressBody(rec) {
  // 黙る印（[[no-reply]]）は途中経過にも出さない
  const settled = stripSilentMark(rec.cur ? (rec.cur.match(SENTENCE_END)?.[0] ?? '') : '');
  if (rec.parts?.length) {
    const body = postText(speakingParts([...rec.parts, settled]).join('\n\n'));
    return [...body].length >= PROGRESS_MIN_CHARS ? body : '';
  }
  for (const text of [settled, rec.last]) {
    const body = stripSilentMark(text);
    if ([...body].length >= PROGRESS_MIN_CHARS) return body;
  }
  return '';
}
/**
 * 使用量の上限で終わったターンの本文のうち、上限の文そのものを除いた分（#329）。
 * 上限の文は、backend が本文として流してしまうことがある（Antigravity の ⚠ の 1 行。antigravityRefusal）か、
 * turnResult の error（上限の文）と同じ文。どちらも bot の発言ではないので、書いたものに数えない。
 * 判定は backend ごとの既存の検出（antigravityRefusal）と turnResult の error との一致だけで、新しい文字列の一覧は持たない。
 */
export function writtenParts(parts, { limited = false, limitError = '' } = {}) {
  const all = (parts ?? []).filter((part) => String(part ?? '').trim());
  if (!limited) return all;
  const squash = (s) => String(s ?? '').replace(/^\s*⚠️?\s*/, '').replace(/\s+/g, ' ').trim();
  const known = squash(limitError);
  return all.filter((part) => !antigravityRefusal(part) && !(known && squash(part) === known));
}

// 通話でも通常の投稿でも、同じ応答の文をまとめ、沈黙の印は読み飛ばす。
export function replyText(parts, options) {
  const text = postText(speakingParts(writtenParts(parts, options)).join('\n\n'));
  return isSilentReply(text) ? '' : text;
}
/** 起こさずに次のターンへ回すリアクションの、会話ごとの上限（古いものから捨てる） */
export const QUIET_REACTIONS = 20;
/** 同じ人の同じ投稿へのリアクションで続けて起こさない、短い間（ms）。この間の重ね押し・付け外しは 1 回にまとめる */
export const REACTION_WAKE_WINDOW_MS = 60_000;
/** チャンネルの「ここでの決まり」を bot へ渡す長さの上限（字）。保存の上限（LIMITS.memo = 4000）より短く、超えたぶんは channels.get で読ませる */
const MEMO_PROMPT_CHARS = 2000;
const TYPED_TEXT_EDGE = 1000;   // 人が会話の画面から打った本文を関連記憶の検索へ渡すとき、先頭と末尾からそれぞれ取る字数
/** 長い文章は先頭と末尾だけ（先頭が長いログで、質問が末尾にある文章でも、末尾の語が検索に届く） */
const headAndTail = (text, edge) => { const chars = [...String(text)]; return chars.length <= edge * 2 ? chars.join('') : `${chars.slice(0, edge).join('')}\n${chars.slice(-edge).join('')}`; };
const PRESENT_MAX = 8;
const PRESENT_BYTES = 1_000_000;
// バックエンドが入力を受け取ったあとにしか出せない出来事（core/server.mjs の ANSWER_EVENTS と同じ）。最初のものが「渡った」の目印
const ANSWER_EVENTS = new Set(['text.delta', 'text.end', 'thinking.delta', 'tool.start']);
const POST_KINDS = POSTING_BOT_KINDS;

const pad = (n) => String(n).padStart(2, '0');
/** 包みの at: 現地時刻の分まで */
export const stamp = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const botAuthor = (botId) => ({ kind: 'bot', botId });
const threadKeyOf = (channelId, threadId) => (threadId ? `${channelId}/${threadId}` : null);
const log = (...a) => console.error('  dispatch:', ...a);
const errText = (e) => String(e?.message ?? e);

export function createDispatcher({ channels, bots, memory, brain = null, host, emit = () => {}, now = Date.now } = {}) {
  const enablement = host.botEnablement;
  const allowed = () => enablement?.allowed() ?? true;
  const mayFinish = (rec) => !enablement || enablement.finishing(rec.sessionId)
    || (enablement.enabled() && rec.generation === enablement.generation());
  const inbox = createInboxStore({ dir: channels?.dir ?? path.join(host?.dataDir ?? '.', 'channels'), now });
  const addInbox = inbox.add;
  inbox.add = args => bots.withActivity ? bots.withActivity(args.botId, () => addInbox(args)) : addInbox(args);
  const active = new Map();        // sessionId → ターンの記録（begin から onTurnEnd まで）
  let freed = 0;                   // 解けた出来事（onFree）の通し番号。配りを試している間に解けたものを取りこぼさない（hold）
  const updateDeferred = new Set(); // 更新のリースで開始を見送った会話
  const starting = new Map();      // sessionId → 自分が始めたターンのうち、まだ turnExtras に届いていないもの
  const liveSteers = new Map();    // 途中送信の item id → 「渡った」合図を待っているもの
  const pumps = new Map();         // sessionId → 配る処理の直列化
  const blocked = new Set();       // 始められない理由（会話が塞がっている・更新のリース）が解けるのを待つ会話。onFree で配る
  const sidecarChains = new Map(); // sessionId → sidecar `bot` の書き換えの直列化
  const threadChains = new Map();  // threadKey → スレッドの状態の書き換えの直列化
  const threadStates = new Map();  // threadKey → 最後に書いた ThreadState.state と live の印
  const waitingBySession = new Map(); // sessionId → 開いている承認待ちの card id（ターン終了後に残る委譲の子・リモート中継を含む）
  const waitingPlaces = new Map();    // sessionId → { botId, channelId, threadId, since }（ターンが無くてもスレッド／DM の waiting 印を保つ）
  const creating = new Map();      // threadKey/botId → スレッドの会話を作っている最中
  const choosingCwd = new Map();   // threadKey → 同じスレッドの最初の問い合わせ
  const titling = new Set();       // 題を付けている最中のスレッド（threadKey。同じプロセスでの二重の生成を止める）
  const stoppedKeys = new Set();   // 止めたスレッド（canStart の同期の判定用。人が書いたら外す）
  const failedKeys = new Set();    // 最後のターンが失敗で終わったスレッド
  const failedAuth = new Map();    // ログイン切れで失敗で終わったスレッドの、切れた接続先（{ backend, account, name }）
  const followers = new Map();     // sessionId → その会話のターンが終わったら、ほかの bot に聞かせる処理（@ の無い人の投稿）
  // `チャンネル\n投稿\nbot` → 承認待ち（channels.wake）にした bot の @ の払い手（B1-3）。承認の後に起こすターンはこの人で動かす
  // （承認までに呼んだターンが終わっても、オーナーに付け替えない）。古いものから捨てる
  const heldActors = new Map();
  const HELD_ACTORS_MAX = 200;
  // 休みは bot ごと（候補の組で決まる）。ファイルにも書くので、開き直しても休みと送信待ちが残る
  const resting = createResting({ now, dir: channels?.dir ?? (host?.dataDir ? path.join(host.dataDir, 'channels') : null), onChange: (botId) => { void restingChanged(botId); } });
  const reactionWakes = new Map();   // `投稿|付けた人` → 起こした時刻（短い間の重ね押しを 1 回にまとめる）
  let reactionChain = Promise.resolve();   // リアクションの出来事は 1 件ずつ（連打・付け外しの重なりを見分ける）
  let closed = false;

  const rt = () => host?.runtime;
  // ターンの払い手（B1-3。使用量と課金を頼んだ人で数えるためだけ）。{ uid, workspace } か null（オーナー）。
  // できることは払い手で変えない（組織のワークスペースの bot のターンは、払い手に関係なく PC 全体の書く操作と bot の管理をしない。core/ops/workspace-scope.mjs）
  const ownerUidOf = () => { try { const v = host?.ownerUid?.(); return typeof v === 'string' && v ? v : null; } catch { return null; } };
  /** 人の投稿・リアクションの払い手: オーナーと分かっている uid と違う人が、ワークスペースのあるチャンネルで書いたときだけ。オーナー・uid の無い人・オーナーが分からないときは null */
  // proofRef = 書いた・付けた時点のその人の証の札（ops が渡す。B1-3）。無ければ札の無い払い手で、券が取れずにターンが止まる
  const humanActor = (author, channel, proofRef = null) => {
    const uid = humanUid(author);
    const owner = ownerUidOf();
    return uid && owner && uid !== owner ? actorFromArgs({ actorUid: uid, actorWorkspace: channel?.workspaceId, actorProofRef: proofRef }) : null;
  };
  /** 走っている（または始めている）ターンの払い手。ターンが無ければ null */
  const liveActorOf = (sessionId) => (sessionId ? (active.get(sessionId)?.actor ?? starting.get(sessionId)?.actor ?? rt()?.turns?.get(sessionId)?.actor ?? null) : null);
  /**
   * ターンの投稿の `turn`。requesterUid は呼んだ人（A7）: メンバーが呼んだターン（払い手がいる）はその人、ほかはホストのオーナー。
   * オーナーが分からない（Plus でない）ときは載せない。requesterUid の無い投稿（古いデータ）は、画面がオーナーが呼んだものとして読む
   */
  const turnOf = (botId, sessionId, run, actor, retry = null) => {
    const requesterUid = actor?.uid ?? ownerUidOf();
    return { botId, sessionId, ...run, ...(requesterUid ? { requesterUid } : {}), ...(retry ? { retry } : {}) };
  };
  /**
   * ［やり直す］の判定に使う、このターンを起こした出来事の印。人の投稿 1 件だけで起きたときだけその投稿を覚える。
   * 起こさないリアクションは相乗りなので数えない。複数の出来事・聞こえた投稿・リアクション・内側の起こしでは、送り直しに戻せない印（continue）
   */
  const retryOfItems = (items) => {
    const waking = (Array.isArray(items) ? items : []).filter((item) => !item.reaction?.quiet);
    const direct = waking.filter((item) => item.postId && !item.heard && !item.reaction && !item.inner && !item.notice);
    return waking.length === 1 && direct.length === 1 ? { kind: 'post', postId: direct[0].postId } : { kind: 'continue' };
  };
  const locale = () => host?.currentLocale?.() ?? 'ja';
  const getBot = (botId) => bots.get({ botId }).catch(() => null);
  const readSidecar = async (sessionId) => (sessionId ? (await host.store.get(sessionId).catch(() => null))?.bot ?? null : null);
  /** sidecar の `bot`。書き換え（updateSidecar）が進行中なら、それが終わってから読む（commit の直後の startTurn が古い postCursor・memRev を読まないため） */
  const sidecarOf = async (sessionId) => { await sidecarChains.get(sessionId); return readSidecar(sessionId); };

  /** sidecar の `bot` を読んで書き換える（同じ会話の更新は 1 本ずつ）。fn が null を返したら書かない */
  function updateSidecar(sessionId, fn) {
    const prev = sidecarChains.get(sessionId) ?? Promise.resolve();
    const run = prev.then(async () => {
      const sb = await readSidecar(sessionId);
      if (!sb) return null;
      const next = fn({ ...sb });
      if (next) await host.store.setSessionData(sessionId, 'bot', next, { durable: true });
      return next;
    }).catch((e) => { log('could not write the bot field of a conversation:', errText(e)); return null; });
    const tail = run.then(() => {}, () => {});
    sidecarChains.set(sessionId, tail);
    tail.then(() => { if (sidecarChains.get(sessionId) === tail) sidecarChains.delete(sessionId); });
    return run;
  }

  // ------------------------------------------------------------ スレッドの状態

  /** スレッドの状態を、走っているターン・承認待ち・最後の失敗から決めて書く（変わったときだけ） */
  function refreshThread(channelId, threadId) {
    const key = threadKeyOf(channelId, threadId) ?? (channelId && `${channelId}/dm`);
    if (!key) return Promise.resolve();
    const prev = threadChains.get(key) ?? Promise.resolve();
    const run = prev.then(async () => {
      const recs = [...active.values()].filter((r) => r.channelId === channelId && r.threadId === threadId && !r.ended);
      const idleWaits = [...waitingPlaces.entries()]
        .filter(([sid, p]) => p.channelId === channelId && p.threadId === threadId && (waitingBySession.get(sid)?.size ?? 0) > 0)
        .map(([, p]) => p);
      const going = recs.length > 0 || [...starting.values()].some((s) => s.channelId === channelId && s.threadId === threadId);
      const state = recs.some((r) => r.waiting.size) || idleWaits.length > 0 ? 'waiting' : going ? 'working' : failedKeys.has(key) ? 'failed' : 'idle';
      // ログイン切れで止まったスレッドは、足元の札を「ログイン切れ」にする（流れの一覧の要約が読む）
      const failedLoginExpired = state === 'failed' ? failedAuth.get(key) ?? null : null;
      // どの bot が動いているか（state はスレッド全体の集計）。始めたばかりのターンは作業中として数える
      const live = {};
      const liveSince = {};
      for (const s of starting.values()) {
        if (s.channelId !== channelId || s.threadId !== threadId || !s.botId) continue;
        live[s.botId] = 'working';
        liveSince[s.botId] = s.startedAt;
      }
      for (const w of idleWaits) {
        live[w.botId] = 'waiting';
        liveSince[w.botId] = w.since;
      }
      for (const r of recs) {
        live[r.botId] = r.waiting.size || (waitingBySession.get(r.sessionId)?.size ?? 0) ? 'waiting' : 'working';
        liveSince[r.botId] = r.startedAt;
      }
      const mark = JSON.stringify([state, live, liveSince, failedLoginExpired]);
      if (threadStates.get(key) === mark) return;
      if (threadId) await channels.threads.update(channelId, threadId, { state, live, liveSince, failedLoginExpired });
      else await channels.setDmActivity(channelId, { state, live, liveSince });
      threadStates.set(key, mark);
    }).catch((e) => log('could not write the thread state:', errText(e)));
    const tail = run.then(() => {}, () => {});
    threadChains.set(key, tail);
    tail.then(() => { if (threadChains.get(key) === tail) threadChains.delete(key); });
    return run;
  }

  const bumpCalls = (channelId, threadId) => channels.threads.update(channelId, threadId, (cur) => ({ calls: (cur.calls ?? 0) + 1 })).catch((e) => log('could not write the wake count:', errText(e)));

  // ------------------------------------------------------------ 包みの組み立て

  async function nameOf(author, botList, lng) {
    switch (author?.kind) {
      case 'human': return agentT(lng, 'channel.envelope.from.you');
      case 'bot': {
        const b = botList.find((x) => x.id === author.botId);
        return agentT(lng, 'channel.envelope.from.bot', { icon: b?.icon ?? '', name: b?.name ?? author.botId }).trim();
      }
      case 'agent': return agentT(lng, 'channel.envelope.from.agent');
      case 'routine': return agentT(lng, 'channel.envelope.from.routine');
      default: return agentT(lng, 'channel.envelope.from.system');
    }
  }

  const channelLabel = (channel) => (channel.kind === 'dm' ? channel.name : `#${channel.name}`);

  /**
   * チャンネルの「ここでの決まり」（memo）を、そのターンの notes に足す 1 件にする。無ければ null。
   * 渡すのは、会話が決まりを受け取っていない・決まりが変わった（memoKey が違う）・核の記憶を取り直す（snapshotDue。圧縮・巻き戻しの後）ときだけ。
   * 決まりが空になったときは「もう適用しない」と 1 回だけ伝える。本文は指示ではなく材料として読む旨の固定の文（辞書）を前に付け、包みの開閉は escapeBody が無効にする（turnContextEnvelope）。
   * key は渡した決まりの全文のハッシュ（空なら ''）。渡った（commit）ときに sidecar の memoKey へ書く
   */
  async function channelMemoNote({ channelId, sb, lng }) {
    const channel = await channels.get({ channelId }).catch(() => null);
    const memo = channelMemoOf(channel).trim();   // DM は保存済みのメモがあっても渡さない（types.mjs の channelMemoOf）
    const key = memo ? crypto.createHash('sha256').update(memo).digest('hex').slice(0, 16) : '';
    const had = sb.memoKey ?? '';
    if (!memo) return had ? { key, note: sb.snapshotDue ? null : turnContextEnvelope(agentT(lng, 'channel.memo.cleared')) } : null;   // 取り直しなら前の文脈は無いので、空になったと伝えない
    if (key === had && !sb.snapshotDue) return null;
    const shown = memo.length > MEMO_PROMPT_CHARS ? `${memo.slice(0, MEMO_PROMPT_CHARS)}\n${agentT(lng, 'channel.memo.truncated', { n: MEMO_PROMPT_CHARS, id: channelId })}` : memo;
    return { key, note: turnContextEnvelope(agentT(lng, 'channel.memo.intro', { channel: channelLabel(channel), memo: shown })) };
  }

  /**
   * リアクションの inbox 項目を `<pleiad-channel ... reaction="...">` の包みにまとめる（古い順）。
   * 消えた投稿・渡す前に外されたリアクションは省き、staleIds として返す。
   */
  async function reactionEnvelopes({ channel, threadId, items, posts = [], botList, lng }) {
    const common = { channel: channelLabel(channel), channelId: channel.id, thread: threadId ?? undefined };
    const envelopes = [];
    const deliveredIds = [];
    const staleIds = [];
    for (const item of [...items].sort((a, b) => (a.reaction.at ?? 0) - (b.reaction.at ?? 0))) {
      const p = posts.find((x) => x.id === item.postId) ?? await channels.getPost({ channelId: channel.id, postId: item.postId }).catch(() => null);
      // 消えた投稿・渡す前に外された（今は付いていない）リアクションは渡さない
      if (!p || p.deletedAt || !(p.reactions?.[item.reaction.emoji] ?? []).some((a) => authorKey(a) === item.reaction.byKey)) {
        staleIds.push(item.id);
        continue;
      }
      deliveredIds.push(item.id);
      envelopes.push(channelEnvelope({
        ...common, post: p.id, from: await nameOf(item.reaction.by, botList, lng),
        at: stamp(item.reaction.at ?? now()), reaction: item.reaction.emoji,
        text: agentT(lng, 'channel.envelope.reaction', { emoji: item.reaction.emoji, text: excerpt(p.text) }),
      }));
    }
    return { envelopes, deliveredIds, staleIds };
  }

  /**
   * bot の会話へ渡す文。items は同じ会話宛ての起こした投稿（trigger）。
   * 文脈 = postCursor より後の（無ければスレッドの）投稿のうち、いちばん後ろの trigger より前にあって、trigger ではなく、書き途中でなく、
   * この会話自身のターンの投稿でないもの（30 件・2 万字まで）。trigger より後ろの投稿は、次に渡す（二重に渡さない）。
   * 返りの cursor は、ここまでを渡した印にする投稿の id（書き途中の他の bot の投稿の手前まで。後で書き上がった分を取りこぼさない）
   * 前に渡した投稿（postCursor まで）が、前に渡した後（sb.changesAt より後）に直された・消されたら、edited / deleted の包みで先頭に添える（それだけでは起こさない）。
   * 返りの changesAt は、ここまでの直し・削除を渡した印にする時刻（読む前の時刻。読んでいる間の直しを取りこぼさない）
   */
  async function buildPrompt({ sessionId, sb, channel, threadId, items, lng }) {
    const changesAt = now();
    const [botList, page] = await Promise.all([bots.list(), channels.read({ channelId: channel.id, ...(threadId ? { threadId } : {}), limit: 100 })]);
    // 消した投稿もカーソルの位置を探す材料に残す。消された投稿を境に古い文脈を再送しない。
    const posts = page.posts;
    // 自分の心拍から起きた出来事（inner）は投稿を持たない。本文は <pleiad-inner> の包みで渡す
    const postItems = items.filter((i) => i.postId && !i.reaction);
    // bot の投稿に付いたリアクション。投稿は文脈ではなく、リアクションの包みの本文に書き出しを入れる
    const reactionItems = items.filter((i) => i.postId && i.reaction);
    const innerItems = items.filter((i) => i.inner?.workNotesVersion === WORK_NOTES_VERSION);
    // 上限で替える前の候補が始められなかった内部のターンの入力（#250）。送られた形のまま、ほかの出来事より前に渡す（先に届いていたもの）
    const noticeItems = items.filter((i) => i.notice?.prompt);
    const triggerIds = new Set(postItems.map((i) => i.postId));
    // 聞こえただけの投稿（@ の無い人の投稿の、宛先でない bot）。包みに heard="true" を付ける。
    // 渡すのが聞こえた投稿だけなら、その後に書き上がった投稿（宛先の bot の返事など）も後ろに渡す（それを見て、言うことがあるかを決める）
    const heardIds = new Set(postItems.filter((i) => i.heard && !postItems.some((o) => o.postId === i.postId && !o.heard)).map((i) => i.postId));
    const heardOnly = postItems.length > 0 && !innerItems.length && !noticeItems.length && postItems.every((i) => heardIds.has(i.postId));
    // 聞こえた投稿が誰との話の続きか。自分なら付けない。消えた bot の名前は出さない
    const heardTo = new Map(postItems.filter((i) => heardIds.has(i.postId) && i.heardTo && i.heardTo !== sb?.botId && botList.some((b) => b.id === i.heardTo)).map((i) => [i.postId, i.heardTo]));
    const from = sb?.postCursor ? posts.findIndex((p) => p.id === sb.postCursor) : -1;
    const afterCursor = from >= 0 ? posts.slice(from + 1) : posts;
    const lastTrigger = afterCursor.reduce((at, p, i) => (triggerIds.has(p.id) ? i : at), -1);
    const fresh = heardOnly ? afterCursor : afterCursor.slice(0, lastTrigger + 1);     // いちばん後ろの trigger まで（聞こえた投稿だけなら最後まで）
    // 自分の会話の投稿は文脈に入れない。ただし、別の会話（DM の会話）で書いた bot 自身の投稿がスレッドの根なら、このスレッドの会話は初めて見るので文脈に入れる
    const rootFromElsewhere = (p) => Boolean(threadId) && p.id === threadId && Boolean(p.turn?.sessionId) && p.turn.sessionId !== sessionId;
    const own = (p) => p.turn?.sessionId === sessionId || (p.author?.kind === 'bot' && p.author.botId === sb?.botId && !rootFromElsewhere(p));
    // 書き途中の他の bot の投稿は文脈に入れず、その手前までしか進めない
    let cut = fresh.findIndex((p) => p.state === 'working' && !own(p) && !triggerIds.has(p.id));
    if (cut < 0) cut = fresh.length;
    const usable = (p) => !p.deletedAt && !triggerIds.has(p.id) && !own(p) && p.state !== 'working';
    const settled = fresh.slice(0, Math.min(cut, lastTrigger + 1)).filter(usable);
    const following = heardOnly ? fresh.slice(lastTrigger + 1, cut).filter(usable).slice(0, CONTEXT_POSTS) : [];
    // 上限は新しい方から数える
    const picked = [];
    let chars = 0;
    for (const p of [...settled].reverse()) {
      if (picked.length >= CONTEXT_POSTS || (chars += p.text.length) > CONTEXT_CHARS) break;
      picked.push(p);
    }
    picked.reverse();
    const common = { channel: channelLabel(channel), channelId: channel.id, thread: threadId ?? undefined };
    const env = async (p) => {
      let text = p.text;
      if (p.answerTo) {
        const target = posts.find((x) => x.id === p.answerTo) ?? await channels.getPost({ channelId: channel.id, postId: p.answerTo }).catch(() => null);
        const quoted = target && !target.deletedAt ? excerpt(target.text, 500) : '';
        // 返信先の投稿の書き出しを、bot が読める既存の引用形式で渡す（quotedPost）
        if (quoted) text = `> ${quoted}

${text}`;
      }
      return { ...common, post: p.id, from: await nameOf(p.author, botList, lng), at: stamp(p.at), text };
    };
    const triggers = [];
    for (const item of postItems) {
      const p = posts.find((x) => x.id === item.postId) ?? await channels.getPost({ channelId: channel.id, postId: item.postId }).catch(() => null);
      if (p && !p.deletedAt) triggers.push(p);
    }
    const parts = noticeItems.map((i) => i.notice.prompt);
    // 前に渡した投稿の直し・削除（基準の時刻が無い会話は、今を基準にするだけで何も添えない）。新しい方から数える
    const since = Number.isFinite(sb?.changesAt) ? sb.changesAt : null;
    const changed = since === null || from < 0 ? [] : posts.slice(0, from + 1)
      .filter((p) => !triggerIds.has(p.id) && !own(p) && !p.withdrawnAt && ((p.deletedAt ?? 0) > since || (!p.deletedAt && (p.editedAt ?? 0) > since)))
      .slice(-CONTEXT_POSTS);
    for (const p of changed) {
      parts.push(channelEnvelope(p.deletedAt
        ? { ...common, post: p.id, from: await nameOf(p.author, botList, lng), at: stamp(p.deletedAt), deleted: 'true', text: '' }
        : { ...common, post: p.id, from: await nameOf(p.author, botList, lng), at: stamp(p.editedAt), edited: 'true', text: p.text }));
    }
    if (picked.length) parts.push(channelThreadEnvelope({ ...common, posts: await Promise.all(picked.map(env)) }));
    for (const item of innerItems) parts.push(innerEnvelope({ kind: item.inner.kind === 'wake' ? 'wake' : 'pulse', at: stamp(item.at) }, item.inner.text));
    // 呼んだ bot の返事（reply）は、包みに reply="true" を付ける（固定文: 呼んだ bot の返事は reply の付いた包みで返ってくる）
    const replies = new Set(postItems.filter((i) => i.reply).map((i) => i.postId));
    const { envelopes: reactionParts } = await reactionEnvelopes({ channel, threadId, items: reactionItems, posts, botList, lng });
    parts.push(...reactionParts);
    const reactions = reactionParts.length;
    for (const p of triggers) {
      const to = heardTo.has(p.id) ? await nameOf({ kind: 'bot', botId: heardTo.get(p.id) }, botList, lng) : undefined;
      parts.push(channelEnvelope({ ...(await env(p)), ...(replies.has(p.id) ? { reply: 'true' } : {}), ...(heardIds.has(p.id) ? { heard: 'true' } : {}), ...(to ? { to } : {}) }));
    }
    if (following.length) parts.push(channelThreadEnvelope({ ...common, posts: await Promise.all(following.map(env)) }));
    const payloadNotes = triggers.filter((p) => p.author.kind === 'routine' && p.taint === 'webhook' && p.routine?.payload).map((p) => p.routine.payload);
    const cursor = (cut >= fresh.length ? fresh.at(-1) : cut > 0 ? fresh[cut - 1] : null)?.id ?? sb?.postCursor ?? null;
    // 引き継ぎで起きたターンの印（流れに残す結果の行・外から来た文の印）。複数なら最初のもの
    const inner = innerItems.length ? { ...innerItems[0].inner } : null;
    // 宛先として届いた投稿があるか（聞こえただけ・リアクションだけ・引き継ぎだけのターンは false）。無ければターンの投稿を後で作る
    const addressed = triggers.some((p) => !heardIds.has(p.id));
    const suggestionRequest = nextActionRequest(items, posts, channel, sb?.botId);
    const attachments = triggers.flatMap((p) => Array.isArray(p.attachments) ? p.attachments.map((a) => ({ ...a })) : []);
    return { prompt: parts.join('\n'), payloadNotes, cursor, changesAt, changes: changed.length, incomingText: [...triggers.map((p) => p.text), ...innerItems.map((i) => i.inner.why ?? '')].join('\n'),
      // 人が書いた投稿の本文だけ（関係する記憶を引く手掛かり。bot の発言・心拍の理由は含めない）
      humanText: triggers.filter((p) => p.author?.kind === 'human').map((p) => p.text ?? '').join('\n'), triggers, attachments, inner, heardOnly, addressed, reactions, suggestionRequest, notices: noticeItems.length };
  }

  // ------------------------------------------------------------ 起こす

  async function threadStopped(channelId, threadId) {
    if (!threadId) return false;
    return Boolean((await channels.threads.get(channelId, threadId).catch(() => null))?.stopped);
  }

  /** 投稿の後。ターンの投稿（作りたての「…」・進捗の更新）では起こさない。誰を起こすかは route */
  function onPosted(post, channel, extra) {
    if (channel.kind === 'direct') return Promise.resolve();
    // ターンの投稿の作成・進捗では起こさない。bot が channels.post で書いた返事が入ったとき（extra.filled）は、新しい投稿と同じく @ を解く
    if (post?.turn && !extra?.filled) return Promise.resolve();
    // bot が自分のスレッドへ書いた返事を、そのターンの記録に残す（呼んだ bot へ返す返事・@ の重なりの判断）
    const rec = post?.author?.kind === 'bot' ? [...active.values()].find((r) => r.spoke && !r.ended && r.botId === post.author.botId && r.channelId === post.channelId
      && (r.threadId ?? null) === (post.threadId ?? null) && (!extra?.bySession || r.sessionId === extra.bySession)
      && (!post.turn?.sessionId || r.sessionId === post.turn.sessionId)) : null;
    if (rec && !post.turn) rec.explicit = post;
    let routedExtra = rec?.callers.size ? { ...extra, returnCallers: new Set(rec.callers.keys()) } : extra;
    // 人の投稿は、書いた時点の証の札で払い手を決める（宛先の bot・聞こえた bot・承認の後の bot も同じ払い手）
    if (post?.author?.kind === 'human' && routedExtra?.actor === undefined && routedExtra?.actorProofRef) {
      routedExtra = { ...routedExtra, actor: humanActor(post.author, channel, routedExtra.actorProofRef) };
    }
    return route(post, channel, routedExtra).then((res) => {
      // 実際に @ で起きた相手だけを explicitMentions に残す（止められた呼び出し元へは returnReply が返事の包みで 1 回だけ届ける）
      if (rec) for (const m of res?.woken ?? []) rec.explicitMentions.add(m);
      return res;
    });
  }

  /**
   * bot が channels.post で書く前に、ChannelService が聞く（hooks.botPost）。sessionId はその操作を呼んだ会話。
   * その会話の走っているターンが同じスレッド（DM なら DM）へ書くなら、それがこのターンの返事: 最初の 1 件はターンの投稿に入れ、2 件目からは新しい投稿にする。
   * 返事を書いた印（spoke）が立つと、終わりの最終の返答は投稿に書かない（作業の報告で返事を上書きしない）。
   * 会話が分からない（sessionId なし）なら undefined（service がこれまでの規則で決める）
   */
  function claimPost({ channelId, threadId = null, botId, sessionId } = {}) {
    if (!sessionId) return undefined;
    const rec = active.get(sessionId);
    if (!rec || rec.ended || rec.botId !== botId || rec.channelId !== channelId || (rec.threadId ?? null) !== (threadId ?? null)) return { postId: null };
    rec.spoke = true;
    if (rec.postId && !rec.filled) {
      rec.filled = true;
      rec.botControlled = true;   // 途中経過の本文で上書きしない
      return { postId: rec.postId };
    }
    return { postId: null };
  }

  /**
   * スレッドで @ の無い人の投稿を渡す bot。今作業中（始めかけを含む）の bot が 1 体だけならそれ（途中送信で書き足す）。
   * そうでなければ、そのスレッドで最後に話した bot（その投稿より前の、いちばん新しい bot の投稿の bot）。bot の投稿がまだ無ければ、スレッドの会話を持つ bot が 1 体だけならそれ。決まらなければ null
   */
  async function conversingBot(channelId, threadId, postId) {
    const working = new Set([...active.values(), ...starting.values()].filter((r) => r.channelId === channelId && r.threadId === threadId && !r.ended).map((r) => r.botId));
    if (working.size === 1) return [...working][0];
    const page = await channels.read({ channelId, threadId, limit: 100 }).catch(() => null);
    const before = page?.posts ?? [];
    const upto = before.findIndex((p) => p.id === postId);
    const last = (upto >= 0 ? before.slice(0, upto) : before).findLast((p) => !p.deletedAt && p.author?.kind === 'bot' && p.author.botId);
    if (last && await getBot(last.author.botId)) return last.author.botId;
    const known = Object.keys((page?.threads?.[0] ?? await channels.threads.get(channelId, threadId).catch(() => null))?.sessions ?? {});
    return known.length === 1 ? known[0] : null;
  }

  /**
   * 人の投稿の `>` の引用が、同じスレッドのそれより前の bot の投稿の本文と一致するなら、その bot（core/bots/quotes.mjs）。
   * @ の無い人の投稿の宛先の 1 体にし、聞こえた投稿の包みの to にもする（@ のある投稿では、@ の相手でなければ、引用元に聞こえた投稿として届ける）。
   * 引用が無い・当たらなければ null（conversingBot に任せる）
   */
  async function quotedBot(channelId, threadId, post) {
    if (post.answerTo) {
      const target = await channels.getPost({ channelId, postId: post.answerTo }).catch(() => null);
      const id = target?.author?.kind === 'bot' && !target.deletedAt ? target.author.botId : null;
      if (id && await getBot(id)) return id;
    }
    if (!String(post.text ?? '').includes('>')) return null;
    const page = await channels.read({ channelId, threadId, limit: 100 }).catch(() => null);
    const posts = page?.posts ?? [];
    const upto = posts.findIndex((p) => p.id === post.id);
    const said = (upto >= 0 ? posts.slice(0, upto) : posts).filter((p) => p.author?.kind === 'bot' && p.author.botId && p.state !== 'working');
    const botId = quotedPost(post.text, said)?.author.botId ?? null;
    // 消えた bot を引用しても宛先にしない（最後に話した bot に任せる）
    return botId && await getBot(botId) ? botId : null;
  }

  /** その bot の会話（sessionId）が、自分のスレッドでない所（threadId。チャンネルの流れへの投稿ならその投稿が根になる）へ書いたか。会話が引けなければ false（自分への @ を数えない） */
  async function writtenElsewhere(sessionId, botId, channelId, threadId) {
    const sb = await sidecarOf(sessionId).catch(() => null);
    if (!sb || sb.botId !== botId) return false;
    return !(sb.channelId === channelId && (sb.threadId ?? null) === (threadId ?? null));
  }

  /** その bot（targetId）の動く承認モードが、投稿した bot（subjectId）より強いか。モードが引けなければ強いとは見なさない */
  async function strongerThan(targetId, subjectId) {
    const [target, subject] = await Promise.all([bots.approvalOf?.({ botId: targetId }), bots.approvalOf?.({ botId: subjectId })]);
    return Boolean(target && subject && strongerMode(target.entry, subject.entry));
  }

  // 投稿の保存への応答は、人の承認を待たずに返す。配達は同じ処理で続ける。
  function untilApproval(run, onApproval) {
    const { promise, resolve } = Promise.withResolvers();
    let waiting = false;
    return Promise.race([run(() => { waiting = true; onApproval?.(); resolve(); }).catch(e => {
      if (!waiting) throw e;
      log('could not wake a bot after asking for approval:', errText(e));
    }), promise]);
  }

  /**
   * @ の宛先を決めて起こす。ターンの終わりに確定した返事も、同じ規則でここを通る。
   * extra: ops の channels.post が渡す。hold = 起こさない bot（承認の channels.wake に回した）・checked = 強さの確認は済み・origin = 起こして新しくできるスレッドの元・returnCallers = 今のターンの呼び出し元（止められたら returnReply に任せる）
   *   actor = 起こすターンの払い手（このファイルの中だけが渡す。ターンの終わりの返事は、終えたターンの払い手。ChannelService の extra には無い）
   *   actorProofRef = 人の投稿の書いた時点の証の札（ChannelService が渡す。onPosted が actor に直す）
   */
  function route(post, channel, extra) {
    const woken = new Set();
    return untilApproval(onApproval => routePost(post, channel, extra, onApproval, woken)).then((res) => res ?? { woken });
  }

  async function routePost(post, channel, extra = {}, onApproval, woken = new Set()) {
    if (!await allowed()) return { woken };
    try {
      if (closed || !post || post.deletedAt || !channel) return { woken };
      const kind = post.author?.kind;
      if (kind !== 'human' && kind !== 'bot' && kind !== 'agent') return { woken };
      const key = threadKeyOf(channel.id, post.threadId);
      if (kind === 'human' && key) stoppedKeys.delete(key);   // 人が書いた（service が ThreadState.stopped を外している）
      if (channel.archivedAt) return { woken };
      const ownBot = kind === 'bot' ? post.author.botId : null;
      let threadId = post.threadId;
      let targets = [];
      let heard = [];                                          // 宛先のほかに、聞こえた投稿として届ける bot（@ の無い人の投稿・人だけを @ した人の投稿。bot の @ がある投稿では、引用された @ の相手でない bot）
      let heardNow = false;                                    // 聞こえた投稿を、宛先のターンの終わりを待たず、to も付けずに届ける（bot の @ がある投稿の引用元・人だけを @ した投稿）
      let origin = null;
      if (channel.kind === 'dm') {
        if (kind === 'bot') return;
        // DM の流れへの投稿は DM の会話（1 本）が受ける。DM の投稿の「スレッドで返信」は、そのスレッドの会話が受け、返事もそのスレッドへ出る（チャンネルと同じ）
        if (post.threadId && await threadStopped(channel.id, post.threadId)) return;
        targets = channel.botId ? [channel.botId] : [];
      } else {
        // 自分への @ は、書いた会話のスレッドの中では数えない（呼び合いの輪にならない）。別のスレッドへ書いた自分への @ は、そのスレッドの自分の会話を起こす（別の会話なので）
        const selfElsewhere = ownBot && extra.bySession ? await writtenElsewhere(extra.bySession, ownBot, channel.id, post.threadId ?? post.id) : false;
        const groupRequested = kind === 'human' && (post.mentions ?? []).some((m) => m === 'here' || m === 'everyone');
        const mentioned = (post.mentions ?? []).filter((m) => isBotMention(m) && (m !== ownBot || selfElsewhere));
        // 入力欄の宛先のチップで選んだ bot（人の投稿だけ）。本文の @ が先に効き、@ が無いときの宛先になる
        const chosen = kind === 'human' && typeof post.to === 'string' && post.to ? post.to : null;
        if (post.threadId === null) {
          if (!mentioned.length && !chosen) return;
          threadId = post.id;                                  // チャンネルの流れへの投稿で @ されたら（宛先を選んでいたら）、その投稿を根にスレッドを作る
          targets = mentioned.length ? mentioned : [chosen];
          origin = extra.origin ?? null;                       // bot が自分のスレッドから書いたなら、新しいスレッドは元のスレッドの［止める］に結ばれる
        } else {
          if (await threadStopped(channel.id, post.threadId)) return;
          if (mentioned.length) {
            targets = mentioned;
            // @ のある人の投稿が、@ の相手でない bot の投稿を `>` で引用しているなら、引用元の bot にも聞こえた投稿として届ける（宛先は @ の相手のまま）。
            // 話の続きの相手は引用元自身なので、to は付けず、@ の相手のターンも待たない（長い作業中でも、引用された bot がすぐ気付く）
            const quoted = kind === 'human' ? await quotedBot(channel.id, post.threadId, post) : null;
            if (quoted && !mentioned.includes(quoted)) { heard = [quoted]; heardNow = true; }
          } else if (kind === 'human' && !groupRequested) {
            // 人だけを @ した投稿（bot の @ も宛先の指定も無い）は、どの bot も宛先にせず、スレッドにいる bot 全員に聞こえた投稿としてすぐ届ける（to は付けない）。
            // 何も @ していない人の投稿は、`>` で引用した投稿の bot が受ける。引用が当たらなければ、そのスレッドで最後に話した bot が受ける
            // （作業中なら途中送信、そうでなければ新しいターン）。スレッドにいるほかの bot にも、聞こえた投稿として届く（返事をするかは各 bot が決める。
            // 包みの to に宛先の名前を付ける）。bot・AI の @ の無い投稿は誰も起こさない
            const personOnly = !chosen && (post.mentions ?? []).some(isPersonMention);
            const botId = personOnly ? null : (chosen ?? (await quotedBot(channel.id, post.threadId, post)) ?? await conversingBot(channel.id, post.threadId, post.id));
            heard = (await threadBots(channel.id, post.threadId)).filter((id) => id !== botId);
            if (!botId && !heard.length) return;
            targets = botId ? [botId] : [];
            if (personOnly) heardNow = true;
          } else return;
        }
      }
      const unique = [...new Set(targets)];
      const held = new Set(extra.hold ?? []);
      const bySession = extra.bySession ?? (kind === 'bot' ? post.turn?.sessionId ?? null : kind === 'agent' ? post.author?.sessionId ?? null : null);
      // 承認待ちに回した bot（channels.post の hold・下の強さの確認）は、今の払い手を控えておく。承認が来るころには呼んだターンが終わっていることがある
      const heldPayer = () => (extra.actor !== undefined ? actorFromArgs(actorArgs(extra.actor)) : liveActorOf(bySession));
      if (kind !== 'human') for (const id of held) rememberHeldActor(channel.id, post.id, id, heldPayer());
      const returnCallers = extra.returnCallers instanceof Set ? extra.returnCallers : null;
      // 確認を通っていない bot の投稿（返事の @）は、動くモードが自分より強い bot を起こさない。起こさなかったことを知らせる
      if (ownBot && !extra.checked) {
        let callerHostsPromise = null;
        const callerHostsOf = () => (callerHostsPromise ??= readEffectiveChildHosts(bySession));
        let threadPromise = null;
        const threadOf = () => (threadPromise ??= threadId ? channels.threads.get(channel.id, threadId).catch(() => null) : Promise.resolve(null));
        for (const botId of unique) {
          if (held.has(botId) || !(await strongerThan(botId, ownBot))) continue;
          held.add(botId);
          rememberHeldActor(channel.id, post.id, botId, heldPayer());
          // 今のターンの呼び出し元への返事なら、知らせを出さず returnReply に任せる
          if (returnCallers?.has(botId)) continue;
          const callerHosts = await callerHostsOf();
          let targetHosts = callerHosts;
          if (Array.isArray(callerHosts) && threadId) {
            const th = await threadOf();
            const existingSid = th?.sessions?.[botId] ?? null;
            if (existingSid) targetHosts = await readEffectiveChildHosts(existingSid);
            else if (Array.isArray(th?.placeChoice?.[botId]?.childHosts)) targetHosts = th.placeChoice[botId].childHosts;
          }
          await announceHeld(channel, post, botId, ownBot, wakeHoldReason(true, targetHosts, callerHosts));
        }
      }
      if (origin && unique.length) await channels.threads.update(channel.id, threadId, { origin }).catch((e) => log('could not write the thread origin:', errText(e)));
      let addressed = null;
      for (const botId of unique) {
        if (held.has(botId)) continue;
        const nextAction = isNextActionTarget(post, channel, botId);
        const deliver = signalApproval => wake({ botId, channel, threadId, post, bySession, returnCallers, nextAction, actor: extra.actor,
          onApproval: () => {
            if (post.clientId) host.callTaskQueued?.(post, botId, null);
            signalApproval?.();
          } })
          .catch((e) => { log(`${botId} could not be woken:`, errText(e)); return null; });
        const wokenItem = unique.length > 1 ? await untilApproval(deliver, onApproval) : await deliver(onApproval);
        if (wokenItem) woken.add(botId);
        if (heard.length) addressed = wokenItem;
      }
      if (heard.length) await overhear({ addressed, heard, channel, threadId, post, talkingTo: heardNow ? null : targets[0] ?? null, immediate: heardNow, actor: kind === 'human' ? extra.actor : undefined });
      return { woken };
    } catch (e) { log('failed to handle a post:', errText(e)); return { woken }; }
  }

  /** スレッドにいる bot（そのスレッドの会話を持つ bot。ThreadState.sessions の鍵）。消えた bot は wake が飛ばす */
  async function threadBots(channelId, threadId) {
    const th = await channels.threads.get(channelId, threadId).catch(() => null);
    return Object.keys(th?.sessions ?? {});
  }

  /**
   * @ の無い人の投稿・人だけを @ した投稿を、宛先でない bot（heard）に聞こえた投稿として届ける。宛先の bot がこの投稿で新しいターンを始めたなら、
   * そのターンが終わってから届ける（宛先の返事も見たうえで、付け足すことがあるかを決められる。全員が同じことを言わない）。
   * 宛先が無い・作業中で途中送信した・起こせなかったときは、すぐ届ける。talkingTo = 誰との話の続きか（包みの to。受け取る bot 自身には付けない）。
   * immediate = 宛先のターンを待たずにすぐ届ける（bot の @ がある投稿を引用された bot・人だけを @ した投稿）
   */
  async function overhear({ addressed, heard, channel, threadId, post, talkingTo = null, immediate = false, actor = undefined }) {
    const deliver = async () => {
      for (const botId of heard) await wake({ botId, channel, threadId, post, heard: true, talkingTo, actor }).catch((e) => log(`${botId} could not hear a post:`, errText(e)));
    };
    const sid = addressed?.sessionId;
    const fresh = sid && addressed.itemId && [starting.get(sid), active.get(sid)].some((r) => r?.itemIds?.includes(addressed.itemId) && !r.ended);
    if (immediate || !fresh) return deliver();
    followers.set(sid, [...(followers.get(sid) ?? []), deliver]);
  }

  /** 宛先の bot のターンが終わった（始まらなかった）: 待たせていた聞こえた投稿を届ける */
  async function releaseFollowers(sessionId) {
    const waiting = followers.get(sessionId);
    if (!waiting) return;
    followers.delete(sessionId);
    for (const deliver of waiting) await deliver();
  }

  /** 強いモードや広い「子にも許可」の bot を、返事の @ では起こさなかったことをそのスレッドの投稿で知らせる（人が @ すれば起きる） */
  async function announceHeld(channel, post, targetId, subjectId, hold = { reason: 'mode' }) {
    const target = (await bots.approvalOf?.({ botId: targetId })) ?? (await getBot(targetId));
    const subject = subjectId ? ((await bots.approvalOf?.({ botId: subjectId })) ?? (await getBot(subjectId))) : null;
    const label = (b) => `${b?.icon ?? ''} ${b?.name ?? ''}`.trim();
    const lng = locale();
    const from = label(subject) || agentT(lng, 'channel.envelope.from.agent');
    const reason = hold?.reason ?? 'mode';
    const hosts = reason !== 'mode' ? formatChildHosts(hold.targetHosts, lng, host.hostNameOf) : '';
    const callerHosts = reason !== 'mode' ? formatChildHosts(hold.callerHosts, lng, host.hostNameOf) : '';
    const text = reason === 'both'
      ? agentT(lng, 'channel.heldWakeBoth', { bot: label(target), mode: target?.label ?? '', hosts, callerHosts, from })
      : reason === 'childHosts'
        ? agentT(lng, 'channel.heldWakeHosts', { bot: label(target), hosts, callerHosts, from })
        : agentT(lng, 'channel.heldWake', { bot: label(target), mode: target?.label ?? '', from });
    await systemPost(channel.id, post.threadId ?? null, text);
    return reason === 'mode' ? { reason } : { reason, targetHosts: hold.targetHosts, callerHosts: hold.callerHosts };
  }

  /**
   * 承認された起こし方（channels.wake の本体）。投稿の @（DM なら DM の bot）が確かめられるものだけ起こす。止めたスレッドは起こさない。
   * 返りは { woken: true } か { woken: false, reason: 'notFound' | 'notMentioned' | 'stopped' | 'archived' }
   */
  async function wakePost({ channelId, postId, botId }) {
    if (!await allowed()) return { woken: false, reason: 'botDisabled' };
    if (closed) return { woken: false, reason: 'closed' };
    const channel = await channels.get({ channelId }).catch(() => null);
    const post = channel ? await channels.getPost({ channelId, postId }).catch(() => null) : null;
    if (!channel || !post || post.deletedAt) return { woken: false, reason: 'notFound' };
    if (channel.archivedAt) return { woken: false, reason: 'archived' };
    const asked = channel.kind === 'dm' ? channel.botId === botId : (post.mentions ?? []).includes(botId) || post.to === botId;
    if (!asked) return { woken: false, reason: 'notMentioned' };
    const threadId = channel.kind === 'dm' ? (post.threadId ?? null) : (post.threadId ?? post.id);
    if (await threadStopped(channel.id, threadId)) return { woken: false, reason: 'stopped' };
    // 承認待ちにしたときの払い手で起こす（控えが無ければ、投稿から決める）
    const heldKey = heldActorKey(channel.id, post.id, botId);
    const actor = heldActors.has(heldKey) ? heldActors.get(heldKey) : undefined;
    heldActors.delete(heldKey);
    await untilApproval(onApproval => wake({ botId, channel, threadId, post, approved: true, onApproval, actor }));
    return { woken: true };
  }

  function heldActorKey(channelId, postId, botId) { return `${channelId}\n${postId}\n${botId}`; }
  function rememberHeldActor(channelId, postId, botId, payer) {
    const key = heldActorKey(channelId, postId, botId);
    heldActors.delete(key);
    heldActors.set(key, payer ?? null);
    while (heldActors.size > HELD_ACTORS_MAX) heldActors.delete(heldActors.keys().next().value);
  }

  /**
   * bot の投稿のリアクションが変わった（ChannelService.hooks.reacted）。by = 付けた・外した者、on = 付けたか。
   * 付けたリアクションは、その投稿を書いた bot の会話へ出来事（inbox の reaction）として積み、`reaction` の包みで渡す。
   * 人が付けたものは、絵文字・投稿の中身（問いかけか）によらずその bot を起こす。同じ人の同じ投稿への続け（別の絵文字・付け外し）は、
   * REACTION_WAKE_WINDOW_MS の間は起こさず次に渡す（まとめて 1 回）。休憩中・止めた/アーカイブのスレッドでも起こさない。
   * 人でない者（ほかの bot・Chats の AI）のリアクションは起こさず、次に起きたときに渡す（bot 同士が起こし合わない）。
   * 自分のリアクションは渡さない。外したら、まだ渡していない同じ出来事を取り消す（付け外しで重ねない。外した操作では起こさない）
   */
  function onReacted(post, channel, change) {
    const run = reactionChain.then(() => reacted(post, channel, change));
    reactionChain = run.then(() => {}, () => {});
    return run;
  }
  async function reacted(post, channel, { emoji, on, by, proofRef = null } = {}) {
    if (!await allowed()) return;
    try {
      if (closed || !post || post.deletedAt || !channel || post.author?.kind !== 'bot' || !emoji || !by) return;
      const botId = post.author.botId;
      const byKey = authorKey(by);
      if (!byKey || byKey === authorKey(post.author)) return;
      const target = await reactionTarget(post, channel);
      if (!target) return;
      const same = (i) => i.postId === post.id && i.reaction?.emoji === emoji && i.reaction?.byKey === byKey;
      const items = (await inbox.list({ sessionId: target.sessionId })).filter((i) => i.postId === post.id && i.reaction);
      const waiting = items.filter((i) => i.status === 'pending' && same(i));
      if (!on) { if (waiting.length) await inbox.remove(waiting.map((i) => i.id)); return; }
      // まだ渡していない・もう渡した同じリアクションがある（連打・外して付け直した）
      if (waiting.length || items.some((i) => i.status !== 'pending' && same(i))) return;
      // 起こすのは: 人が付けた（絵文字・投稿の中身では分けない）・止めた/アーカイブのスレッドでない・同じ人の同じ投稿への続きでない（短い間）・休憩中でない
      const stopped = Boolean(target.threadId) && (stoppedKeys.has(threadKeyOf(channel.id, target.threadId)) || await threadStopped(channel.id, target.threadId));
      const wakeKey = `${post.id}|${byKey}`;
      const recent = reactionWakes.get(wakeKey);
      let wakes = by.kind === 'human' && !channel.archivedAt && !stopped && !(recent != null && now() - recent < REACTION_WAKE_WINDOW_MS);
      // 休憩中なら起こさない（その場所で初めてならお知らせを出す）。リアクションは次に起きたときに渡す
      if (wakes) { const bot = await getBot(botId); if (!bot || await restingWake(bot, channel, target.threadId)) wakes = false; }
      if (wakes) {
        for (const [key, at] of reactionWakes) if (now() - at >= REACTION_WAKE_WINDOW_MS) reactionWakes.delete(key);
        reactionWakes.set(wakeKey, now());
      }
      // 起こすリアクションのターンは、付けた人が払う（B1-3。オーナーでない人のときだけ）。起こさないもの（quiet）は払い手を持たない
      const payer = wakes ? humanActor(by, channel, proofRef) : null;
      await inbox.add({ sessionId: target.sessionId, botId, channelId: channel.id, threadId: target.threadId, postId: post.id, ...(payer ? { actor: payer } : {}), reaction: { emoji, by: structuredClone(by), byKey, at: now(), ...(wakes ? {} : { quiet: true }) } });
      if (!wakes) {
        // 起こさずに待たせるリアクションは、会話ごとに新しい QUIET_REACTIONS 件まで（起きない bot に溜め続けない）
        const quiet = (await inbox.list({ sessionId: target.sessionId, status: 'pending' })).filter((i) => i.reaction?.quiet);
        if (quiet.length > QUIET_REACTIONS) await inbox.remove(quiet.slice(0, quiet.length - QUIET_REACTIONS).map((i) => i.id));
        return;
      }
      if (target.threadId) await bumpCalls(channel.id, target.threadId);
      await pump(target.sessionId);
    } catch (e) { log('failed to handle a reaction:', errText(e)); }
  }

  /**
   * リアクションを渡す先の会話（作らない）。ターンの投稿ならそのターンの会話。DM なら bot の DM の会話。
   * スレッドの投稿（根を含む）なら、そのスレッドの bot の会話。チャンネルの流れの投稿でスレッドが無ければ渡さない
   */
  async function reactionTarget(post, channel) {
    const botId = post.author.botId;
    // 渡せないときは、黙って捨てずに理由を残す（ID と理由だけ。投稿の本文・人の情報は書かない）
    const miss = (reason) => { log(`a reaction was not delivered: reason="${reason}" post=${post.id} channel=${channel.id}${post.threadId ? ` thread=${post.threadId}` : ''} bot=${botId}`); return null; };
    if (channel.kind === 'dm' && !post.threadId) {
      const bot = await getBot(botId);
      const sessionId = post.turn?.botId === botId ? post.turn.sessionId : bot?.dmSessionId;
      if (channel.botId !== botId) return miss('dm belongs to another bot');
      return sessionId ? { sessionId, threadId: null } : miss('dm session not found');
    }
    const threadId = post.threadId ?? post.id;
    // ターンの会話が置き換えられていれば、今の会話へ配る（#523。置き換えられた会話は投稿しないので、返事が捨てられる）
    if (post.turn?.botId === botId && post.turn.sessionId && (await sidecarOf(post.turn.sessionId))?.botId === botId) return { sessionId: await liveSessionOf(post.turn.sessionId), threadId };
    const sessionId = (await channels.threads.get(channel.id, threadId).catch(() => null))?.sessions?.[botId];
    if (!sessionId) return miss('thread session not found');
    return (await sidecarOf(sessionId))?.botId === botId ? { sessionId, threadId } : miss('session belongs to another bot');
  }

  /**
   * スレッドを atPostId のところで分ける（channels.branchThread）。
   * bot ごとに、atPostId より後の投稿を最初に含むまとまりの手前で会話を分ける（無ければ末尾まで）。atPostId より後に呼ばれた bot（残す配達が無い）は連れて行かない。
   * 子の会話の sidecar は親の写しで、スレッドは新しい根・postCursor は残した配達のうち最後の投稿の写し（P と後ろの投稿を 1 通にまとめて渡していたら P の前。次のターンで P を渡し直す）。
   * 投稿を黙って写し（channels.branchCopy）、新しいスレッドの状態（会話・利用者の状態）を作る。呼んだ回数・申し送り・止めた印は写さない
   */
  async function branchThread({ channelId, threadId, atPostId }) {
    const all = [];
    let before;
    do {
      const page = await channels.read({ channelId, threadId, ...(before ? { before } : {}), limit: 100 });
      all.unshift(...page.posts);
      before = page.nextBefore;
    } while (before);
    const at = all.findIndex((p) => p.id === atPostId);
    if (at < 0) throw Object.assign(new Error(`post not found: ${atPostId}`), { code: 'POST_NOT_FOUND' });
    const order = new Map(all.map((p, i) => [p.id, i]));
    const th = await channels.threads.get(channelId, threadId).catch(() => null);
    const children = {};   // botId → { sessionId, cursor }
    for (const [botId, sessionId] of Object.entries(th?.sessions ?? {})) {
      const messages = await host.readMessages(sessionId);
      let cut = null, cursor = -1, kept = 0;
      for (const m of messages) {
        if (m?.kind !== 'channelEvent') continue;
        const ids = m.history ? [...String(m.body ?? '').matchAll(/post="([^"]+)"/g)].map((x) => x[1]) : [m.postId].filter(Boolean);
        const idx = ids.map((id) => order.get(id)).filter((i) => i !== undefined);
        if (idx.some((i) => i > at)) {
          cut = m.groupUuid ?? m.uuid ?? null;
          if (!cut) throw new Error('could not find where to cut the conversation');
          break;
        }
        kept++;
        cursor = Math.max(cursor, ...idx);
      }
      if (!kept) continue;
      const made = await host.forkSession({ sessionId, ...(cut ? { beforeMessageId: cut } : {}) });
      children[botId] = { sessionId: made.sessionId, parent: sessionId, cursor: cursor >= 0 ? all[cursor].id : null };
    }
    const sessions = Object.fromEntries(Object.values(children).map((c) => [c.parent, c.sessionId]));
    const { root, idMap } = await channels.branchCopy({ channelId, threadId, atPostId, sessions });
    for (const [botId, child] of Object.entries(children)) {
      const parent = await sidecarOf(child.parent);
      const sb = { ...(parent ?? {}), botId, kind: 'thread', channelId, threadId: root.id, postCursor: child.cursor ? idMap.get(child.cursor) ?? null : null,
        snapshotDue: true, delivered: [] };
      await host.store.setSessionData(child.sessionId, 'bot', sb, { durable: true });
    }
    if (Object.keys(children).length) await channels.threads.update(channelId, root.id, { sessions: Object.fromEntries(Object.entries(children).map(([botId, c]) => [botId, c.sessionId])) });
    // 状態は分かれた先へも写す（チャンネルは状態の組の id。アーカイブは写さない。一時チャットは状態の名前）
    if (th?.statusId && th.statusId !== 'archive') await channels.setThreadStatus({ channelId, threadId: root.id, statusId: th.statusId }, { kind: 'human' }).catch(() => {}); // i18n-ignore: 予約の id
    else if (!th?.statusId && th?.status) await channels.setThreadStatus({ channelId, threadId: root.id, status: th.status }, { kind: 'human' }).catch(() => {});
    return { channelId, threadId: root.id };
  }

  /** スレッドの投稿を全部読む（やり直しの判定は画面の一部のページに依らない） */
  async function readAllThreadPosts(channelId, threadId) {
    const all = [];
    let before;
    do {
      const page = await channels.read({ channelId, ...(threadId ? { threadId } : {}), ...(before ? { before } : {}), limit: 100 });
      all.unshift(...page.posts);
      before = page.nextBefore;
    } while (before);
    return all;
  }

  /**
   * ターンの記録の無い古い失敗の投稿の、起こした投稿の推し量り。会話の最後の入力だけを見る。
   * 内側の起こし（wake・pulse）や複数の入力が絡むときは null（取り下げない側へ倒す）
   */
  async function inferRetrySourceId(post) {
    const sessionId = post.turn?.sessionId;
    if (!sessionId) return null;
    const messages = await host.readMessages(sessionId).catch(() => []);
    let i = messages.length - 1;
    while (i >= 0 && messages[i]?.role === 'assistant') i--;
    const rows = [];
    const groups = new Set();
    while (i >= 0 && messages[i]?.role !== 'assistant') {
      const row = messages[i--];
      rows.unshift(row);
      groups.add(row.groupUuid ?? row.uuid ?? `row-${i}`);
    }
    if (!rows.length || groups.size !== 1) return null;
    if (rows.some((row) => row.kind === 'contextNote' && row.tag === 'inner' && row.innerKind && row.innerKind !== 'tail')) return null;
    const events = rows.filter((row) => row.kind === 'channelEvent' && row.postId);
    if (events.length !== 1) return null;
    const item = (await inbox.list({ sessionId })).findLast((x) => x.postId === events[0].postId);
    if (item && (item.heard || item.reaction || item.inner || item.notice)) return null;
    return events[0].postId;
  }

  /**
   * 失敗したターンの［やり直す］（channels.retry）。元はサーバー側で決める:
   * 人のスレッド返信 1 件だけで起き、失敗までに完了した bot の投稿が無く、失敗がスレッドの末尾なら、既存の送り直し（resendThread）。
   * それ以外は取り下げ・巻き戻しをせず、今の会話へ内側の知らせを積んで続きを促す。会話が替わっていれば liveSessionOf が今の会話を返す
   */
  async function retryTurn({ channelId, postId, clientId } = {}) {
    const channel = await channels.get({ channelId });
    const failed = await channels.getPost({ channelId, postId });
    if (!failed || failed.deletedAt || failed.state !== 'failed' || !failed.turn?.botId || !failed.turn.sessionId) {
      throw Object.assign(new Error(`not a failed bot turn: ${postId}`), { code: 'POST_NOT_FOUND' });
    }
    const meta = failed.turn.retry ?? null;
    const sourceId = meta?.kind === 'post' ? meta.postId : meta?.kind === 'continue' ? null : await inferRetrySourceId(failed);
    if (sourceId && channel.kind !== 'dm' && failed.threadId) {
      const source = await channels.getPost({ channelId, postId: sourceId }).catch(() => null);
      if (source && !source.deletedAt && source.threadId === failed.threadId && source.author?.kind === 'human') {
        const all = await readAllThreadPosts(channelId, failed.threadId);
        const live = all.filter((p) => !p.deletedAt);
        const atSource = live.findIndex((p) => p.id === source.id);
        const atFailed = live.findIndex((p) => p.id === failed.id);
        const intervening = atSource >= 0 && atFailed > atSource
          ? live.slice(atSource + 1, atFailed).some((p) => p.author?.kind === 'bot' && (!p.state || p.state === 'done'))
          : true;
        if (atSource >= 0 && atFailed === live.length - 1 && !intervening) {
          const post = await resendThread({ channelId, threadId: failed.threadId, postId: source.id, text: source.text ?? '', attachments: source.attachments, stopRunning: false, clientId });
          return { action: 'resent', post };
        }
      }
    }

    const sb = await sidecarOf(failed.turn.sessionId);
    if (!sb?.botId || sb.botId !== failed.turn.botId) throw Object.assign(new Error(`the bot conversation is not available: ${failed.turn.sessionId}`), { code: 'POST_NOT_FOUND' });
    const sessionId = await liveSessionOf(failed.turn.sessionId);
    const target = await sidecarOf(sessionId);
    if (!target?.botId || target.botId !== failed.turn.botId) throw Object.assign(new Error(`the current bot conversation is not available: ${sessionId}`), { code: 'POST_NOT_FOUND' });
    const reason = oneLine(failed.failure ?? failed.text ?? '', 300) || agentT(locale(), 'ui:chat.sys.unknownReason');
    const text = agentT(locale(), 'channel.retryContinue', { error: reason });
    const targetChannelId = target.channelId ?? channelId;
    const targetThreadId = target.threadId ?? null;
    await inbox.add({ sessionId, botId: failed.turn.botId, channelId: targetChannelId, threadId: targetThreadId, postId: null,
      inner: { kind: 'wake', workNotesVersion: WORK_NOTES_VERSION, why: reason, text, actSeq: null, taint: failed.taint ?? null, createdAt: now() } });
    await pump(sessionId);
    return { action: 'continued', sessionId, channelId: targetChannelId, threadId: targetThreadId };
  }

  /**
   * スレッドのあなたの投稿 H を送り直す（channels.resend。全部確かめてから変える）。
   * bot ごとに、H 以後の投稿を最初に含むまとまりの手前まで会話を巻き戻す（巻き戻せない bot・H 以後に会話が始まった bot はスレッドから外す。
   * 次に呼ばれたら新しい会話で始まる）。走っていれば stopRunning で止める（無ければ SESSION_RUNNING で断る）。届ける前の出来事は捨てる。
   * sidecar を戻し（postCursor = H の直前・snapshotDue）、H とその後ろを取り下げ、新しい本文を人の投稿として書く（宛先は決まり直す）
   */
  async function resendThread({ channelId, threadId, postId, text, attachments, stopRunning = false, clientId, to }) {
    const all = await readAllThreadPosts(channelId, threadId);
    const at = all.findIndex((p) => p.id === postId);
    if (at <= 0) throw Object.assign(new Error(`not a reply in this thread: ${postId}`), { code: 'POST_NOT_FOUND' });
    const target = all.slice(0, at).find((p) => p.id === all[at].answerTo);
    const answerTo = target && !target.deletedAt ? target.id : null;
    const order = new Map(all.map((p, i) => [p.id, i]));
    const th = await channels.threads.get(channelId, threadId).catch(() => null);
    const plans = [];   // { botId, sessionId, cut | null（外す） }
    for (const [botId, sessionId] of Object.entries(th?.sessions ?? {})) {
      const messages = await host.readMessages(sessionId);
      let cut = null, kept = 0;
      for (const m of messages) {
        if (m?.kind !== 'channelEvent') continue;
        const ids = m.history ? [...String(m.body ?? '').matchAll(/post="([^"]+)"/g)].map((x) => x[1]) : [m.postId].filter(Boolean);
        if (ids.some((id) => (order.get(id) ?? -1) >= at)) { cut = m.groupUuid ?? m.uuid ?? null; break; }
        kept++;
      }
      if (!cut) continue;                                         // H を受けていない: そのまま
      if (!kept) { plans.push({ botId, sessionId, cut: null }); continue; }   // H 以後に始まった会話: 外す
      try { await host.rewindPlan({ sessionId, beforeMessageId: cut }); plans.push({ botId, sessionId, cut }); }
      catch (e) { log('a bot conversation cannot be rewound; it leaves the thread:', errText(e)); plans.push({ botId, sessionId, cut: null }); }
    }
    const running = plans.filter((p) => host.sessionBusy?.(p.sessionId));
    if (running.length && !stopRunning) throw Object.assign(new Error('a bot is still working in this thread'), { code: 'SESSION_RUNNING' });
    const cursor = all[at - 1].id;
    const leave = [];
    for (const plan of plans) {
      const pending = await inbox.list({ sessionId: plan.sessionId });
      const drop = pending.filter((i) => i.status === 'pending' || i.status === 'delivering').map((i) => i.id);
      if (drop.length) await discardPending(drop);
      if (!plan.cut) {
        if (host.sessionBusy?.(plan.sessionId)) await host.abortSessions?.({ sessionId: plan.sessionId, reason: 'user' }).catch(() => {});
        leave.push({ botId: plan.botId, sessionId: plan.sessionId });
        continue;
      }
      await host.rewindSession({ sessionId: plan.sessionId, beforeMessageId: plan.cut, stopRunning });
      await updateSidecar(plan.sessionId, (sb) => {
        const next = { ...sb, postCursor: cursor, snapshotDue: true, delivered: [] };
        delete next.memoKey; delete next.personaKey;
        return next;
      });
    }
    // 外す会話は、次に作る会話で置き換えた扱いにするため、直前の会話をスレッドへ残す（sessionPredecessors）。
    // 残さないと、古い会話あての子の完了・予約の起床が supersededBy の鎖をたどれず、古い会話を起こし続ける
    if (leave.length) await channels.threads.update(channelId, threadId, {
      sessions: Object.fromEntries(leave.map(({ botId }) => [botId, null])),
      sessionPredecessors: Object.fromEntries(leave.map(({ botId, sessionId }) => [botId, sessionId])),
    });
    await channels.withdraw({ channelId, postIds: all.slice(at).map((p) => p.id) });
    // 送り直しは、新しい会話の作成と置き換えの印（supersededBy）まで済んでから応答を返す（人が普通に投稿するときの即答はそのまま）
    return channels.post({ channelId, threadId, text, ...(attachments?.length ? { attachments } : {}), ...(clientId ? { clientId } : {}), ...(to ? { to } : {}), ...(answerTo ? { answerTo } : {}), waitPosted: true }, { kind: 'human' });
  }

  /**
   * bot へ届く前の人の投稿（inbox の pending）。スレッドの入力欄の上に送信待ちの行として出す。
   * 返り: { items: { postId, botIds }[] }（投稿の順）。届け始めた（delivering）・届いた（sent）ものは入れない
   */
  async function pendingPosts({ channelId, threadId }) {
    const items = (await inbox.list({ channelId, threadId })).filter((i) => i.postId && !i.reaction && !i.inner && !i.heard);
    const byPost = new Map();
    for (const i of items) {
      const cur = byPost.get(i.postId) ?? { postId: i.postId, botIds: [], pending: true };
      if (i.status !== 'pending') cur.pending = false;
      if (!cur.botIds.includes(i.botId)) cur.botIds.push(i.botId);
      byPost.set(i.postId, cur);
    }
    // 休憩中で送れなかった @ も、同じ送信待ちの行に出す（until は休みが明ける見込みの時刻）
    for (const w of resting.waiting({ channelId, ...(threadId ? { threadId } : {}) })) {
      const bot = await getBot(w.botId).catch(() => null);
      const until = bot ? resting.until(bot) : null;
      const cur = byPost.get(w.postId) ?? { postId: w.postId, botIds: [], pending: true, resting: true, until: null };
      if (!cur.botIds.includes(w.botId)) cur.botIds.push(w.botId);
      cur.resting = true;
      if (until != null && (cur.until == null || until < cur.until)) cur.until = until;
      byPost.set(w.postId, cur);
    }
    return { items: [...byPost.values()].filter((x) => x.pending).map(({ postId, botIds, resting, until }) => ({ postId, botIds, ...(resting ? { resting: true, until: until ?? null } : {}) })) };
  }
  async function discardPending(ids) {
    await inbox.remove(ids);
    host.callTaskState?.(ids, 'failed');
  }

  function discardWaiting(items) {
    for (const item of resting.unqueue(items.map(w => w.id))) host.callTaskRejected?.(item.postId, item.botId);
  }

  /** 送信待ちの投稿を取り下げる（［取り消し］・［編集］）。どの bot にもまだ届け始めていないときだけ。届ける前の出来事も捨てる */
  async function withdrawPending({ channelId, postId }) {
    const items = (await inbox.list({ channelId })).filter((i) => i.postId === postId && !i.reaction);
    const queued = resting.waiting({ channelId }).filter((w) => w.postId === postId);
    if ((!items.length && !queued.length) || items.some((i) => i.status !== 'pending')) throw Object.assign(new Error('the post is already on its way to a bot'), { code: 'INVALID' });
    if (items.length) await discardPending(items.map((i) => i.id));
    if (queued.length) discardWaiting(queued);
    await channels.withdraw({ channelId, postIds: [postId] });
    return { withdrawn: true };
  }

  function initialThreadCwd({ bot, channel, threadId, target }) {
    const key = threadKeyOf(channel.id, threadId);
    if (channel.cwd || !key || !host.internalCall) return null;
    const pending = choosingCwd.get(key);
    if (pending) return pending;
    const work = (async () => {
      const thread = await channels.threads.get(channel.id, threadId);
      if (thread?.initialCwd !== undefined) return thread.initialCwd;
      const cwd = await suggestThreadCwd({ host, channels, memory, bot, channel, threadId, target });
      if (closed) return null;
      await channels.threads.update(channel.id, threadId, { initialCwd: cwd });
      if (cwd) await systemPost(channel.id, threadId, agentT(locale(), 'channel.initialCwd.selected', { cwd }), undefined, undefined, { kind: 'initialCwd' });
      return cwd;
    })().finally(() => choosingCwd.delete(key));
    choosingCwd.set(key, work);
    return work;
  }

  /** 保存した選択のフォルダーが、今も使えるか（実パスのまま存在し、bot の今の触れてよいフォルダーの中か）。使えれば実パス、使えなければ null */
  async function usablePlaceCwd(botId, saved, backend, targetMode = null, sessionMode = null) {
    const current = saved && await getBot(botId);
    if (!current || !backend) return null;
    const real = await realDirectory(saved);
    if (!real) return null;
    const modes = backend.modes();
    // モードは bot の保存値を読む所と同じ規則で引く（別名は今のモードへ直し、知らない名前は控えめなものへ。空なら会話に保存したモード、無ければ bot のモード）。生の名前で引いて外れると、制限なしモードの別名でも不必要に落ちる
    return await threadCwdAllowed(current, real, modes[modeFor(modes, targetMode || sessionMode || current.mode)]) ? real : null;
  }

  /** 次に作る会話の作業フォルダー: 入力欄で選んで保存したもの（channels.setThreadPlace）。無い・今は許されないなら null */
  async function chosenThreadCwd({ bot, th, selection, backend }) {
    const saved = th?.placeChoice?.[bot.id]?.cwd;
    if (!saved) return null;
    const selected = selection?.target?.backend ?? host.getBackend(backend ?? bot.backend);
    return usablePlaceCwd(bot.id, saved, selected, selection?.target?.mode ?? null);
  }

  /**
   * 予約された作業場所（nextSettings.cwd）が今も bot の触れてよいフォルダーの中か確かめ、通れば**検査に使った実パス**を返す（通らなければ null）。
   * 呼び出し側（prepareTurn）はこの実パスで走らせる。検査のあとに junction・symlink が差し替わっても、通ったものと別の場所では動かさない。
   * bot の会話でない・bot がフォルダーの制限を持たない（plain）ときは、確かめるものが無いので渡された cwd のまま返す
   */
  async function reservedCwdFor(sessionId, { cwd, backend, mode } = {}) {
    if (!sessionId || !cwd) return cwd ?? null;
    const meta = await host.store?.get?.(sessionId).catch(() => null);
    const botId = meta?.bot?.botId;
    if (!botId) return cwd;
    const bot = await getBot(botId);
    if (!bot) return null;
    if (bot.plain) return cwd;
    const selected = host.getBackend?.(backend ?? meta.backend ?? bot.backend);
    return await usablePlaceCwd(botId, cwd, selected, mode, meta.mode ?? null);
  }

  /** 予約された作業場所だけを打ち消す（今のフォルダーを予約し直す。できなければ nextSettings から cwd を外す）。ほかの予約（モデル・モードなど）は残す */
  async function dropReservedCwd(sessionId, meta = null) {
    meta ??= await host.store?.get?.(sessionId).catch(() => null);
    const reserved = meta?.nextSettings;
    if (!reserved?.cwd) return;
    let cleared = false;
    if (meta.cwd && host.reserveCwd) {
      cleared = await host.reserveCwd(sessionId, meta.cwd).then(() => true, () => false);
    }
    if (!cleared) {
      const { cwd: _drop, ...rest } = reserved;
      const next = Object.keys(rest).length ? rest : null;
      await host.store?.setSessionData?.(sessionId, 'nextSettings', next, { durable: true }).catch(() => {});
    }
  }

  /** ターンを始める前に、予約された作業場所（nextSettings.cwd）を実パスで確かめ直す。通らなければ予約を打ち消し、今のフォルダーのまま動かす */
  async function sanitizeReservedCwd(sessionId, sb, threadId) {
    const meta = await host.store?.get?.(sessionId).catch(() => null);
    const reserved = meta?.nextSettings;
    if (!reserved?.cwd) return;
    const bot = await getBot(sb.botId);
    if (!bot || bot.plain) return;
    const backend = host.getBackend?.(reserved.backend ?? meta.backend ?? bot.backend);
    const mode = reserved.mode || meta.mode || null;
    if (await usablePlaceCwd(bot.id, reserved.cwd, backend, mode, meta.mode ?? null)) return;
    await dropReservedCwd(sessionId, meta);
    // スレッドに保存した選択にも使えないフォルダーが残っていれば外す（入力欄の表示と実態をそろえる）
    if (sb.channelId && threadId) {
      const th = await channels.threads.get(sb.channelId, threadId).catch(() => null);
      const saved = th?.placeChoice?.[bot.id]?.cwd;
      if (saved && !(await usablePlaceCwd(bot.id, saved, backend, mode, meta.mode ?? null))) {
        await channels.threads.update(sb.channelId, threadId, { placeChoice: { [bot.id]: { cwd: null } } }).catch(() => {});
      }
    }
  }

  /**
   * 入力欄の作業場所（フォルダーと「子にも許可」）を、スレッドごと・bot ごとに保存する（channels.setThreadPlace）。会話がまだ無くても保存できる。
   * フォルダーは保存の時点でも実パスで確かめ、bot の触れてよいフォルダーの外（junction で外へ出るものを含む）は断る。使うときにもう一度確かめる（sessionFor・startTurn）。
   * いる会話には、次のターンの作業フォルダーの予約と「子にも許可」を先に効かせ、通ってからスレッドへ保存する（予約が失敗したら placeChoice を残さない）。cwd: null・childHosts: null でその分の選びを外す
   */
  async function setThreadPlace({ channelId, threadId, botId, cwd, childHosts }) {
    const invalid = (message) => Object.assign(new Error(message), { code: 'INVALID' });
    const channel = await channels.get({ channelId });
    const bot = await getBot(botId);
    if (!bot) throw invalid('bot not found');
    if (cwd !== undefined && cwd !== null && channel.cwd) throw invalid('the channel has a fixed working folder');
    const choice = {};
    if (cwd !== undefined) {
      if (cwd === null) choice.cwd = null;
      else {
        const real = await usablePlaceCwd(bot.id, cwd, host.getBackend(bot.backend));
        if (!real) throw invalid('the folder is not one this bot may work in');
        choice.cwd = real;
      }
    }
    if (childHosts !== undefined) choice.childHosts = childHosts;
    const currentThread = await channels.threads.get(channel.id, threadId);
    const existingSessionId = currentThread?.sessions?.[bot.id] ?? null;
    const sidecar = existingSessionId && await sidecarOf(existingSessionId);
    let reservedFrom = null;   // 予約を書き換えたときの、元の予約（なければ今のフォルダー）。あとの手順が失敗したら、ここへ戻す
    if (existingSessionId && sidecar?.botId === bot.id) {
      if (cwd !== undefined && !channel.cwd) {
        // 外したときといまの作業フォルダーを選んだときは、いまのフォルダーを予約して前の予約を打ち消す（同じなら予約は残らない）
        const meta = await host.store.get(existingSessionId);
        const target = choice.cwd ?? meta.cwd;
        if (target && host.reserveCwd) {
          const before = meta.nextSettings?.cwd ?? meta.cwd ?? null;
          await host.reserveCwd(existingSessionId, target);
          reservedFrom = before;
        }
      }
    }
    let thread;
    try {
      if (existingSessionId && sidecar?.botId === bot.id && childHosts !== undefined && host.setChildHosts) {
        await host.setChildHosts(existingSessionId, childHosts);
      }
      thread = await channels.threads.update(channel.id, threadId, { placeChoice: { [bot.id]: choice } });   // 開いている画面へも知らせる
    } catch (err) {
      // 予約だけが先に効いたまま残ると、画面の選びと次のターンの作業フォルダーが食い違う。元の予約へ戻してから、もとの失敗を返す
      if (reservedFrom && host.reserveCwd) {
        await host.reserveCwd(existingSessionId, reservedFrom).catch(undoErr => log('could not restore the reserved folder after a failed place change:', errText(undoErr)));
      }
      throw err;
    }
    const sessionId = thread.sessions?.[bot.id] ?? null;
    const saved = thread.placeChoice?.[bot.id] ?? {};
    return { channelId: channel.id, threadId, botId: bot.id, cwd: saved.cwd ?? null, childHosts: saved.childHosts ?? null, sessionId };
  }

  /** 会話（sessionId）の「子にも許可」の実効の一覧（親の委譲の鎖との共通部分）。読めない・見つからない・壊れているときは []（閉じる側） */
  const readEffectiveChildHosts = (sessionId) => (host.store?.get ? readChildHosts(sessionId, (id) => host.store.get(id)) : Promise.resolve([]));

  /** この bot の、このスレッド（DM なら DM）の会話。無ければ作る */
  async function sessionFor({ bot, channel, threadId, post, bySession = null, backend = null, cwd = null, limitedSession = null, loginExpired = null, kind = 'thread', routineId = null, onApproval }) {
    const choose = async sessionId => {
      if (!limitedSession && sessionId && (active.has(sessionId) || starting.has(sessionId) || rt()?.turns?.has(sessionId))) {
        return botCandidates(botRoutingSettings(bot)).length > 1 ? { keep: true } : undefined;
      }
      return bots.routeSession?.({ bot, sessionId, limited: Boolean(limitedSession && sessionId === limitedSession), ...(loginExpired ? { loginExpired } : {}), channel, cwd });
    };
    if (channel.kind === 'dm' && !threadId) {
      const selection = await choose(bot.dmSessionId);
      if (selection === null) return null;
      return (await bots.ensureDmSession({ botId: bot.id, selection })).sessionId;
    }
    const key = `${threadKeyOf(channel.id, threadId)}/${bot.id}`;
    const running = creating.get(key);
    if (running) {
      if (onApproval) void running.approval.then(onApproval);
      return running.work;
    }
    const { promise: approval, resolve: requestApproval } = Promise.withResolvers();
    const controller = new AbortController();
    if (onApproval) void approval.then(onApproval);
    const work = (async () => {
      const th = await channels.threads.get(channel.id, threadId);
      const known = th?.sessions?.[bot.id];
      const existing = known && (await sidecarOf(known))?.botId === bot.id ? known : null;
      // 送り直しで巻き戻せず外した会話（sessionPredecessors）。次に作る会話で置き換えた扱いにして、古い会話あての知らせを鎖で今の会話へ回す
      const predecessorId = !existing ? th?.sessionPredecessors?.[bot.id] : null;
      const predecessorCar = predecessorId ? await sidecarOf(predecessorId).catch(() => null) : null;
      const predecessor = predecessorCar?.botId === bot.id && predecessorCar.channelId === channel.id && predecessorCar.threadId === threadId ? predecessorId : null;
      const selection = await choose(existing);
      if (selection === null) return null;
      if (existing && selection?.retarget) {
        await bots.retargetSession(existing, selection);
        return existing;
      }
      if (existing && (!selection || selection.keep)) return existing;
      // 入力欄で人が選んだフォルダーは AI の推測より先（実パスで bot の触れてよいフォルダーの中のときだけ。外ならこの選択は無かったものにして従来の道へ）
      const chosen = !cwd && !channel.cwd ? await chosenThreadCwd({ bot, th, selection, backend }) : null;
      if (!existing && chosen) {
        cwd = chosen;
      } else if (!existing && !cwd && !channel.cwd) {
        const suggested = await initialThreadCwd({ bot, channel, threadId, target: selection?.target });
        const selectedBackend = suggested && (selection?.target?.backend ?? host.getBackend(backend ?? bot.backend));
        if (suggested && selectedBackend && !controller.signal.aborted) {
          const current = await getBot(bot.id);
          const modes = selectedBackend.modes();
          const mode = selection?.target?.mode ?? modeFor(modes, current?.mode);
          if (current && await realDirectory(suggested) === suggested) {
            if (await threadCwdAllowed(current, suggested, modes[mode])) cwd = suggested;
            else if (host.approveThreadCwd && !controller.signal.aborted) {
              const approved = await host.approveThreadCwd({ channelId: channel.id, threadId, bot: current, cwd: suggested,
                signal: controller.signal, onOpen: requestApproval });
              if (controller.signal.aborted) return;
              const latest = await channels.get({ channelId: channel.id }).catch(() => null);
              const source = post && await channels.getPost({ channelId: channel.id, postId: post.id }).catch(() => null);
              if (!latest || latest.archivedAt || (post && (!source || source.deletedAt))) return;
              if (approved && await realDirectory(suggested) === suggested) cwd = suggested;
            }
          }
        }
      } else if (existing && !cwd && !channel.cwd && (chosen || th?.initialCwd)) {
        cwd = chosen ?? (await host.store.get(existing)).cwd;
      }
      if (closed || controller.signal.aborted || (post && (!await allowed() || await threadStopped(channel.id, threadId)))) return;
      const rootPost = threadId === post?.id ? post : await channels.getPost({ channelId: channel.id, postId: threadId }).catch(() => null);
      const rootText = rootPost?.text ?? '';
      const previous = existing ?? predecessor;
      const made = await bots.createSession({ botId: bot.id, channel, threadId, kind, ...(routineId ? { routineId } : {}), rootText, selection, ...(backend ? { backend } : {}), ...(cwd ? { cwd } : {}) });
      // 「子にも許可」の初期値: 置き換え（existing・送り直しで外した predecessor）なら元の会話の実効の一覧をそのまま（null も含む。あとから絞った許可を placeChoice で広げ直さない。読めないときは []）。
      // 最初の会話なら、先に人が選んだ一覧があればそれ。根の投稿を読めなければ []（閉じる側）。
      // 人が始めたスレッド（この投稿または根が人のもの）の新しい会話は []（0 台。人のスレッドの中で bot が別の bot を @ で呼んだ会話も [] で、呼び出し元の許可は引き継がない）。
      // それ以外で bot・AI の投稿から始まる新しい会話は、呼び出し元の会話の実効の「子にも許可」（effectiveChildHosts）を上限・初期値にする（呼び出し元が [] なら []、不明・読めないなら []）。
      // ルーティン（routine / system）が直接起こす会話は、人が作った定期実行なので null（制限なし）のまま。反映に失敗したら開く側に倒さず、最初のターンを始めずに理由をスレッドへ出す
      const savedChildHosts = th?.placeChoice?.[bot.id]?.childHosts;
      const callerSessionId = bySession
        ?? (post?.author?.kind === 'bot' ? post.turn?.sessionId ?? null
          : post?.author?.kind === 'agent' ? post.author.sessionId ?? null
          : null);
      const initialChildHosts = previous
        ? await readEffectiveChildHosts(previous)
        : Array.isArray(savedChildHosts)
          ? savedChildHosts
          : !rootPost
            ? []
            : (post?.author?.kind === 'human' || rootPost.author?.kind === 'human')
              ? []
              : (post?.author?.kind === 'bot' || post?.author?.kind === 'agent')
                ? await readEffectiveChildHosts(callerSessionId)
                : (post?.author?.kind === 'routine' || post?.author?.kind === 'system')
                  ? null
                  : [];
      if (initialChildHosts !== null && host.setChildHosts) {
        try {
          await host.setChildHosts(made.sessionId, initialChildHosts);
        } catch (err) {
          const reason = errText(err);
          log('could not set childHosts on new bot session:', reason);
          // 片づけの失敗は握りつぶさず記録する（残った会話に気づけるように）。動きは変えない: 失敗しても理由の投稿まで進む
          const dropUnsent = host.deleteUnsent ?? (await import('../conversations.mjs')).deleteUnsentConversation;
          await Promise.resolve().then(() => dropUnsent(made.sessionId)).catch(e => log('could not drop the unsent bot session:', made.sessionId, errText(e)));
          await Promise.resolve().then(() => host.store?.removeSession?.(made.sessionId)).catch(e => log('could not remove the bot session record:', made.sessionId, errText(e)));
          await systemPost(channel.id, threadId, agentT(locale(), 'channel.childHostsFailed', { bot: botLabel(bot), error: reason }), undefined, post?.taint);
          return undefined;
        }
      }
      await channels.threads.update(channel.id, threadId, {
        sessions: { [bot.id]: made.sessionId },
        ...(predecessorId ? { sessionPredecessors: { [bot.id]: null } } : {}),
      });
      // 置き換えられた古い会話に印を残す（#261）。スレッドの参照先を先に書き換え、印は後（印だけが先に付いて参照先が古いままになると、bot が黙る）。
      // 古い会話は動いていないときだけここへ来る（choose が、動いている会話は残す）。動いているターンは終わるまで止めない。
      // 送り直しで外された会話（predecessor）も、ここで初めて新しい会話で置き換えた扱いにして鎖をつなぐ
      if (previous) {
        await updateSidecar(previous, (sb) => (supersededByOf(sb) === made.sessionId ? null : { ...sb, supersededBy: made.sessionId })).catch(() => {});
        // 古い会話に待っていた入力は、新しい会話へ移す（#523。上限での切り替え #250 と同じ扱い）。置き換えられた会話は投稿しないので、残すと返事が捨てられる
        await movePending(previous, made.sessionId).catch((e) => log('could not move the pending input to the new conversation:', errText(e)));
        host.sessionReplaced?.(previous, made.sessionId);
      }
      return made.sessionId;
    })().finally(() => creating.delete(key));
    creating.set(key, { work, approval, controller });
    return work;
  }

  /**
   * 1 体の bot を、この投稿で起こす（届ける前の出来事を保存してから配る）。届けたら { sessionId, itemId }、配らなかったら null。
   * heard: @ の無い人の投稿を、宛先でない bot に聞こえた投稿として届ける。休憩中なら知らせずに配らない。
   * talkingTo: 聞こえた投稿が誰との話の続きか（bot の id。自分なら残さない）
   * actor: 起きるターンの払い手（B1-3。null はオーナー）。呼び手が渡したもの（ターンの終わりの返事・返事の包みはそのターンの払い手、
   *   送信待ちの配り直しは積んだときの払い手、承認の後に起こす bot は承認待ちにしたときの払い手）が正。
   *   渡されなければ、人の投稿は書いた人から決め（オーナーでない人なら { uid, workspace }）、bot・AI の投稿は呼んだ会話の走っているターンの払い手を継ぐ。ルーティン・システムはオーナー
   */
  async function wake({ botId, channel, threadId, post, bySession = null, returnCallers = null, approved = false, heard = false, talkingTo = null, nextAction = false, mode = null, kind = null, routineId = null, replyFrom = null, fromChannelId = null, onApproval, onSession = null, actor = undefined }) {
    if (channel.kind === 'direct') return;
    const args = { botId, channel, threadId, post, bySession, returnCallers, approved, heard, talkingTo, nextAction, mode, kind, routineId, replyFrom, fromChannelId, onApproval, onSession, actor };
    let deferred = false;
    args.onRest = () => {
      deferred = true;
      if (post?.clientId) host.callTaskQueued?.(post, botId, null);
    };
    let result;
    try {
      result = await (bots.withActivity ? bots.withActivity(botId, () => wakeOwned(args)) : wakeOwned(args));
      return result;
    } finally {
      // untilApproval は先に返る。配達の成否は承認の返事まで待ってから通知する。
      if (!result?.itemId && !deferred && post?.clientId) host.callTaskRejected?.(post.id, botId);
    }
  }

  async function wakeOwned({ botId, channel, threadId, post, bySession, returnCallers, approved, heard, talkingTo, nextAction, mode, kind, routineId, replyFrom, fromChannelId, onApproval, onSession, actor, onRest }) {
    if (closed || !await allowed() || await threadStopped(channel.id, threadId)) return null;
    const bot = await getBot(botId);
    if (!bot) return null;
    const authorKind = post?.author?.kind;
    const payer = actor !== undefined ? actorFromArgs(actorArgs(actor))
      : authorKind === 'human' ? humanActor(post.author, channel)
        : authorKind === 'bot' || authorKind === 'agent' ? liveActorOf(bySession) : null;
    const paid = payer ? { actor: payer } : {};
    // 使用量の上限で休憩中なら、まず候補を見直す（使用量の読みが古いだけで解けることがある）。
    // 解けなければ @ は捨てずに送信待ちにする（休みが明けたら送る）。聞こえただけの投稿は知らせずに配らない
    if (resting.until(bot)) {
      if (heard) return null;
      // 見直している間に休みが明けていたら（restingWake が false）、積まずにそのまま会話へ配る（落とさない）
      if (!await recheckRest(bot, { refresh: true }) && await restingWake(bot, channel, threadId, post, paid)) {
        onRest();
        return null;
      }
    }
    const sessionBot = mode ? { ...bot, mode } : bot;
    const sessionId = await sessionFor({ bot: sessionBot, channel, threadId, post, bySession, ...(kind ? { kind } : {}), ...(routineId ? { routineId } : {}), onApproval });
    if (sessionId === undefined || closed || !await allowed() || await threadStopped(channel.id, threadId)) return null;
    if (sessionId && onSession && await onSession(sessionId) === false) return null;
    if (!sessionId) {
      if (!heard) {
        await limitReached({ botId, channelId: channel.id, threadId });
        if (await restingWake(bot, channel, threadId, post, { ...(replyFrom ? { replyFrom } : {}), ...(fromChannelId ? { fromChannelId } : {}), ...paid })) onRest();
      }
      return null;
    }
    if (!approved && (authorKind === 'bot' || authorKind === 'agent')) {
      const callerSessionId = bySession
        ?? (authorKind === 'bot' ? post.turn?.sessionId ?? null
          : post.author?.sessionId ?? null);
      const [targetHosts, callerHosts] = await Promise.all([
        readEffectiveChildHosts(sessionId),
        readEffectiveChildHosts(callerSessionId),
      ]);
      const hold = wakeHoldReason(false, targetHosts, callerHosts);
      if (hold) {
        rememberHeldActor(channel.id, post.id, botId, payer);   // 承認の後（wakePost）も、この払い手で起こす
        if (!returnCallers?.has(botId)) {
          await announceHeld(channel, post, botId, authorKind === 'bot' ? post.author.botId : null, hold);
        }
        return null;
      }
    }
    // 呼んだのが別の bot なら、この会話のターンが終わったときに返事を返す相手として残す（人・ルーティン・外から来た文には返さない）
    const caller = post.author?.kind === 'bot' && post.author.botId !== botId ? post.author.botId : null;
    const item = await inbox.add({ sessionId, botId, channelId: channel.id, threadId, postId: post.id, nextAction, ...paid, ...(caller ? { caller } : {}), ...(bySession ? { bySession } : {}), ...(replyFrom ? { reply: replyFrom } : {}), ...(heard ? { heard: true } : {}), ...(heard && talkingTo && talkingTo !== botId ? { heardTo: talkingTo } : {}) });
    if (item && post.clientId) host.callTaskQueued?.(post, botId, item.id);
    if (threadId) await bumpCalls(channel.id, threadId);
    await pump(sessionId);
    return { sessionId, itemId: item?.id ?? null };
  }

  // ------------------------------------------------------------ 配る

  function pump(sessionId) {
    const prev = pumps.get(sessionId) ?? Promise.resolve();
    const run = prev.then(() => pumpOnce(sessionId)).catch((e) => log('could not deliver:', errText(e)));
    pumps.set(sessionId, run);
    run.then(() => { if (pumps.get(sessionId) === run) pumps.delete(sessionId); });
    return run;
  }

  /**
   * 始められない理由（会話が塞がっている・更新のリース）が解けるまで、この会話の配りを持っておく。時間や回数では配り直さない。
   * 解けた出来事（onFree）で 1 回配る。seen は配りを試し始めたときの freed。試している間に解けていたら、持たずにすぐ配り直す
   */
  function hold(sessionId, seen) {
    if (closed) return;
    if (seen !== freed) { void pump(sessionId); return; }
    blocked.add(sessionId);
  }

  function deferForUpdate(sessionId, seen) {
    updateDeferred.add(sessionId);
    hold(sessionId, seen);
  }

  /**
   * 会話が空いた・更新のリースが解けた・送信待ちが落ち着いたなどの出来事（core/server.mjs が呼ぶ）。
   * 持っていた会話の配りを始める。sessionId を省くと、持っているすべて（更新のリースが解けたとき）
   */
  function onFree(sessionId) {
    if (closed) return;
    freed++;
    if (sessionId === undefined) { for (const id of [...blocked]) { blocked.delete(id); void pump(id); } return; }
    if (blocked.delete(sessionId)) void pump(sessionId);
  }

  async function pumpOnce(sessionId) {
    const seen = freed;
    if (closed || active.get(sessionId)?.ended || !await allowed()) return;
    const pending = await inbox.list({ sessionId, status: 'pending' });
    if (!pending.length) { updateDeferred.delete(sessionId); return; }
    // 置き換えられた会話（#261）は投稿しないので、待っている入力は今の会話へ回す（#523）
    const forward = await liveSessionOf(sessionId);
    if (forward !== sessionId) { await movePending(sessionId, forward); updateDeferred.delete(sessionId); void pump(forward); return; }
    // 止めたスレッドの出来事は捨てる
    const live = [];
    const dropped = [];
    for (const item of pending) ((enablement && item.at < enablement.since()) || await threadStopped(item.channelId, item.threadId) ? dropped : live).push(item);
    if (dropped.length) await discardPending(dropped.map((i) => i.id));
    // 起こさないリアクション（reaction.quiet）だけなら配らない。次に起きたときに一緒に渡す
    if (!live.some((i) => !i.reaction?.quiet)) { updateDeferred.delete(sessionId); return; }
    if (host.updating?.()) { deferForUpdate(sessionId, seen); return; }
    const turn = rt()?.turns?.get(sessionId);
    // 自分の心拍から起きた出来事（inner）は途中送信しない。走っているターンが終わってから、新しいターンで渡す
    if (turn || starting.has(sessionId)) { const steerable = live.filter((i) => !i.inner && !i.notice); return steerable.length ? steerAll(sessionId, steerable, turn) : undefined; }
    if (await host.noticeBlocked?.(sessionId)) { updateDeferred.delete(sessionId); hold(sessionId, seen); return; }
    return startTurn(sessionId, live, seen);
  }

  /** 走っているターンへ書き足す（Claude・Codex）。渡せなければ pending のまま、ターンの終わりにまとめて渡す（Antigravity・圧縮・人の送信待ち） */
  async function steerAll(sessionId, items, turn) {
    if (!turn) return;
    const rec = active.get(sessionId);
    if (!rec) return;                                           // ターンの記録ができる前（turnExtras の前）。ターンの終わりに渡す
    // 1 ターンの払い手は 1 人（B1-3）: 走っているターンと払い手の違う出来事は途中送信しない。pending のまま残し、ターンの終わりに別のターンで渡す。
    // 起こさないリアクション（quiet）は払い手を持たず、どのターンにも一緒に渡す
    const payer = turn.actor ?? rec.actor ?? null;
    items = items.filter((i) => i.reaction?.quiet || sameActor(i.actor ?? null, payer));
    if (!items.some((i) => !i.reaction?.quiet)) return;
    const target = await host.noticeTarget?.(sessionId);
    if (!target) return;
    // 始めの投稿が「渡った」と確かめられる前は、始めの投稿の文脈（rec.cursor）を基準にする（commit が同じ値を書く）
    const stored = await sidecarOf(sessionId);
    const sb = stored && !rec.committed ? { ...stored, postCursor: rec.cursor ?? stored.postCursor ?? null, changesAt: rec.changesAt ?? stored.changesAt } : stored;
    for (const group of groupByThread(items)) {
      const channel = await channels.get({ channelId: group[0].channelId }).catch(() => null);
      if (!channel) { await discardPending(group.map((i) => i.id)); continue; }
      const ids = group.map((i) => i.id);
      const built = await buildPrompt({ sessionId, sb, channel, threadId: group[0].threadId, items: group, lng: await lngOf(sessionId) });
      if (!built.triggers.length && !built.reactions) { await discardPending(ids); continue; }
      // Pleiad Agent の途中送信は添付を受けない（core/backends/pleiad-agent.mjs が添付つきを断る）。本文の [添付] パスの行は残すので、そこは今までどおりパスで渡す
      const steerAttachments = target.control?.steerAttachments === false ? [] : built.attachments;
      const message = { id: `channel-${group[0].id}`, args: { prompt: built.prompt, ...(steerAttachments.length ? { attachments: steerAttachments } : {}) } };
      const confirms = Boolean(target.control?.steerConfirms);
      await inbox.mark(ids, 'delivering');
      const callers = callersOf(group);
      const suggestionRequest = rec.channelId === channel.id && rec.threadId === (group[0].threadId ?? null) ? built.suggestionRequest : null;
      if (confirms) {
        liveSteers.set(message.id, { sessionId, ids, text: built.prompt, attachments: steerAttachments, cursor: built.cursor, changesAt: built.changesAt, callers, suggestionRequest });
        turn.control?.touch?.();
      }
      // 人がこのスレッドへ投稿した（聞こえただけでない）: 今の投稿をそこまでで確定し、続きは人の投稿の下の新しい投稿に出す。
      // 読まれる前に書かれた文も新しい投稿に入るよう、渡す前に区切る。前の投稿の @ は、確定したそのときに解く（返事の終わりを待たない）
      const manual = humanPostIn(group, built.triggers);
      if (manual && rec.threadId && rec.channelId === channel.id && (rec.threadId ?? null) === (group[0].threadId ?? null)) {
        const woke = await splitPost(rec).catch((e) => { log('could not split the turn post:', errText(e)); return null; });
        // 待たずに起こす（呼び合いが同時に起きても、この会話の配りが相手の配りを待って止まらない）。
        // 流した配りは rec に持ち、ターンの終わりの returnReply が、まだ空の explicitMentions で判断しないようにする（onTurnEnd）
        if (woke) {
          const routed = Promise.resolve().then(async () => {
            const res = await route(woke, channel, { bySession: rec.sessionId, actor: rec.actor ?? null, ...(rec.callers.size ? { returnCallers: new Set(rec.callers.keys()) } : {}) });
            for (const m of res?.woken ?? []) rec.explicitMentions.add(m);
          }).catch((e) => log('could not handle an @ in a reply:', errText(e)));
          (rec.pendingRoutes ??= new Set()).add(routed);
          routed.then(() => rec.pendingRoutes.delete(routed));
        }
      }
      let accepted = false;
      try {
        if (await allowed() && enablement?.enabled() !== false && rec.generation === enablement?.generation()) {
          if (manual) enablement?.promote(sessionId);
          accepted = await target.control.steer(message);
        }
      }
      catch (e) {
        liveSteers.delete(message.id);
        await inbox.mark(ids, 'unknown', { error: errText(e) });   // 結果不明。自動では送り直さない（と同じ）
        continue;
      }
      if (!accepted) { liveSteers.delete(message.id); await inbox.mark(ids, 'pending'); return; }
      if (!confirms) await steered(sessionId, ids, built.prompt, built.cursor, callers, { suggestionRequest, steerKey: message.id, attachments: steerAttachments, changesAt: built.changesAt });
    }
  }

  /** この出来事を起こした bot（呼んだ側）。bot ごとに最初の 1 件 */
  const callersOf = (items) => [...new Map(items.filter((i) => i.caller).map((i) => [i.caller, { botId: i.caller, postId: i.postId }])).values()];
  /** 渡す出来事の中に、人が書いた投稿（聞こえただけのもの・リアクション・自分の心拍の出来事を除く）があるか。途中送信で投稿を分けるかの判断 */
  const humanPostIn = (items, posts) => posts.some((p) => p.author?.kind === 'human' && items.some((i) => i.postId === p.id && !i.heard && !i.reaction && !i.inner));
  const groupByThread = (items) => {
    const groups = new Map();
    for (const i of items) { const k = `${i.channelId}/${i.threadId ?? ''}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); }
    return [...groups.values()];
  };
  const lngOf = async (sessionId) => (await Promise.resolve(host.agentLocaleFor?.(sessionId)).catch(() => null)) ?? locale();

  /** 途中送信が渡った: 渡した印を残し、会話の画面へ出す */
  async function steered(sessionId, ids, text, cursor, callers = [], { replay = false, suggestionRequest = null, steerKey = null, attachments = [], changesAt = null } = {}) {
    // ターンの終わり（afterResult）の presentWrites の待ちに間に合うよう、最初の await より前に添付の書き出しを始める
    const present = !replay && steerKey && attachments?.length
      ? Promise.resolve(host.presentSteeredAttachments?.(sessionId, { key: steerKey, prompt: text, attachments })).catch((e) => log('could not present steered attachments:', errText(e)))
      : null;
    const rec = active.get(sessionId);
    if (rec && !rec.ended) {
      rec.steeredIds ??= [];
      rec.steeredIds.push(...ids);
      host.callTaskState?.(ids, 'working');
      rec.receivedSteer = true;
      rec.suggestionRequest = suggestionRequest;
    }
    await inbox.mark(ids, 'sent');
    if (rec && !rec.committed && cursor) rec.cursor = cursor;
    if (rec && !rec.committed && changesAt) rec.changesAt = changesAt;
    if (rec) for (const c of callers) rec.callers.set(c.botId, c);   // 渡った呼び出しの返事も、このターンの終わりに返す
    if (cursor || changesAt) await updateSidecar(sessionId, (sb) => ({ ...sb, ...(cursor ? { postCursor: cursor } : {}), ...(changesAt ? { changesAt } : {}) }));
    rt()?.turns?.get(sessionId)?.control?.touch?.();
    if (!replay) host.emitSession?.(sessionId, { type: 'channelEvent', rows: channelEventRows(text) });
    if (present) await present;
  }

  /** 心拍から積まれた引き継ぎを実行する直前に、その後 bot が返事を出していれば捨てる（捨てたことは思考の流れに残す） */
  async function discardAnsweredPulseHandoffs(items) {
    const pulseItems = items.filter((item) => item.inner && item.inner.kind !== 'wake');
    if (!pulseItems.length) return items;
    const dropped = new Set();
    for (const item of pulseItems) {
      const page = await channels.read({ channelId: item.channelId, ...(item.threadId ? { threadId: item.threadId } : {}), limit: 100 }).catch(() => null);
      const answered = (page?.posts ?? []).some((post) => (post.completedAt ?? post.at) > (item.inner.createdAt ?? item.at)
        && !post.deletedAt && !post.withdrawnAt && !['working', 'waiting', 'failed'].includes(post.state)
        && post.author?.kind === 'bot' && post.author.botId === item.botId && post.text?.trim());
      if (!answered) continue;
      dropped.add(item.id);
      brain?.append(item.botId, { kind: 'quiet', refs: item.inner.actSeq ? [String(item.inner.actSeq)] : [], taint: item.inner.taint ?? null,
        meta: { reason: 'handoffAnswered', channelId: item.channelId, threadId: item.threadId ?? null, workNotesVersion: WORK_NOTES_VERSION } });
    }
    if (dropped.size) await inbox.remove([...dropped]);
    return items.filter((item) => !dropped.has(item.id));
  }

  /** 新しいターンで渡す */
  async function startTurn(sessionId, items, seen = freed) {
    if (!await allowed()) return;
    items = await discardAnsweredPulseHandoffs(items);
    if (!items.some((item) => !item.reaction?.quiet)) { updateDeferred.delete(sessionId); return; }
    // 1 ターンの払い手は 1 人（B1-3）: 先に積まれた（起こす）出来事の払い手でこのターンを始め、払い手の違う出来事は pending のまま次のターンへ回す
    // （このターンの終わり・始められなかったときに、もう一度配る）。起こさないリアクション（quiet）は払い手を持たず、このターンに一緒に渡す
    const payer = items.find((i) => !i.reaction?.quiet)?.actor ?? null;
    items = items.filter((i) => i.reaction?.quiet || sameActor(i.actor ?? null, payer));
    const generation = enablement?.generation();
    const sb = await sidecarOf(sessionId);
    const channel = sb ? await channels.get({ channelId: items[0].channelId }).catch(() => null) : null;
    if (!channel || channel.archivedAt) {
      updateDeferred.delete(sessionId);
      await discardPending(items.map((i) => i.id));   // アーカイブされたチャンネルには、ターンの投稿も作れない
      return;
    }
    const threadId = items[0].threadId;
    try {
      await sanitizeReservedCwd(sessionId, sb, threadId);
    } catch (err) {
      // 確かめ直しで投げても、ターンは止めない（人の投稿が受け取られないまま残る）。予約は使わず、今のフォルダーのまま動かす（閉じる側）。
      // 打ち消しも失敗したときは、prepareTurn の確かめ（reservedCwdFor）がもう一度落とす
      log('could not re-check the reserved folder; running in the current folder:', errText(err));
      await dropReservedCwd(sessionId).catch(e => log('could not drop the reserved folder:', errText(e)));
    }
    const lng = await lngOf(sessionId);
    const built = await buildPrompt({ sessionId, sb, channel, threadId, items, lng });
    const ids = items.map((i) => i.id);
    if (!built.triggers.length && !built.inner && !built.reactions && !built.notices) { updateDeferred.delete(sessionId); await discardPending(ids); return; }
    // 配達中の印を保存してから、サーバーがターンを確保するまで更新のリースを取らせない
    const release = host.reserveBotStart ? host.reserveBotStart() : () => {};
    if (!release) { deferForUpdate(sessionId, seen); return; }
    try {
      await inbox.mark(ids, 'delivering');
      starting.set(sessionId, { seen, inner: built.inner, heardOnly: built.heardOnly, addressed: built.addressed, suggestionRequest: built.suggestionRequest, itemIds: ids, payloadNotes: built.payloadNotes, incomingText: built.incomingText, humanText: built.humanText, cursor: built.cursor, changesAt: built.changesAt, channelId: channel.id, threadId, botId: items[0].botId, startedAt: now(), taint: sb.taint, callers: callersOf(items), actor: payer, retry: retryOfItems(items) });
      refreshThread(channel.id, threadId);
      const key = threadKeyOf(channel.id, threadId);
      // 待たない（ターンが終わるまで返らない）。始められなかったときだけここで片付ける。
      // 払い手はサーバーの中だけの引数（actorUid・actorWorkspace）で渡す。画面の ops からは渡せない（prepareTurn が turn.actor と sharedTurns に載せる）。
      // actorDecided: オーナーのターンでも会話の「最後にターンを始めた人」を書き直す（前のメンバーの払い手を後の内部のターンへ引き継がない）
      Promise.resolve(host.runTurn({ sessionId, prompt: built.prompt, ...actorArgs(payer), ...(built.attachments.length ? { attachments: built.attachments } : {}) }, () => {}, {
        internal: true, actorDecided: true, manualBot: humanPostIn(items, built.triggers),
        canStart: () => generation === enablement?.generation() && !(key && stoppedKeys.has(key)),
      }))
        .then((result) => notStarted(sessionId, ids, result), (err) => notStarted(sessionId, ids, 'error', err));
    } catch (e) {
      updateDeferred.delete(sessionId);
      throw e;
    } finally { release(); }
  }

  /** runTurn が返った。ターンが始まらなかった（相手が忙しい・止めた・失敗）ものを片付ける */
  async function notStarted(sessionId, ids, result, err) {
    const pre = starting.get(sessionId);
    if (!pre || pre.itemIds !== ids) {
      // ターンの記録ができた（turnExtras が受け取った）後に、始まらずに戻された（canInvoke・requeue）。終わりは onTurnEnd へ届かないので、ここで片付ける
      const rec = active.get(sessionId);
      if (result === 'requeue' && rec && !rec.ended && !rec.committed && rec.itemIds === ids) {
        try { await abandon(rec, { requeue: true }); hold(sessionId, rec.seen); } catch (e) { log('could not clean up a requeued turn:', errText(e)); }
      }
      return;
    }
    starting.delete(sessionId);
    updateDeferred.delete(sessionId);
    try {
      if (result !== 'requeue') host.callTaskState?.(ids, 'failed');
      if (result === 'requeue') { await inbox.mark(ids, 'pending'); hold(sessionId, pre.seen); }
      else if (result === 'cancelled') await inbox.remove(ids);
      else {
        const reason = pre.error ?? (err ? errText(err) : agentT(locale(), 'ui:chat.sys.unknownReason'));
        await host.recordStartFailure?.(sessionId, reason, { notify: !pre.error });
        await inbox.mark(ids, 'unknown', { error: reason });
        const failedKey = threadKeyOf(pre.channelId, pre.threadId);
        if (failedKey) { failedKeys.add(failedKey); failedAuth.delete(failedKey); }
        // 始められなかった失敗も、返事の場所に出す（ターンの投稿の「✕ 失敗」。理由は failure）
        const failed = await channels.post({ channelId: pre.channelId, threadId: pre.threadId, text: agentT(locale(), 'channel.turn.failed', { error: reason }), state: 'failed', taint: pre.taint,
          turn: turnOf(pre.botId, sessionId, await runOf(sessionId), pre.actor, pre.retry), failure: oneLine(reason, 300), mentions: [], new: true }, botAuthor(pre.botId)).catch((e) => { log('could not write the failed reply:', errText(e)); return null; });
        if (!failed) await systemPost(pre.channelId, pre.threadId, agentT(locale(), 'channel.turn.failed', { error: reason }), undefined, pre.taint);
      }
      // 始められない間にたまった出来事（途中送信できず pending のまま）を取り残さない。始められなかった出来事は結果不明（unknown）にして送り直さないので、
      // 配るのはたまった分だけ。失敗が続いても、回数で諦めずに（失敗のたびにその分が消えるので、新しい出来事が来ない限り続かない）
      if (result !== 'requeue' && (await inbox.list({ sessionId, status: 'pending' })).length) void pump(sessionId);
    } catch (e) { log('could not clean up a turn that did not start:', errText(e)); }
    await refreshThread(pre.channelId, pre.threadId);
    // 始まらなかった（戻して後で始めるときを除く）: 返事を待たせていた聞こえた投稿は、待たずに届ける
    if (result !== 'requeue') await releaseFollowers(sessionId).catch((e) => log('could not deliver a heard post:', errText(e)));
  }

  const systemPost = (channelId, threadId, text, state, taint, notice) => channels.post({ channelId, threadId, text, ...(state ? { state } : {}), ...(taint ? { taint } : {}), ...(notice ? { notice } : {}) }, { kind: 'system' }).catch((e) => log('could not write a system post:', errText(e)));

  // ------------------------------------------------------------ 返答を書いた動かし方（承認済み 2026-12-01）

  /** 動かし方の写し（backend・model・account）。互換の接続先の会話は account を持たない。backend が無ければ空 */
  const runShape = ({ backend, model, account, endpoint }) => (backend ? { backend, ...(model ? { model } : {}), ...(!endpoint && account ? { account } : {}) } : {});
  /** 会話（sessionId）の今の設定。ターンが始まる前の失敗の投稿と、替わった先の知らせに使う。読めなければ空 */
  async function runOf(sessionId) {
    const meta = sessionId ? await host.store?.get?.(sessionId).catch(() => null) : null;
    return runShape({ backend: meta?.backend, model: meta?.model, account: meta?.claudeAccount, endpoint: meta?.compatEndpoint });
  }
  /** 平文の知らせの名前: モデルがあればモデル（画面はモデルの表示名・ロゴに描き直す）、無ければエージェントの名前 */
  const runLabel = (run, { agent = false } = {}) => (!agent && run?.model) || host.getBackend?.(run?.backend)?.label || run?.backend || '';
  /**
   * ログイン切れの接続先（Post.notice・失敗の文面・機械が読む記録に載せる）。{ backend, account（id。'' はログイン中のアカウント）, name（表示名） }。
   * name はサーバーが添えた名前 → アカウントの一覧の登録名 → メール → 「ログイン中のアカウント」の順
   */
  async function loginExpiredOf(failure, lng) {
    const backend = String(failure?.backend ?? '');
    const auth = failure?.auth ?? {};
    const account = typeof auth.accountId === 'string' ? auth.accountId : '';
    let name = typeof auth.name === 'string' && auth.name ? auth.name : '';
    if (!name && account && host.accountRows) {
      const b = host.getBackend?.(backend);
      const rows = b ? await host.accountRows(b).catch(() => []) : [];
      name = rows.find(row => row.id === account)?.name ?? '';
    }
    if (!name) name = (typeof auth.email === 'string' && auth.email) || agentT(lng, 'channel.resting.loginAccount');
    return { backend, account, name };
  }

  // ------------------------------------------------------------ 休憩中（使用量の上限）

  const botLabel = (bot) => `${bot?.icon ?? ''} ${bot?.name ?? ''}`.trim();
  /** 解除の時刻: 今日なら「14:20」、別の日なら「10/5 14:20」 */
  const whenOf = (ms) => {
    const d = new Date(ms), hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return d.toDateString() === new Date(now()).toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
  };

  /**
   * 休憩中の bot に届いたものを、捨てずに送信待ちにする（休みが明けたら配る）。
   * 休んでいなければ false。その場所は「再開しました」を出す場所として覚える（知らせは出さない）
   */
  async function restingWake(bot, channel, threadId, post = null, extra = {}) {
    const until = resting.until(bot);
    if (!until) return false;
    resting.noticeOnce(bot, `${channel.id}/${threadId ?? ''}`);
    if (post?.id) resting.queue({ botId: bot.id, channelId: channel.id, threadId: threadId ?? null, postId: post.id, ...extra });
    return true;
  }

  /**
   * ターンが使用量の上限で断られた: このスレッド（DM）に「上限で断られました（解除の目安）」と知らせる。休ませない（次の @ はまた送る。応急の直し 2026-12-17）。
   * 解除の目安はこのターンが告げた時刻（分からなければ時刻なし）。聞こえた投稿だけで起きたターンは知らせない
   */
  async function limitReached(rec, resetsAt) {
    if (rec.heardOnly) return;
    const bot = await getBot(rec.botId);
    if (!bot) return;
    const at = Number.isFinite(resetsAt) && resetsAt > now() ? resetsAt : null;
    await systemPost(rec.channelId, rec.threadId, at
      ? agentT(locale(), 'channel.resting.limited', { bot: botLabel(bot), time: whenOf(at) })
      : agentT(locale(), 'channel.resting.limitedNoTime', { bot: botLabel(bot) }));
  }

  /** 休み始めた・休み終えた: 画面を描き直させ、休みが明けていれば送信待ちを配る */
  async function restingChanged(botId) {
    try {
      for (const bot of await bots.list()) if (resting.key(bot) === botId) emit({ type: 'botsChanged', bot: { ...bot, restingUntil: resting.until(bot) } });
    } catch (e) { log('could not announce a resting bot:', errText(e)); }
    void wakeWaiting(botId);
    // 休みで待たせていた完了通知・sessions.send を、サーバーが配り直す（休みが明けたとき）
    try { host.restingChanged?.(botId); } catch (e) { log('could not redeliver after a rest change:', errText(e)); }
  }

  /** 送信待ちの配りを bot ごとに 1 本ずつ */
  const waitingChains = new Map();
  function wakeWaiting(botId) {
    const prev = waitingChains.get(botId) ?? Promise.resolve();
    const run = prev.then(() => deliverWaiting(botId)).catch((e) => log('could not send a waiting post:', errText(e)))
      .finally(() => { if (waitingChains.get(botId) === run) waitingChains.delete(botId); });
    waitingChains.set(botId, run);
    return run;
  }

  /** 休みが明けていたら、送信待ちを元の場所へ配り直す（まだ休んでいれば何もしない）。明けた場所には「再開しました」を 1 行ずつ出す */
  async function deliverWaiting(botId) {
    const bot = await getBot(botId);
    if (!bot) return;
    if (resting.until(bot)) return;
    // 終了中の wake は黙って捨てる。送信待ちに残して、次に見直すとき（起動）に配る。
    // bot を無効にしている間の分は捨てる（受け取り箱が、無効にする前の依頼を配らないのと同じ）
    if (closed) return;
    const items = resting.waiting({ botId });
    for (const place of resting.endedPlaces(bot)) {
      const [channelId, threadId = ''] = place.split('/');
      if (channelId) await systemPost(channelId, threadId || null, agentT(locale(), 'channel.resting.resumed', { bot: botLabel(bot) }));
    }
    for (const item of items) {
      // 配る直前に 1 件ずつ外す（途中で終了しても、まだ配っていない分は残る）
      if (closed) return;
      if (!resting.unqueue([item.id]).length) continue;
      const post = await channels.getPost({ channelId: item.fromChannelId ?? item.channelId, postId: item.postId }).catch(() => null);
      const channel = await channels.get({ channelId: item.channelId }).catch(() => null);
      if (!post || post.deletedAt || !channel || channel.archivedAt) {
        host.callTaskRejected?.(item.postId, botId);
        continue;
      }
      // 払い手は積んだときのもの（item.actor が正。人の投稿でも、書いた人やオーナーの今の値から決め直さない）
      await wake({ botId: item.botId, channel, threadId: item.threadId, post, actor: item.actor ?? null,
        ...(item.replyFrom ? { replyFrom: item.replyFrom } : {}), ...(item.fromChannelId ? { fromChannelId: item.fromChannelId } : {}) });
    }
  }

  /**
   * 休み中の bot の候補を見直す。refresh なら使用量を取り直してから見る。
   * 使える候補があれば休みを解いて true（keep なら解かずに残す）。使用量を読めない候補しか無く tryUnreadable なら、そこで 1 回試すために解く
   */
  async function recheckRest(bot, { tryUnreadable = false, refresh = false, keep = false } = {}) {
    if (refresh && host?.refreshBotRouting) { try { await host.refreshBotRouting(); } catch {} }
    const next = host?.botSlots?.next ? await host.botSlots.next(bot).catch(() => null) : null;
    if (!next) return false;
    if (next.target) {
      if (keep) return false;
      resting.clear(bot);
      return true;
    }
    if (tryUnreadable && next.unknown) {
      resting.clear(bot);
      return true;
    }
    if (next.until != null) resting.setUntil(bot, next.until);
    return false;
  }

  /** 休んでいる bot すべてを見直す（起動のとき・使用量を読み直したとき） */
  async function recheckResting({ refresh = false, keep = false } = {}) {
    const ids = new Set(resting.waiting().map((w) => w.botId));
    for (const { botId } of resting.entries()) {
      ids.add(botId);
      const bot = await getBot(botId);
      if (bot) await recheckRest(bot, { refresh, keep });
    }
    for (const botId of ids) {
      const bot = await getBot(botId);
      if (bot && !resting.until(bot)) void wakeWaiting(botId);
    }
  }

  /** 人の操作（［再開］）: 使用量を読み直して候補を見直し、使えれば休みを解いて送信待ちを送る */
  async function wakeBot(botId) {
    const bot = await getBot(botId);
    if (!bot) return { woke: false, restingUntil: null };
    if (!resting.until(bot)) return { woke: true, restingUntil: null };
    const freed = await recheckRest(bot, { tryUnreadable: true, refresh: true });
    if (freed) void wakeWaiting(botId);
    return { woke: Boolean(freed), restingUntil: resting.until(bot) };
  }

  // ------------------------------------------------------------ ターン

  /**
   * 置き換えられた会話か（#261）。sidecar `bot` に supersededBy があり、スレッドの参照先（sessions[bot]）が別の会話なら superseded。
   * スレッドがこの会話を指しているなら印は古い（スレッドが正）ので、印を外して superseded: false にする。
   * ターンの始まり（turnExtras）・起動で付け直すターン（restoreTurn）・明示の channels.post（supersededThread）が、この同じ判定を使う。
   * current は、今のスレッドの会話（スレッドの参照先。読めなければ supersededBy の鎖の末尾）
   */
  async function supersededState(sessionId, sb, botId) {
    if (!sessionId || !supersededByOf(sb) || !sb.channelId || !sb.threadId) return { superseded: false, current: null };
    const threadCurrent = (await channels.threads.get(sb.channelId, sb.threadId).catch(() => null))?.sessions?.[botId ?? sb.botId] ?? null;
    if (threadCurrent === sessionId) {
      await updateSidecar(sessionId, (cur) => { if (!supersededByOf(cur)) return null; const next = { ...cur }; delete next.supersededBy; return next; });
      return { superseded: false, current: sessionId };
    }
    return { superseded: true, current: threadCurrent ?? await currentSessionOf(sessionId, readSidecar) };
  }

  /**
   * 入力を渡す先の会話（#523）。置き換えられた会話（supersededState）なら、今の会話（スレッドの参照先。読めなければ鎖の末尾）。そうでなければ sessionId 自身。
   * 今の会話が、同じ bot・同じチャンネルとスレッドの会話であるときだけ回す（違えば回さない）
   */
  async function liveSessionOf(sessionId) {
    const sb = await sidecarOf(sessionId);
    const { superseded, current } = await supersededState(sessionId, sb, sb?.botId);
    if (!superseded || !current || current === sessionId) return sessionId;
    const next = await sidecarOf(current);
    return next && next.botId === sb.botId && next.channelId === sb.channelId && next.threadId === sb.threadId ? current : sessionId;
  }

  /** 会話の送信待ち（pending）の入力を、別の会話へ移す。移した件数を返す（上限での切り替え #250・sessionFor の切り替え #523・置き換えられた会話の入力の回し直し） */
  async function movePending(fromSession, toSession) {
    const queued = await inbox.list({ sessionId: fromSession, status: 'pending' });
    if (queued.length) await inbox.mark(queued.map((i) => i.id), 'pending', { sessionId: toSession });
    return queued.length;
  }

  async function turnExtras(turn) {
    const none = { botInstructions: null, notes: [] };
    const sessionId = turn?.info?.sessionId;
    if (!sessionId || turn.compactTrigger) return none;
    const sb = await sidecarOf(sessionId);
    if (!sb) return none;
    // 心拍の安いモデルの隠れた会話は、末尾の文脈も投稿も作らない（人格は bots の turnSetup が足す）
    if (sb.kind === 'pulse') return none;
    const bot = await getBot(sb.botId);
    if (!bot) return none;
    if (!sb.taint && sb.threadId && sb.channelId) {
      const root = await channels.getPost({ channelId: sb.channelId, postId: sb.threadId });
      if (root?.taint === 'webhook') {
        sb.taint = 'webhook';
        await updateSidecar(sessionId, (cur) => ({ ...cur, taint: 'webhook' }));
      }
    }
    // 置き換えられた会話（#261。sessionFor が supersededBy を残した会話）: スレッドの参照先は別の会話にある。このターンはスレッドへ投稿せず、参照先も書き換えない
    // （会話の中だけで動く。履歴は読める）。スレッドがこの会話を指しているなら印は古い（スレッドが正）ので、印を外してふつうに動く（supersededState）
    const { superseded } = await supersededState(sessionId, sb, bot.id);
    const pre = starting.get(sessionId);
    if (pre) starting.delete(sessionId);
    // 前のターンの記録が残っている（始まらずに戻された・終わりが届かなかった）。作業中の印を外す
    const old = active.get(sessionId);
    if (old && !old.ended) await abandon(old);
    const channelId = sb.channelId ?? (sb.kind === 'dm' ? bot.dmChannelId : null);
    const rec = {
      sessionId, generation: enablement?.generation(), botId: bot.id, kind: sb.kind, channelId, threadId: sb.threadId ?? null, taint: sb.taint ?? pre?.inner?.taint ?? undefined, postId: null, postReady: null,
      startedAt: pre?.startedAt ?? turn.startedAtMs ?? now(),
      // このターンが実際に使う backend・model・account（返答の投稿の turn に書く。承認済み 2026-12-01）。上限で替わった後は、替わった先になる
      run: runShape(turn.info ?? {}),
      // 自分の心拍から起きたターン（inner: 結果の行の印）と、心拍が動いている bot か（呼ばれたターンの後にも流れへ 1 行足す）
      inner: pre?.inner ?? null, pulseBot: Boolean(brain && bot.pulse?.on), heardOnly: Boolean(pre?.heardOnly),
      suggestionRequest: pre?.suggestionRequest ?? null, superseded,
      seen: pre?.seen, itemIds: pre?.itemIds ?? [], piggybacked: false, cursor: pre?.cursor ?? null, changesAt: pre?.changesAt ?? null, tail: null, callers: new Map((pre?.callers ?? []).map((c) => [c.botId, c])), retry: pre?.retry ?? { kind: 'continue' },
      // このターンの払い手（B1-3）。サーバーが載せた turn.actor が正。届いていなければ始めたときの払い手。返事の @・返事の包みで起こす bot のターンが継ぐ
      actor: turn.actor ?? pre?.actor ?? null,
      // 宛先の投稿で起きたのでないターンは、見せるもの（文・提示・承認待ち）ができるまでターンの投稿（「…」）を作らない。黙って終えたら何も残らない。
      // 聞こえた投稿だけ・リアクションだけ・心拍の引き継ぎや予約した起こし（inner）で起きたターンと、
      // Pleiad が内部で始めたターン（pre の無い userInitiated: false。子の完了の知らせ・上限でモデルを切り替えた続き・設定の切り替えの続き）。
      // 人が会話の画面から書いたターン（userInitiated）と、呼び出しの印の無い古い呼び方は、これまでどおり始まりに作る。
      // routing の候補で動く会話も同じ（#246。@ で呼ばれたのに「考えている」が出なかった）。上限で本文を出さずに替えるときは onTurnEnd が仮投稿を取り下げる
      deferPost: !superseded && Boolean(channelId && POST_KINDS.has(sb.kind) && (sb.kind === 'dm' || sb.threadId))
        && (pre ? !pre.addressed : turn.userInitiated === false),
      cur: '', last: '', parts: [], sawText: false, presents: [],
      // bot が channels.post で自分のスレッドへ書いた（spoke）・そのうち最初の 1 件がターンの投稿に入った（filled）・2 件目からの新しい投稿の最後（explicit）
      spoke: false, filled: false, explicit: null, explicitMentions: new Set(), waiting: new Set(),
      // 途中送信で確定した前の投稿の返事（最後の投稿に返事が無いとき、呼んだ bot へ返す返事になる）
      priorReply: null,
      state: 'working', postedState: 'working', lastWritten: PLACEHOLDER, botControlled: false, error: null,
      committed: false, compactedDuring: false, ended: false, stopped: false, receivedSteer: false, abandoned: false,
      timer: null, lastFlush: 0, dirty: false, chain: Promise.resolve(),
    };
    active.set(sessionId, rec);
    host.callTaskState?.(rec.itemIds, 'working');
    if (pre) updateDeferred.delete(sessionId);
    const key = threadKeyOf(channelId, rec.threadId);
    if (key && !superseded) { failedKeys.delete(key); failedAuth.delete(key); }
    // 止めたスレッドの、自分が始めたターンは始めない（canStart と turnExtras の間に止められたとき）
    if (pre && key && stoppedKeys.has(key)) { rec.stopped = true; host.abortSessions?.({ sessionId, reason: 'user' }).catch(() => {}); }
    let notes = [];
    let budgetIncluded = false;   // 実行の予算の行を、末尾の文脈に入れたか（入れていなければサーバーが別に足す）
    // 組み込みの bot（bot なし）は記憶もスレッドの申し送りも持たない
    if (!bot.plain) {
      try {
        // 作業場所は会話の cwd（このターンの cwd。無ければ保存済みの会話の cwd）。無い会話は「この作業場所で」の記憶を受けない
        let cwd = turn.info?.cwd ?? null;
        if (!cwd) { try { cwd = (await host.store.get(sessionId))?.cwd ?? null; } catch { /* 読めなければ作業場所なし */ } }
        // 人の発言（チャンネルの人の投稿。会話の画面から人が書いたターンは、その本文）に関係する記憶を 3 件まで足す
        // チャンネルの配送（pre）があればその人の投稿。無ければ、人が会話の画面から書いたターンの本文（Pleiad の内部のターン・代理送信・
        // Pleiad が人の代わりに送る定型文（Chrome を戻した続き・再開。notTyped）は空）。長い本文は先頭と末尾を渡す（末尾の質問に出る語を落とさない）
        const typed = turn.userInitiated !== false && !turn.notTyped ? turn.stream?.user : null;
        const typedText = !pre && typed && !typed.sentBy && !typed.sentByHandoff && !typed.sentByResume && typeof typed.text === 'string' ? headAndTail(typed.text, TYPED_TEXT_EDGE) : '';
        // 実行の予算の 1 行（サーバーがターンに載せる。core/execution-budget.mjs）は、末尾の時刻の行の代わりにここへ入れる（1 つにまとめる）
        const budget = turn.executionBudgetLine || null;
        const tail = await memory.turnContext({ bot, session: sb, sessionId, channelId, cwd, locale: turn.agentLocale, text: pre ? pre.humanText ?? '' : typedText, ...(budget ? { budget } : {}) });
        rec.tail = tail;
        notes = tail.notes ?? [];
        budgetIncluded = Boolean(budget);
      } catch (e) { log('could not build the turn tail:', errText(e)); }
    }
    // 指示が会話の始めにしか効かないエージェント（traits.instructionsAtStart。Antigravity は、会話を続けるときに人格（エージェント定義）を
    // 渡し直しても、最初の指示のまま動く。実機の確認。2026-10-03）。Claude も、最初のターンの system prompt を CLI が記録して使い回すので同じ
    // 人格を直した後の最初のターンに、新しい人格を末尾の文脈として渡す（会話の始めに渡した人格はこれに置き換わる）。
    // 会話が最後に受け取った人格のハッシュは、渡った（commit）ときに sidecar へ残す
    try {
      const meta = await host.store.get(sessionId);
      const text = meta?.backend && bots.instructionsAtStart?.(meta.backend) ? bots.instructions?.(bot, turn.agentLocale ?? meta.agentLocale ?? locale()) : null;
      if (text) {
        rec.personaKey = crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
        if (sb.personaKey && sb.personaKey !== rec.personaKey) notes = [turnContextEnvelope(agentT(turn.agentLocale ?? meta.agentLocale ?? locale(), 'channel.personaUpdated', { persona: text })), ...notes];
      }
    } catch (e) { log('could not check the persona of a conversation:', errText(e)); }
    if (!rec.inner && host.todos) {
      try {
        const { items } = host.todos.list(todoScopeOf(sessionId, sb));
        const { text, versions } = todoContext({ items, locale: turn.agentLocale ?? locale(), previous: sb.snapshotDue ? {} : sb.todoVersions,
          wrap: body => innerEnvelope({ kind: 'tail', at: stamp(now()) }, body) });
        rec.todoVersions = versions;
        if (text) notes = [...notes, text];
      } catch (e) { log('could not build the ToDo context:', errText(e)); }
      // 同じ bot のほかのスレッド・DM の作業（自分の作業）と、bot の ToDo（全スレッド共通）。会話の ToDo と同じ差分で渡す
      if (!bot.plain && isThreadOrDmConversation(sb)) {
        const lng = turn.agentLocale ?? locale();
        const wrap = (body) => innerEnvelope({ kind: 'tail', at: stamp(now()) }, body);
        try {
          const { items } = host.todos.list({ kind: 'bot', id: bot.id });
          const { text, versions } = todoContext({ items, locale: lng, previous: sb.snapshotDue ? {} : sb.botTodoVersions, wrap, title: agentT(lng, 'channel.otherThreads.botTodo') });
          rec.botTodoVersions = versions;
          if (text) notes = [...notes, text];
        } catch (e) { log('could not build the bot ToDo context:', errText(e)); }
        try {
          let cwd = turn.info?.cwd ?? null;
          if (!cwd) { try { cwd = (await host.store.get(sessionId))?.cwd ?? null; } catch { /* 読めなければ作業場所なし */ } }
          const rows = await collectRows({ bot, sessionId, cwd, channels, host, now: now(), runningOf: (sid) => { const r = active.get(sid); return Boolean(r && !r.ended); } });
          const { text, versions } = otherThreadsContext({ rows, previous: sb.snapshotDue ? {} : sb.otherThreadsVersions, locale: lng, now: now(), wrap });
          rec.otherThreadsVersions = versions;
          if (text) notes = [...notes, text];
        } catch (e) { log('could not build the other threads context:', errText(e)); }
      }
    }
    // チャンネルの「ここでの決まり」（memo）。渡すのは会話の始まり・圧縮や巻き戻しの後（snapshotDue）と、決まりが変わったときだけ
    if (channelId && POST_KINDS.has(sb.kind)) {
      try {
        const memo = await channelMemoNote({ channelId, sb, lng: turn.agentLocale ?? locale() });
        if (memo) {
          rec.memoKey = memo.key;
          const lead = notes.findLastIndex((n) => n.startsWith('<pleiad-memory-core>') || n.startsWith('<pleiad-bot-recent>')) + 1;
          if (memo.note) notes = [...notes.slice(0, lead), memo.note, ...notes.slice(lead)];
        }
      } catch (e) { log('could not build the channel memo note:', errText(e)); }
    }
    // inbox を通らないターン（委譲の通知・人が会話の画面から直接送った入力など）でも、待っていた起こさないリアクションを相乗りで渡す
    if (!pre && !superseded && !rec.ended && channelId && POST_KINDS.has(sb.kind) && (sb.kind === 'dm' || rec.threadId)) {
      try {
        const pending = (await inbox.list({ sessionId, status: 'pending' })).filter((i) => i.reaction?.quiet);
        if (pending.length) {
          const live = [];
          const dropped = [];
          for (const item of pending) {
            const stopped = Boolean(item.threadId) && (stoppedKeys.has(threadKeyOf(item.channelId, item.threadId)) || await threadStopped(item.channelId, item.threadId));
            ((enablement && item.at < enablement.since()) || stopped ? dropped : live).push(item);
          }
          const channel = live.length ? await channels.get({ channelId }).catch(() => null) : null;
          if (!channel || channel.archivedAt) {
            dropped.push(...live);
          } else {
            const sameScope = live.filter((item) => item.channelId === channelId && (item.threadId ?? null) === (rec.threadId ?? null));
            if (sameScope.length) {
              const botList = await bots.list();
              const { envelopes, deliveredIds, staleIds } = await reactionEnvelopes({ channel, threadId: rec.threadId, items: sameScope, botList, lng: turn.agentLocale ?? locale() });
              dropped.push(...staleIds.map((id) => ({ id })));
              if (deliveredIds.length && !rec.ended) {
                await inbox.mark(deliveredIds, 'delivering');
                rec.itemIds = deliveredIds;
                rec.piggybacked = true;
                notes = [...notes, ...envelopes];
              }
            }
          }
          if (dropped.length) await discardPending(dropped.map((i) => i.id));
        }
      } catch (e) { log('could not attach pending quiet reactions:', errText(e)); }
    }
    // 前のターンまでに自分がこのスレッド（DM）に書いた投稿のリンクと書き出し（own-posts.mjs）。ターンの投稿の id は bot に返らず、
    // 自分の投稿は包みにも来ないので、前の投稿へのリンクを貼れるようにここで渡す。前に渡した最後の投稿より後だけ（会話の始まり・圧縮や組み立て直しの後は直近の数件）。
    // このターンの投稿はまだ作っていない（下）ので入らない
    if (channelId && POST_KINDS.has(sb.kind) && (sb.kind === 'dm' || rec.threadId) && !superseded) {
      try {
        const page = await channels.read({ channelId, ...(rec.threadId ? { threadId: rec.threadId } : {}), limit: 100 });
        const origin = (() => { try { return host.origin?.() || null; } catch { return null; } })();
        const { text, cursor } = ownPostsContext({ posts: page.posts, isOwn: (p) => isOwnPost(p, { sessionId, botId: bot.id }), cursor: sb.ownPostsCursor ?? null,
          channelId, threadId: rec.threadId, origin, locale: turn.agentLocale ?? locale(), wrap: (body) => innerEnvelope({ kind: 'tail', at: stamp(now()) }, body) });
        rec.ownPostsCursor = cursor;
        if (text) notes = [...notes, text];
      } catch (e) { log('could not build the own posts context:', errText(e)); }
    }
    if (channelId && POST_KINDS.has(sb.kind) && (sb.kind === 'dm' || rec.threadId) && !rec.deferPost && !superseded) {
      try {
        const post = await channels.post({ channelId, threadId: rec.threadId, text: PLACEHOLDER, state: 'working', taint: sb.taint, turn: turnOf(bot.id, sessionId, rec.run, rec.actor, rec.retry), new: true }, botAuthor(bot.id));
        rec.postId = post.id;
        rec.postReady = Promise.resolve(post.id);
      } catch (e) { log('could not create the turn post:', errText(e)); }
    }
    if (rec.threadId && !superseded) {
      await channels.threads.update(channelId, rec.threadId, { sessions: { [bot.id]: sessionId } }).catch(() => {});
    }
    await refreshThread(channelId, rec.threadId);
    return { botInstructions: null, notes: [...notes, ...(pre?.payloadNotes ?? [])], budgetIncluded };
  }

  /**
   * 起動で付け直す bot のターン用に、投稿の更新役を作り直す。
   * チャンネルの投稿は保存済みのものを再利用し、保持役の記録の再生から本文・使用量・提示を組み立てる。
   */
  async function restoreTurn(turn, card) {
    const sessionId = turn?.info?.sessionId;
    const sb = await sidecarOf(sessionId);
    if (!sessionId || !sb || active.has(sessionId)) return false;
    // pulse は隠れた短い会話で、通常時もターン投稿の記録を持たない。
    if (sb.kind === 'pulse') return true;
    const bot = await getBot(sb.botId);
    if (!bot) return false;
    const channelId = sb.channelId ?? (sb.kind === 'dm' ? bot.dmChannelId : null);
    if (!channelId && !['pulse', 'learner'].includes(sb.kind)) return false;
    const threadId = sb.threadId ?? null;
    // 置き換えられた会話（#261）は、起動で付け直しても、スレッドへ新しく投稿しない・参照先を書き戻さない・候補を替えない・休憩を記録しない（rec.superseded が onTurnEnd まで効く）。
    // 付け直す前から作業中の投稿があれば、それは今までどおり追って終わらせる（「…」のまま残さない）
    const { superseded } = await supersededState(sessionId, sb, bot.id);
    const page = channelId ? await channels.read({ channelId, ...(threadId ? { threadId } : {}), limit: 100 }).catch(() => ({ posts: [] })) : { posts: [] };
    // 途中送信で投稿が分かれていれば、同じ会話の投稿が何件かある。書き続けているのは最後の投稿。
    // 付け直すのは書き途中のターンの投稿（作業中・あなた待ち）。同じ会話の前のターンの、書き終えた投稿を拾わない（拾うと黙って終えたときに消してしまう）
    const post = (page.posts ?? []).findLast(p => p.turn?.sessionId === sessionId && p.turn?.botId === bot.id && !p.deletedAt && ['working', 'waiting'].includes(p.state)) ?? null;
    const rec = {
      sessionId, botId: bot.id, kind: sb.kind, routineId: sb.routineId, channelId, threadId, taint: sb.taint ?? undefined,
      generation: enablement?.generation(),
      startedAt: turn.startedAtMs ?? card?.startedAtMs ?? now(),
      postId: post?.id ?? null, postReady: Promise.resolve(post?.id ?? null),
      inner: null, pulseBot: Boolean(brain && bot.pulse?.on),
      itemIds: [], piggybacked: false, cursor: sb.postCursor ?? null, tail: null, callers: new Map(), superseded,
      // 投稿がまだ無かったターン（後で作るターンだった）は、付け直しても見せるものができるまで作らない。置き換えられた会話は作らない
      deferPost: !superseded && !post && (['pulse', 'learner'].includes(sb.kind) || (POST_KINDS.has(sb.kind) && (sb.kind === 'dm' || Boolean(threadId)))),
      cur: '', last: '', parts: [], sawText: false, presents: [],
      spoke: false, filled: false, explicit: null, explicitMentions: new Set(), waiting: new Set(card?.waits ?? []), priorReply: null,
      state: card?.waits?.length ? 'waiting' : 'working', postedState: post?.state ?? 'working',
      lastWritten: post?.text ?? PLACEHOLDER, botControlled: false, error: null,
      committed: Boolean(card?.delivery?.initialDelivered), compactedDuring: false,
      ended: false, stopped: false, receivedSteer: false, abandoned: false,
      timer: null, lastFlush: 0, dirty: false, chain: Promise.resolve(),
    };
    const restoredSteers = [];
    await inbox.load();
    const savedItems = await inbox.list({ sessionId });
    const botItemIds = new Set(card?.botItemIds ?? []);
    const savedSteers = card?.botLiveSteers ?? [];
    const liveSteerIds = new Set(savedSteers.flatMap(saved => saved.ids ?? []));
    const associatedItems = savedItems.filter(item => botItemIds.has(item.id));
    const recoverable = savedItems.filter(item => (botItemIds.has(item.id) || liveSteerIds.has(item.id)) && ['delivering', 'unknown'].includes(item.status));
    const initialItems = recoverable.filter(item => botItemIds.has(item.id));
    rec.itemIds = initialItems.map(item => item.id);
    rec.piggybacked = initialItems.length > 0 && initialItems.every(item => Boolean(item.reaction?.quiet));
    if (rec.committed && rec.itemIds.length) await inbox.mark(rec.itemIds, 'sent');
    rec.callers = new Map([...(card?.botCallers ?? []), ...callersOf(associatedItems)].map(caller => [caller.botId, caller]));
    rec.inner = associatedItems.find(item => item.inner)?.inner ?? null;
    // 払い手（B1-3）: 付け直したターンの turn.actor。無ければ、そのターンで渡した起こす出来事の払い手
    rec.actor = turn.actor ?? associatedItems.find(item => !item.reaction?.quiet)?.actor ?? null;
    if (savedSteers.length) {
      for (const saved of savedSteers) {
        const wanted = new Set(saved.ids);
        const items = recoverable.filter(item => wanted.has(item.id));
        if (!items.length) continue;
        for (const group of groupByThread(items)) {
          const messageId = 'channel-' + group[0].id;
          if (messageId !== saved.id) continue;
          const channel = await channels.get({ channelId: group[0].channelId }).catch(() => null);
          if (!channel) continue;
          const built = await buildPrompt({ sessionId, sb, channel, threadId: group[0].threadId, items: group, lng: await lngOf(sessionId) });
          restoredSteers.push([messageId, { sessionId, ids: group.map(item => item.id), text: built.prompt, cursor: saved.cursor ?? built.cursor, callers: saved.callers?.length ? saved.callers : callersOf(group) }]);
        }
      }
    }
    active.set(sessionId, rec);
    for (const [id, live] of restoredSteers) liveSteers.set(id, live);
    const key = threadKeyOf(channelId, threadId);
    if (key && !superseded) { failedKeys.delete(key); failedAuth.delete(key); }
    await refreshThread(channelId, threadId);
    return true;
  }

  /** 終わりの届かなかったターンの記録を片付ける: 投稿は stopped にして、書き換えの予約を止める */
  async function abandon(rec, { requeue = false } = {}) {
    rec.ended = true;
    rec.abandoned = true;
    clearTimeout(rec.timer);
    rec.timer = null;
    if (active.get(rec.sessionId) === rec) active.delete(rec.sessionId);
    if (rec.postId) await channels.edit({ channelId: rec.channelId, postId: rec.postId, state: 'stopped' }, botAuthor(rec.botId)).catch(() => {});
    // 渡った合図が無かった途中送信と、相乗りで渡した起こさないリアクションは次のターンで送り直す。始めの出来事も requeue なら未送のまま戻す。
    for (const [id, live] of [...liveSteers]) if (live.sessionId === rec.sessionId) { liveSteers.delete(id); await inbox.mark(live.ids, 'pending').catch(() => {}); }
    if (!rec.committed && rec.itemIds.length) {
      const stuck = (await inbox.list({ sessionId: rec.sessionId, status: 'delivering' }).catch(() => [])).filter((i) => rec.itemIds.includes(i.id)).map((i) => i.id);
      const backToPending = requeue || rec.piggybacked;
      if (stuck.length) await inbox.mark(stuck, backToPending ? 'pending' : 'unknown', backToPending ? {} : { error: 'the turn ended without reporting' }).catch(() => {});
    }
    await refreshThread(rec.channelId, rec.threadId);
  }

  /** 最初の「渡った」で、末尾の進み・渡した出来事・投稿の進みを確定する（始める前に失敗したら進めない） */
  function commit(rec, { replay = false } = {}) {
    if (rec.committed) return;
    rec.committed = true;
    const tail = rec.tail;
    updateSidecar(rec.sessionId, (sb) => ({
      ...sb,
      ...(tail ? { memRev: tail.memRev, delivered: rec.compactedDuring ? [] : tail.delivered, snapshotDue: rec.compactedDuring ? true : tail.snapshotDue } : {}),
      ...(rec.cursor ? { postCursor: rec.cursor } : {}),
      ...(rec.changesAt ? { changesAt: rec.changesAt } : {}),
      ...(rec.personaKey ? { personaKey: rec.personaKey } : {}),
      ...(rec.memoKey !== undefined ? { memoKey: rec.memoKey } : {}),
      ...(rec.todoVersions ? { todoVersions: rec.compactedDuring ? {} : rec.todoVersions } : {}),
      ...(rec.botTodoVersions ? { botTodoVersions: rec.compactedDuring ? {} : rec.botTodoVersions } : {}),
      ...(rec.otherThreadsVersions ? { otherThreadsVersions: rec.compactedDuring ? {} : rec.otherThreadsVersions } : {}),
      ...(rec.ownPostsCursor !== undefined ? { ownPostsCursor: rec.compactedDuring ? null : rec.ownPostsCursor } : {}),
    }));
    const marked = rec.itemIds.length ? inbox.mark(rec.itemIds, 'sent').catch((e) => log('could not record a delivered event:', errText(e))) : Promise.resolve();
    rec.marked = marked;
    // 渡る前にたまっていた出来事は、ここから途中送信で渡せる
    if (!replay) marked.then(() => pump(rec.sessionId));
  }

  function onTurnEvent(turn, event, { replay = false } = {}) {
    const sessionId = turn?.info?.sessionId;
    const rec = sessionId ? active.get(sessionId) : null;
    if (!rec && !replay && event?.type === 'turnResult' && event.outcome === 'error') {
      const pre = starting.get(sessionId);
      if (pre) pre.error = event.error;
    }
    if (!rec || rec.ended || !event?.type) return;
    if (event.type === 'tool.start') rec.possibleEffect = true;
    if (replay) {
      if (ANSWER_EVENTS.has(event.type)) commit(rec, { replay: true });
      switch (event.type) {
        case 'text.delta':
          rec.sawText = true;
          rec.cur += String(event.text ?? '');
          break;
        case 'text.end':
          rec.sawText = true;
          if (rec.cur.trim()) { rec.last = rec.cur; rec.parts.push(rec.cur.trim()); }
          rec.cur = '';
          break;
        case 'tool.start':
          // 道具の開始は文章の区切りではない。同じ assistant 発言の続きが道具の後に来ることがある（ACP）ので、文字はそのままつなぐ
          break;
        case 'present':
          collectPresent(rec, event);
          break;
        case 'tool.result':
          for (const image of Array.isArray(event.images) ? event.images : []) {
            if (image?.path || image?.dataUri) collectPresent(rec, { type: 'present', by: 'ai', kind: 'image', path: image.path, dataUri: image.dataUri, caption: image.caption });
          }
          break;
        case 'turnResult':
          if (event.outcome === 'error') rec.error = event.error ?? rec.error;
          if (event.outcome === 'limited') rec.limitError = event.error ?? rec.limitError;
          break;
        case 'compaction':
          if (event.phase === 'complete') rec.compactedDuring = true;
          break;
        case 'userMessage.delivered': case 'userMessage.dropped': {
          const live = liveSteers.get(event.messageId);
          if (!live) break;
          liveSteers.delete(event.messageId);
          if (event.type === 'userMessage.delivered') steered(live.sessionId, live.ids, live.text, live.cursor, live.callers, { replay: true, changesAt: live.changesAt ?? null }).catch((e) => log('could not restore a delivered event:', errText(e)));
          else inbox.mark(live.ids, 'pending').catch(() => {});
          break;
        }
        default:
      }
      return;
    }
    if (ANSWER_EVENTS.has(event.type)) commit(rec);
    switch (event.type) {
      case 'text.delta':
        rec.sawText = true;
        rec.cur += String(event.text ?? '');
        progress(rec);
        break;
      case 'text.end':
        rec.sawText = true;
        if (rec.cur.trim()) { rec.last = rec.cur; rec.parts.push(rec.cur.trim()); }
        rec.cur = '';
        progress(rec);
        break;
      case 'tool.start':
        // agy は道具の前後の文章を同じ assistant 発言で流す。開始は区切りではないので、文字はそのままつなぐ
        progress(rec);
        break;
      case 'present':
        collectPresent(rec, event);
        break;
      case 'tool.result':
        // Chats は画像生成を tool.result.images に描く。スレッドの投稿にも同じ画像を提示する。
        for (const image of Array.isArray(event.images) ? event.images : []) {
          if (!image?.path && !image?.dataUri) continue;
          collectPresent(rec, { type: 'present', by: 'ai', kind: 'image', path: image.path, dataUri: image.dataUri, caption: image.caption });
        }
        break;
      case 'turnResult':
        if (event.outcome === 'error') rec.error = event.error ?? rec.error;
        if (event.outcome === 'limited') rec.limitError = event.error ?? rec.limitError;
        break;
      case 'compaction':
        if (event.phase === 'complete') rec.compactedDuring = true;
        break;
      case 'userMessage.delivered': case 'userMessage.dropped': {
        const live = liveSteers.get(event.messageId);
        if (!live) break;
        liveSteers.delete(event.messageId);
        if (event.type === 'userMessage.delivered') steered(live.sessionId, live.ids, live.text, live.cursor, live.callers, { suggestionRequest: live.suggestionRequest, steerKey: event.messageId, attachments: live.attachments, changesAt: live.changesAt ?? null }).catch((e) => log('could not record a delivered event:', errText(e)));
        else inbox.mark(live.ids, 'pending').catch(() => {});   // 読まれずに捨てられた。ターンの終わりに送り直す
        break;
      }
      default:
    }
  }

  function onTurnReplayEnd(turn) {
    const rec = turn?.info?.sessionId ? active.get(turn.info.sessionId) : null;
    if (rec && !rec.ended) progress(rec, { immediate: true });
  }

  function liveSteersFor(sessionId) {
    return [...liveSteers].filter(([, value]) => value.sessionId === sessionId)
      .map(([id, value]) => ({ id, ids: value.ids, cursor: value.cursor, callers: value.callers }));
  }

  function itemIdsFor(sessionId) {
    return active.get(sessionId)?.itemIds ?? [];
  }

  function callersFor(sessionId) {
    return [...(active.get(sessionId)?.callers.values() ?? [])];
  }

  /**
   * その会話がいま書いているスレッド（{ channelId, threadId }）。スレッドの bot のターンでなければ null。
   * 開いているスレッドの画面にだけ書きかけを流す枠（server.mjs の「スレッド」の枠）の突き合わせに使う。DM・チャンネルの直の投稿・内部のターンは対象にしない。
   */
  function threadOfSession(sessionId) {
    const rec = sessionId ? active.get(sessionId) : null;
    return rec && !rec.ended && rec.threadId && !rec.inner ? { channelId: rec.channelId, threadId: rec.threadId } : null;
  }

  /** そのスレッドに書いている途中の bot の会話（走っているターンの会話 id）。スレッドを開いた接続へ、書きかけを流し直すのに使う */
  function sessionsOfThread(channelId, threadId) {
    return [...active.values()].filter((rec) => !rec.ended && !rec.inner && rec.threadId === threadId && rec.channelId === channelId).map((rec) => rec.sessionId);
  }

  /** 提示（可視化・添付）のうち、スレッドに畳む分。人の添付と、git・作業場所の行は入れない。大きすぎるものは中身を落とす */
  function collectPresent(rec, event) {
    if (event.by === 'human' || event.kind === 'git' || event.kind === 'worktree') return;
    if (rec.presents.length >= PRESENT_MAX) return;
    const { type, sessionId, turnKey, ...rest } = event;
    const size = Buffer.byteLength(JSON.stringify(rest));
    const used = rec.presents.reduce((n, p) => n + Buffer.byteLength(JSON.stringify(p)), 0);
    if (used + size > PRESENT_BYTES) { delete rest.dataUri; delete rest.content; rest.truncated = true; }
    rec.presents.push(rest);
  }

  /**
   * 投稿を後で作るターン（deferPost）で、見せるもの（途中経過の本文・提示・承認待ち）ができたら、ターンの投稿を作る。
   * 作った後は、ふつうのターンと同じく progress が書き換える
   */
  function openDeferredPost(rec) {
    if (!rec.deferPost || rec.postReady || rec.ended) return;
    if (!progressBody(rec) && !rec.presents.length && rec.state === 'working') return;
    rec.deferPost = false;
    const ready = rec.chain.then(async () => {
      if (rec.ended || rec.abandoned) return null;
      const post = await channels.post({ channelId: rec.channelId, threadId: rec.threadId, text: PLACEHOLDER, state: 'working', taint: rec.taint,
        turn: turnOf(rec.botId, rec.sessionId, rec.run, rec.actor, rec.retry), new: true }, botAuthor(rec.botId));
      rec.postId = post.id;
      progress(rec, { immediate: true });
      return post.id;
    }).catch((e) => { log('could not create the turn post:', errText(e)); return null; });
    rec.postReady = ready;
    rec.chain = ready.then(() => {}, () => {});
  }

  /** ターンの投稿の本文・状態を 1 秒に 1 回まで書き換える（immediate は待たずに書く） */
  function progress(rec, { immediate = false } = {}) {
    if (rec.deferPost) openDeferredPost(rec);
    if (!rec.postId || rec.ended) return;
    rec.dirty = true;
    const wait = immediate ? 0 : Math.max(0, PROGRESS_INTERVAL_MS - (now() - rec.lastFlush));
    if (rec.timer) { if (!immediate) return; clearTimeout(rec.timer); }
    rec.timer = setTimeout(() => { rec.timer = null; rec.chain = rec.chain.then(() => flush(rec)).catch((e) => log('could not write the progress:', errText(e))); }, wait);
    rec.timer.unref?.();
  }

  async function flush(rec) {
    if (!rec.dirty || rec.ended || !rec.postId || !mayFinish(rec)) return;
    rec.dirty = false;
    rec.lastFlush = now();
    // 短い断片しかない間は「…」を保ち、終わりにはその断片も全て残す。
    const body = progressBody(rec) || (rec.lastWritten !== PLACEHOLDER ? PLACEHOLDER : '');
    const patch = { channelId: rec.channelId, postId: rec.postId };
    if (body && body !== rec.lastWritten && !rec.botControlled) {
      const post = await channels.getPost({ channelId: rec.channelId, postId: rec.postId });
      if (!post || post.deletedAt) { rec.postId = null; return; }
      // bot 自身が channels.post で書いた本文（進捗のチェックリストなど）は、こちらの途中経過で上書きしない
      if (post.text !== rec.lastWritten) rec.botControlled = true;
      else patch.text = body;
    }
    if (rec.state !== rec.postedState) patch.state = rec.state;
    if (patch.text === undefined && patch.state === undefined) return;
    if (!mayFinish(rec)) return;
    await channels.edit(patch, botAuthor(rec.botId));
    if (patch.text !== undefined) {
      rec.lastWritten = patch.text;
      rec.published ||= patch.text !== PLACEHOLDER;
    }
    if (patch.state !== undefined) rec.postedState = patch.state;
  }

  /**
   * 人の投稿が途中送信で届く: ターンの今の投稿を、そこまでの本文で確定し（書いている印を外す）、以降の出力は新しい投稿に出す。
   * 新しい投稿は、見せる文ができてから作る（openDeferredPost と同じ。何も言わずに終われば作らない）。書き換え・投稿づくりと同じ順番待ち（rec.chain）に載せる。
   * 返りは、確定した投稿の @（解くのは呼んだ側。無ければ null）
   */
  function splitPost(rec) {
    const run = rec.chain.then(() => splitNow(rec));
    rec.chain = run.then(() => {}, () => {});
    return run;
  }

  async function splitNow(rec) {
    // まだ投稿が無い（見せる文ができる前）: 確定するものは無い。ここまでの文は、新しい投稿に入る（人の投稿より後に作る投稿になる）
    if (rec.ended || rec.abandoned || !rec.postId) return null;
    clearTimeout(rec.timer);
    rec.timer = null;
    // 区切りの写しを取り、区切りを新しく始める（以降の書き込みは新しい投稿へ行く）。確定は写しで行うので、続きの書き込みと重ならない
    const old = { ...rec };
    Object.assign(rec, {
      postId: null, postReady: null, deferPost: true, cur: '', last: '', parts: [], presents: [],
      lastWritten: PLACEHOLDER, postedState: 'working', botControlled: false, dirty: false,
      spoke: false, filled: false, explicit: null,
    });
    let done = { woke: null, reply: null };
    try { done = await finalizePost(old, 'done', true); }
    catch (e) {
      log('could not finalize the turn post:', errText(e));
      await channels.edit({ channelId: old.channelId, postId: old.postId, state: 'done' }, botAuthor(old.botId)).catch(() => {});
    }
    // 呼んだ bot へ返す返事は最後の投稿。最後の投稿に返事が無ければ、この投稿のもの（onTurnEnd）
    if (done.reply) rec.priorReply = done.reply;
    if (done.post) rec.priorPost = done.post;
    // 承認待ちのまま分けたなら、待ちの印は新しい投稿に付ける（見せるものが何も無く作業中のままなら、投稿は作らない）
    progress(rec, { immediate: true });
    return done.woke;
  }

  function onPermission(card, phase) {
    const sessionId = card?.sessionId;
    if (!sessionId || !card?.id) return;
    const rec = active.get(sessionId);
    if (phase === 'open') {
      const askedAt = Date.parse(card.askedAt);
      const since = Number.isFinite(askedAt) ? askedAt : now();
      // ターンを止めない承認（settingChange などの detached）は、ターン終了後にスレッドの印を残さない
      if (!card.detached) {
        let set = waitingBySession.get(sessionId);
        if (!set) waitingBySession.set(sessionId, set = new Set());
        set.add(card.id);
      }
      if (rec && !rec.ended) {
        if (!card.detached) waitingPlaces.set(sessionId, { botId: rec.botId, channelId: rec.channelId, threadId: rec.threadId ?? null, since });
        rec.waiting.add(card.id);
        rec.state = 'waiting';
        progress(rec, { immediate: true });
        refreshThread(rec.channelId, rec.threadId);
        return;
      }
      if (card.detached) return;
      // ターンが走っていない間（委譲の子やリモート中継の承認待ちなど）も、bot の会話ならスレッド／DM の印をあなた待ちにする
      const cached = waitingPlaces.get(sessionId);
      if (cached) {
        refreshThread(cached.channelId, cached.threadId);
        return;
      }
      void readSidecar(sessionId).then((sb) => {
        if (closed || !sb?.botId || !sb.channelId || HIDDEN_BOT_KINDS.has(sb.kind)) return;
        if (!waitingBySession.get(sessionId)?.size) return;
        waitingPlaces.set(sessionId, { botId: sb.botId, channelId: sb.channelId, threadId: sb.threadId ?? null, since });
        refreshThread(sb.channelId, sb.threadId ?? null);
      });
      return;
    }
    const set = waitingBySession.get(sessionId);
    if (set) {
      set.delete(card.id);
      if (!set.size) waitingBySession.delete(sessionId);
    }
    const place = waitingPlaces.get(sessionId);
    if (!waitingBySession.has(sessionId)) waitingPlaces.delete(sessionId);
    if (rec && !rec.ended) {
      rec.waiting.delete(card.id);
      rec.state = rec.waiting.size ? 'waiting' : 'working';
      progress(rec, { immediate: true });
      refreshThread(rec.channelId, rec.threadId);
      return;
    }
    if (place) refreshThread(place.channelId, place.threadId);
  }

  async function onCompacted(sessionId) {
    const rec = active.get(sessionId);
    if (rec) rec.compactedDuring = true;
    await updateSidecar(sessionId, (sb) => ({ ...sb, snapshotDue: true, delivered: [], todoVersions: {}, botTodoVersions: {}, otherThreadsVersions: {}, ownPostsCursor: null }));
  }

  /**
   * スレッドの題を AI で 1 回だけ付ける（最初の返事が終わったとき。承認済み 2026-12-09）。会話はそのターンを走らせた sessionId。
   * ThreadState.titleSource が無いスレッドだけが対象（人の題・人が消した・付けた・失敗は対象外）。付ける前に 'pending' で予約するので、
   * 二重に呼ばれても・失敗しても繰り返さない。書く直前にもう一度確かめ、生成中に人が題を付けた・消したなら人を残す。失敗は黙る。
   */
  async function titleThread(channelId, threadId, sessionId) {
    const key = threadKeyOf(channelId, threadId);
    if (!key || !host.suggestTitle || titling.has(key) || closed) return;
    titling.add(key);
    try {
      if (stoppedKeys.has(key) || !await allowed()) return;
      const before = await channels.threads.get(channelId, threadId);
      if (!before || before.title || before.titleSource || before.stopped) return;
      let claimed = false;
      await channels.threads.update(channelId, threadId, (cur) => {
        if (cur.title || cur.titleSource || cur.stopped) return {};
        claimed = true;
        return { titleSource: 'pending' };
      });
      if (!claimed) return;
      let title = '';
      try { title = String((await host.suggestTitle(sessionId))?.title ?? '').trim(); }
      catch (e) { log('could not title the thread:', errText(e)); }
      // 'pending' のままのときだけ書く（人が付けた・消した = 'human' なら何もしない）
      await channels.threads.update(channelId, threadId, (cur) => {
        if (cur.titleSource !== 'pending' || cur.title) return {};
        return closed || !title ? { titleSource: 'failed' } : { aiTitle: title };
      });
    } catch (e) { log('could not write the thread title:', errText(e)); }
    finally { titling.delete(key); }
  }

  async function onTurnEnd(turn, { outcome, interrupted, onPostSaved } = {}) {
    const sessionId = turn?.info?.sessionId;
    const rec = sessionId ? active.get(sessionId) : null;
    if (!rec) {
      const pre = starting.get(sessionId);
      if (pre && outcome === 'error' && !interrupted && !turn.compactTrigger) {
        await notStarted(sessionId, pre.itemIds, outcome);
        return;
      }
      // 圧縮のターン（記録は作らない）の間にたまった出来事は、ここで渡す
      if (sessionId && turn.compactTrigger) await pump(sessionId);
      return;
    }
    let woke = null, reply = null, post = null, nextSession = null, retry = false, switched = null, titleSession = null;
    const limited = outcome === 'limited';
    // ログイン切れ（turnResult の kind: 'auth'。server が turn.authFailure に載せる）は、上限と同じく次の候補に替えて続ける
    const authFailure = outcome === 'error' && !interrupted && turn?.authFailure ? turn.authFailure : null;
    let authInfo = null;
    const lng = locale();
    try {
      rec.ended = true;
      clearTimeout(rec.timer);
      rec.timer = null;
      await rec.chain.catch(() => {});
      await rec.marked;
      if (!mayFinish(rec)) {
        if (rec.postId) await channels.edit({ channelId: rec.channelId, postId: rec.postId, state: 'stopped' }, botAuthor(rec.botId));
        if (rec.itemIds.length) await inbox.remove(rec.itemIds);
        return;
      }
      if (authFailure) authInfo = await loginExpiredOf(authFailure, lng);
      // 置き換えられた会話（#261）は、スレッドの会話ではないので、候補を替えない（替えると、スレッドの今の会話を「替えた先」として知らせてしまう）
      if ((limited || authInfo) && POST_KINDS.has(rec.kind) && rec.channelId && !rec.stopped && !rec.superseded && await allowed()) {
        await sidecarChains.get(sessionId);
        const bot = await getBot(rec.botId);
        const channel = bot && botCandidates(botRoutingSettings(bot)).length > 1
          ? await channels.get({ channelId: rec.channelId }).catch(() => null) : null;
        if (channel && !channel.archivedAt && await allowed()) {
          // 替える前の動かし方を先に控える（同じ会話でモデルだけ替えるときは、会話の model が上書きされて前のモデルが残らない）
          const from = rec.run?.backend ? rec.run : await runOf(sessionId);
          const next = await sessionFor({ bot, channel, threadId: rec.threadId, limitedSession: sessionId, ...(authInfo ? { loginExpired: authInfo } : {}) })
            .catch(e => { log('could not switch the bot candidate:', errText(e)); return null; });
          // 会話の設定が読めないときも、知らせは残す（backend は bot の設定で補う）
          const run = (r) => ({ ...r, ...(r.backend ? {} : { backend: bot.backend ?? '' }) });
          if (next) { nextSession = next; switched = { from: run(from), to: run(await runOf(next)) }; }
        }
      }
      // ログイン切れの失敗の文面: どの接続先のログインが切れたかと、設定のどこからログインし直せるかを人にも読める言葉にする
      // （切り替えて続けられた回は失敗の投稿を出さない。候補が無いときの失敗にだけ使う）
      if (authInfo) rec.error = agentT(lng, 'channel.turn.loginExpired', { name: authInfo.name });
      // 上限の 1 文だけが途中経過として投稿に出ていても、それは bot の発言ではない（#329）。見せたものに数えず、投稿は下で取り下げる
      const allParts = [...rec.parts, rec.cur].filter((part) => String(part ?? '').trim());
      const quotaOnly = limited && !rec.botControlled && !rec.presents.length && allParts.length > 0
        && !writtenParts(allParts, { limited, limitError: rec.limitError }).length;
      const visible = !quotaOnly && (rec.botControlled || rec.published || rec.lastWritten !== PLACEHOLDER);
      // 何も書かず・何もせずに上限で終わったターンだけ、次の候補でやり直す。
      // 送信待ちの項目で始めたターンは項目を、Pleiad が内部で起こしたターン（子の完了の知らせなど。項目が無い）はその入力を、次の候補の inbox へ移す（#250）
      const untouched = !visible && !rec.spoke && !rec.possibleEffect && !rec.receivedSteer && !rec.priorReply;
      // 内部のターンの投稿は書き始めまで作らない（deferPost）ので、投稿の有無では書き始めたか分からない。
      // 何か書いた（[[no-reply]] だけも、黙ると決めた結果）・出したものがあれば移さない。
      // 完了の知らせは、エージェントが受け取る（promptAccepted）まで委譲の台帳が持ち主で、受け取られた後は台帳が送達済みにして手放す。bot が移すのは手放した後だけ（二重に入れない）
      const noticePrompt = nextSession && (!rec.itemIds.length || rec.piggybacked) && turn.userInitiated === false && typeof turn.internalPrompt === 'string' && turn.internalPrompt
        && (!turn.ledgerNotice || turn.promptAccepted)
        && !rec.presents.length && !writtenParts([...rec.parts, rec.cur], { limited, limitError: rec.limitError }).length
        ? turn.internalPrompt : null;
      retry = Boolean(nextSession && untouched && ((!rec.piggybacked && rec.itemIds.length) || noticePrompt));
      if (retry && rec.postId) {
        try { await channels.withdraw({ channelId: rec.channelId, postIds: [rec.postId] }); }
        catch (e) { retry = false; log('could not withdraw the pending bot post:', errText(e)); }
      }
      if (retry && rec.itemIds.length) await inbox.mark(rec.itemIds, 'pending', { sessionId: nextSession });
      // 次の候補の送信待ちに、人の投稿と同じ形で積む。次の候補が空き次第、pump が始める（決め打ちの回数・時間で諦めない）。
      // 積めなければ、渡らないまま消えるので、移せなかったことを残す
      if (retry && noticePrompt) {
        try { await inbox.add({ sessionId: nextSession, botId: rec.botId, channelId: rec.channelId, threadId: rec.threadId, postId: null, notice: { prompt: noticePrompt }, ...(rec.actor ? { actor: rec.actor } : {}) }); }
        catch (e) { log('could not hand the notice to the next candidate:', errText(e)); }
      }
      const ok = outcome === 'ok';
      // ログイン切れで次の候補に替えた回（書き始める前のやり直し・途中までの応答）は失敗にしない。替える先が無いときだけ失敗
      const state = ok ? 'done' : outcome === 'error' && !interrupted && !nextSession ? 'failed' : 'stopped';
      if (state === 'failed' && !rec.committed && rec.error && POST_KINDS.has(rec.kind)) {
        await host.recordStartFailure?.(sessionId, rec.error);
      }
      if (ok && !rec.committed) { commit(rec); await rec.marked; }
      if (!retry && !rec.committed && rec.itemIds.length) {
        await inbox.mark(rec.itemIds, rec.piggybacked ? 'pending' : 'unknown', rec.piggybacked ? {} : { error: rec.error ?? String(outcome) });
      }
      // 聞こえた投稿だけのターンでも、assistant の文章があれば道具の前後を問わず残す。
      if (!retry && rec.deferPost && !rec.postId && ((!rec.spoke && !isSilentReply(speakingParts(writtenParts([...rec.parts, rec.cur], { limited, limitError: rec.limitError })).join('\n\n'))) || rec.presents.length || state === 'failed')) {
        rec.deferPost = false;
        const post = await channels.post({ channelId: rec.channelId, threadId: rec.threadId, text: PLACEHOLDER, state: 'working', taint: rec.taint,
          turn: turnOf(rec.botId, rec.sessionId, rec.run, rec.actor, rec.retry), new: true }, botAuthor(rec.botId)).catch((e) => { log('could not create the turn post:', errText(e)); return null; });
        rec.postId = post?.id ?? null;
      }
      // 置き換えられた会話の出力は投稿しない（#261）。捨てたことを残す（#523）
      if (rec.superseded && !retry && writtenParts([...rec.parts, rec.cur], { limited, limitError: rec.limitError }).length) log(`dropped the output of a superseded conversation: ${sessionId} (thread ${rec.threadId ?? '-'}, outcome ${outcome})`);
      if (rec.postId && !retry) ({ woke, reply, post } = await finalizePost(rec, state, ok, { limited, loginExpired: state === 'failed' ? authInfo : null }));
      else if (state === 'failed' && rec.channelId && POST_KINDS.has(rec.kind) && !rec.superseded) {
        // ログイン切れの失敗は、機械が読める記録（種類と切れた接続先の id・表示名）を投稿に載せる
        await systemPost(rec.channelId, rec.threadId, agentT(lng, 'channel.turn.failed', { error: rec.error ?? '' }), undefined, rec.taint,
          authInfo ? { kind: 'loginExpired', botId: rec.botId, loginExpired: authInfo } : undefined);
      }
      if (ok && !interrupted && !rec.waiting.size && reply && rec.suggestionRequest) {
        host.onNextActionReply?.({ request: rec.suggestionRequest, reply: post, turn, finishedAt: now() });
      }
      // 題を付ける対象: この返事が目に見える投稿になって、正常に終わった（前の投稿の返事で代えたものは数えない。置き換えられた会話・止めたスレッドも付けない）
      titleSession = ok && !interrupted && !limited && !retry && !rec.stopped && !rec.superseded && reply && isChannelThreadConversation(rec) ? sessionId : null;
      // 途中送信で前の投稿を確定していて、最後の投稿に返事が無いとき（何も言わずに終えた・まだ投稿が無い）は、前の投稿の返事を呼んだ bot へ返す
      if (!reply && rec.priorReply && (ok || state === 'failed') && !rec.stopped && !limited) reply = rec.priorReply;
      const key = threadKeyOf(rec.channelId, rec.threadId);
      if (key && !rec.superseded) {
        if (state === 'failed') { failedKeys.add(key); if (authInfo) failedAuth.set(key, authInfo); else failedAuth.delete(key); }
        else { failedKeys.delete(key); failedAuth.delete(key); }
      }
    } catch (e) { log('could not finalize the turn post:', errText(e)); }
    finally {
      if (!retry) {
        // 本文のない提示・添付も保存済みなら成果物。bot 間の返答先を決める reply とは別に扱う。
        const saved = post ?? rec.priorPost ?? rec.explicit;
        const text = saved?.text === PLACEHOLDER ? '' : saved?.text?.trim();
        const published = text || saved?.presents?.length || saved?.attachments?.length;
        host.callTaskState?.([...rec.itemIds, ...(rec.steeredIds ?? [])],
          published && outcome === 'ok' && !interrupted && !rec.stopped ? 'done' : 'failed', reply?.text?.trim() || text);
      }
      // 次のターンの記録が先にできていたら、それは消さない
      if (active.get(sessionId) === rec) active.delete(sessionId);
      // 渡った合図が来ないまま終わった途中送信は、読まれたか分からない。次のターンで送り直す
      for (const [id, live] of [...liveSteers]) if (live.sessionId === sessionId) { liveSteers.delete(id); inbox.mark(live.ids, 'pending').catch(() => {}); }
    }
    await refreshThread(rec.channelId, rec.threadId);
    // 待たない（次のターンへ配るのを題の生成で遅らせない）。失敗は黙って、根の投稿から作る題のまま
    if (titleSession) void titleThread(rec.channelId, rec.threadId, titleSession);
    const completionPost = post ?? rec.priorPost;
    if (!rec.stopped && !retry) onPostSaved?.(completionPost ? {
      channelId: rec.channelId, threadId: rec.threadId, postId: completionPost.id,
    } : null);
    if (rec.pulseBot && isThreadOrDmConversation(rec)) await noteResult(rec, { outcome, interrupted, reply }).catch((e) => log('could not write the stream line:', errText(e)));
    // 使用量の上限に当たった: 休憩中にして、Pleiad のお知らせを出す（bot の発言には上限の文を書かない）
    if (limited && !nextSession && !rec.superseded && await allowed()) await limitReached(rec, Number(interrupted?.resetsAt)).catch((e) => log('could not record a usage limit:', errText(e)));
    if (nextSession) {
      // 替わったことを 1 行残す（承認済み 2026-12-01）。書き出す前に黙ってやり直す（retry）ときも残す。
      // 途中まで書いて止めたとき（!retry）は、止まったエージェントと替えた先を知らせの文に入れる。
      // ログイン切れの回は、切れた接続先の表示名を文に入れ、記録に理由（login_expired）と切れた接続先（id・表示名）を載せる
      if (switched) {
        const { from, to } = switched;
        const authRecord = authInfo ? { reason: 'login_expired', loginExpired: authInfo } : {};
        const showAccounts = onlyAccountChanged(from, to);
        if (showAccounts) {
          // 通知を別の端末でも同じ名前で読めるように、切り替え時の登録名を残す（ログイン切れの切り替えも同じ）。
          const rows = await host.accountRows(host.getBackend(from.backend)).catch(() => []);
          for (const run of [from, to]) {
            const name = rows.find(row => row.id === run.account)?.name;
            if (name) run.accountLabel = name;
          }
        }
        const label = run => showAccounts ? agentT(lng, 'channel.resting.withAccount', {
          name: runLabel(run),
          account: run.account ? run.accountLabel || agentT(lng, 'channel.resting.unknownAccount') : agentT(lng, 'channel.resting.defaultAccount'),
        }) : runLabel(run);
        if (retry) {
          if (authInfo) {
            await systemPost(rec.channelId, rec.threadId, agentT(lng, 'channel.resting.switchedLineAuth', { name: authInfo.name, from: label(from), to: label(to) }), undefined, undefined, { kind: 'limitSwitched', botId: rec.botId, from, to, ...authRecord });
          } else {
            await systemPost(rec.channelId, rec.threadId, agentT(lng, 'channel.resting.switchedLine', { from: label(from), to: label(to) }), undefined, undefined, { kind: 'limitSwitched', botId: rec.botId, from, to });
          }
        } else if (authInfo) {
          await systemPost(rec.channelId, rec.threadId, agentT(lng, 'channel.resting.switchedAuth', { bot: botLabel(await getBot(rec.botId)), name: authInfo.name, to: runLabel(to) }), undefined, undefined, { kind: 'limitStopped', botId: rec.botId, from, to, ...authRecord });
        } else await systemPost(rec.channelId, rec.threadId, agentT(lng, 'channel.resting.switched', { bot: botLabel(await getBot(rec.botId)), from: runLabel(from, { agent: true }), to: runLabel(to) }), undefined, undefined, { kind: 'limitStopped', botId: rec.botId, from, to });
      }
      await movePending(sessionId, nextSession);
    }
    if (outcome === 'ok') {
      const bot = await getBot(rec.botId).catch(() => null);
      if (bot) resting.clear(bot, { announce: false });
    }
    // 返事の中の @ で、次の bot を起こす（止められたスレッドは起こさない）
    let wokenByReply = null;
    if (woke) {
      try {
        const channel = await channels.get({ channelId: rec.channelId });
        // 呼ばれた bot のターンは、このターンの払い手を継ぐ（このターンの記録は既に active から外れているので、明示して渡す）
        const res = await route(woke, channel, { bySession: rec.sessionId, actor: rec.actor ?? null, ...(rec.callers.size ? { returnCallers: new Set(rec.callers.keys()) } : {}) });
        wokenByReply = res?.woken ?? null;
      } catch (e) { log('could not handle an @ in a reply:', errText(e)); }
    }
    // 途中送信で分けた投稿の @ を流している途中なら、その判断（起こす・止める）が出るまで待つ。
    // route は承認の要求で先に返る（untilApproval）ので、人の承認は待たない。待つのはこの会話の配りではなく、相手の配り（下の route と同じ形）
    if (rec.pendingRoutes?.size) await Promise.allSettled([...rec.pendingRoutes]);
    // 呼ばれて答えたなら、返事を呼んだ bot の会話へ返す（暗黙のメンションではなく「呼んだ相手が答えた」こと）
    if (reply && rec.callers.size) await returnReply(rec, reply, wokenByReply).catch((e) => log('could not return a reply to the caller:', errText(e)));
    // このターンの返事を待っていた、ほかの bot への聞こえた投稿を届ける
    await releaseFollowers(sessionId).catch((e) => log('could not deliver a heard post:', errText(e)));
    // 終わるまでにたまった出来事をまとめて渡す
    await pump(nextSession ?? sessionId);
  }

  // ------------------------------------------------------------ 頭の中

  const oneLine = (text, max) => { const a = [...String(text ?? '').replace(/\s+/g, ' ').trim()]; return a.length > max ? `${a.slice(0, max - 1).join('')}…` : a.join(''); };

  /**
   * ターンが終わったら、結果を思考の流れに 1 行足す（呼ばれたターンも、自分で起きたターンも）。自分で起きたターンは、頼んだ行（actSeq）につなぐ。
   * 話しかけた・黙った・失敗・使用量の上限で終わった・止められた。外から来た文のターンの行には taint が付く
   */
  async function noteResult(rec, { outcome, interrupted, reply }) {
    const lng = locale();
    // 上限で終わったターンは「止められた」と書かない（人が［止める］を押したように読める）
    const state = outcome === 'ok' ? 'done' : outcome === 'limited' ? 'limited' : outcome === 'error' && !interrupted ? 'failed' : 'stopped';
    const channel = await channels.get({ channelId: rec.channelId }).catch(() => null);
    const where = channel ? channelLabel(channel) : '';
    const text = oneLine(reply?.text, 100);
    const key = state === 'failed' || state === 'limited' || state === 'stopped' ? state
      : rec.inner ? (text ? 'spoke' : 'silent') : (text ? 'answered' : 'answeredSilent');
    brain.append(rec.botId, {
      kind: 'result', text: agentT(lng, `brain.line.${key}`, { where, text }), taint: rec.taint ?? null,
      ...(rec.inner?.actSeq ? { refs: [String(rec.inner.actSeq)] } : {}),
      meta: { channelId: rec.channelId, threadId: rec.threadId, ...(rec.inner ? { by: rec.inner.kind === 'wake' ? 'wake' : 'pulse' } : {}), state },
    });
  }

  /**
   * 心拍からの引き継ぎ（安いモデルが「確かめる・話す」と決めた）。where のスレッドにこの bot の会話があればそこ、無ければ bot の DM の会話へ、
   * 「自分で起きた」出来事（投稿を持たない inner）を inbox に積んで、ふつうの道（pump → startTurn → turnExtras → onTurnEnd）に乗せる。
   * 承認・強い bot の確認・［止める］はそのまま効く。投稿するかしないかは賢いモデルが決める（黙って終えてもよい）。
   * 休憩中・止めたスレッド・DM が引けないときは断る（お知らせは出さない）。返りは { ok: true, sessionId, channelId, threadId } | { ok: false, reason }
   */
  async function handoff({ botId, why = '', where = null, text, actSeq = null, taint = null, createdAt = now() } = {}) {
    if (!await allowed()) return { woken: false, reason: 'botDisabled' };
    if (closed) return { ok: false, reason: 'closed' };
    const bot = await getBot(botId);
    if (!bot) return { ok: false, reason: 'no such bot' };
    if (resting.until(bot)) return { ok: false, reason: 'resting' };
    let target = null;
    if (where) {
      for (const th of (await channels.threads.list?.().catch(() => [])) ?? []) {
        const sessionId = th.threadId === where ? th.sessions?.[botId] : null;
        if (!sessionId || th.stopped || stoppedKeys.has(threadKeyOf(th.channelId, th.threadId))) continue;
        const channel = await channels.get({ channelId: th.channelId }).catch(() => null);
        if (channel && !channel.archivedAt && (await sidecarOf(sessionId))?.botId === botId) { target = { sessionId, channelId: th.channelId, threadId: th.threadId }; break; }
      }
    }
    if (!target) {
      const dm = await bots.ensureDmSession({ botId });
      const fresh = await getBot(botId);
      if (!fresh?.dmChannelId) return { ok: false, reason: 'no DM' };
      target = { sessionId: dm.sessionId, channelId: fresh.dmChannelId, threadId: null };
    }
    if (threadBusy({ botId, ...target })) return { ok: false, reason: 'handoffBusy' };
    await inbox.add({ ...target, botId, postId: null, inner: { workNotesVersion: WORK_NOTES_VERSION, why: oneLine(why, 300), text: String(text ?? '').slice(0, 6000), actSeq, taint, createdAt } });
    await pump(target.sessionId);
    return { ok: true, ...target };
  }

  /**
   * 予約した時刻になった bot を、予約した会話で起こす（core/brain/wakes.mjs）。handoff と同じく、投稿を持たない出来事（inner。kind: 'wake'）を
   * inbox に積んでふつうの道に乗せる。承認・強い bot の確認・［止める］はそのまま効き、走っているターンには途中送信しない。
   * 止めたスレッド・その bot の会話でなくなったものは断る。返りは { ok: true, sessionId, channelId, threadId } | { ok: false, reason }（resting・closed は待てば起こせる）
   */
  async function wakeReserved({ botId, sessionId, channelId, threadId = null, why = '', text, taint = null, wakeKeys } = {}) {
    if (!await allowed()) return { woken: false, reason: 'botDisabled' };
    if (closed) return { ok: false, reason: 'closed' };
    const bot = await getBot(botId);
    if (!bot) return { ok: false, reason: 'nobot' };
    if (resting.until(bot)) return { ok: false, reason: 'resting' };
    if (!sessionId || (await sidecarOf(sessionId))?.botId !== botId) return { ok: false, reason: 'nosession' };
    if (threadId && (stoppedKeys.has(threadKeyOf(channelId, threadId)) || (await threadStopped(channelId, threadId)))) return { ok: false, reason: 'stopped' };
    if (host.updating?.()) return { ok: false, reason: 'updating' };
    await inbox.add({ sessionId, channelId, threadId, botId, postId: null, inner: { kind: 'wake', workNotesVersion: WORK_NOTES_VERSION, why: oneLine(why, 300), text: String(text ?? '').slice(0, 6000), actSeq: null, taint, wakeKeys } });
    await pump(sessionId);
    return { ok: true, sessionId, channelId, threadId };
  }

  /** この bot（B）を呼んだ bot（A）の、このスレッド（無ければ派生元のスレッド）の会話。無ければ null */
  async function callerSession(rec, callerId) {
    const sessionOf = async (channelId, threadId) => {
      const th = await channels.threads.get(channelId, threadId).catch(() => null);
      const id = th?.sessions?.[callerId];
      return id && (await sidecarOf(id))?.botId === callerId ? { sessionId: id, channelId, threadId, origin: th.origin ?? null } : null;
    };
    const own = await sessionOf(rec.channelId, rec.threadId);
    if (own) return own;
    const th = await channels.threads.get(rec.channelId, rec.threadId).catch(() => null);
    return th?.origin ? sessionOf(th.origin.channelId, th.origin.threadId) : null;
  }

  /**
   * B が本文を書いて ok または failed で終わったとき、B を呼んだ bot（A。B の投稿の @ ・channels.post の @ で起こした側）の会話へ、B の返事を「返事」の包みで届けて A を起こす。
   * 人が直接 @B で起こしたときは返さない。A（と A のスレッド）が止められているときも返さない。B の返事が A への @ を含むときは、その @ で起こるので重ねない。
   * 回数・使用量の上限は置かない
   */
  async function returnReply(rec, reply, wokenByReply) {
    if (!await allowed()) return;
    if (closed || rec.stopped || !reply?.text?.trim()) return;
    const channel = await channels.get({ channelId: rec.channelId }).catch(() => null);
    if (!channel || channel.archivedAt) return;
    for (const caller of rec.callers.values()) {
      // 返事（2 件目からの投稿を含む）の @ で実際に起きた相手だけ飛ばし、止められた呼び出し元へは返事の包みで 1 回だけ届ける
      if (caller.botId === rec.botId || wokenByReply?.has(caller.botId) || rec.explicitMentions.has(caller.botId)) continue;
      const target = await callerSession(rec, caller.botId);
      if (!target || !(await getBot(caller.botId))) continue;
      if ((await threadStopped(rec.channelId, rec.threadId)) || (await threadStopped(target.channelId, target.threadId))) continue;
      const key = threadKeyOf(target.channelId, target.threadId);
      if (key && stoppedKeys.has(key)) continue;
      // 休憩中なら、返事を送信待ちにする（休みが明けたら配る）
      // 返事の包みで起こす呼び手のターンは、このターンの払い手を継ぐ（B1-3）
      const paid = rec.actor ? { actor: rec.actor } : {};
      if (await restingWake(await getBot(caller.botId), { id: target.channelId }, target.threadId, reply, { fromChannelId: rec.channelId, replyFrom: rec.botId, ...paid })) continue;
      await inbox.add({ sessionId: target.sessionId, botId: caller.botId, channelId: target.channelId, threadId: target.threadId, postId: reply.id, reply: rec.botId, ...paid });
      if (target.threadId) await bumpCalls(target.channelId, target.threadId);
      await pump(target.sessionId);
    }
  }

  /** ターンの投稿に assistant の文章と提示を入れて state を決める。本文のある返事なら failed でも @ と呼び元へ届ける */
  async function finalizePost(rec, state, ok, { limited = false, loginExpired = null } = {}) {
    const lng = locale();
    // 上限の文が本文として溜まっていても、bot の発言にしない（#329）
    let text = replyText([...rec.parts, rec.cur], { limited, limitError: rec.limitError });
    const none = { woke: null, reply: null, post: null };
    const current = await channels.getPost({ channelId: rec.channelId, postId: rec.postId }).catch(() => null);
    if (!current || current.deletedAt) return none;
    if (!mayFinish(rec)) {
      await channels.edit({ channelId: rec.channelId, postId: rec.postId, state: 'stopped' }, botAuthor(rec.botId));
      return none;
    }
    const bodyByBot = rec.filled || (current.text !== PLACEHOLDER && current.text !== rec.lastWritten);
    // channels.post で明示的に書いた本文も残し、assistant の文章をその後ろに置く。
    if (rec.spoke && bodyByBot && text) text = postText(`${current.text}\n\n${text}`);
    const hasBody = Boolean(text || (bodyByBot && current.text !== PLACEHOLDER && current.text.trim()));
    if (!text && state === 'failed' && !bodyByBot) text = agentT(lng, 'channel.turn.failed', { error: rec.error ?? '' });
    // 使用量の上限で終わったターンは、bot の発言に「止めました」も上限の文も書かない（知らせは Pleiad の投稿）。bot が書いた分は残す
    // 何も言わずに終わった（文章を書かずにリアクションだけ・黙ってやめる）・上限で何も書けなかった: 投稿は残さない。
    // 消す（remove）と「削除された投稿」の行が残るので、取り下げる（withdraw。流れ・スレッド・bot の文脈のどれからも消える）
    const hasFiles = rec.presents.length || current.presents?.length || current.attachments?.length;
    if (!text && !bodyByBot && !hasFiles && (state === 'done' || limited)) { await channels.withdraw({ channelId: rec.channelId, postIds: [rec.postId] }); return none; }
    const edit = { channelId: rec.channelId, postId: rec.postId, state };
    // ログイン切れの失敗は、機械が読める記録（種類と切れた接続先の id・表示名）を投稿に載せる
    if (loginExpired) edit.notice = { kind: 'loginExpired', botId: rec.botId, loginExpired };
    if (state === 'failed' && hasBody) edit.failedWithBody = true;
    // 返事の無い失敗: 理由は投稿の failure に持つ。画面は本文でなく「✕ 失敗 · 理由」と［やり直す］を返事の場所に出す（本文の失敗文は、画面の外の読み手のために残す）
    else if (state === 'failed') edit.failure = oneLine(rec.error ?? '', 300);
    // bot がこのターンの投稿に付けた「要確認」（channels.post の state: 'checking'。ルーティンの実行の状態になる）は、終わりで done に戻さない
    if (state === 'done' && current.state === 'checking') edit.state = 'checking';
    // 文章が無く提示だけで終わったら、待ちの印「…」を空にする（提示があれば本文は空でよい）。何も書けずに止めた投稿は「…」のまま残し、画面が「■ 中断しました」を出す（空の本文は channels.edit が断る）
    if (text) edit.text = text; else if (!bodyByBot && current.text === PLACEHOLDER && hasFiles) edit.text = '';
    if (rec.presents.length) edit.presents = rec.presents;
    const saved = await channels.edit(edit, botAuthor(rec.botId));
    const deliver = (ok || state === 'failed') && !rec.stopped && !limited && hasBody;
    // 返事を何件かに分けて書いたなら、呼んだ bot へ返すのは最後の 1 件（その前の投稿は文脈として一緒に渡る）
    // bot が channels.post で入れた返事の @ は、書いたときに解いてある（onPosted の extra.filled）。ここで重ねて起こさない
    return { woke: deliver && !rec.filled && saved?.mentions?.some((m) => !isPersonMention(m)) ? saved : null, reply: deliver && saved ? (rec.explicit ?? saved) : null, post: saved };
  }

  // ------------------------------------------------------------ 止める

  /** このスレッドから bot が起こして新しくできたスレッド（origin で結ばれたもの。孫も）。止める対象を広げるのに使う */
  async function derivedThreads(channelId, threadId) {
    const all = (await channels.threads.list?.(channelId).catch(() => [])) ?? [];
    const found = [];
    const seen = new Set([threadId]);
    for (let queue = [threadId]; queue.length;) {
      const from = queue.shift();
      for (const th of all) {
        if (seen.has(th.threadId) || th.origin?.channelId !== channelId || th.origin?.threadId !== from) continue;
        seen.add(th.threadId); found.push(th.threadId); queue.push(th.threadId);
      }
    }
    return found;
  }

  async function stopThread({ channelId, threadId }, author) {
    if (!threadKeyOf(channelId, threadId)) return;
    // 元のスレッドの stopped は channels の service が先に残している。派生のスレッドは、ここで同じ印を残してから止める
    const derived = await derivedThreads(channelId, threadId);
    for (const id of derived) await channels.threads.update(channelId, id, { stopped: { by: author, at: now() } }).catch((e) => log('could not mark a derived thread stopped:', errText(e)));
    for (const id of [threadId, ...derived]) await stopOne(channelId, id);
  }

  /**
   * [止める] を押した（確かめを開いた）後でも、止めるものがまだあるか。turns = 確かめを開いた時にこのスレッドで走っていた bot のターン
   * （botId → 開始時刻 ms。ThreadState.liveSince）。確かめている間に終わった・次の応答に替わったものを止めず、
   * 止めるものが無いのに「止めた」記録（stopped）と「中断しました」の投稿を残さないための確認（ChannelService.hooks.stopTargets）。
   * 止めるもの = stopThread が止める範囲（このスレッドと派生のスレッド）の、走っている・始めているターン・保留の出来事・生きている委譲の子。
   * ターンは終わっていて子や出来事だけが残っているときは、まだ止めるものがあるので true
   */
  async function stopTargets({ channelId, threadId, turns }) {
    if (!threadKeyOf(channelId, threadId)) return true;
    const scope = [threadId, ...await derivedThreads(channelId, threadId)];
    const inScope = (x) => x.channelId === channelId && scope.includes(x.threadId);
    const running = [...active.values()].filter((rec) => inScope(rec) && !rec.ended);
    const beginning = [...starting.values()].filter(inScope);
    // 開いているスレッドで今走っているターン（botId → 開始時刻）
    const here = new Map([...running, ...beginning].filter((x) => x.threadId === threadId && x.botId).map((x) => [x.botId, x.startedAt]));
    const marked = Object.entries(turns ?? {});
    // 開いた時のターンのどれかが終わって別のターンが走っている、または開いた時の印に無い bot の応答が走っている:
    // 確かめていない新しい応答は止めない（一部だけ印が一致しても、残りを巻き込まない）
    if (marked.length && here.size && [...here].some(([botId, at]) => !marked.some(([markedBotId, markedAt]) => markedBotId === botId && markedAt === at))) return false;
    if (running.length || beginning.length) return true;
    for (const id of scope) if ((await inbox.list({ channelId, threadId: id, status: 'pending' })).length) return true;
    // ターンが終わっていても、委譲の子が走り続けているなら止められる（stopOne と同じ会話の集まり）
    for (const id of scope) {
      const th = await channels.threads.get(channelId, id).catch(() => null);
      for (const sessionId of Object.values(th?.sessions ?? {})) if (typeof sessionId === 'string' && host.hasLiveChildren?.(sessionId)) return true;
    }
    return false;
  }

  async function stopOne(channelId, threadId) {
    const key = threadKeyOf(channelId, threadId);
    stoppedKeys.add(key);
    for (const [id, entry] of creating) if (id.startsWith(`${key}/`)) entry.controller.abort();
    const lng = locale();
    try {
      // 保留中の出来事を取り消す（渡している最中のものは、止めるターンの中で扱う）
      const pending = (await inbox.list({ channelId, threadId, status: 'pending' })).map((i) => i.id);
      if (pending.length) await discardPending(pending);
      const running = [...active.values()].filter((rec) => rec.channelId === channelId && rec.threadId === threadId && !rec.ended);
      for (const rec of running) rec.stopped = true;
      // 走っているターンの有無にかかわらず、このスレッドの bot の会話を止める。abortSessions はその会話が委譲（pleiad_delegate）で作った子のタスクも取り消す。
      // ターンはもう終わっていて、委譲の子だけが走り続けているときも、［止める］で止まる
      const th = await channels.threads.get(channelId, threadId).catch(() => null);
      const sessionIds = new Set([...running.map((rec) => rec.sessionId), ...Object.values(th?.sessions ?? {}).filter((id) => typeof id === 'string')]);
      await Promise.all([...sessionIds].map((sessionId) => host.abortSessions?.({ sessionId, reason: 'user' })));
      // 画面は「■ 中断しました · 時刻」を返事の場所に出す（誰が止めたかは ThreadState.stopped.by）。state の stopped が、その行の印
      await systemPost(channelId, threadId, agentT(lng, 'channel.stopped'), 'stopped');
    } finally { await refreshThread(channelId, threadId); }
  }

  // ------------------------------------------------------------ 起動

  /** 前の起動で終わらなかった作業中の印（ターンの投稿・スレッドの状態）を片付ける */
  async function recoverStale() {
    const stale = async (channelId, threadId) => {
      try {
        const page = await channels.read({ channelId, ...(threadId ? { threadId } : {}), limit: 100 });
        for (const p of page.posts) {
          if (p.deletedAt || !p.turn || (p.state !== 'working' && p.state !== 'waiting')) continue;
          if (active.get(p.turn.sessionId)) continue;
          await channels.edit({ channelId, postId: p.id, state: 'stopped' }, botAuthor(p.turn.botId));
        }
      } catch (e) { log('could not clear a stale working mark:', errText(e)); }
    };
    for (const th of (await channels.threads.list?.()) ?? []) {
      if (th.state !== 'working' && th.state !== 'waiting') continue;
      await stale(th.channelId, th.threadId);
      await refreshThread(th.channelId, th.threadId);
    }
    for (const ch of (await channels.list().catch(() => [])).filter((c) => c.kind === 'dm')) await stale(ch.id, null);
  }

  async function start() {
    closed = false;
    try {
      await inbox.load();
      const keptIds = [
        ...[...active.values()].flatMap(rec => rec.itemIds),
        ...[...liveSteers.values()].flatMap(steer => steer.ids),
      ];
      const { sessions } = await inbox.recover(keptIds);
      await recoverStale();
      // サーバーが立ち上がりきってから配り直す。休みは保存した時刻と上限の記録から求め直す（起動では勝手に解かない）
      const timer = setTimeout(() => {
        for (const id of sessions) pump(id);
        void recheckResting({ keep: true });
      }, 0);
      timer.unref?.();
    } catch (e) { log('start failed:', errText(e)); }
  }

  function stop() {
    closed = true;
    for (const entry of creating.values()) entry.controller.abort();
    for (const rec of active.values()) clearTimeout(rec.timer);
    blocked.clear();
    updateDeferred.clear();
    followers.clear();
    waitingBySession.clear();
    waitingPlaces.clear();
    resting.stop();
  }

  function threadBusy({ botId, channelId = null, threadId = null }) {
    const hit = (rec) => rec?.botId === botId && (threadId
      ? rec.threadId === threadId && (!channelId || rec.channelId === channelId)
      : Boolean(channelId) && rec.channelId === channelId && !rec.threadId);
    return [...active.values()].some((rec) => !rec.ended && hit(rec)) || [...starting.values()].some(hit);
  }

  return {
    async deletionBlocked(botId) {
      if ([...starting.values()].some(x => x.botId === botId)) return true;
      return (await inbox.list()).some(x => x.botId === botId && (x.status === 'delivering' || (x.status === 'pending' && !x.reaction?.quiet)));
    },
    async cleanupBot(botId) {
      const rows = (await inbox.list()).filter(x => x.botId === botId);
      if (rows.length) await discardPending(rows.map(x => x.id));
      // 休みと送信待ち（resting.json）も残さない。消した bot の分は、配る相手が居ないまま残る
      discardWaiting(resting.waiting({ botId }));
      resting.clear({ id: botId }, { announce: false });
    },
    channels, bots, memory, host, emit, now, inbox,
    isUpdateDeferred: (sessionId) => updateDeferred.has(sessionId),
    initialDeliveredFor: (sessionId) => Boolean(active.get(sessionId)?.committed),
    async routineSessionFor(routineId, threadId) {
      const held = [...active.values()].find(rec => rec.kind === 'routine' && rec.routineId === routineId && rec.threadId === threadId);
      if (held) return { sessionId: held.sessionId, channelId: held.channelId, started: true };
      const pending = (await inbox.list({ status: 'pending' })).find(item => item.threadId === threadId && item.postId === threadId);
      if (!pending) return null;
      const sb = await sidecarOf(pending.sessionId);
      if (sb?.kind !== 'routine' || sb.routineId !== routineId || sb.threadId !== threadId) return null;
      return { sessionId: pending.sessionId, channelId: pending.channelId, started: false };
    },
    start, stop, onFree, onPosted, onReacted, claimPost, wake, wakePost, handoff, wakeReserved, stopThread, stopTargets, turnExtras, restoreTurn, liveSteersFor, itemIdsFor, callersFor, threadOfSession, sessionsOfThread, onTurnEvent, onTurnReplayEnd, onTurnEnd, onPermission, onCompacted, branchThread, resendThread, retryTurn, pendingPosts, withdrawPending, setThreadPlace, reservedCwdFor, wakeBot, recheckResting,
    /**
     * 会話の「今の会話」（#261）。置き換えられた会話（sidecar `bot` の supersededBy）は、鎖をたどった末尾の会話を返す。置き換えられていなければ sessionId 自身。
     * sessions.send と子の完了の知らせが、宛先の会話が置き換えられていたときに今の会話へ届けるのに使う。輪・消えた引き継ぎ先は、転送せずその手前で止める
     */
    currentSessionOf: (sessionId) => currentSessionOf(sessionId, readSidecar),
    /**
     * 置き換えられた会話（#261）の、置き換えられたスレッドと、スレッドの今の会話。置き換えられていなければ null（スレッドがこの会話を指していれば印は古いので外して null）。
     * 明示の channels.post が、その会話から、置き換えられたスレッドへ書くのを断るのに使う（turnExtras・restoreTurn と同じ判定。supersededState）
     */
    supersededThread: async (sessionId) => {
      const sb = await sidecarOf(sessionId);
      if (!sb?.botId) return null;
      const state = await supersededState(sessionId, sb, sb.botId);
      return state.superseded ? { channelId: sb.channelId, threadId: sb.threadId, current: state.current } : null;
    },
    /** 同じ bot がそのスレッド（threadId。無ければ channelId の DM）でターンを始めている・走らせているか */
    threadBusy,
    /** テスト・診断用: 走っている bot のターンの数 */
    activeCount: () => active.size,
    /** 使用量の上限で休んでいれば解除の時刻（ms）。bots.overview の restingUntil */
    restingUntil: (bot) => resting.until(bot),
    /**
     * bot の会話（sessionId）が、いま使用量の上限で休んでいる枠に乗っていれば解除の時刻（ms）。bot の会話でなければ null。
     * 枠は会話の設定（backend・model・接続先・アカウント）で決まるので、bot の設定ではなく会話の設定で見る（候補を替えた先の会話は別の枠）。
     * 休んでいる会話で新しいターンを始めても、上限の 1 文で終わるだけなので、完了通知・コマンドの知らせ・sessions.send は休みが明けるまで始めない
     */
    restingSession: async (sessionId) => {
      const sb = await sidecarOf(sessionId);
      if (!sb?.botId) return null;
      const bot = await getBot(sb.botId);
      return bot ? resting.until(bot) : null;
    },
  };
}
