// 操作の関所（core/ops/registry.mjs の invoke）で、呼んだ主体をその主体のワークスペースへ狭める。
// 会話の workspaceId は info.workspaceId（個人・Pleiad が持たない会話は null。core/conversations.mjs の conversationWorkspaceAccess）。
//
// 主体のワークスペース（workspaceOfActor が決める。サーバーの opsDeps）:
//   - AI（会話に束縛された呼び出し）… その会話のワークスペース
//   - 人の画面・束縛されない CLI … デスクトップで選んでいるワークスペース（ブラウザー版は、その窓の browserWorkspaceKey に固定）
//
// 狭めるもの:
//   - ctx.sessions（list・rows）と ctx.app（searchSessions・sessionRoots・sentMessages・running）を、そのワークスペースの会話だけに差し替える
//   - ctx.actorWorkspaceId … 主体のワークスペース（作る bot・会話に付ける。個人は null）
//   - AI が最上位の入力の欄（sessionId・parentSessionId・sourceSessionId・sessionIds・parentSessionIds）でほかのワークスペースの会話を名指したら、
//     無い会話と同じ SESSION_NOT_FOUND で断る（在ることを明かさない）。人は断らない（画面は今のワークスペースの会話しか並べない）。
//     入れ子の欄は、routines の trigger.scope.sessionIds だけを見る（イベントのトリガが見張る会話。ほかの入れ子の欄はここでは見ない）
//   - 共有ホストのメンバー（ホストのオーナーではない人。createFixedScopeNarrow の nonOwner）は、人でも同じ欄で断る（firstOutsideSession）。
//     オーナーは断らない（画面が今のワークスペースの会話しか並べないので、自分の別のワークスペースの会話は名指さない）
//   - 共有ホストのメンバー（人・その人のターンで動く AI）の bot の設定・削除（isBotManageOp）は、Plus の名簿で組織の owner・admin と
//     確かめられたときだけ通し、ほかは ORG_ADMIN_ONLY で断る。ホストのオーナーには掛けない
//   - 持ち物（チャンネル・bot の定義・ToDo・記憶の bot の層・brain）も同じ形で閉じる。下の「持ち物」の節
//   - ctx.sessionInWorkspace(id)（AI だけ）… op が入力の欄の外で選んだ会話（sessions.send の転送先）が同じ所かを、op の中で確かめる
//   - ctx.delegation（委譲のタスク。delegation.* の op のときだけ）… 一覧は、依頼元の会話がそのワークスペースのタスクだけ。
//     AI の get・instructions は、依頼元が外のタスクを無いタスク（TASK_NOT_FOUND）にする。
//     人は、親もタスクも名指さない一覧（バックグラウンドの一覧）だけを狭める（会話の委譲カード・通知から開く詳細は今までどおり）
import { agentT } from '../i18n.mjs';
import { OpError } from './registry.mjs';
import { matchesSearch, searchTerms } from '../notifications.mjs';
import { inWorkspace, storedWorkspace } from '../../web/workspace-key.mjs';

/**
 * 共有ホストのメンバー（持ち主ではない人・その人のターンで動く AI）に許す書く操作の領域。
 * 会話・ワークスペースの持ち物（チャンネル・bot・記憶・brain・ToDo・ページ・worktree・委譲・会話のシェル）に閉じるものだけ。
 * これ以外の書く操作（settings・compatEndpoints・apiKeys・secrets・mcp・hooks・context の global・routines・app・remote・plus・notify・statuses・browser の PC 設定など）は、
 * PC 全体の設定を変える操作として HOST_OWNER_ONLY で断る（新しく増えた PC 全体の設定の操作も既定で閉じる）。
 */
const MEMBER_WRITABLE_AREAS = new Set([
  'sessions', 'todos', 'todoLists', 'todoBoards', 'workspace', 'delegation',
  'worktrees', 'shell', 'channels', 'bots', 'memory', 'brain',
  'notifications', 'drafts', 'attachments', 'probe',
  // チャンネルの通話の合図（core/ops/call.mjs）。入れる通話は op がチャンネルの people で確かめる（第 2 段 B1-5）
  'call',
]);
// rows.read: 動くのはその人のスレッドの既読だけ（channels.markRead と同じ。ホストに 1 つのチャットの既読は core/rows/place.mjs が動かさない）
const MEMBER_WRITABLE_OPS = new Set(['context.refresh', 'context.setSessionMcp', 'browser.useProfile', 'computer.stop', 'rows.read']);

/** PC 全体の設定を変える書く操作か（読むだけ・会話とワークスペース内の操作は false） */
export function isHostWideWriteOp(op) {
  if (!op || typeof op.id !== 'string') return false;
  if (op.risk === 'read') return false;
  const area = op.id.split('.')[0];
  if (MEMBER_WRITABLE_AREAS.has(area) || MEMBER_WRITABLE_OPS.has(op.id)) return false;
  return true;
}

