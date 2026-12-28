// bot の記憶（S3）。正本は中継側の置き場（読み書きは store.mjs）、索引は index.mjs、ターンの末尾の文は tail.mjs、出どころの検査は guard.mjs。
// 夜の整理（学習）は P3 の core/memory/learn.mjs。core/ops/memory.mjs の handler は `ctx.memory` としてこれを呼ぶ。
// 形の正本は core/channels/types.mjs の MemoryEntry。
//
// createMemoryService({ dataDir, places, channels?, emit, now, localeOf?, loadSqlite?, log?, hostId?, hostNameOf? }) → MemoryService
//   dataDir … <data>。索引（作り直せる）を <dataDir>/memory/ に置く
//   places … 正本の写し（core/place/index.mjs）
//   channels … ChannelService（出どころの投稿を引く）。無ければ post の出どころは確かめられない
//   emit … memoryChanged { layer, rev } を出す（このホストの変更も、ほかのホストの変更も）
//   localeOf() … locale を渡されない turnContext の言語（既定 ja）
//   hostId() … 今のこのホストの id（覚えたホストの印に使う）。hostNameOf(hostId) はホストの名前
//   loadSqlite … index.mjs へ（テストで node:sqlite を読み込めない状態を差し込む）
//
// MemoryService（author は types.mjs の Author。ctx は { sessions, sessionId, locale }）:
//   start(): Promise<void>・stop(): void
//   list({ layer }): Promise<MemoryEntry[]>                       … layer は botId（層は bot ごとだけ）。覚えた順。各行に今の強さ strength と faded（核の写しに入らない）を付ける
//   get({ id }): Promise<MemoryEntry|null>
//   search({ query, layer?, layers?, limit }): Promise<MemoryEntry[]>   … 8 件・各 150 トークン・合計 1200 トークンまで。layer 省略なら layers（無ければ全層）。保存だけ（tier = archive）は出さない（list には出る）。
//       ほかの作業場所の記憶は引ける（会話へ自動で渡すものとは違う）
//   coreFit({ layer?, workspace? }): Promise<{ layer, workspace, omitted: { untiered, always, workspace }, total, inactiveWorkspace }>
//       … 会話の始まりに入りきらない記憶の件数（MCP・CLI 用。設定画面は出さない）。layer は bot の id。
//         workspace を省くと、作業場所ごとに見て入りきらなかった数の合計
//   write({ layer, text, why?, sources, kind?, weight?, status?, tier?, workspace? }, author, ctx): Promise<MemoryEntry>   … 出どころの検査（MEMORY_SOURCE・MEMORY_REJECTED）はここ。
//       kind・weight・status は記憶の種類・重み・状態（strength.mjs）。AI の重み 3 は guard.capWeight が根拠を見て 2 に抑える
//       tier・workspace は段と作業場所（store.mjs）。既定は standard。AI の通常の記憶にも会話の作業場所を記録する。
//       人が場所だけ指定すると workspace の段になる。tier=workspace で場所を決められなければ MEMORY_REJECTED（workspaceUnknown）。
//   edit({ id, text?, why?, sources?, kind?, weight?, status?, tier?, workspace? }, author, ctx): Promise<MemoryEntry>・forget({ id }, author, ctx): Promise<MemoryEntry>・unforget({ id }, author, ctx): Promise<MemoryEntry>
//       … edit の workspace は null で外せる。tier・workspace だけの直しは updatedAt を進めない
//       … 人も AI も使える（edit は write、forget は guarded）。誰がしたかは変更履歴の by に残す。無い id は MEMORY_NOT_FOUND
//       … 約束（kind = promise）は人以外は書けない（write・直した結果が約束になる edit は MEMORY_REJECTED: promiseTodo / promiseLoop。ctx.hasTodos が真なら ToDo へ、
//         偽なら気がかりへ置くよう返す。service は断るだけで、実際に置くのは core/ops/memory.mjs の memory.write（redirectPromise）。
//         段だけ archive へ寄せる直しは通す）。既存の約束は、最初の読み込みでコードが保存だけ（archive）にする
//         （archiveLegacyPromises。AI なし・updatedAt 据え置き・記録に migration を残す・段を外しても再度は行わない）
//   place({ id, tier?, workspace?, reason?, migration?, expect?, by?, unlessHumanPlaced? }): Promise<{ placed, entry?, reason? }>
//       … コードが段・作業場所だけを付け替える（夜の整理の最後の振り分けとその取り消し。core/memory/learn.mjs の sortNight・sortUndo）。null・省略で外す。
//         本文・出どころ・強さ・updatedAt には触れず、by は既定でシステム。expect（今の { tier?, workspace? }）を渡すと、今もそのままのときだけ直す（人が後から直した記憶を上書きしない）。
//         unlessHumanPlaced を真にすると、段・作業場所を最後に変えたのが人の記憶には触れない（夜の整理が使う）。
//         返りの reason は notFound / changed / human / same。migration・reason は変更記録に残る
//   archiveLegacyPromises(): Promise<string[]>・placements(migration): Promise<{ id, from, to }[]>
//       … 前者は上の約束の移行を今すぐもう一度行う（何度でも同じ。振り分けの最初に呼ぶ）。後者は一括移行が変えた段・作業場所の前後（取り消しの材料）
//   使い道などのラベル（write・edit の use / org / expires / ref / scene。store.mjs）… 渡し方（段）は use から決める（段が正本）。edit は null で外せる。ラベルだけの直しは updatedAt を進めない
//   forgetAuto({ ids, reason }) / forgettable({ layers }) … 夜の整理の自動の消去（墓石を残さない）と、その対象（期日を過ぎた・弱くなって 1 か月使われない）
//   list・search の各行は strength・faded に加え、lastUsedAt（検索・関係する記憶で使った時刻）と handedAtStart（会話の始めに渡すか）を持つ
//   turnContext({ bot, session, sessionId?, channelId?, cwd?, text?, now?, locale? }):   … bot の会話だけに渡す（ふつうの会話には記憶を渡さない）。text は人の発言で、あれば関係する記憶を 3 件まで足す
//       Promise<{ notes: string[], memRev: number, memPlace: string, delivered: string[], snapshotDue: boolean, omitted?: { untiered, always, workspace } }>
//       … bot は Bot（id）、session は sidecar の SessionBot（memRev・memPlace・snapshotDue・delivered）。notes は memoryCoreEnvelope（snapshotDue のときだけ）と
//         turnContextEnvelope（毎ターン）の並び。返りの memRev・memPlace・delivered・snapshotDue を dispatch が sidecar に書き戻す。dispatch.turnExtras がこれを返す
//       … cwd は会話の cwd。その git の本体（canonicalWorkspace）が今の作業場所で、無ければ「この作業場所で」の記憶は渡さない。
//         核の写し（snapshotDue）は tail.mjs の pickTieredCore（いつも 6000・この作業場所で 3000 トークン）。入りきらなかった件数は返りの omitted。
//         そのほかのターンでは、時刻と対象の記憶の差分を渡す。
import path from 'node:path';
import { localDay } from '../local-day.mjs';
import { canonicalWorkspace, slashPath } from '../git-root.mjs';
import { PC } from '../place/index.mjs';
import { ItemError } from '../../relay/items/contract.mjs';
import { createMemoryStore, fingerprintOf, isHostMark, isLayer, isTier, isWorkspace, oneLine, isUse, isOrg, isExpires, isRef, isScene, tierOfUse } from './store.mjs';
import { createMemoryIndex } from './index.mjs';
import { MemoryError, checkText, checkSources, sourceResolvers, capWeight } from './guard.mjs';
import { strengthOf, fadedAt, isForgettable, FADED_BELOW, FORGET_AFTER_DAYS } from './strength.mjs';
import { foldDelta, pickTieredCore, coreFitCounts, coreSnapshot, turnContext as turnContextText, sameWorkspace, sameHostedWorkspace, hostBound, hostNameFor, shortHostId, fitEntries, SEARCH_MAX, SEARCH_TOTAL_TOKENS, RELATED_MAX } from './tail.mjs';

