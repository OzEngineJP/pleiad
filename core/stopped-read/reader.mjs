// 止まったクラウドホストの読み取り専用リーダー本体。
// Pleiad 本体の op（defineOp の whenStopped === 'read' から自動導出）と createFixedScopeNarrow・
// createChannelService({ readOnly: true })・createBotService({ readOnly: true }) を使って答える。
// 設定の画面が読む値（kind: 'settings'）は settings.mjs が組み立てる。元のデータ置き場には一切書かない。DB の開き方は open-db.mjs。
import os from 'node:os';
import path from 'node:path';
import { registry } from '../ops/index.mjs';
import { createFixedScopeNarrow } from '../ops/workspace-scope.mjs';
import { storedWorkspace } from '../../web/workspace-key.mjs';
import { channelFilter } from '../ops/channels.mjs';
import { createChannelService, summariesOf } from '../channels/service.mjs';
import { createBotService } from '../bots/service.mjs';
import { createRoutineService } from '../routines/service.mjs';
import { openDataReadOnly } from '../data-schema.mjs';
import { conversationScope } from '../conversations.mjs';
import { conversationTable, ON_DEMAND_FIELDS, sessionTable } from '../db.mjs';
import { listStatuses } from '../history.mjs';
import { PLACE_SCHEMA } from '../place/first-run.mjs';
import { chatOrigin, chatPlace, openOf, OUTSIDE, showsOutside } from '../place/ledger.mjs';
import { headingEntries } from '../place/kinds/heading.mjs';
import { THIS_HOST_FILE, thisHostIn } from '../place/this-host.mjs';
import { stoppedDbs } from './open-db.mjs';
import { openStoppedPlaces } from './places.mjs';
import { createSecretMasker } from '../secret-mask.mjs';
import { maskAnswer, stoppedSecretMasker } from './secret-mask.mjs';
import {
  READ_FILE_CAP, READ_INDEX_CAP,
  ReadTooLargeError, UnsafePathError,
  copyFileSafeSync, readBufferOptionalSync, readTextSafe, readTextSafeSync,
} from './safe-fs.mjs';
import {
  sanitizeBotRow, sanitizeChannelRow, sanitizePeopleAnswer, sanitizePost, sanitizeRoutineRow,
} from './sanitize.mjs';
import {
  READ_ID, READ_LIMIT, paged, readSessionHistory, readSessionsList, mayReadWorkspace,
} from './sessions.mjs';
import { createStoppedSettings } from './settings.mjs';
import { stoppedSettingKey } from '../../web/stopped-settings-key.mjs';

export const ALLOWED_COMMANDS = Object.freeze(['listSessions', 'loadSession']);
const ALLOWED_KINDS = new Set(['lists', 'chat', 'channel', 'people', 'settings']);
// 一覧・チャットの読み出しが使う op。ほかの停止中に読める op は、設定の読み出し（settings.mjs）が答える
const LIST_OPS = /^(bots|channels|statuses|routines)\./;
const HUMAN_PRINCIPAL = Object.freeze({ by: 'human', via: 'ui' });

/**
 * 停止中に実行してよい op の id 一覧。op 定義（defineOp）の whenStopped === 'read' から自動で導く。
 * 一覧を手で持たず、registry を唯一の正本にする。
 */
export function allowedStoppedOps(reg = registry) {
  return new Set(
    reg.ops
      .filter((op) => op.surfaces?.ui === true && op.whenStopped === 'read' && op.risk === 'read')
      .map((op) => op.id),
  );
}

class InvalidRequestError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidRequestError';
    this.code = 'INVALID_REQUEST';
  }
}

function validUid(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !value.includes('\0');
}