// bot を使うだけの操作。ほかの書き込みは管理操作とし、作成時だけ一般メンバーにも許す。
const BOT_USE_OPS = new Set(['bots.routing']);

export function isBotManageOp(op) {
  if (!op || typeof op.id !== 'string' || !op.id.startsWith('bots.')) return false;
  return op.risk !== 'read' && !BOT_USE_OPS.has(op.id);
}

const createsInWorkspace = op => op?.id === 'bots.create' || op?.id === 'channels.create';

async function checkOrganizationWrite(op, workspaceId, canManage, locale) {
  const creating = createsInWorkspace(op);
  if (!workspaceId || (!creating && !isBotManageOp(op))) return;
  if (await canManage(creating)) return;
  if (creating) throw new OpError('ORG_MEMBER_ONLY', agentT(locale, 'ops.errors.ORG_MEMBER_ONLY', { id: op.id }));
  throw new OpError('ORG_ADMIN_ONLY', agentT(locale, 'ops.errors.ORG_ADMIN_ONLY', { id: op.id }));
}

async function checkChats(canSee, actor, args, locale) {
  if (!canSee) return;
  const outside = await firstOutsideSession(args, canSee, [actor?.sessionId]);
  if (outside) throw new OpError('SESSION_NOT_FOUND', agentT(locale, 'ops.errors.SESSION_NOT_FOUND', { id: outside }));
}

/** 会話を名指す、最上位の入力の欄（sessionIds・parentSessionIds は配列） */
export const SESSION_ARG_KEYS = Object.freeze(['sessionId', 'parentSessionId', 'sourceSessionId']);

/** 入力が名指す会話の id（重なりなし） */
export function namedSessions(args) {
  if (!args || typeof args !== 'object') return [];
  const ids = SESSION_ARG_KEYS.map((key) => args[key]);
  if (Array.isArray(args.sessionIds)) ids.push(...args.sessionIds);
  if (Array.isArray(args.parentSessionIds)) ids.push(...args.parentSessionIds);
  // routines.create・update のイベントのトリガが見張る会話（trigger.scope.sessionIds。scope: 'all' は文字列で、ここには入らない）
  const watched = args.trigger?.scope?.sessionIds;
  if (Array.isArray(watched)) ids.push(...watched);
  return [...new Set(ids.filter((id) => typeof id === 'string' && id))];
}

/**
 * 名指された会話のうち、そのワークスペースの外のものの最初の id（無ければ null）。
 * 画面の経路（WS の命令・HTTP）と操作の関所（共有ホストのメンバーの人の呼び出し）で同じ検査を使う。
 * @param {object} args 命令・操作の入力
 * @param {(id: string) => boolean | Promise<boolean>} inside そのワークスペースの会話か
 * @param {string[]} [extra] 入力の外で名指された会話（命令ごとの絞り込みの 1 件）
 */
export async function firstOutsideSession(args, inside, extra = []) {
  const ids = [...new Set([...extra.filter((id) => typeof id === 'string' && id), ...namedSessions(args)])];
  for (const id of ids) if (!(await inside(id))) return id;
  return null;
}

/** ctx.delegation を狭める op か（委譲のタスクを読む op は delegation.* にまとまっている） */
export const readsDelegation = (op) => typeof op?.id === 'string' && op.id.startsWith('delegation.');

/**
 * ctx.delegation（サーバーの opsDeps の delegation）を、そのワークスペースの会話から委譲したタスクだけに狭める。
 * 依頼元が無いタスク・Pleiad が持たない会話のタスクは個人のもの（会話の workspaceId が無いのと同じ）。
 * @param {object} delegation 元の ctx.delegation（list(owner)・get(taskId, offset)・instructions(taskId) ほか）
 * @param {(id: string) => boolean} allowed そのワークスペースの会話か（access の返り値）
 * @param {object} o
 * @param {string|null} o.workspaceId
 * @param {boolean} o.agent AI の呼び出しなら、get・instructions も依頼元が外のタスクを null にする
 */
export function narrowDelegation(delegation, allowed, { workspaceId, agent }) {
  if (!delegation) return delegation;
  const inside = (r) => Boolean(r) && (r.parentSessionId ? allowed(r.parentSessionId) : workspaceId === null);
  return {
    ...delegation,
    list: (owner) => (delegation.list(owner) ?? []).filter(inside),
    ...(delegation.byIds ? { byIds: ids => delegation.byIds(ids).filter(inside) } : {}),
    ...(delegation.descendants ? { descendants: (roots) => (delegation.descendants(roots) ?? []).filter(inside) } : {}),
    // 委譲ごとの選択と結果の素材（delegation.stats）。依頼元がそのワークスペースの外のものは混ぜない
    ...(delegation.attempts ? { attempts: (range) => (delegation.attempts(range) ?? []).filter(inside) } : {}),
    ...(agent ? {
      get: (taskId, offset) => { const r = delegation.get(taskId, offset); return inside(r) ? r : null; },
      instructions: (taskId) => (inside(delegation.get(taskId)) ? delegation.instructions(taskId) : null),
    } : {}),
  };
}