export { MemoryError };

/** memory.search の各件の上限（トークン） */
export const RESULT_TOKENS = 150;
/** 渡し済みの id を覚える数（圧縮で空になるので、普段は届かない上限） */
const DELIVERED_MAX = 400;
/** 既存の約束を保存だけ（archive）にする一括移行の名前（store.edit の migration。記録に残り、同じ id にはやり直さない） */
export const PROMISE_ARCHIVE_MIGRATION = 'promise-archive';
const IMPORTANCE_REVERT_MIGRATION = 'memory-importance-revert';
/** 保存だけの記憶か（会話・検索・夜の整理の AI へ渡さない。一覧には出る） */
const archived = (entry) => entry?.tier === 'archive';

/** 今日の日付（この PC の時刻帯。期日 expires と比べる） */
const dayOf = localDay;
/** 期日を過ぎているか（期日の当日は過ぎていない） */
const pastDue = (entry, at) => Boolean(entry.expires) && entry.expires < dayOf(at);

/** 外へ出す行に今の強さ・使った時刻・会話の始めに渡すか（handedAtStart）を付ける（保存はしない。強さは小数 2 桁）。used は store.usedAt()（id → ms） */
const withStrength = (entry, at, used = new Map(), { usedSince = 0 } = {}) => {
  const lastUsedAt = used.get(entry.id) ?? null;
  const strength = strengthOf(entry, at, { recalledAt: lastUsedAt ?? 0 });
  const faded = strength < FADED_BELOW;
  const handedAtStart = !faded && !archived(entry) && entry.kind !== 'promise' && (entry.tier === 'always' || entry.tier === 'workspace');
  const human = entry.by?.kind === 'human' || entry.origBy?.kind === 'human';
  const fadedSince = human ? Infinity : fadedAt(entry, { recalledAt: Math.max(lastUsedAt ?? 0, usedSince) });
  const forgetAt = Number.isFinite(fadedSince) ? Math.round(fadedSince + FORGET_AFTER_DAYS * 86_400_000) : null;
  return { ...entry, strength: Math.round(strength * 100) / 100, faded, handedAtStart, lastUsedAt, forgetAt };
};

/** 関係する記憶として渡してよいか（始めに渡す記憶・保存だけ・約束・期日を過ぎたものは外す。薄れたものも、人の発言に関係するときは渡す。仕様・出来事の記憶が毎ターン入らないよう、使い道が決まった事実・場面のふるまいと、まだ見直していない段なしの記憶だけ） */
const relatable = (here, at, used, foreignHostOf) => (entry) => {
  if (archived(entry) || entry.kind === 'promise' || pastDue(entry, at)) return false;
  if (entry.use === 'rule' || entry.use === 'dated') return false;
  if (entry.tier === 'workspace' && !sameHostedWorkspace(entry, here, foreignHostOf)) return false;
  return true;
};

/** 会話の作業場所（here）から見える記憶か。保存だけ（archive）は見えない。「この作業場所で」は here と同じ作業場所のものだけ（here が無ければ見えない）。
 *  段の無い記憶・「いつも」はどの会話にも見える。memory.search だけはほかの作業場所も引ける（これは使わない） */