function parseWho(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new InvalidRequestError('request must be a JSON object');
  }
  const { uid, owner } = request;
  const workspaceId = request.workspaceId === undefined ? null : request.workspaceId;
  if (!validUid(uid)) throw new InvalidRequestError('invalid reader');
  if (typeof owner !== 'boolean') throw new InvalidRequestError('invalid reader');
  if (workspaceId !== null && (typeof workspaceId !== 'string' || !READ_ID.test(workspaceId))) {
    throw new InvalidRequestError('invalid reader');
  }
  let hostOwnerUid = null;
  if (request.hostOwnerUid !== undefined && request.hostOwnerUid !== null) {
    if (!validUid(request.hostOwnerUid)) throw new InvalidRequestError('invalid host owner');
    hostOwnerUid = request.hostOwnerUid;
  } else if (owner) {
    hostOwnerUid = uid;
  }
  let roster = null;
  if (request.roster !== undefined && request.roster !== null) {
    if (!Array.isArray(request.roster)) throw new InvalidRequestError('invalid roster');
    roster = request.roster.map((entry) => {
      if (!entry || typeof entry !== 'object' || !validUid(entry.uid)) {
        throw new InvalidRequestError('invalid roster');
      }
      return {
        uid: entry.uid,
        role: typeof entry.role === 'string' ? entry.role : null,
        name: typeof entry.name === 'string' ? entry.name : null,
      };
    });
  }
  const locale = typeof request.locale === 'string' && request.locale ? request.locale : 'ja';
  return { uid, owner, workspaceId: storedWorkspace(workspaceId), hostOwnerUid, roster, locale };
}

function parsePage(request) {
  const limit = request.limit === undefined ? 50 : request.limit;
  const before = request.before === undefined ? null : request.before;
  if (!Number.isInteger(limit) || limit < 1 || limit > READ_LIMIT) {
    throw new InvalidRequestError('invalid page');
  }
  if (before !== null && (!Number.isInteger(before) || before < 0)) {
    throw new InvalidRequestError('invalid page');
  }
  return { limit, before };
}

function parseOffset(request) {
  const offset = request.offset === undefined ? 0 : request.offset;
  if (!Number.isInteger(offset) || offset < 0) {
    throw new InvalidRequestError('invalid page');
  }
  return offset;
}

const LIST_PARTS = new Set(['sessions', 'bots', 'channels', 'channelSummary']);

// lists の part（sessions・bots・channels・channelSummary）と、channels 系だけが読む channelId・after
function parseListPart(request) {
  const part = request.part === undefined ? null : request.part;
  if (part !== null && !LIST_PARTS.has(part)) throw new InvalidRequestError('invalid part');
  const id = (key) => {
    const value = part === 'channels' || part === 'channelSummary' ? request[key] : undefined;
    if (value === undefined) return null;
    if (typeof value !== 'string' || !READ_ID.test(value)) throw new InvalidRequestError(`invalid ${key}`);
    return value;
  };
  return { part, channelId: id('channelId'), after: id('after') };
}

/**
 * 止まったホストのデータ置き場に対する読み取り専用リーダーを作る。
 * close() で DB の接続を閉じ、scratchDir に写しを作っていれば片付ける。
 */