// ---- 持ち物（チャンネル・bot の定義・記憶・ToDo・brain）。bot とそのチャンネルは、作ったワークスペースのもの（bot.workspaceId。個人は無し）。
// 組み込みの bot（plain。「bot なし」）はどのワークスペースにも居る。チャンネルの持ち主は channel.workspaceId（無ければ個人。DM は bot に従う。一時チャットは個人）。
//   - AI が最上位の入力の欄でほかのワークスペースのチャンネル・bot を名指したら、無いものと同じ CHANNEL_NOT_FOUND・BOT_NOT_FOUND で断る（在ることを明かさない）。
//     無い id は断らない（handler が自分の「無い」で答える）。人は読む op では断らない（画面は今のワークスペースのものしか並べない）。
//     人の書き込み（bot・brain・チャンネル・ルーティン・記憶）は、切り替えの前に開いていた画面からの書き込みを止める安全網として、書く先が外なら断る（refuseOutsideHumanWrite）
//   - ctx.workspaceScope … 一覧・検索を主体のワークスペースへ狭める部品（AI・人どちらにも渡す。handler が使う）

/** チャンネルを名指す、最上位の入力の欄 */
export const CHANNEL_ARG_KEYS = Object.freeze(['channelId']);
/** bot を名指す、最上位の入力の欄（どの op でも） */
export const BOT_ARG_KEYS = Object.freeze(['botId']);
/** bot の id の並びの欄（チャンネルのメンバー・起こす bot の確認） */
export const BOT_LIST_ARG_KEYS = Object.freeze(['members', 'confirmedWake']);
/** routines.* だけでルーティンを指す欄 */
export const ROUTINE_ARG_KEYS = Object.freeze(['routineId']);
/** 人の書き込みでも、今のワークスペースの外を断る領域（bot（bot の brain を含む）・チャンネル（投稿を含む）・ルーティン・記憶） */
const HUMAN_SCOPED_WRITE_AREAS = new Set(['bots', 'brain', 'channels', 'routines', 'memory']);

/** 人の、id を指した書き込みのうち、今のワークスペースの外の持ち物を断る op か（読む op は今までどおり断らない） */
export function refusesOutsideHumanWrite(op) {
  if (!op || typeof op.id !== 'string' || op.risk === 'read') return false;
  return op.id === 'sessions.carry' || HUMAN_SCOPED_WRITE_AREAS.has(op.id.split('.')[0]);
}
/** channels.* だけで bot を指す欄（投稿・予約投稿の宛先）と、memory.* だけで bot を指す欄（記憶の層） */
const BOT_ARG_KEYS_BY_AREA = Object.freeze({ channels: ['to'], memory: ['layer'] });
/** id の欄に入るが、bot・チャンネルの id ではない呼び名 */
const ALIASES = new Set(['self', 'plain', 'home', 'user', 'you', 'here', 'everyone']);

/**
 * 入力が名指すチャンネル・bot・ルーティンの id（重なりなし。呼び名は除く）。op の領域（channels・memory・routines）で見る欄が増える。
 * bots.update の pulse.channelId（心拍の投稿先）と、memory.write・edit の sources[].channelId（投稿の出どころ）も、チャンネルを名指す欄として拾う
 */
export function namedBelongings(args, op) {
  const out = { channelIds: [], botIds: [], routineIds: [] };
  if (!args || typeof args !== 'object') return out;
  const area = typeof op?.id === 'string' ? op.id.split('.')[0] : '';
  const text = (v) => (typeof v === 'string' && v && !ALIASES.has(v) ? [v] : []);
  for (const key of CHANNEL_ARG_KEYS) out.channelIds.push(...text(args[key]));
  if (area === 'bots') out.channelIds.push(...text(args.pulse?.channelId));
  if (area === 'memory' && Array.isArray(args.sources)) {
    for (const s of args.sources) if (s?.kind === 'post') out.channelIds.push(...text(s.channelId));
  }
  if (area === 'routines') for (const key of ROUTINE_ARG_KEYS) out.routineIds.push(...text(args[key]));
  for (const key of [...BOT_ARG_KEYS, ...(BOT_ARG_KEYS_BY_AREA[area] ?? [])]) out.botIds.push(...text(args[key]));
  for (const key of BOT_LIST_ARG_KEYS) if (Array.isArray(args[key])) for (const v of args[key]) out.botIds.push(...text(v));
  out.channelIds = [...new Set(out.channelIds)];
  out.botIds = [...new Set(out.botIds)];
  out.routineIds = [...new Set(out.routineIds)];
  return out;
}