const visibleIn = (here, foreignHostOf) => (entry) => entry.kind !== 'promise' && (
  (entry.tier === 'always' && !entry.workspace) || (entry.tier === 'workspace' && sameHostedWorkspace(entry, here, foreignHostOf))
);

// 「いつも」は公開の印ではない。通話には記憶の本文を出さず、今も同じ場所で読める出典だけを使う。
export function callMemoryQuotes(entries, channelId, posts) {
  const bodies = new Map(posts.map(p => [p.id, p.text]));
  return entries.filter(visibleIn(null)).filter(e => e.sources?.length && e.sources.every(src =>
    src.kind === 'post' && src.channelId === channelId && src.quote && bodies.get(src.postId)?.includes(src.quote)))
    .flatMap(e => e.sources.map(src => src.quote)).slice(-8);
}

/**
 * その場所の bot のターンが渡しうる記憶（核の写しと関係する記憶の和）。音声入力の固有名詞を抜く材料で、entries は memory.list の行。
 * 作業場所は turnContext と同じ（会話の作業場所が、チャンネル（無ければ bot の最初のフォルダー）のものと同じときだけ）。
 */
export async function memoryForTerms(entries, { sessionCwd = null, channelCwd = null, now = Date.now(), workspaceOf = canonicalWorkspace } = {}) {
  const placeOf = async (cwd) => (cwd ? (await workspaceOf(cwd).catch(() => null)) ?? null : null);
  const [session, channel] = await Promise.all([placeOf(sessionCwd), placeOf(channelCwd)]);
  const here = sameWorkspace(session, channel) ? session : null;
  const foreign = (entry) => entry.otherHost?.id ?? null;
  const core = visibleIn(here, foreign), related = relatable(here, now, null, foreign);
  return entries.filter((e) => !archived(e) && !pastDue(e, now) && (core(e) || related(e))
    && !e.taint && !e.sources?.some((s) => s.taint));
}