export function createStoppedReader({
  dataDir,
  agentDir = null,
  scratchDir = os.tmpdir(),
  now = Date.now,
  opRegistry = registry,
} = {}) {
  if (typeof dataDir !== 'string' || !dataDir) {
    throw new Error('createStoppedReader: dataDir is required');
  }

  const allowedOps = allowedStoppedOps(opRegistry);
  const enablement = { requireEnabled: async () => {}, load: async () => ({ enabled: true }) };
  let activeOwnerUid = null;
  // 今の要求の伏せ字（直列なので 1 つ）。本文を切り詰める前にも使う
  let masker = null;
  const hide = value => masker.deep(value);
  let state = null;
  let closed = false;
  let queue = Promise.resolve();
  const dbs = stoppedDbs(dataDir, scratchDir);
  const settings = createStoppedSettings({ dataDir, opRegistry });

  const safeDataReadFile = (file, kind) => readTextSafe(dataDir, file, kind === 'log' ? READ_FILE_CAP : READ_INDEX_CAP);

  /** 開くのに失敗した時と、使い終わった時。置き場（places）は先に閉じておく */
  function closeDb(db) {
    try { db?.close(); } catch { /* 閉じるだけ */ }
    dbs.release();
  }

  async function release() {
    const cur = state;
    state = null;
    if (cur?.ok) {
      await cur.channels.close().catch(() => {});
      cur.places.release();
      closeDb(cur.db);
    }
  }

  async function ensureState(ownerUid) {
    if (closed) throw new Error('stopped reader is closed');
    // 前の形を作り変えた中身は、組織のチャンネルの見える人に持ち主を入れている。違う持ち主の要求が来たら作り直す
    if (state && (!state.before || !ownerUid || state.before.ownerUid === ownerUid)) return state;
    await release();

    let opened;
    try {
      opened = openDataReadOnly(dataDir, {
        readFile: (file) => readTextSafeSync(dataDir, file, READ_INDEX_CAP),
        openDb: dbs.open,
      });
    } catch (e) {
      dbs.release();
      if (e instanceof ReadTooLargeError) {
        return { ok: false, tooLarge: true };
      }
      throw e;
    }

    if (!opened.ok) {
      dbs.release();
      return {
        ok: false,
        unavailable: {
          state: 'unavailable',
          reason: opened.reason,
          ...(opened.schema !== undefined ? { schema: opened.schema } : {}),
          ...(opened.supportedRange ? { supportedRange: opened.supportedRange } : {}),
        },
      };
    }

    const db = opened.db;
    let places, chats, before;
    try {
      const file = readBufferOptionalSync(dataDir, path.join(dataDir, 'data-place.json'), READ_INDEX_CAP);
      if (file) {
        const ledger = JSON.parse(file.toString('utf8'));
        const person = ledger.people[ledger.user ?? ''];
        const at = person && openOf(person);
        const owner = ledger.user ?? ledger.holds[at]?.owner;
        chats = { at, ownsChats: origin => (!owner || owner === activeOwnerUid) && (origin === OUTSIDE ? Boolean(at) && showsOutside(ledger, activeOwnerUid) : chatPlace(ledger, origin) === at) };
      }
      before = opened.schema < PLACE_SCHEMA ? { ownerUid, scratchDir, copyFile: (from, to) => copyFileSafeSync(dataDir, from, to, READ_INDEX_CAP) } : null;
      places = await openStoppedPlaces(dataDir, { openDb: dbs.open, before });
    } catch (e) {
      closeDb(db);
      if (e instanceof ReadTooLargeError) return { ok: false, tooLarge: true };
      throw e;
    }
    const botsRef = { service: null };
    const channels = createChannelService({
      dir: path.join(dataDir, 'channels'), chats,
      now,
      ownerUid: () => activeOwnerUid,
      listBots: async () => botsRef.service.list(),
      readOnly: true,
      db,
      readFile: safeDataReadFile,
      places,
    });

    let bots, routines, entries, scope;
    try {
      const thisHost = await safeDataReadFile(path.join(dataDir, THIS_HOST_FILE)).catch((e) => { if (e?.code === 'ENOENT') return null; throw e; });
      bots = botsRef.service = createBotService({
        dataDir,
        places,
        ...thisHostIn(thisHost),
        channels,
        now,
        readOnly: true,
        readFile: safeDataReadFile,
      });
      entries = db ? conversationTable(db).loadAll() : {};
      const holds = new Map();
      if (chats && db) {
        for (const row of db.prepare("SELECT session_id, value FROM session_fields WHERE field = 'hold'").iterate()) {
          holds.set(row.session_id, JSON.parse(row.value));
        }
      }
      scope = conversationScope(entries, chats && ((record, id) => chats.ownsChats(chatOrigin(record, holds.get(id)))));
      await channels.start();
      await bots.start();
      // start は実行の復旧・予約を始めるため呼ばない。
      let gate;
      const service = createRoutineService({ dataDir, places, ...thisHostIn(thisHost), channels, bots, now,
        host: { botEnablement: { enabled: () => gate.enabled, since: () => gate.since } } });
      routines = {
        workspaceOf: service.workspaceOf,
        async list() {
          gate = await settings.botEnablement(() => botExisting({ bots, channels }));
          await service.loadSnapshot(safeDataReadFile);
          return service.list();
        },
      };
    } catch (e) {
      await channels.close().catch(() => {});
      places.release();
      closeDb(db);
      if (e instanceof ReadTooLargeError) {
        return { ok: false, tooLarge: true };
      }
      throw e;
    }

    const { workspaceOf: workspaceOfSession, access: sessionAccess } = scope;

    const belongings = {
      routineWorkspace: routines.workspaceOf,
      bot: async (id) => (await bots.get({ botId: id })) ?? null,
      bots: async () => bots.list(),
      channel: async (id) => {
        const ws = await channels.workspaceOf(id).catch(() => undefined);
        if (ws === undefined) return null;
        const home = ws === null && (await channels.home?.().catch(() => null))?.id === id;
        if (home) return { workspaceId: null, home: true };
        const c = await channels.get({ channelId: id }).catch(() => null);
        return { workspaceId: ws, kind: c?.kind, people: c?.people, createdBy: c?.createdBy };
      },
    };

    let sidecarCache = null;
    const loadSidecar = () => {
      if (sidecarCache !== null) return sidecarCache;
      sidecarCache = db ? sessionTable(db).loadAll({ without: ON_DEMAND_FIELDS }) : {};
      return sidecarCache;
    };

    const statusesFor = (workspaceId = null) => ({
      list: async () => {
        const rows = await channels.threads.withChatStatus().catch(() => []);
        const cache = new Map();
        const extra = [];
        for (const th of rows) {
          if (!th.status) continue;
          if (!cache.has(th.channelId)) {
            cache.set(th.channelId, await channels.workspaceOf(th.channelId).catch(() => undefined));
          }
          if (cache.get(th.channelId) === workspaceId) {
            extra.push({ status: th.status, at: th.updatedAt });
          }
        }
        return listStatuses([], {
          extra,
          workspaceId,
          workspaceOf: workspaceOfSession,
          loadSidecar: () => Object.fromEntries(Object.entries(loadSidecar()).filter(([id]) => sessionAccess(workspaceId)(id))),
          loadStatusEntries: (ws) => headingEntries(places.of(ws)),
        });
      },
      setIcon: async () => { throw new Error('statuses store is read-only'); },
      create: async () => { throw new Error('statuses store is read-only'); },
      rename: async () => { throw new Error('statuses store is read-only'); },
    });

    state = { ok: true, opened, before, places, entries, db, channels, bots, routines, belongings, sessionAccess, statusesFor };
    return state;
  }

  function makeDeps(st, who) {
    const narrow = createFixedScopeNarrow({
      workspaceId: who.workspaceId,
      delegation: { list: () => [] },
      access: st.sessionAccess,
      belongings: st.belongings,
      statusesFor: st.statusesFor,
      nonOwner: !who.owner,
      actorUid: who.owner ? who.hostOwnerUid : who.uid,
      canManageBots: async () => false,
      locale: who.locale,
    });
    return {
      locale: who.locale,
      channels: st.channels,
      bots: st.bots,
      routines: st.routines,
      botEnablement: enablement,
      // 動いているホスト（core/server.mjs opsDeps）と同じ: オーナーの actorUid は null（ownerUid が持つ）
      actorUid: who.owner ? null : who.uid,
      actorWorkspaceId: who.workspaceId,
      ownerUid: () => who.hostOwnerUid,
      sharedHost: true,
      directory: async (ws) => {
        if (!ws) return null;
        if (who.roster) return ws === who.workspaceId ? who.roster : null;
        // Plus API の現行 4 種（people）では名簿を API 側で補完するため、ディスク側では空名簿を返して uid の並びだけを得る
        return [];
      },
      statuses: st.statusesFor(who.workspaceId),
      narrow,
    };
  }

  function sanitizeOpResult(opId, result) {
    if (opId === 'routines.list') return { routines: result.routines.map(sanitizeRoutineRow) };
    if (opId === 'bots.list' && result && Array.isArray(result.bots)) {
      return { bots: result.bots.map(sanitizeBotRow).filter(Boolean) };
    }
    if (opId === 'channels.list' && result && Array.isArray(result.channels)) {
      return { channels: result.channels.map(sanitizeChannelRow).filter(Boolean),
        ...('next' in result && { next: result.next }), ...('included' in result && { included: result.included }) };
    }
    if (opId === 'channels.get') {
      return sanitizeChannelRow(result);
    }
    if (opId === 'channels.read' && result && Array.isArray(result.posts)) {
      return { posts: result.posts.map(post => sanitizePost(hide(post))), summaries: result.summaries, nextBefore: result.nextBefore };
    }
    if (opId === 'channels.people') {
      return sanitizePeopleAnswer(result, { includeRoster: true });
    }
    if (opId.startsWith('statuses.')) return result;
    throw new InvalidRequestError('missing stopped output projection');
  }

  async function runOpRaw(st, who, opId, args = {}) {
    const deps = makeDeps(st, who);
    if (!allowedOps.has(opId)) throw new InvalidRequestError('operation unavailable');
    try { return await opRegistry.invoke(HUMAN_PRINCIPAL, opId, args, deps); }
    catch (e) {
      if (e.code === 'CHANNEL_NOT_FOUND') return { ok: false, code: e.code };
      throw e;
    }
  }

  /**
   * 現行の 4 種（kind: 'channel' / 'people'）でチャンネルが閲覧者のワークスペースかつ可視範囲にあるか確かめる。
   * 規則は書き写さず、本物の createFixedScopeNarrow + channels.get + channelFilter だけを使う。
   */
  async function resolveVisibleChannel(st, who, channelId) {
    if (!mayReadWorkspace(who)) return null;
    const deps = makeDeps(st, who);
    const op = opRegistry.get('channels.get');
    const narrowed = await deps.narrow(HUMAN_PRINCIPAL, { channelId }, op).catch((e) => {
      if (e?.code === 'CHANNEL_NOT_FOUND') return null;
      throw e;
    });
    if (!narrowed) return null;
    const res = await runOpRaw(st, who, 'channels.get', { channelId });
    if (!res.ok || !res.result) return null;
    const visible = channelFilter({ ...deps, ...narrowed });
    return visible(res.result) ? res.result : null;
  }

  // part: 一覧を用途ごとに分けて返す（Plus の cloud-storage.py read_lists と同じ。part なしは今までの全部入りの 1 通り）。
  // 行はすべて、閲覧者の関所を通った channels.list の行だけ。channelId・after はその中から選ぶので、見えない行は出ない。
  async function handleLists(st, who, request) {
    const { limit } = parsePage(request);
    let offset = parseOffset(request);
    const { part, channelId, after } = parseListPart(request);
    const own = part === 'channels' || part === 'channelSummary';
    const empty = { state: 'ready', bots: [], sessions: [], moreSessions: 0, channels: [], moreChannels: 0 };
    if (part === null) empty.routines = [];
    const answer = (extra = {}) => own ? { ...empty, part, ...extra } : { ...empty, ...extra };
    if (!mayReadWorkspace(who)) return part === 'channelSummary' && channelId ? answer({ included: false }) : answer();

    let bots = [];
    if (part === null || part === 'bots') {
      const botsRes = await runOpRaw(st, who, 'bots.list', {});
      if (!botsRes.ok) throw new Error(botsRes.error || 'bots.list failed');
      bots = (botsRes.result?.bots ?? []).map(sanitizeBotRow).filter(Boolean);
    }
    // 旧 lists の offset は最終投稿順。操作の並びで先頭のページだけに切ってから並べ替えると後続が欠ける。
    const channels = [];
    if (part !== 'sessions') {
      let next;
      do {
        const page = await runOpRaw(st, who, 'channels.list', { after: next, metadataOnly: true });
        if (!page.ok) throw new Error(page.error || 'channels.list failed');
        channels.push(...page.result.channels.map(sanitizeChannelRow).filter(Boolean));
        next = page.result.next;
      } while (next);
      channels.sort((a, b) => ((b.lastPostAt || 0) - (a.lastPostAt || 0)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    }
    const sessions = part === null || part === 'sessions' ? readSessionsList(st, who) : [];

    if (part === 'bots') {
      // 停止中の名簿には DM の ID がない。同じ答えで閲覧を許された DM だけを結び付ける。
      const dm = new Map(channels.filter(c => c.kind === 'dm' && c.botId).map(c => [c.botId, c.id]));
      return answer({ bots: bots.slice(0, READ_LIMIT).map(bot => dm.has(bot.id) ? { ...bot, dmChannelId: dm.get(bot.id) } : bot) });
    }
    if (own) {
      if (channelId) {
        const match = channels.filter(c => c.id === channelId);
        return part === 'channelSummary' ? answer({ included: match.length > 0 }) : answer({ channels: match.slice(0, 1) });
      }
      if (part === 'channelSummary') {
        const home = channels.filter(c => c.home);
        return answer({ channels: home, moreChannels: channels.length - home.length });
      }
      if (after) {
        const index = channels.findIndex(c => c.id === after);
        offset = index < 0 ? channels.length : index + 1;
      }
      return answer({ channels: channels.slice(offset, offset + limit), moreChannels: Math.max(0, channels.length - offset - limit) });
    }
    // ルーティンにはページ送りがない。全件を返し、応答全体のサイズ制限に任せる。
    const routines = part === null ? await handleOp(st, who, { op: 'routines.list' }) : null;
    return {
      state: 'ready',
      ...(routines?.ok && routines.result),
      bots: bots.slice(0, READ_LIMIT),
      sessions: sessions.slice(offset, offset + limit),
      moreSessions: Math.max(0, sessions.length - offset - limit),
      channels: channels.slice(offset, offset + READ_LIMIT),
      moreChannels: Math.max(0, channels.length - offset - READ_LIMIT),
    };
  }

  async function handleChat(st, who, request) {
    const { limit, before } = parsePage(request);
    const sessionId = request.sessionId;
    if (typeof sessionId !== 'string' || !READ_ID.test(sessionId)) {
      throw new InvalidRequestError('invalid session');
    }
    return readSessionHistory({
      st,
      dataDir,
      agentDir,
      who,
      sessionId,
      limit,
      before,
      hide,
    });
  }

  async function handleChannel(st, who, request) {
    const { limit, before } = parsePage(request);
    const channelId = request.channelId;
    const threadId = request.threadId === undefined ? null : request.threadId;
    if (typeof channelId !== 'string' || !READ_ID.test(channelId)) {
      throw new InvalidRequestError('invalid channel');
    }
    if (threadId !== null && (typeof threadId !== 'string' || !READ_ID.test(threadId))) {
      throw new InvalidRequestError('invalid thread');
    }
    const channel = await resolveVisibleChannel(st, who, channelId);
    if (!channel) return { state: 'ready', reason: 'not_found' };
    // Plus の before は投稿番号で、スレッドの親は含めない。通常の op の before は投稿 ID。
    // 同じ畳み込み済みの投稿を、channels.get で閲覧を確かめた後に切り出す。
    const all = await st.channels.callHistory(channel.id);
    const shown = [];
    const replies = new Map();
    let root;
    for (const post of all) {
      const parent = post.threadId ?? null;
      if (parent === threadId) shown.push(post);
      else if (threadId === null) {
        if (!replies.has(parent)) replies.set(parent, []);
        replies.get(parent).push(post);
      } else if (post.id === threadId && before === null) root = post;
    }
    const page = paged(shown, limit, before);
    const ids = page.rows.map(post => post.id);
    // 要約は最後の返事の 1 行を抜き出して切るので、先に伏せる
    const summaries = threadId === null ? summariesOf(hide(ids.flatMap(id => replies.get(id) ?? [])), ids) : {};
    if (root) page.rows.unshift(root);
    return { state: 'ready', posts: page.rows.map(post => sanitizePost(hide(post))), summaries, total: page.total, nextBefore: page.nextBefore };
  }

  async function handlePeople(st, who, request) {
    const channelId = request.channelId;
    if (typeof channelId !== 'string' || !READ_ID.test(channelId)) {
      throw new InvalidRequestError('invalid channel');
    }
    if (!validUid(request.hostOwnerUid)) {
      throw new InvalidRequestError('invalid host owner');
    }
    const channel = await resolveVisibleChannel(st, who, channelId);
    if (!channel) return { state: 'ready', reason: 'not_found' };
    const res = await runOpRaw(st, who, 'channels.people', { channelId: channel.id });
    if (!res.ok) {
      if (res.code === 'CHANNEL_NOT_FOUND') return { state: 'ready', reason: 'not_found' };
      throw new Error(res.error || 'channels.people failed');
    }
    return sanitizePeopleAnswer(res.result);
  }

  /** 設定の読み出し。ボットの機能の入り切りを一度も保存していないホストは、起きている時と同じく、ボットの有無で決める */
  async function botExisting({ bots, channels }) {
    const all = await bots.list();
    return all.some(bot => !bot.plain) || await channels.hasBotHistory(all.filter(bot => bot.plain).map(bot => bot.id));
  }
  const readSettings = (st, who) => settings.read(who, { botExisting: () => botExisting(st) });

  async function handleOp(st, who, request) {
    const opId = request.op;
    if (typeof opId !== 'string' || !allowedOps.has(opId)) {
      return { state: 'error', ok: false, code: 'OP_NOT_ALLOWED', error: `op is not allowed in stopped-read: ${String(opId)}` };
    }
    const args = request.args === undefined ? {} : request.args;
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      throw new InvalidRequestError('invalid args');
    }
    if (!LIST_OPS.test(opId)) {
      const entry = (await readSettings(st, who)).entries[stoppedSettingKey(opId, args)];
      return entry ? { state: 'ready', ok: true, result: entry.result } : { state: 'ready', ok: false, code: 'UNAVAILABLE' };
    }
    if (!mayReadWorkspace(who)) {
      if (opId === 'bots.list') return { state: 'ready', ok: true, result: { bots: [] } };
      if (opId === 'routines.list') return { state: 'ready', ok: true, result: { routines: [] } };
      if (opId === 'channels.list') return { state: 'ready', ok: true, result: { channels: [] } };
      if (opId === 'statuses.list') return { state: 'ready', ok: true, result: [] };
      return { state: 'ready', ok: false, code: 'CHANNEL_NOT_FOUND', error: 'channel not found' };
    }
    if (args.channelId && !await resolveVisibleChannel(st, who, args.channelId)) {
      return { state: 'ready', ok: false, code: 'CHANNEL_NOT_FOUND' };
    }
    try {
      const res = await runOpRaw(st, who, opId, args);
      if (!res.ok) {
        if (opId === 'routines.list') console.error('stopped-read: routines.list failed', res.code);
        return { state: 'ready', ok: false, code: res.code, error: res.error };
      }
      return { state: 'ready', ok: true, result: sanitizeOpResult(opId, res.result) };
    } catch (e) {
      if (opId !== 'routines.list') throw e;
      // 一覧のまとめ読みではこの欄だけ省く。ファイルの内容やパスは記録しない。
      console.error('stopped-read: routines.list failed', e?.code ?? e?.name);
      return { state: 'ready', ok: false, code: 'UNAVAILABLE' };
    }
  }

  async function handleCommand(st, who, request) {
    const cmd = request.command;
    if (!ALLOWED_COMMANDS.includes(cmd)) {
      return { state: 'error', ok: false, code: 'COMMAND_NOT_ALLOWED', error: `command is not allowed in stopped-read: ${String(cmd)}` };
    }
    const args = request.args === undefined ? {} : request.args;
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      throw new InvalidRequestError('invalid args');
    }
    if (cmd === 'listSessions') {
      const { limit } = parsePage(args);
      const offset = parseOffset(args);
      const sessions = readSessionsList(st, who);
      return {
        state: 'ready',
        ok: true,
        result: {
          sessions: sessions.slice(offset, offset + limit),
          moreSessions: Math.max(0, sessions.length - offset - limit),
        },
      };
    }
    const chat = await handleChat(st, who, args);
    if (chat.reason !== undefined) {
      return { state: 'ready', ok: true, reason: chat.reason };
    }
    return {
      state: 'ready',
      ok: true,
      result: { messages: chat.messages, total: chat.total, nextBefore: chat.nextBefore },
    };
  }

  async function dispatch(request) {
    // 許可外の op / command は DB を開く前に即拒否する
    if (request && typeof request === 'object' && !Array.isArray(request)) {
      if ('op' in request && (typeof request.op !== 'string' || !allowedOps.has(request.op))) {
        return { state: 'error', ok: false, code: 'OP_NOT_ALLOWED', error: `op is not allowed in stopped-read: ${String(request.op)}` };
      }
      if ('command' in request && !ALLOWED_COMMANDS.includes(request.command)) {
        return { state: 'error', ok: false, code: 'COMMAND_NOT_ALLOWED', error: `command is not allowed in stopped-read: ${String(request.command)}` };
      }
      if ('kind' in request && !ALLOWED_KINDS.has(request.kind)) {
        return { state: 'error', ok: false, code: 'INVALID_REQUEST', error: `unknown stopped read kind: ${String(request.kind)}` };
      }
    }

    let who;
    try {
      who = parseWho(request);
    } catch (e) {
      return { state: 'error', ok: false, code: e.code ?? 'INVALID_REQUEST', error: e.message };
    }

    if (['op', 'command', 'kind'].filter(key => Object.hasOwn(request, key)).length !== 1) {
      return { state: 'error', ok: false, code: 'INVALID_REQUEST' };
    }
    let st;
    try { st = await ensureState(who.hostOwnerUid); }
    catch (e) {
      if (e instanceof UnsafePathError) return { state: 'error', ok: false, code: e.code };
      throw e;
    }
    if (!st.ok) {
      if (st.tooLarge) return { state: 'ready', reason: 'too_large' };
      return st.unavailable;
    }

    const prevOwner = activeOwnerUid;
    activeOwnerUid = who.hostOwnerUid;
    try {
      if (typeof request.kind === 'string') {
        if (request.kind === 'lists') return await handleLists(st, who, request);
        if (request.kind === 'chat') return await handleChat(st, who, request);
        if (request.kind === 'channel') return await handleChannel(st, who, request);
        if (request.kind === 'people') return await handlePeople(st, who, request);
        if (request.kind === 'settings') return await readSettings(st, who);
      }
      if (typeof request.op === 'string') return await handleOp(st, who, request);
      if (typeof request.command === 'string') return await handleCommand(st, who, request);
      return { state: 'error', ok: false, code: 'INVALID_REQUEST', error: 'request must specify kind, op, or command' };
    } catch (e) {
      if (e instanceof ReadTooLargeError) return { state: 'ready', reason: 'too_large' };
      if (e instanceof InvalidRequestError) return { state: 'error', ok: false, code: e.code, error: e.message };
      if (e instanceof UnsafePathError) return { state: 'error', ok: false, code: e.code, error: e.message };
      throw e;
    } finally {
      activeOwnerUid = prevOwner;
    }
  }

  /**
   * 答えの出口はここ 1 つ。伏せる値を読めない・台帳が壊れている時は、中身のある答え（ready）を返さない。
   * 断りの答え（置き場が危ない・許さない要求など）は、中身が無いのでそのまま返す
   */
  async function answer(request) {
    let readable = true;
    try { masker = await stoppedSecretMasker(dataDir); }
    catch { masker = createSecretMasker(); readable = false; }
    const result = await dispatch(request);
    if (!readable) return result.state === 'ready' ? { state: 'unavailable', reason: 'secrets_unreadable' } : result;
    return maskAnswer(masker, result);
  }

  return {
    allowedOps: () => new Set(allowedOps),
    /** 1 件の要求（5 種・op・command）を処理する（直列実行で activeOwnerUid が混ざらない） */
    handle(request) {
      const run = queue.then(() => answer(request), () => answer(request));
      queue = run.then(() => {}, () => {});
      return run;
    },
    async close() {
      if (closed) return;
      await queue.catch(() => {});
      closed = true;
      await release();
    },
  };
}