/**
 * その人が、チャンネルの people に名前で居るか（第 2 段 B1-5。メンバーの見える範囲）。people は招いた人の並び（core/channels/types.mjs）。
 * 組織の bot の DM は作成者だけがメンバーとして開ける。ホストのオーナーはこの検査を通さない（people が無ければオーナーだけ = channelPeople）
 */
export function channelHasPerson(channel, uid) {
  if (!channel || channel.home || typeof uid !== 'string' || !uid) return false;
  if (channel.kind === 'dm') return Boolean(channel.workspaceId) && channel.createdBy === uid;
  if (!['channel', 'direct'].includes(channel.kind)) return false;
  return Array.isArray(channel.people) && channel.people.some((p) => p?.uid === uid);
}

/**
 * 共有ホストのメンバーの画面で、名指したチャンネルが見えなくても断らない op（通話から出るのは確かめない。core/ops/call.mjs の call.leave）
 */
const MEMBER_UNCHECKED_OPS = new Set(['call.leave']);

/**
 * 持ち物を主体のワークスペースへ狭める部品（ctx.workspaceScope）。
 * @param {object} o
 * @param {string|null} o.workspaceId 主体のワークスペース（個人は null）
 * @param {boolean} o.enforce AI の呼び出しか（名指しの断りは AI だけ）
 * @param {object} o.belongings サーバーの持ち物の引き当て
 * @param {(id: string) => Promise<{ workspaceId?: string|null, plain?: boolean }|null>} o.belongings.bot bot の持ち主（無ければ null）
 * @param {() => Promise<object[]>} o.belongings.bots bot の一覧（workspaceId・plain つき）
 * @param {(id: string) => Promise<{ workspaceId?: string|null }|null>} o.belongings.channel チャンネルの持ち主（無ければ null。'home' は一時チャット）
 * @param {(id: string) => Promise<object|null>} [o.belongings.routine] ルーティン（無ければ null）
 * @param {(routine: object) => Promise<string|null>} [o.belongings.routineWorkspace] ルーティンのワークスペース（core/routines/workspace.mjs の決まり。個人は null）
 * @param {(id: string) => Promise<boolean>} [o.sessionInWorkspace] 会話がこのワークスペースのものか（通知の絞り込み。人にも AI にも使う）
 * @param {string|null} [o.memberUid] 共有ホストのメンバーの画面なら、その人の uid（第 2 段 B1-5）。渡せば、チャンネルはその人が people に居るものと、自分が作った組織の bot の DM だけ見える
 *   （一時チャット・people の無い通常のチャンネルは見えない）。空文字は「誰でもない」（uid の分からないメンバーには何も見せない）
 * @param {string} [o.locale]
 */