export function createMemoryService({ dataDir, places, channels = null, emit = () => {}, now = Date.now, localeOf = () => 'ja', loadSqlite, log = () => {}, withLayer = (_layer, fn) => fn(), workspaceOf = canonicalWorkspace, hostId: ownHostId = () => null, hostNameOf = null } = {}) {
  const store = createMemoryStore({ dataDir, places, now, log,
    changed: (layers) => { for (const layer of layers) emit({ type: 'memoryChanged', layer, rev: store.rev(layer) }); } });
  const index = createMemoryIndex({ file: path.join(dataDir, 'memory', 'index.sqlite'), ...(loadSqlite ? { loadSqlite } : {}), log });
  // チームでは人の記憶にも権限判定用の印が付く。場所を指定していなければどこでも同じ意味。
  const shared = (entry) => entry?.by?.kind === 'human' && !entry.workspace;
  const foreignHostOf = (entry) => {
    if (shared(entry)) return null;
    const own = ownHostId();
    return entry?.hostId && own && entry.hostId !== own && !store.isOwnHost(entry.hostId) ? entry.hostId : null;
  };
  /** そのホストに固有の記憶（作業場所に付くもの・環境の事実）なら、覚えたホスト。どのホストでも同じ意味の記憶は null */
  const boundTo = (entry) => (!shared(entry) && (entry.workspace || hostBound(entry)) ? foreignHostOf(entry) ?? 'own' : null);
  /** next と同じ記憶か。ホストに固有の記憶は、同じ文でもホストごとに覚える */
  const sameAs = (next) => {
    const fp = fingerprintOf(next.text), host = boundTo(next) ?? 'own';
    return (entry) => fingerprintOf(entry.text) === fp && (shared(next) || [null, host].includes(boundTo(entry)));
  };
  /** 一覧・検索で返す形。別のホストの記憶にだけ otherHost を足す */
  const withHost = (entry) => {
    const id = foreignHostOf(entry);
    return id ? { ...entry, otherHost: { id: shortHostId(id), name: hostNameFor(hostNameOf, id) } } : entry;
  };
  let starting = null;
  let indexed = null;   // 索引に渡した正本の印（store.hash）

  /**
   * 段の無い既存の約束（kind = promise）を、AI を使わずコードで保存だけ（archive）にする。起動の最初の読み込みで 1 度行い、何度走っても同じ。
   * updatedAt は進めず、変更記録に「システムが段を付けた（migration）」と前後を残す。段を外せば元に戻り、外した後の起動でもやり直さない（記録にある id は飛ばす）。
   * ToDo・気がかりへは写さない。返りは変えた層
   */
  async function archiveLegacy() {
    const done = store.migrated(PROMISE_ARCHIVE_MIGRATION);
    const layers = new Set();
    for (const entry of store.entries()) {
      if (entry.kind !== 'promise' || entry.tier === 'archive' || done.has(entry.id)) continue;
      if (await store.edit({ id: entry.id, tier: 'archive', by: { kind: 'system' }, migration: PROMISE_ARCHIVE_MIGRATION,
        runId: 'memory-migration-v1', reason: 'legacyPromise', ifCurrent: (row) => row.tier !== 'archive' })) layers.add(entry.layer);
    }
    return [...layers];
  }

  async function restoreImportance() {
    for (const [id, { from, to }] of store.placementsToRevert('memory-importance', IMPORTANCE_REVERT_MIGRATION)) {
      if (to.tier !== 'standard' || (from.tier !== 'always' && from.tier !== 'workspace')) continue;
      await store.edit({
        id, tier: from.tier, workspace: from.workspace ?? null, by: { kind: 'system' },
        migration: IMPORTANCE_REVERT_MIGRATION, runId: IMPORTANCE_REVERT_MIGRATION, reason: 'restorePreviousPlacement',
        ifCurrent: (entry) => entry.kind !== 'promise' && entry.tier === to.tier && entry.workspace === to.workspace,
      });
    }
  }

  /** 最初の 1 回だけ、古い記憶の段を直す。直せなくても読み書きは続ける（次の起動でもう一度直す） */
  const catchUp = () => (starting ??= (async () => {
    try {
      store.noteOwnHost(ownHostId());
      await archiveLegacy();
      await restoreImportance();
    } catch (error) { log(`memory: could not update the old memories: ${error?.code ?? error?.name}`); }
  })());
  async function ensureIndex() {
    await catchUp();
    const hash = store.hash();
    if (hash === indexed) return;
    await index.sync(store.entries(), hash);
    indexed = hash;
  }

  const notFound = (id) => new MemoryError('MEMORY_NOT_FOUND', 'notFound', id);
  const needLayer = (layer, known = true) => { if (!isLayer(layer) || !known) throw new MemoryError('MEMORY_REJECTED', 'layer', String(layer)); };
  const isHuman = (author) => author?.kind === 'human';
  const rejected = (reason, detail) => new MemoryError('MEMORY_REJECTED', reason, detail);
  /** 約束は人でなければ記憶に書かない。会話に ToDo があれば ToDo へ、無ければ気がかりへ置くよう断る（ctx.hasTodos は core/ops/memory.mjs が付ける） */
  const promiseRefusal = () => rejected('promiseTodo');

  /** 外から来た作業場所の形をそろえて検査する（\ は / へ・末尾の / は落とす。形が合わなければ MEMORY_REJECTED）。空は「無し」（null） */
  const placeOf = (value) => {
    if (value == null || value === '') return null;
    const place = slashPath(typeof value === 'string' ? value.trim() : value);
    if (!isWorkspace(place)) throw rejected('workspace');
    return place;
  };
  /** 会話の cwd の作業場所（git の本体。git の外・読めなければ null） */
  const hereOf = async (ctx) => (typeof ctx?.sessionCwd === 'string' && ctx.sessionCwd ? (await workspaceOf(ctx.sessionCwd).catch(() => null)) ?? null : null);

  /** 新しい記憶の段と作業場所（省いたときの既定は冒頭の write の説明） */
  async function newPlacement({ tier, workspace }, ctx) {
    if (tier != null && !isTier(tier)) throw rejected('tier');
    const given = placeOf(workspace);
    const effective = tier ?? (given ? 'workspace' : 'standard');
    if (effective !== 'workspace') return { tier: effective, ...(effective === 'standard' && given ? { workspace: given } : {}) };
    const place = given ?? await hereOf(ctx);
    if (!place) throw rejected('workspaceUnknown');
    return { tier: effective, workspace: place };
  }

  /** 直しの段と作業場所。今の行から変わるものだけを返す（無ければ空）。workspace は null で外す */
  async function editedPlacement({ tier, workspace }, old, ctx) {
    if (tier != null && !isTier(tier)) throw rejected('tier');
    const given = workspace === null ? null : placeOf(workspace);
    const effective = tier ?? (given ? 'workspace' : old.tier);   // workspace だけ渡したら、write と同じく workspace の段にする
    const out = {};
    if (effective != null && effective !== old.tier) out.tier = effective;
    if ((workspace === null || workspace === '' || tier === 'always') && effective !== 'workspace') { if (old.workspace) out.workspace = null; }
    else if (given && (effective === 'workspace' || effective === 'standard') && given !== old.workspace) out.workspace = given;
    if (effective === 'workspace' && !(out.workspace ?? old.workspace)) {
      const place = await hereOf(ctx);
      if (!place) throw rejected('workspaceUnknown');
      out.workspace = place;
    }
    return out;
  }

  /** 差分の記録のうち、この会話（visible: visibleIn(作業場所)）へ見せない id（hidden）と、id ごとの覚えたホスト（hosts。表示判定に使った記憶の印を使う）。今が保存だけ・ほかの作業場所の記憶と、そのまま忘れた記憶
   *  （段を付けただけの記録が差分に出ないように。ほかの作業場所の記憶は、その場所の会話にだけ届ける） */
  const hiddenIds = (records, visible) => {
    const hidden = new Set();
    const hosts = new Map();
    const last = new Map();
    for (const r of records) last.set(r.id, r);
    for (const [id, r] of last) {
      const entry = store.get(id) ?? (r.op === 'forget' ? r.entry : null);
      if (entry && !visible(entry)) hidden.add(id);
      hosts.set(id, foreignHostOf(entry));
    }
    return { hidden, hosts };
  };

  /** 使い道・話の軸・期日・置き場所・場面の検査。渡されたものだけを返す（allowNull なら null は「外す」）。形が合わなければ MEMORY_REJECTED（reason は項目名） */
  const labelsOf = (input, { allowNull = false } = {}) => {
    const checks = { use: isUse, org: isOrg, expires: isExpires, ref: isRef, scene: isScene };
    const out = {};
    for (const [key, valid] of Object.entries(checks)) {
      const value = input[key];
      if (value === undefined) continue;
      if (value === null) { if (!allowNull) continue; out[key] = null; continue; }
      if (!valid(value)) throw rejected(key);
      out[key] = value;
    }
    return out;
  };

  /** 出どころの検査（人でなければ必須）。返りは { sources: 確かめた出どころ, humanQuotes: そのうち人の発言の引用 } */
  async function verified(sources, author, ctx, { allowAi = false, layer = null } = {}) {
    const resolvers = sourceResolvers({ channels, sessions: ctx?.sessions, botOfSession: ctx?.botOfSession });
    const human = isHuman(author);
    if (human && !sources?.length) return { sources: [], humanQuotes: [] };
    const selfBotId = layer ?? (author?.kind === 'bot' ? author.botId : null);
    const out = await checkSources(sources, resolvers, { required: !human, allowAi, selfBotId });
    return { sources: out.sources, humanQuotes: out.humanQuotes };
  }

  /** 保存済みの出どころが AI 自身の発言だけか（AI の発言を示す印 author.kind = ai があり、人の発言が 1 つも無い）。印の無い古い行は人の発言が根拠だったので、false */
  const aiGrounded = (sources) => Array.isArray(sources) && sources.some((s) => s?.author?.kind === 'ai') && !sources.some((s) => s?.author?.kind === 'human');

  const service = {
    foreignHostOf,

    /** 消す bot の記憶を索引から外す（正本の記憶は、bot を消す書き込みで一緒に消える） */
    async purgeBot(botId) {
      needLayer(botId);
      await index.reset();
      indexed = null;
    },
    dataDir, emit, now,
    store, index,
    // 起動では正本を読むだけ（索引は最初の検索・末尾の組み立てで作る。bot を使わない人の置き場に索引のファイルを作らない）
    async start() { await catchUp(); },
    stop() { index.close(); store.close(); },

    async list({ layer } = {}) {
      await catchUp();
      const at = now();
      const used = store.usedAt();
      const since = store.usedSince(at);
      return (layer ? store.entries(layer) : store.entries()).map((e) => withHost(withStrength(e, at, used, { usedSince: since })));
    },
    async get({ id } = {}) {
      await catchUp();
      return store.get(id);
    },
    async search({ query, layer, layers, limit = 5, workspace, sessionCwd } = {}) {
      await ensureIndex();
      const scope = layer ? [layer] : layers?.length ? layers : null;
      const at = now();
      // 保存だけ（archive）は探しても出さない（AI へ渡す道なので。人は一覧で見る）。ほかの作業場所の記憶は引ける。8 件・合計 1200 トークンまで
      const max = Math.min(SEARCH_MAX, Math.max(1, Number.isFinite(limit) ? Math.trunc(limit) : 5));
      const place = workspace !== undefined ? placeOf(workspace) : await hereOf({ sessionCwd });
      const scoped = workspace !== undefined || sessionCwd !== undefined;
      const hits = await index.search({ query, ...(scope ? { layers: scope } : {}), limit: max,
        accept: e => !archived(e) && (!scoped || !e.workspace || sameHostedWorkspace(e, place, foreignHostOf)) });
      const found = fitEntries(hits, { max, perItem: RESULT_TOKENS, total: SEARCH_TOTAL_TOKENS });
      // 検索で返した記憶は「使った」ことにする（薄れた記憶も、使われれば戻る）
      store.markUsed(found.map((e) => e.id), at);
      const used = store.usedAt();
      return found.map((e) => withHost(withStrength(e, at, used)));
    },

    // スレッドの場所が決まる前に、投稿の一部と重なる記憶を bot の層から拾う。別のホストに固有の記憶は、このホストの場所の手がかりにならない。
    async related({ text, layer }) {
      needLayer(layer);
      await ensureIndex();
      const hits = await index.related({ text, layers: [layer], accept: e => !archived(e) && [null, 'own'].includes(boundTo(e)) });
      return fitEntries(hits.map(hit => hit.entry), { max: 5, perItem: RESULT_TOKENS, total: SEARCH_TOTAL_TOKENS });
    },

    /**
     * 会話の始まりに入りきらない記憶の件数（MCP・CLI 用。設定画面は出さない）。layer は bot の id。
     * workspace を省くと、作業場所ごとに見て入りきらなかった数の合計。返りは tail.mjs の coreFitCounts の形に layer・workspace を足したもの
     */
    async coreFit({ layer, workspace = null } = {}) {
      needLayer(layer);
      await catchUp();
      const place = placeOf(workspace);
      const fit = coreFitCounts(store.entries(layer).filter((e) => !archived(e)), { workspace: place, now: now(), usedAt: store.usedAt(), foreignHostOf });
      return { layer, workspace: place, ...fit };
    },

    async write({ layer, text, why, sources, kind, weight, status, tier: givenTier, workspace, use, org, expires, ref, scene } = {}, author, ctx = {}) {
      await catchUp();
      needLayer(layer, store.hasLayer(layer));
      const human = isHuman(author);
      if (!human && kind === 'promise') throw promiseRefusal();
      const labels = labelsOf({ use, org, expires, ref, scene });
      // 使い道だけ渡されたら、渡し方（段）はそこから決める（段が正本）。bot の話（org = bot）は始めに渡さない
      const tier = givenTier ?? (labels.use ? tierOfUse(labels.use, { hasWorkspace: Boolean(workspace) }) : undefined);
      // 事実と置き場所（use = fact）だけは、記憶の層の bot 自身の発言を出どころにでき、置き場所を URL で書ける（ほかの使い道は今どおり人の発言が要る）
      const fact = labels.use === 'fact';
      const clean = checkText(text, { human, isTombstoned: store.isTombstoned, fingerprint: fingerprintOf, allowUrl: fact });
      const note = why == null || why === '' ? undefined : checkText(why, { human, isTombstoned: null, allowUrl: fact }).slice(0, 300);
      const proven = await verified(sources, author, ctx, { allowAi: fact, layer });
      // 始めに渡る段（always・workspace）は、人の発言の根拠があるときだけ。bot 自身の発言だけを根拠にした記憶は standard
      const effectiveTier = human || ((tier === 'always' || tier === 'workspace') && proven.humanQuotes.length) ? tier : 'standard';
      const place = workspace ?? (effectiveTier === 'standard' && !human ? await hereOf(ctx) : undefined);
      const placement = await newPlacement({ tier: effectiveTier, workspace: place }, ctx);
      const tags = { kind, weight: capWeight(weight, { human, kind, humanQuotes: proven.humanQuotes }), status, ...placement, ...labels };
      const own = ownHostId();
      const team = store.isTeam(layer);
      const learnedOn = team ? ctx.hostId ?? own
        : ctx.hostId !== undefined ? ctx.hostId : human && !placement.workspace ? null : own;
      if (team && !isHostMark(learnedOn)) throw new ItemError('OFFLINE');
      if (learnedOn === own) store.noteOwnHost(learnedOn);
      const duplicateOf = sameAs({ text: clean, by: author, ...tags, hostId: learnedOn });
      if (store.entries(layer).some(duplicateOf)) throw rejected('duplicate');
      const added = await store.add({ layer, text: clean, why: note, sources: proven.sources, by: author, via: ctx.sessionId, duplicateOf, runId: ctx.runId, reason: note,
        hostId: learnedOn, ...tags });
      if (!added) throw rejected('layer', layer);
      if (added.duplicate) throw rejected('duplicate');
      return added.entry;
    },

    /** ifUnchanged（{ updatedAt, text }）を渡すと、直列化の中で今の行がその版のままのときだけ直す（読んだ後に人が直した行を上書きしないため。違えば MEMORY_NOT_FOUND） */
    async edit({ id, text, why, sources, kind, weight, status, tier, workspace, use, org, expires, ref, scene, ifUnchanged } = {}, author, ctx = {}) {
      await catchUp();
      const old = store.get(id);
      if (!old) throw notFound(id);
      const human = isHuman(author);
      const labels = labelsOf({ use, org, expires, ref, scene }, { allowNull: true });
      // 直した結果が約束になる（今が約束のままの直しも含む）なら、人でなければ書かない。保存だけへ寄せる直し（段だけ archive）は通す
      const resultKind = kind === undefined ? old.kind : kind;
      const onlyArchiving = tier === 'archive' && [text, why, sources, kind, weight, status, workspace, ...Object.values(labels)].every((v) => v === undefined);
      if (!human && resultKind === 'promise' && !onlyArchiving) throw promiseRefusal();
      const protectedPlacement = !human && ctx.runId && (store.lastPlacedBy(id) ?? old.by)?.kind === 'human';
      const placement = protectedPlacement ? {} : await editedPlacement({ tier, workspace }, old, ctx);
      const placing = tier != null || workspace !== undefined;
      // 直した後の使い道。事実と置き場所（fact）のときだけ、AI 自身の発言が根拠になり、置き場所を URL で書ける
      const useAfter = labels.use === undefined ? old.use : (labels.use ?? undefined);
      const fact = useAfter === 'fact';
      const clean = text === undefined ? undefined : checkText(text, { human, isTombstoned: store.isTombstoned, fingerprint: fingerprintOf, allowUrl: fact });
      const note = why === undefined ? undefined : why === '' ? '' : checkText(why, { human, isTombstoned: null, allowUrl: fact }).slice(0, 300);
      // AI が本文を変えるときは、新しく書くときと同じく人の発言の根拠が要る（fact なら記憶の層の bot 自身の発言でもよい）
      // sources は今回追加する分だけ照合し、store.edit が保存済みの出どころを残したまま追記する
      const proven = clean !== undefined && clean !== old.text ? await verified(sources, author, ctx, { allowAi: fact, layer: old.layer }) : { sources: [], humanQuotes: [] };
      // bot 自身の発言だけを根拠にした記憶を、ふるまいの決まり（fact 以外）に付け替えるには、人の発言の根拠が要る（承認なしの決まりを人を通さずに作る抜け道を塞ぐ）
      if (!human && aiGrounded(old.sources) && !proven.humanQuotes.length
        && ((!fact && useAfter !== undefined) || placement.tier === 'always' || placement.tier === 'workspace')) throw new MemoryError('MEMORY_SOURCE', 'noHuman');
      // 始めに渡る段（always・workspace）の本文を AI が変えるときは、段が変わらなくても人の発言の根拠が要る
      // （fact にして自分の発言だけを根拠に書き換えた本文が、会話の始めに渡り続ける抜け道を塞ぐ）
      if (!human && clean !== undefined && clean !== old.text && !proven.humanQuotes.length) {
        const tierAfter = placement.tier ?? old.tier;
        if (tierAfter === 'always' || tierAfter === 'workspace') throw new MemoryError('MEMORY_SOURCE', 'noHuman');
      }
      // 人が作業場所を選んだら、それはこのホストの場所。別のホストの印が残ると、選んだ場所の会話に渡らない
      const placed = { ...old, ...labels, ...placement, text: clean ?? old.text, by: clean !== undefined && clean !== old.text ? author : old.by };
      const own = ownHostId();
      const claim = human && placing && placed.workspace && own && (foreignHostOf(placed) || (!old.hostId && Object.keys(placement).length)) ? own : undefined;
      if (claim || placed.text !== old.text) {
        if (store.entries(old.layer).some((e) => e.id !== id && sameAs({ ...placed, hostId: claim ?? old.hostId })(e))) throw rejected('duplicate');
      }
      const cappedWeight = capWeight(weight, { human, kind: kind ?? old.kind ?? null, humanQuotes: proven.humanQuotes });
      // 段・作業場所だけの依頼で何も変わらないときは、記録も updatedAt も動かさない
      // ラベル（使い道など）が今と同じなら、変えない扱い
      const changedLabels = Object.fromEntries(Object.entries(labels).filter(([key, value]) => (value ?? undefined) !== old[key]));
      const others = [clean, note, kind, cappedWeight, status].some((v) => v !== undefined) || proven.sources.length > 0;
      if ((placing || Object.keys(labels).length) && !others && !claim && !Object.keys(placement).length && !Object.keys(changedLabels).length) return old;
      const done = await store.edit({ id, text: clean, why: note, sources: proven.sources.length ? proven.sources : undefined, by: author, via: ctx.sessionId,
        kind, weight: cappedWeight, status, runId: ctx.runId, reason: note, hostId: claim, ...placement, ...changedLabels,
        ...(ifUnchanged ? { ifCurrent: (row) => row.updatedAt === ifUnchanged.updatedAt && row.text === ifUnchanged.text } : {}) });
      if (!done) throw notFound(id);
      if (claim) store.noteOwnHost(claim);
      return done.entry;
    },

    /**
     * コードが段・作業場所だけを付け替える（夜の整理の振り分けとその取り消し。本文・出どころ・強さには触れず、updatedAt も進めない）。
     * tier・workspace は null か省略で外す。expect（{ tier?, workspace? }）を渡すと、今がその段・作業場所のままのときだけ直す
     * （振り分けの途中・後に人が直した記憶を上書きしないため）。by は既定でシステム。migration・reason は変更記録に残る。
     * unlessHumanPlaced を真にすると、段・作業場所を最後に変えたのが人（画面の選び直し）の記憶には触れない（夜の整理が人の選んだ段を戻さないため）。
     * 返りは { placed: true, entry } か { placed: false, reason: 'notFound' | 'changed' | 'human' | 'same' }
     */
    async place({ id, tier, workspace, reason, migration, runId, expect, by = { kind: 'system' }, unlessHumanPlaced = false } = {}) {
      await catchUp();
      const old = store.get(id);
      if (!old) return { placed: false, reason: 'notFound' };
      if (expect && ((old.tier ?? null) !== (expect.tier ?? null) || (old.workspace ?? null) !== (expect.workspace ?? null))) return { placed: false, reason: 'changed' };
      if (unlessHumanPlaced && (store.lastPlacedBy(id) ?? old.by)?.kind === 'human') return { placed: false, reason: 'human' };
      if (tier != null && !isTier(tier)) throw rejected('tier');
      const place = workspace == null ? null : placeOf(workspace);
      if (tier === 'workspace' && !place) throw rejected('workspaceUnknown');
      if ((old.tier ?? null) === (tier ?? null) && (old.workspace ?? null) === place) return { placed: false, reason: 'same' };
      const note = reason ? [...oneLine(reason)].slice(0, 80).join('') : undefined;
      const done = await store.edit({ id, tier: tier ?? null, workspace: place, by, reason: note, runId, ...(migration ? { migration } : {}) });
      if (!done) return { placed: false, reason: 'notFound' };
      return { placed: true, entry: done.entry };
    },

    /** 一括移行 migration（place の migration）が段・作業場所を変えた記憶ごとの最初の前と最後の後。[{ id, from, to }]（from・to は { tier?, workspace? }）。取り消しの材料 */
    async placements(migration) {
      await catchUp();
      return [...store.migrations(migration)].map(([id, { from, to }]) => ({ id, from, to }));
    },

    /** 既存の約束を保存だけにする移行（冒頭の archiveLegacy）。振り分けの最初にも呼ぶ。変えた層の配列 */
    async archiveLegacyPromises() {
      await catchUp();
      return archiveLegacy();
    },

    async forget({ id } = {}, author, ctx = {}) {
      await catchUp();
      const done = await store.forget({ id, by: author, via: ctx.sessionId });
      if (!done) throw notFound(id);
      return done.entry;
    },

    /**
     * 夜の整理の自動の消去。墓石を残さず（人が忘れさせたときだけ残す）、変更記録の entry は残すので unforget で戻せる。
     * ids は消す記憶の id か、判断したときの版 { id, updatedAt, text }。reason は記録に残す理由（overturned / expired / unused）。消した記憶の { id, layer, reason } を返す。
     * 消す直前（store の直列化の中）に今の行を見て、人が書いた行になっていたら消さない。版を渡したときは、その版から変わっていても消さない
     * （AI の判断を待つ間に人が直した本文を、古い本文への判断で消さないため）
     */
    async forgetAuto({ ids = [], reason } = {}) {
      await catchUp();
      const out = [];
      for (const target of ids) {
        const { id, updatedAt, text } = typeof target === 'string' ? { id: target } : target;
        const layer = store.get(id)?.layer;
        if (!layer) continue;
        const ifCurrent = (row) => !(row.by?.kind === 'human' || row.origBy?.kind === 'human')
          && (updatedAt === undefined || row.updatedAt === updatedAt) && (text === undefined || row.text === text);
        const done = await withLayer(layer, () => store.forget({ id, by: { kind: 'system' }, tombstone: false, reason, ifCurrent }));
        if (done) out.push({ id, layer, reason });
      }
      return out;
    },

    /**
     * 自動で消してよい記憶（layers の中）。期日（expires）を過ぎたもの・覆された（overturned: 呼び出し側が渡す id）・弱くなってから 1 か月使われていないもの。
     * 人が書いた行は、弱くならず（薄れない）、期日があっても自動では消さない（kept に数える）。返りは { forget: [{ id, layer, reason }], kept }
     */
    async forgettable({ layers = [] } = {}) {
      await catchUp();
      const at = now();
      const used = store.usedAt();
      const since = store.usedSince(at);   // 使われたかを数え始めた時刻より前は「使われていない」に数えない
      const forget = [];
      let kept = 0;
      for (const layer of layers) {
        for (const entry of store.entries(layer)) {
          const human = entry.by?.kind === 'human' || entry.origBy?.kind === 'human';
          if (pastDue(entry, at)) { if (human) kept++; else forget.push({ id: entry.id, layer, reason: 'expired', updatedAt: entry.updatedAt, text: entry.text }); continue; }
          if (!human && entry.kind !== 'promise' && isForgettable(entry, at, { recalledAt: Math.max(used.get(entry.id) ?? 0, since) })) forget.push({ id: entry.id, layer, reason: 'unused', updatedAt: entry.updatedAt, text: entry.text });
        }
      }
      return { forget, kept };
    },

    /** 忘れた直後で戻せる記憶の写し（無ければ null）。unforget の前に、見える層か確かめるのに使う */
    async forgotten({ id } = {}) {
      await catchUp();
      return store.forgottenEntry(id);
    },

    async unforget({ id } = {}, author, ctx = {}) {
      await catchUp();
      const done = await store.unforget({ id, by: author, via: ctx.sessionId });
      if (!done) throw notFound(id);
      return done.entry;
    },

    async runChanges(runId) {
      await catchUp();
      return store.runChanges(runId);
    },
    async undoRunChange(runId, id, rev) {
      await catchUp();
      const layer = store.get(id)?.layer;
      if (!layer) return false;
      return withLayer(layer, () => store.undoRunChange(runId, id, rev));
    },

    async turnContext({ bot, session = {}, sessionId = null, channelId = null, cwd = null, text = '', now: at = now(), locale = localeOf(), budget = null } = {}) {
      await catchUp();
      const layers = bot?.id ? [bot.id] : [];
      const rev = store.rev(bot?.id);
      // つなぎ先が替わると変更履歴の番号も替わるので、核の写しから渡し直す
      const memPlace = store.placeKey(bot?.id);
      const due = session.snapshotDue === true || (session.memPlace ?? PC) !== memPlace;
      // この会話の作業場所（cwd の git の本体。git の外・cwd が無い会話は null = 「この作業場所で」の記憶は 1 件も渡さない）
      const sessionPlace = await hereOf({ sessionCwd: cwd });
      const channel = channelId ? await channels?.get({ channelId }).catch(() => null) : null;
      const channelPlace = channelId ? await hereOf({ sessionCwd: channel?.cwd || bot?.folders?.[0]?.path }) : sessionPlace;
      const here = sameWorkspace(sessionPlace, channelPlace) ? sessionPlace : null;
      const visible = visibleIn(here, foreignHostOf);
      let delivered = due ? [] : [...(session.delivered ?? [])];
      const notes = [];
      let delta = [];
      let omitted = null;
      if (due) {
        // 核の写しが今の全体を含むので、差分は要らない。保存だけ（archive）は入れない。入りきらなかった数は返りの omitted に（段ごと）
        const live = (layer) => store.entries(layer).filter((e) => !archived(e));
        const core = pickTieredCore(bot?.id ? live(bot.id) : [], { workspace: here, locale, now: at, usedAt: store.usedAt(), foreignHostOf });
        const snapshot = coreSnapshot({ core, locale, foreignHostOf, hostNameOf });
        if (snapshot) notes.push(snapshot);
        delivered = core.ids;
        omitted = core.omittedByTier;
      } else {
        const records = store.recordsSince(Number.isInteger(session.memRev) ? session.memRev : 0, bot?.id);
        const { hidden, hosts } = hiddenIds(records, visible);
        const folded = foldDelta(hidden.size ? records.filter((r) => !hidden.has(r.id)) : records, { layers, skipVia: sessionId });
        delta = folded.items.map((d) => ({ ...d, hostId: hosts.get(d.id) }));
        delivered = [...delivered, ...folded.skipped, ...delta.filter((d) => d.kind !== 'forget').map((d) => d.id)];
      }
      // 人の発言に関係する記憶（RELATED_MAX 件まで）。始めに渡したもの・この会話で渡し済みのものは繰り返さない。渡したものは「使った」ことにする
      let related = [];
      if (bot?.id && typeof text === 'string' && text.trim()) {
        await ensureIndex();
        const used = store.usedAt();
        const hits = await index.related({ text, layers: [bot.id], exclude: delivered, limit: RELATED_MAX * 2, accept: relatable(here, at, used, foreignHostOf) });
        related = fitEntries(hits.map((hit) => hit.entry), { max: RELATED_MAX, perItem: RESULT_TOKENS, total: RELATED_MAX * RESULT_TOKENS });
        store.markUsed(related.map((e) => e.id), at);
        delivered = [...delivered, ...related.map((e) => e.id)];
      }
      delivered = [...new Set(delivered)].slice(-DELIVERED_MAX);
      notes.push(turnContextText({ now: at, delta, related, locale, budget, foreignHostOf, hostNameOf }));
      return { notes, memRev: rev, memPlace, delivered, snapshotDue: false, ...(omitted ? { omitted } : {}) };
    },
  };
  let operations = Promise.resolve();
  for (const [name, operation] of Object.entries(service)) {
    if (['stop', 'now', 'emit', 'foreignHostOf'].includes(name) || typeof operation !== 'function') continue;
    service[name] = (...args) => {
      const execute = async () => {
        if (['write', 'edit', 'forget', 'unforget', 'place'].includes(name)) await catchUp();
        const layer = name === 'write' ? args[0]?.layer : ['edit', 'forget', 'unforget', 'place'].includes(name)
          ? (store.get(args[0]?.id) ?? store.forgottenEntry(args[0]?.id))?.layer : null;
        return layer ? withLayer(layer, () => operation(...args)) : operation(...args);
      };
      const run = operations.then(execute, execute);
      operations = run.catch(() => {});
      return run;
    };
  }
  return service;
}