export function createBelongingsScope({ workspaceId, enforce, belongings, sessionInWorkspace, memberUid = null, viewer = memberUid, locale }) {
  const ws = storedWorkspace(workspaceId);
  const same = (value) => inWorkspace({ workspaceId: value }, ws);
  const botVisible = (bot) => Boolean(bot) && (bot.plain === true || same(bot.workspaceId));
  const member = typeof memberUid === 'string';
  const channelVisible = (channel) => Boolean(channel) && same(channel.workspaceId) && (channel.kind === 'direct' ? channelHasPerson(channel, viewer) : !member || channelHasPerson(channel, memberUid));
  // 無い id は「見える」に数える（handler が自分の BOT_NOT_FOUND・CHANNEL_NOT_FOUND で答え、ここでは在り方を明かさない）
  const botInWorkspace = async (id) => { const b = await belongings.bot(id).catch(() => null); return !b || botVisible(b); };
  const channelInWorkspace = async (id) => { const c = await belongings.channel(id).catch(() => null); return !c || channelVisible(c); };
  // ルーティンの持ち主は、動かす bot（plain なら投稿先のチャンネル）で決まる。引けなければ見えないものに数える（一覧）
  const routineVisible = async (routine) => (belongings.routineWorkspace ? same(await belongings.routineWorkspace(routine)) : true);
  const routineInWorkspace = async (id) => {
    const r = await Promise.resolve(belongings.routine?.(id)).catch(() => null);
    return !r || routineVisible(r).catch(() => false);
  };
  /**
   * 通知の行がこのワークスペースのものか。チャンネルを指す行はチャンネルの持ち主で決める（bot のスレッドの会話はチャンネルに従う）。
   * チャンネルを指さずに会話を指す行は、会話の持ち主で決める。どちらも指さない行（同期・リモートの端末の待ち）は host の行（持ち主の端末の話）なので、
   * 持ち主（enforce でない画面）にはどこでも見せ、共有ホストのメンバーの画面と AI（enforce）には個人の所の分にだけ見せる
   * （チームの AI は読めず、markRead の対象にもならない）。
   * 引けない（消えた）チャンネル・会話の行は個人のものとして数える
   */
  const notificationVisible = async (row) => {
    const { sessionId, channelId } = row?.target ?? {};
    if (channelId) { const c = await belongings.channel(channelId).catch(() => null); return c ? channelVisible(c) : same(null); }
    if (sessionId) return sessionInWorkspace ? Boolean(await sessionInWorkspace(sessionId).catch(() => false)) : true;
    return enforce ? ws === null : true;
  };
  return {
    workspaceId: ws, enforce: Boolean(enforce), member, botVisible, channelVisible, botInWorkspace, channelInWorkspace, routineInWorkspace, notificationVisible,
    /** このワークスペースの bot の id（記憶の層・一覧の絞り込み） */
    botIds: async () => (await belongings.bots()).filter(botVisible).map((b) => b.id),
    /** ルーティンの一覧を、このワークスペースのものだけにする */
    async filterRoutines(list) {
      const out = [];
      for (const r of list ?? []) if (await routineVisible(r).catch(() => false)) out.push(r);
      return out;
    },
    /** 受信箱（ctx.notifications）を、このワークスペースの通知だけを見る・既読にするものへ狭める */
    notifications: (inbox) => narrowNotifications(inbox, notificationVisible),
    /** 名指した持ち物がほかのワークスペースにあれば、無いものと同じに断る */
    async refuseOutside(args, op) {
      const { channelIds, botIds, routineIds } = namedBelongings(args, op);
      for (const id of routineIds) if (!(await routineInWorkspace(id))) throw new OpError('ROUTINE_NOT_FOUND', agentT(locale, 'ops.errors.ROUTINE_NOT_FOUND', { id }));
      for (const id of channelIds) if (!(await channelInWorkspace(id))) throw new OpError('CHANNEL_NOT_FOUND', agentT(locale, 'ops.errors.CHANNEL_NOT_FOUND', { id }));
      for (const id of botIds) if (!(await botInWorkspace(id))) throw new OpError('BOT_NOT_FOUND', agentT(locale, 'ops.errors.BOT_NOT_FOUND', { id }));
    },
    /**
     * 人の画面の安全網。切り替えの前に開いていた画面などから、id を指して今のワークスペースの外の bot・チャンネル・ルーティン・記憶へ書こうとしたら、
     * 無いものと同じに断る（refusesOutsideHumanWrite の op だけ。読む op は断らない）。人の画面はどのワークスペースでも一時チャット（home）を出すので、home は断らない。
     * 見るのは書く先（bot・チャンネル・ルーティン・記憶の層）だけ。記憶の出どころ（sources[].channelId）は書く先ではないので、人は今までどおり断らない
     */
    async refuseOutsideHumanWrite(args, op) {
      if (!refusesOutsideHumanWrite(op)) {
        for (const id of namedBelongings(args, op).channelIds) {
          const c = await belongings.channel(id);
          if (c?.kind === 'direct' && !channelVisible(c)) throw new OpError('CHANNEL_NOT_FOUND', agentT(locale, 'ops.errors.CHANNEL_NOT_FOUND', { id }));
        }
        return;
      }
      const target = args && typeof args === 'object' && 'sources' in args ? { ...args, sources: undefined } : args;
      const { channelIds, botIds, routineIds } = namedBelongings(target, op);
      for (const id of routineIds) if (!(await routineInWorkspace(id))) throw new OpError('ROUTINE_NOT_FOUND', agentT(locale, 'ops.errors.ROUTINE_NOT_FOUND', { id }));
      for (const id of channelIds) {
        const c = await belongings.channel(id).catch(() => null);
        if (c && !c.home && !channelVisible(c)) throw new OpError('CHANNEL_NOT_FOUND', agentT(locale, 'ops.errors.CHANNEL_NOT_FOUND', { id }));
      }
      for (const id of botIds) if (!(await botInWorkspace(id))) throw new OpError('BOT_NOT_FOUND', agentT(locale, 'ops.errors.BOT_NOT_FOUND', { id }));
    },
  };
}

/**
 * 受信箱（core/notifications.mjs の list・counts・markRead）を、見える行だけに狭める。
 * 受信箱は上限 200 件程度なので、1 回の呼び出しで全部の行を新しい順に 1 度だけなめて、見える行を集める（見えるかの判定は行 1 つに付き 1 回）。
 * 一覧の頁（種類の絞り込み・before・limit）も件数も、集めた見える行から作る。件数（unread・waiting）は、頁・種類の絞り込みの外の行も含めて、
 * 見える行から数える（元の受信箱の件数と同じ決まり）。既読は、見える行の id だけを元の markRead に渡す（all も、ids も）
 * @param {object} inbox 元の受信箱
 * @param {(row: object) => Promise<boolean>} visible 行が見えるか
 */
export function narrowNotifications(inbox, visible) {
  const PAGE = 100;
  // 元の受信箱の絞り込み（core/notifications.mjs の FILTERS）と同じ: 知らない値は all。試験が、元の受信箱の list と同じ答えかを確かめる
  const KINDS_OF_FILTER = { wait: ['wait'], mention: ['mention'], done: ['done', 'failed'] };
  /** 見える行を、新しい順（seq の降順）に全部集める */
  async function visibleRows() {
    const rows = [];
    let cursor = null;
    for (;;) {
      const page = inbox.list({ filter: 'all', before: cursor, limit: PAGE });
      for (const row of page.items) if (await visible(row)) rows.push(row);
      cursor = page.items.at(-1)?.seq;
      if (!page.hasMore || cursor == null) return rows;
    }
  }
  const countsOf = (rows) => ({ unread: rows.filter((r) => r.unread).length, waiting: rows.filter((r) => r.kind === 'wait' && r.resolvedAt === undefined).length });
  return {
    report: (problem) => inbox.report(problem),
    async list({ filter = 'all', before = null, limit = 50, unread = false, q = null } = {}) {
      const size = Math.min(Math.max(Math.trunc(limit) || 50, 1), PAGE);
      const rows = await visibleRows();
      const kinds = Object.hasOwn(KINDS_OF_FILTER, filter) ? KINDS_OF_FILTER[filter] : null;
      const terms = searchTerms(q);
      const cursor = Number.isFinite(before) && before ? before : null;   // 元の受信箱も、0 は「指さない」と同じに読む
      const matching = rows.filter((r) => (kinds === null || kinds.includes(r.kind)) && (unread !== true || r.unread) && matchesSearch(r, terms) && (cursor === null || r.seq < cursor));
      return { items: matching.slice(0, size), hasMore: matching.length > size, ...countsOf(rows) };
    },
    async counts() { return countsOf(await visibleRows()); },
    /** 決着していないあなた待ち（元の waits と同じ形）。見える行だけ */
    async waits() {
      const items = [];
      for (const row of inbox.waits().items) if (await visible(row)) items.push(row);
      return { items, waiting: items.length };
    },
    /** ids のうち決着したあなた待ち（元の settled と同じ形）。見える行だけ */
    async settled(ids) {
      const rows = [];
      for (const row of inbox.settled(ids)) if (await visible(row)) rows.push(row);
      return rows;
    },
    /** 「答えずに外す」。見えない行は無いものと同じ（false） */
    async dismiss(id) {
      const row = (await inbox.waits()).items.find((r) => r.id === id);
      return row && (await visible(row)) ? inbox.dismiss(id) : false;
    },
    async markRead({ ids = null, all = false } = {}) {
      const rows = await visibleRows();
      const named = new Set(Array.isArray(ids) ? ids : []);
      const mine = rows.filter((r) => r.unread && (all || named.has(r.id))).map((r) => r.id);
      return mine.length ? inbox.markRead({ ids: mine }) : { changed: 0 };
    },
  };
}

/**
 * 人の画面（ワークスペースを固定した呼び出し）の関所。ctx.sessions・ctx.app は呼び出し元が先に狭めて渡すので、
 * ここでは委譲の一覧（親もタスクも名指さない一覧のとき）と、持ち物の絞り込み（ctx.workspaceScope）を渡す
 * @param {object} o
 * @param {string|null} o.workspaceId
 * @param {object} o.delegation 元の ctx.delegation
 * @param {(workspaceId: string|null) => Promise<(id: string) => boolean>} o.access
 * @param {object} [o.belongings] createBelongingsScope の belongings（渡せば ctx.workspaceScope を渡す）
 * @param {(workspaceId: string|null) => object} [o.statusesFor] そのワークスペースに狭めた ctx.statuses
 * @param {boolean} [o.nonOwner] 共有ホストのメンバー（ホストのオーナーではない人）の画面か
 * @param {string|null} [o.actorUid] 画面を操作する人の Plus の uid（メンバーはその人、オーナーはホストのアカウント）
 * @param {(workspaceId: string|null, uid: string, creating: boolean) => Promise<boolean>} [o.canManageBots] その組織の owner・admin か（作成は member も可）。
 *   組織のワークスペースでは、渡さない・uid が無いときは bot の設定・削除を断る
 * @param {string} [o.locale]
 */
export function createFixedScopeNarrow({ canSeeSession, workspaceId, delegation, access, belongings, statusesFor = null, nonOwner = false, actorUid = null, canManageBots = null, locale }) {
  return async (actor, args, op) => {
    await checkChats(canSeeSession, actor, args, locale);
    await checkOrganizationWrite(op, workspaceId, creating => Boolean(actorUid && canManageBots) && canManageBots(workspaceId, actorUid, creating), locale);
    // access は全会話から索引を作る。通知の行ごとに作り直さず、この命令の中だけで使い回す。
    let allowed;
    const allowedHere = async () => (allowed ??= await access(workspaceId));
    // 共有ホストのメンバー（ホストのオーナーではない人）が、入っていないワークスペースの会話を id で名指したら、
    // 無い会話と同じ SESSION_NOT_FOUND で断る（在ることを明かさない）。オーナーは断らない（次の行へ進む）
    if (nonOwner) {
      if (isHostWideWriteOp(op)) throw new OpError('HOST_OWNER_ONLY', agentT(locale, 'ops.errors.HOST_OWNER_ONLY', { id: op.id }));
      const outside = await firstOutsideSession(args, await allowedHere());
      if (outside) throw new OpError('SESSION_NOT_FOUND', agentT(locale, 'ops.errors.SESSION_NOT_FOUND', { id: outside }));
    }
    const narrowed = {};
    if (statusesFor) narrowed.statuses = statusesFor(workspaceId);
    if (belongings) {
      // 共有ホストのメンバーは、people に居るチャンネルだけ（第 2 段 B1-5）。uid が分からなければ、どのチャンネルも見せない
      narrowed.workspaceScope = createBelongingsScope({ workspaceId, enforce: nonOwner, belongings, locale,
        viewer: actor?.by === 'human' ? actorUid : null, memberUid: nonOwner ? (actorUid ?? '') : null,
        sessionInWorkspace: async (id) => (await allowedHere())(id) });
      // メンバーは読む op も、入っていないチャンネル・ほかの所の bot を名指したら無いものと同じに断る（チャンネルの名前・投稿を見せない）
      if (actor?.by === 'agent' || (nonOwner && !MEMBER_UNCHECKED_OPS.has(op?.id))) await narrowed.workspaceScope.refuseOutside(args, op);
      // 人の画面の安全網: 今のワークスペースの外の bot・チャンネル・ルーティン・記憶へ id を指して書くのは断る（AI の呼び出しは createOpsNarrow が断る）
      else if (actor?.by === 'human') await narrowed.workspaceScope.refuseOutsideHumanWrite(args, op);
    }
    const hasParents = Boolean(args?.parentSessionId || args?.parentSessionIds?.length);
    if (readsDelegation(op) && !hasParents && !args?.taskIds) {
      narrowed.delegation = narrowDelegation(delegation, await allowedHere(), { workspaceId, agent: false });
    }
    return Object.keys(narrowed).length ? narrowed : null;
  };
}

/**
 * @param {object} o
 * @param {(actor: object, op?: object) => Promise<string|null>} o.workspaceOfActor 主体のワークスペース（個人は null）
 * @param {(workspaceId: string|null) => Promise<(id: string) => boolean>} o.access そのワークスペースの会話か（conversationWorkspaceAccess）
 * @param {(workspaceId: string|null) => object} o.sessionsFor そのワークスペースに狭めた ctx.sessions
 * @param {(workspaceId: string|null) => object} o.appFor そのワークスペースに狭めた ctx.app
 * @param {(workspaceId: string|null) => object} [o.statusesFor] そのワークスペースに狭めた ctx.statuses
 * @param {object} [o.delegation] 元の ctx.delegation（渡せば delegation.* の op のときに狭める）
 * @param {object} [o.belongings] チャンネル・bot の持ち主の引き当て（createBelongingsScope。渡せば AI の名指しを断り、ctx.workspaceScope を渡す）
 * @param {(id: string) => Promise<boolean>} [o.sessionExists] 会話が在るか（conversationWorkspaceLookup の found）。access は知らない会話を個人に数えるので、
 *   個人の AI が無い会話を名指しても通ってしまう。渡せば、AI が routines.create・update の trigger.scope.sessionIds に無い会話を入れたとき、
 *   ほかの所の会話と同じ SESSION_NOT_FOUND で断る（在るか無いかが所の外から分からないように）
 * @param {(actor: object, workspaceId: string|null) => Promise<boolean>} [o.isNonOwner] 共有ホストのメンバーのターンで動く AI か
 * @param {(actor: object, workspaceId: string|null) => Promise<boolean>} [o.isOrgBotTurn] 組織のワークスペースの bot の会話のターンで動く AI か。
 *   渡せば、そのターンの AI の PC 全体の書く操作と bot の設定・削除を、ターンを頼んだ人・払う人に関係なく BOT_TURN_NOT_ALLOWED で断る
 *   （第 2 段 B1-3。払い手が分からないターンでも同じ。個人のワークスペースの bot は見ない）。該当する op のときだけ呼ぶ
 * @param {(actor: object, workspaceId: string|null, creating: boolean) => Promise<boolean>} [o.canManageBots] 主体（AI はそのターンを始めた人、ほかはホストのオーナー）が、
 *   その組織の owner・admin か（作成は member も可）。組織のワークスペースでは、渡さないときは bot の設定・削除を断る
 * @param {string} [o.locale] 断るときの文の言語
 * @returns {(actor: object, args: object, op?: object) => Promise<{ actorWorkspaceId: string|null, sessions: object, app: object, delegation?: object,
 *   sessionInWorkspace?: (id: string) => Promise<boolean> }>}
 */
export function createOpsNarrow({ canSeeSession, workspaceOfActor, access, sessionsFor, appFor, statusesFor = null, delegation, belongings, isNonOwner = null, isOrgBotTurn = null, canManageBots = null, sessionExists = null, locale }) {
  return async (actor, args, op) => {
    await checkChats(canSeeSession, actor, args, locale);
    const workspaceId = (await workspaceOfActor(actor, op)) ?? null;
    const agent = actor?.by === 'agent';
    const orgBot = agent && isOrgBotTurn && (createsInWorkspace(op) || isHostWideWriteOp(op) || isBotManageOp(op)) && await isOrgBotTurn(actor, workspaceId);
    if (orgBot && !createsInWorkspace(op)) {
      throw new OpError('BOT_TURN_NOT_ALLOWED', agentT(locale, 'ops.errors.BOT_TURN_NOT_ALLOWED', { id: op.id }));
    }
    if (isNonOwner && isHostWideWriteOp(op) && await isNonOwner(actor, workspaceId)) {
      throw new OpError('HOST_OWNER_ONLY', agentT(locale, 'ops.errors.HOST_OWNER_ONLY', { id: op.id }));
    }
    await checkOrganizationWrite(op, workspaceId, creating => (creating && orgBot) || (Boolean(canManageBots) && canManageBots(actor, workspaceId, creating)), locale);
    let allowed;
    const allowedHere = async () => (allowed ??= await access(workspaceId));
    if (agent) {
      const named = namedSessions(args).filter((id) => id !== actor.sessionId);
      if (named.length) {
        const inside = await allowedHere();
        const outside = named.find((id) => !inside(id));
        if (outside) throw new OpError('SESSION_NOT_FOUND', agentT(locale, 'ops.errors.SESSION_NOT_FOUND', { id: outside }));
      }
      // 見張る会話（routines の trigger.scope.sessionIds）は、handler が在るかを確かめずに保存する。個人の AI は知らない id も access を通るので、ここで在るかを確かめる
      const watched = args?.trigger?.scope?.sessionIds;
      if (sessionExists && Array.isArray(watched)) {
        for (const id of namedSessions({ sessionIds: watched }).filter((s) => s !== actor.sessionId)) {
          if (!(await sessionExists(id))) throw new OpError('SESSION_NOT_FOUND', agentT(locale, 'ops.errors.SESSION_NOT_FOUND', { id }));
        }
      }
    }
    const scope = belongings ? createBelongingsScope({ workspaceId, enforce: agent, belongings, locale, sessionInWorkspace: async (id) => (await allowedHere())(id) }) : null;
    if (agent && scope) await scope.refuseOutside(args, op);
    // 人（束縛されない CLI・HTTP の口）も、選んでいるワークスペースの外の持ち物への id を指した書き込みは断る（画面と同じ安全網）
    else if (scope && actor?.by === 'human') await scope.refuseOutsideHumanWrite(args, op);
    const narrowed = { actorWorkspaceId: workspaceId, sessions: sessionsFor(workspaceId), app: appFor(workspaceId),
      ...(statusesFor ? { statuses: statusesFor(workspaceId) } : {}), ...(scope ? { workspaceScope: scope } : {}) };
    // AI の op が入力の欄の外で会話を選んだとき（sessions.send の転送先など）に、同じ所の会話かを確かめる
    if (agent) narrowed.sessionInWorkspace = async (id) => (await allowedHere())(id);
    // 人（束縛されない CLI・HTTP）は、画面と同じく名指さない一覧だけを狭める
    const hasParents = Boolean(args?.parentSessionId || args?.parentSessionIds?.length);
    const pinned = !agent && (hasParents || args?.taskIds);
    if (delegation && readsDelegation(op) && !pinned) {
      narrowed.delegation = narrowDelegation(delegation, await allowedHere(), { workspaceId, agent });
    }
    return narrowed;
  };
}
