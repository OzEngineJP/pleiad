// bot の定義の保存と操作（S2）。core/ops/bots.mjs の handler は `ctx.bots` としてこれを呼ぶ。
// 形の正本は core/channels/types.mjs の Bot。bot の会話を作る部分・人格の文・フォルダーの渡し方は core/bots/sessions.mjs。
//
// createBotService({ dataDir, places, hostId, isThisHost, channels, host, emit, now }) → BotService
//   dataDir … <data>（このホストに残す物の置き場）
//   places  … 中継側の正本の写し（bot の定義と、ホストごとの動かし方）。hostId はこのホストの id。返す Bot は「このホストから見た bot」（store.mjs）
//   channels … ChannelService（bot を作ると DM のチャンネルを作る。createDm({ bot })。まだ無い・失敗なら dmChannelId は空のままで、
//             start()・ensureDm() が後から作る）
//   host    … createBotHost の道具（store・createConversation・getBackend・listBackends・resolveModel・resolveEffort・currentLocale・
//             runtime・accountList・reserveAccount）。無くても定義の保存だけは動く（会話を作る・状態は host が要る）
//   emit    … botsChanged を出す
//
// BotService（author は types.mjs の Author）:
//   start(): Promise<void>・stop(): void
//   placeChanged(workspaceId, marks|null): void   … 正本が変わった（自分の書き込みでも、ほかのホストの書き込みでも）。会話を揃え、botsChanged を出す
//   finishRemovals(): Promise<void>               … 途中で止まった、消した bot の片付けの続き（起動の最後と、保存先を替えた時）
//   list(): Promise<Bot[]>・get({ botId }): Promise<Bot|null>
//   byName(name): Promise<Bot|null>               … @ の解析（core/channels/mentions.mjs）が使う。名前はチャンネルを通して一意（NFKC・大小を区別しない）
//   create({ name, icon?, persona?, backend?, model?, effort?, workspaceId? }, author): Promise<Bot>
//                                                 … workspaceId は ops が作り手のワークスペースから付ける（入力の欄ではない。個人は null）
//   update({ botId, name?, icon?, persona?, backend?, model?, effort?, folders?, sendToOthers?, pulse? }, author): Promise<Bot>
//                                                 … フォルダー・送る先を広げる向き・心拍を入れる／間隔を縮める向きは ops が guarded にする（riskOf。planUpdate().loosens）。
//                                                   pulse は渡した欄だけ変わる（{ on?, everyMin?, backend?, model?, channelId? }）
//   planUpdate(input): Promise<{ bot, next, loosens, rows }>   … update の検査と、承認カードに出す前後。riskOf・confirm・update が同じ結果を使う
//   setMode({ botId, mode }, author): Promise<Bot>                 … 承認モード。human-only の操作から（Antigravity は 'yolo' だけ）。既存の会話の承認モードも揃える
//   setAccount({ botId, account, endpoint? }, author): Promise<Bot> … bot の接続先（'' = CLI のログイン）。human-only の操作から。
//                                                   account は登録の無い id・使えないアカウントを断る（host.accountList）。endpoint は互換の接続先の id（'' = 公式。
//                                                   渡さなければ今のまま）で、そのエージェントに登録の無い id・接続先を選べない backend は断る（host.endpointHas）。
//                                                   接続先が変わるとモデルとエフォートは既定（''）に戻す（公式のモデル名を互換の先へ送らない）。既存の会話も揃える。
//                                                   update で backend を替えると account・endpoint とも '' に戻る（接続先はエージェントごと）
//   setHost({ botId, own } | { botId, main: true }): Promise<Bot>   … このホストでの動かし方。human-only の操作から。
//                                                   「メインのホストと同じ」のホストでは、候補・承認モード・接続先を変える操作は BOT_FOLLOWS_MAIN で断る（ほかのホストの動きを黙って変えない）
//   remove({ botId }, author): Promise<void>      … DM は archive。会話は閲覧用として Chats に残す。正本から消した後に、会話と専用情報を片付ける
//   overview({ botId? }): Promise<(Bot & { state, rowState })[]> … bots.list / get の返り。どちらも 'working' | 'waiting' | 'idle'。
//                                                   state は bot 全体、rowState は脇の Bots の行（あなた待ちは DM のスレッドだけ。web/channels/side-model.mjs の botRowState）
//   --- S4（dispatch）・host が使う口
//   ensureDm({ botId }): Promise<Bot>             … DM のチャンネルが無ければ作る
//   ensurePlain(): Promise<Bot>                   … 組み込みの bot（plain: true。チャンネルのスレッドの「bot なし」）。無ければ Chats の既定の backend で作る。
//                                                   人格・記憶・心拍・DM を持たず、名前で呼べない。update・setMode・remove は断る
//   createSession({ botId, channel, threadId, kind, routineId?, rootText? }): Promise<{ sessionId, backend, model, effort, cwd, mode }>
//                                                 … スレッド・ルーティン・学習の会話。ThreadState.sessions への登録は呼び出し側
//   turnSetup(turn): Promise<{ botInstructions, folders }|null>   … bot の会話のターンに足す人格とフォルダー（bots-host の turnExtras が足す）
//   modesOf(backendId): object|null
//   approvalOf({ botId }): Promise<{ id, name, icon, mode, label, entry }|null>   … その bot が動く承認モード（modes() のエントリ・表示名）。起こす確認の強さの比較・承認カードの文に使う
//   planCreate(input): Promise<{ mode, label, loosens }|null>   … create が作る bot の承認モード（backend の既定）と、弱くないか。create の承認カードに出す
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { inspectFile, readBounded } from '../file-preview.mjs';
import { newId } from '../channels/types.mjs';
import { carryModeCautious } from '../modes.mjs';
import { candidateId, parseCandidate } from '../delegation-routing.mjs';
import { routingAttempt, routingChanges } from '../routing-history.mjs';
import { botCandidates, botRoutingSettings, fitBotRunToHost, resolveBotRoutingMode, updateBotRouting, validateBotRouting } from './routing.mjs';
import { createBotStore, followsMain, BotStoreError, nameProblem, iconProblem, colorProblem, colorValue, personaProblem, normalizeFolders, folderKey, normalizePulse, normalizeBotMemory, FOLDERS_MAX, PULSE_MIN_MINUTES, PULSE_MAX_MINUTES, BOT_COLOR_COUNT, NOT_REMOVING } from './store.mjs';
import { recordWorkspace, storedWorkspace } from '../../web/workspace-key.mjs';
import { createBotSessions, defaultMode, modeFor, botTurnSetup, botInstructions, unrestrictedMode } from './sessions.mjs';
import { looserThanDefault, strongerMode } from './approval.mjs';
import { agentT } from '../i18n.mjs';
import { backendAllowed, managedBackendIds, managedDefaultCandidates } from '../backends/host-policy.mjs';
import { botRowState } from '../../web/channels/side-model.mjs';

const DEFAULT_ICON = '';
const ICON_INPUT_MAX = 1024 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const iconFormat = (bytes) => {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_MAGIC)) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
};

/** ops が OpError にする。code は INVALID（detail に理由）・BOT_NOT_FOUND・BOT_NAME_TAKEN（保存の側と同じ BotStoreError） */
const BotError = BotStoreError;
const invalid = (detail) => new BotError('INVALID', detail, { detail });

export function createBotService({ dataDir = '', places, hostId, isThisHost, channels, host = null, emit = () => {}, now = Date.now, readOnly = false, readFile = null }) {
  const fallbackCandidates = () => {
    if (managedBackendIds) return [...managedDefaultCandidates];
    const first = host?.listBackends?.().find(({ id }) => backendAllowed(id))?.id;
    return first ? [candidateId(first, null)] : [];
  };
  const fitRun = (run) => fitBotRunToHost(run, { allowedBackend: backendAllowed, fallbackCandidates: fallbackCandidates(), backendOf: (id) => host?.getBackend?.(id) ?? null });
  const store = createBotStore({ dataDir, places, hostId, isThisHost, people: host?.accountPeople, readOnly, readFile, fitRun });
  const refuseWrite = () => { if (readOnly) throw new Error('bot service is read-only'); };
  const sessions = host ? createBotSessions({ host, now }) : null;
  const locks = new Map();          // 同じ bot への DM の作成を重ねない
  const deleting = new Set();
  const activity = new Map();
  const busy = (key = 'botDeleteBusy') => {
    const locale = host?.currentLocale?.() ?? 'ja';
    return new BotError('CANNOT_DELETE', key === 'botDeleting'
      ? agentT(locale, 'server:session.botDeleting') : agentT(locale, 'server:session.botDeleteBusy'));
  };
  // 受付から保存まで保持する。削除側は待たずに断るので、入れ子の受付でもデッドロックしない。
  const acquire = (botId) => {
    const bot = getBot(botId);
    if (deleting.has(botId) || bot.deletionPending) throw busy('botDeleting');
    activity.set(botId, (activity.get(botId) ?? 0) + 1);
    let released = false;
    return () => { if (!released) { released = true; const n = activity.get(botId) - 1; if (n) activity.set(botId, n); else activity.delete(botId); } };
  };
  const withActivity = async (botId, fn) => { const release = acquire(botId); try { return await fn(); } finally { release(); } };
  const once = (key, fn) => { const running = locks.get(key); if (running) return running; const p = fn().finally(() => locks.delete(key)); locks.set(key, p); return p; };
  const log = (...a) => console.error('  bots:', ...a);

  /** 前の版の全体の設定にあった記憶の自動整理の値（新しい bot の既定の時刻とエージェント）。設定を読めなかったときは null */
  const legacyMemory = async () => {
    let prefs = null;
    try { prefs = await host?.store?.getPrefs?.(); } catch { return null; }
    return { at: prefs?.memoryLearnAt, backend: prefs?.memoryLearnBackend };
  };

  const backendOf = (id) => host?.getBackend?.(id) ?? null;
  const modesOf = (id) => backendOf(id)?.modes?.() ?? null;
  /** bot のエージェントの変更と同じ書き込みで、その bot のルーティンの保存モードを写す */
  const routineModeWrites = (mirror, botId, fromBackend, toBackend, fallbackMode) => {
    if (fromBackend === toBackend) return [];
    const fromModes = modesOf(fromBackend);
    const toModes = modesOf(toBackend);
    if (!toModes) return [];
    return mirror.list('routine').filter(({ data }) => data.botId === botId && data.mode).flatMap(({ id, data }) => {
      const mode = fromModes
        ? carryModeCautious({ fromModes, fromMode: data.mode, toModes }).mode ?? modeFor(toModes, data.mode)
        : fallbackMode;
      return mode === data.mode ? [] : [mirror.change('routine', id, { ...data, mode })];
    });
  };
  const send = (event) => { try { emit(event); } catch { /* 配信の失敗で保存を巻き戻さない */ } };
  const getBot = (botId) => { const b = store.get(botId); if (!b) throw new BotError('BOT_NOT_FOUND', `no such bot: ${botId}`, { id: String(botId) }); return b; };
  const requireStore = () => { if (store.problem) throw store.problem; };
  const iconDir = path.join(dataDir, 'uploads', 'bot-icons');
  const iconUploadDir = path.join(dataDir, 'uploads', 'bot-icon-upload');
  const ownIcon = (file) => typeof file === 'string' && path.dirname(file) === iconDir;
  const removeFile = async (file) => {
    let failure;
    for (const delay of [0, 80, 250, 700]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      try { await fs.unlink(file); return; }
      catch (e) { if (e.code === 'ENOENT') return; if (!['EBUSY', 'EACCES', 'EPERM'].includes(e.code)) throw e; failure = e; }
    }
    throw failure;
  };
  async function makeIcon(source, botId) {
    const { file, stat } = await inspectFile(source, { dataDir, uploadDir: path.join(dataDir, 'uploads') }).catch(() => { throw invalid('iconImage: file cannot be read'); });
    if (!stat.isFile() || !stat.size || stat.size > ICON_INPUT_MAX) throw invalid(`iconImage: image must be at most ${ICON_INPUT_MAX} bytes`);
    const buffer = await readBounded(file, ICON_INPUT_MAX).catch(() => { throw invalid('iconImage: file cannot be read'); });
    const format = iconFormat(buffer);
    if (!format) throw invalid('iconImage: PNG, JPEG or WebP image required');
    await fs.mkdir(iconDir, { recursive: true });
    const target = path.join(iconDir, `${botId}-${crypto.randomUUID()}.${format}`);
    await fs.writeFile(target, buffer, { flag: 'wx' });
    if (path.dirname(file) === iconUploadDir) await removeFile(file);
    return target;
  }
  const removeIcon = async (file) => {
    if (!ownIcon(file)) return;
    await removeFile(file);
  };

  /** bot の会話（sidecar の bot.botId が一致）の id の一覧 */
  async function sessionIdsOf(botId) {
    if (!host?.store?.getAll) return [];
    const all = await host.store.getAll();
    return Object.entries(all).filter(([, v]) => v?.bot?.botId === botId || v?.deletedBot?.id === botId).map(([id]) => id);
  }

  async function checkFolders(list) {
    const folders = normalizeFolders(list);
    if (Array.isArray(list) && list.length > FOLDERS_MAX) throw invalid(`folders: at most ${FOLDERS_MAX}`);
    for (const f of folders) {
      if (!path.isAbsolute(f.path)) throw invalid(`folders: not an absolute path: ${f.path}`);
      const stat = await fs.stat(f.path).catch(() => null);
      if (!stat?.isDirectory()) throw invalid(`folders: not a folder: ${f.path}`);
    }
    return folders;
  }

  /** モデル・エフォートの検査（明示したものだけ。無効なら INVALID）。host が無ければ形だけ */
  async function checkModelEffort(backendId, model, effort, cwd, account = '', endpoint = '') {
    const raw = backendOf(backendId);
    if (!host || !raw) return;
    let backend = raw;
    // 互換の接続先は、接続先のモデル（形だけ見る）・段で確かめる。アカウントの一覧は引かない（接続先が優先）
    const row = endpoint && typeof host.endpointRow === 'function' ? await host.endpointRow(endpoint) : null;
    if (!endpoint && account && typeof host.backendForAccount === 'function') {
      try { backend = await host.backendForAccount(raw, account); }
      catch (e) { throw invalid(`account: ${String(e?.message ?? e)}`); }
    }
    if (model) {
      const resolved = await host.resolveModel(null, model, backend, cwd, endpoint).catch(() => null);
      if (resolved !== model) throw invalid(`model: unknown for ${backendId}: ${model}`);
    }
    if (effort) {
      try { await host.resolveEffort(null, effort, backend, model || '', cwd, row); }
      catch (e) { throw invalid(`effort: ${String(e?.message ?? e)}`); }
    }
  }

  // 早めに断る（最終の重複の検査は store の直列化の中）
  const uniqueName = (name, exceptId = null) => {
    const hit = store.byName(name);
    if (hit && hit.id !== exceptId) throw new BotError('BOT_NAME_TAKEN', `the name is already used: ${name}`, { name });
  };

  /** 色を指定しない作成の色。新しい順の次へ進み、今いる bot と重ならないものを優先する（全部使っていれば順番どおり重ねる） */
  const nextColor = () => {
    const rows = store.list().filter((b) => !b.plain).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    if (!rows.length) return 1;
    const last = colorValue(rows.at(-1).color) ?? ((rows.length - 1) % BOT_COLOR_COUNT) + 1;
    const first = (last % BOT_COLOR_COUNT) + 1;
    const used = new Set(rows.map((b) => colorValue(b.color)).filter(Boolean));
    for (let step = 0; step < BOT_COLOR_COUNT; step++) {
      const color = ((first - 1 + step) % BOT_COLOR_COUNT) + 1;
      if (!used.has(color)) return color;
    }
    return first;
  };

  async function ensureDm({ botId }) {
    return once(`dm:${botId}`, async () => {
      const bot = getBot(botId);
      if (bot.dmChannelId) return bot;
      if (typeof channels?.createDm !== 'function') return bot;
      let channel;
      try { channel = await channels.createDm({ bot }); }
      catch (e) { log(`cannot create the DM channel yet (${bot.name}):`, String(e?.message ?? e)); return bot; }
      if (!channel?.id) return bot;
      return getBot(botId);
    });
  }

  /** 名前を変えたら DM のチャンネルの表示名も揃える（正本は bot。S1 が断っても保存は成功） */
  async function renameDm(bot) {
    if (!bot.dmChannelId || typeof channels?.update !== 'function') return;
    try { await channels.update({ channelId: bot.dmChannelId, name: bot.name }, { kind: 'system' }); }
    catch (e) { log(`could not rename the DM channel (${bot.name}):`, String(e?.message ?? e)); }
  }

  async function syncSessions(bot) {
    if (!sessions) return;
    for (const id of await sessionIdsOf(bot.id)) await sessions.sync(id, bot).catch((e) => log('could not apply the change to a conversation:', String(e?.message ?? e)));
  }

  // ---- 正本の変化（自分の書き込みでも、ほかのホストの書き込みでも同じ道）
  const known = new Map();      // botId → 最後に知らせた bot
  const applying = new Map();   // botId → 反映の約束（操作は、反映まで終えてから返す）
  /** 同じ bot の反映を、来た順に 1 つずつする */
  function inTurn(botId, fn) {
    const task = (applying.get(botId) ?? Promise.resolve()).catch(() => {}).then(fn).finally(() => { if (applying.get(botId) === task) applying.delete(botId); });
    applying.set(botId, task);
    return task.catch((e) => log('could not apply a change:', String(e?.message ?? e)));
  }
  function apply(botId) {
    return inTurn(botId, async () => {
      const bot = store.get(botId);
      if (!bot) return;
      // メインのホストが決まっていない bot は、最初に見つけたホストがなる（同時なら、正本に先に届いた 1 台）
      if (!bot.plain && !bot.usualHostId) return store.claim(botId);
      if (JSON.stringify(known.get(botId)) === JSON.stringify(bot)) return;
      known.set(botId, bot);
      send({ type: 'botsChanged', bot });
      await syncSessions(bot);
      host?.refreshBotRouting?.();
    });
  }
  const applied = async (botId) => { await applying.get(botId); return getBot(botId); };
  const remember = () => { for (const bot of store.list()) if (!known.has(bot.id)) known.set(bot.id, bot); };

  /** 消された bot の、このホストの会話と専用の物の片付け。何度呼んでもよい。isRemoved が偽になったら、そこで止めて false を返す */
  async function cleanup(botId, name, isRemoved) {
    for (const id of await sessionIdsOf(botId)) {
      if (!isRemoved()) return false;
      const meta = await host.store.get(id);
      await host.store.setSessionData(id, 'deletedBot', { id: botId, name }, { durable: true });
      if (['learner', 'pulse'].includes(meta.bot?.kind)) {
        if (!await host.deleteHidden?.(id)) throw new Error('could not remove an internal bot conversation');
      } else {
        await host.store.setSessionData(id, 'bot', null, { durable: true });
      }
    }
    if (!isRemoved()) return false;
    await host?.cleanupBot?.({ id: botId, name });
    return true;
  }

  /**
   * bot が正本から消された。今の保存先に消された印がある間だけ片付ける（保存先を替えて見つからないだけの bot の会話・記憶は残す）。
   * 途中で止まれば印（deletionPending）が残り、次の起動か、その保存先へ戻した時に続ける
   */
  async function finishRemoval(botId, workspaceId) {
    const isRemoved = () => places.isRemoved(workspaceId, 'bot', botId);
    if (!isRemoved()) return;
    const name = known.get(botId)?.name ?? store.localOf(botId).name ?? '';
    await store.setLocal(botId, { deletionPending: true, name, workspaceId });
    known.delete(botId);
    send({ type: 'botsChanged', removed: botId });
    if (!await cleanup(botId, name, isRemoved)) return;
    await removeIcon(store.localOf(botId).iconImage);
    await store.setLocal(botId, null);
    host?.emit?.({ type: 'sessionsChanged' });
  }

  // ---- 状態
  // state: bot 全体（どの会話でも。bot のページの頭・@ の候補）。rowState: 脇の Bots の行（あなた待ちは DM のスレッドだけ。web/channels/side-model.mjs の botRowState）
  async function stateByBot(bots) {
    const running = new Set(), waiting = new Set();
    const byBot = new Map();   // botId → Map<会話, { id, bot }>
    const note = async (sessionId, set) => {
      set.add(sessionId);
      const sb = (await host.store.get(sessionId).catch(() => null))?.bot;
      if (!sb?.botId) return;
      if (!byBot.has(sb.botId)) byBot.set(sb.botId, new Map());
      byBot.get(sb.botId).set(sessionId, { id: sessionId, bot: sb });
    };
    const runtime = host?.runtime;
    for (const turn of runtime?.turns?.values?.() ?? []) { const id = turn?.info?.sessionId; if (id) await note(id, running); }
    for (const w of runtime?.waiting?.values?.() ?? []) { const id = w?.payload?.sessionId; if (id) await note(id, waiting); }
    const out = new Map();
    for (const bot of bots) {
      const list = [...(byBot.get(bot.id)?.values() ?? [])];
      const marks = { isRunning: (id) => running.has(id), isWaiting: (id) => waiting.has(id) };
      out.set(bot.id, { state: list.some((s) => waiting.has(s.id)) ? 'waiting' : list.some((s) => running.has(s.id)) ? 'working' : 'idle',
        rowState: botRowState(bot, list, marks) });
    }
    return out;
  }

  let loading;
  const service = {
    dataDir, channels, emit, now,
    get problem() { return store.problem; },

    load() {
      return loading ??= store.load().then(() => { remember(); return true; }, (e) => {
        loading = null;
        if (e instanceof BotStoreError) { log(String(e.message)); return false; }   // 読めないファイルは上書きしない。画面へは problem で出す
        throw e;
      });
    },

    async start() {
      if (!await service.load()) return;
      if (readOnly) return;
      for (const bot of store.list()) {
        if (bot.plain) continue;
        if (!bot.usualHostId) apply(bot.id);
        else if (bot.onMainHost && !bot.dmChannelId) await ensureDm({ botId: bot.id }).catch(() => {});
      }
    },

    async finishRemovals() {
      await Promise.all(store.pendingRemovals().filter((botId) => !deleting.has(botId)).map((botId) => inTurn(botId, async () => {
        if (!store.get(botId)) return finishRemoval(botId, storedWorkspace(recordWorkspace(store.localOf(botId))));
        // 正本に残っているので、消す前に止まった。まだ何も片付けていないので、印を外して元に戻す
        await store.setLocal(botId, NOT_REMOVING);
        send({ type: 'botsChanged', bot: store.get(botId) });
      })));
    },

    placeChanged(workspaceId, marks) {
      if (marks) {
        const dms = new Map(places.all('channel').filter((c) => c.data.kind === 'dm').map((c) => [c.id, c.data.botId]));
        const gone = new Set(marks.filter(({ kind, id }) => kind === 'bot' && !store.get(id)).map(({ id }) => id));
        const seen = marks.map(({ kind, id }) => (kind === 'bot' ? id : kind === 'bot_host' ? id.slice(0, id.lastIndexOf(':')) : kind === 'channel' ? dms.get(id) : null));
        for (const id of gone) inTurn(id, () => finishRemoval(id, workspaceId));
        for (const id of new Set(seen)) if (id && store.get(id)) apply(id);
        return;
      }
      // つなぎ先が替わった。前のつなぎ先の bot は消えたのではないので、会話や設定は片付けない
      for (const id of [...known.keys()]) if (!store.get(id)) { known.delete(id); send({ type: 'botsChanged', removed: id }); }
      for (const bot of store.list()) apply(bot.id);
      void service.finishRemovals();
    },

    /** このホストのアカウントの持ち主が分かった時に、動かし方へ目印を足す（ほかのホストが、同じ人のアカウントを当てるのに使う） */
    async notePeople() {
      for (const bot of store.list()) {
        if (bot.onMainHost || bot.ownRun) await store.update(bot.id, (b) => b).catch((e) => log('could not note the account owners:', String(e?.code ?? e?.message ?? e)));
      }
    },

    async ensurePlain() {
      requireStore();
      return once('plain', async () => {
        const existing = store.list().find((b) => b.plain);
        if (existing) return existing;
        const prefs = await host?.store?.getPrefs?.().catch(() => null);
        const backendId = (prefs?.backend && backendOf(prefs.backend) ? prefs.backend : null) ?? host?.listBackends?.()[0]?.id ?? '';
        if (!backendId) throw invalid('backend: required');
        const backend = backendOf(backendId);
        const t = now();
        const bot = await store.put({
          id: newId('bot', t), plain: true, name: 'Agent', icon: '✦', iconImage: '', persona: '', backend: backendId, model: '', effort: '', account: '', endpoint: '',
          mode: backend ? defaultMode(backend.modes()) : '', folders: [], sendToOthers: true,
          dmChannelId: '', createdAt: t, updatedAt: t,
        });
        send({ type: 'botsChanged', bot });
        known.set(bot.id, bot);
        return bot;
      });
    },
    stop() {},

    async list() { return store.list(); },
    async get({ botId }) { return store.get(botId); },
    async byName(name) { return store.byName(name); },

    modesOf,
    /** 指示（人格）が会話の始めにしか効かないエージェントか（traits.instructionsAtStart。core/bots/dispatch.mjs が人格を渡し直す） */
    instructionsAtStart: (id) => Boolean(backendOf(id)?.traits?.instructionsAtStart),

    async approvalOf({ botId }) {
      const bot = store.get(botId);
      if (!bot) return null;
      const modes = modesOf(bot.backend);
      const mode = modes ? modeFor(modes, bot.mode) : bot.mode;
      const entry = modes?.[mode];
      return { id: bot.id, name: bot.name, icon: bot.icon, mode, label: entry?.label ?? mode, entry };
    },

    async planCreate(input) {
      const backendId = input?.backend ?? host?.listBackends?.()[0]?.id ?? '';
      const modes = modesOf(backendId);
      if (!modes) return null;
      const mode = defaultMode(modes);
      return { mode, label: modes[mode]?.label ?? mode, loosens: looserThanDefault(modes[mode]) };
    },

    async create(input, author) {
      await host?.botEnablement?.requireEnabled();
      requireStore();
      const name = String(input?.name ?? '');
      const icon = input?.icon ?? DEFAULT_ICON, persona = input?.persona ?? '';
      const color = input?.color === undefined ? nextColor() : input.color;
      const problem = nameProblem(name) ?? iconProblem(icon) ?? colorProblem(color) ?? personaProblem(persona);
      if (problem) throw invalid(problem);
      uniqueName(name);
      const backendId = input?.backend ?? host?.listBackends?.()[0]?.id ?? '';
      const backend = backendOf(backendId);
      if (host && !backend) throw invalid(`backend: unknown or disabled: ${backendId || '(none)'}`);
      if (!backendId) throw invalid('backend: required');
      await checkModelEffort(backendId, input?.model ?? '', input?.effort ?? '', os.homedir());
      // 記憶の自動整理は既定で入れて作る（渡した欄はそのまま保つ。時刻とエージェントは今の全体の値か既定）
      let given = null;
      if (input?.memory !== undefined) {
        given = input.memory && typeof input.memory === 'object' && !Array.isArray(input.memory) ? input.memory : null;
        if (!given) throw invalid('memory: object');
        if (given.autoLearn !== undefined && typeof given.autoLearn !== 'boolean') throw invalid('memory.autoLearn: boolean');
        if (given.paused !== undefined && typeof given.paused !== 'boolean') throw invalid('memory.paused: boolean');
        if (given.at !== undefined && !(typeof given.at === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(given.at))) throw invalid('memory.at: HH:MM');
        if (given.backend && !backendOf(given.backend)) throw invalid(`memory.backend: unknown or disabled: ${given.backend}`);
      }
      const fromGlobal = (await legacyMemory()) ?? {};
      const t = now();
      const memory = normalizeBotMemory({
        autoLearn: given?.autoLearn ?? true, paused: given?.paused ?? false,
        at: given?.at ?? fromGlobal.at, backend: given?.backend ?? fromGlobal.backend, since: (given?.autoLearn ?? true) ? t : 0,
      });
      const id = newId('bot', t);
      const iconImage = input?.iconImage ? await makeIcon(input.iconImage, id) : '';
      try {
        await host?.botEnablement?.requireEnabled();
        await store.put({
          id, name, icon, iconImage, persona, color, backend: backendId, model: input?.model ?? '', effort: input?.effort ?? '', account: '', endpoint: '',
          mode: backend ? defaultMode(backend.modes()) : '', folders: [], sendToOthers: true, memory,
          dmChannelId: '', createdAt: t, updatedAt: t,
          // 作ったワークスペース（ops の bots.create が、作った人・エージェントのワークスペースを渡す。個人は付けない）
          // DM を次の起動で作り直す場合も、作成したメンバーにだけ開けるようにする。
          ...(input?.workspaceId && author?.kind === 'human' && author.uid ? { dmCreatorUid: author.uid } : {}),
          ...(typeof input?.workspaceId === 'string' && input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        });
      } catch (e) { await removeIcon(iconImage); throw e; }
      await applied(id);
      await ensureDm({ botId: id }).catch(() => {});
      return applied(id);
    },

    /** update の検査。変更後の bot と、範囲を広げる向きか（承認が要るか）・承認カードの前後を返す。何も書かない */
    async planUpdate(input) {
      requireStore();
      const bot = getBot(input?.botId);
      if (bot.plain) throw invalid('the built-in agent cannot be changed; choose its settings in each thread');
      const next = { ...bot };
      const rows = [];
      const row = (p, before, after) => rows.push({ path: p, before, after });
      const reasons = [];
      let planRoutineModes = [];
      const clip = (s) => { const a = [...String(s ?? '')]; return a.length > 80 ? `${a.slice(0, 79).join('')}…` : a.join(''); };

      if (input.name !== undefined && input.name !== bot.name) {
        const problem = nameProblem(input.name);
        if (problem) throw invalid(problem);
        uniqueName(input.name, bot.id);
        next.name = input.name; row('name', bot.name, next.name);
      }
      if (input.icon !== undefined && input.icon !== bot.icon) {
        const problem = iconProblem(input.icon);
        if (problem) throw invalid(problem);
        next.icon = input.icon; row('icon', bot.icon, next.icon);
      }
      if (input.color !== undefined && input.color !== bot.color) {
        const problem = colorProblem(input.color);
        if (problem) throw invalid(problem);
        next.color = input.color; row('color', String(bot.color ?? ''), String(next.color));
      }
      if (input.iconImage !== undefined && input.iconImage !== bot.iconImage) {
        if (input.iconImage !== null && (typeof input.iconImage !== 'string' || !path.isAbsolute(input.iconImage))) throw invalid('iconImage: absolute path or null required');
        next.iconImage = input.iconImage || '';
        row('iconImage', bot.iconImage ? path.basename(bot.iconImage) : '', next.iconImage ? path.basename(next.iconImage) : '');
      }
      if (input.persona !== undefined && input.persona !== bot.persona) {
        const problem = personaProblem(input.persona);
        if (problem) throw invalid(problem);
        next.persona = input.persona; row('persona', clip(bot.persona), clip(next.persona));
      }
      if (input.backend !== undefined && input.backend !== bot.backend) {
        const backend = backendOf(input.backend);
        if (host && !backend) throw invalid(`backend: unknown or disabled: ${input.backend}`);
        next.backend = input.backend;
        // モデルとエフォートは backend ごとの語彙。明示がなければ既定に戻す。承認モードは同じ id があれば保ち、無ければ新しい backend の既定
        next.model = ''; next.effort = '';
        // アカウントはエージェントごと（id はエージェントをまたいで重ならない）。替えた先ではログイン中のアカウントに戻す
        if (bot.account) { next.account = ''; row('account', bot.account, ''); }
        if (bot.endpoint) { next.endpoint = ''; row('endpoint', bot.endpoint, ''); }
        const modes = backend?.modes?.();
        const fromModes = modesOf(bot.backend);
        row('backend', bot.backend, next.backend);
        const routineModes = [];
        if (modes) {
          const carried = fromModes ? carryModeCautious({ fromModes, fromMode: bot.mode, toModes: modes }) : null;
          next.mode = carried?.mode ?? modeFor(modes, bot.mode);
          const beforeMode = bot.mode || (fromModes ? modeFor(fromModes, '') : null);
          const before = carried?.fromEntry ?? (beforeMode ? fromModes?.[beforeMode] : undefined);
          const nowEntry = modes[next.mode];
          if (next.mode !== bot.mode || strongerMode(nowEntry, before)) row('mode', bot.mode, next.mode);
          if (nowEntry && (!before || strongerMode(nowEntry, before))) reasons.push('mode');
          // この bot を動かすルーティンに保存したモードも同じ規則で写す。名前だけを新しいエージェントに当てない
          for (const item of places?.of(storedWorkspace(bot.workspaceId))?.list('routine') ?? []) {
            const data = item?.data;
            if (!data || data.botId !== bot.id || !data.mode) continue;
            const routineCarried = fromModes ? carryModeCautious({ fromModes, fromMode: data.mode, toModes: modes }) : null;
            const routineMode = routineCarried?.mode ?? (fromModes ? modeFor(modes, data.mode) : next.mode);
            const routineBefore = routineCarried?.fromEntry ?? fromModes?.[data.mode];
            const routineEntry = modes[routineMode];
            if (routineMode !== data.mode || strongerMode(routineEntry, routineBefore))
              routineModes.push({ id: item.id, before: data.mode, mode: routineMode });
            if (routineEntry && (!routineBefore || strongerMode(routineEntry, routineBefore)) && !reasons.includes('mode')) reasons.push('mode');
          }
        }
        planRoutineModes = routineModes;
      }
      if (input.model !== undefined && input.model !== next.model) { next.model = input.model; row('model', bot.model, next.model); }
      if (input.effort !== undefined && input.effort !== next.effort) { next.effort = input.effort; row('effort', bot.effort, next.effort); }
      if (input.model !== undefined || input.effort !== undefined || input.backend !== undefined) {
        await checkModelEffort(next.backend, next.model, next.effort, bot.folders[0]?.path ?? os.homedir(), next.account, next.endpoint);
      }
      if (input.folders !== undefined) {
        next.folders = await checkFolders(input.folders);
        const old = new Map(bot.folders.map((f) => [folderKey(f.path), f.access]));
        const widened = next.folders.some((f) => !old.has(folderKey(f.path)) || (f.access === 'rw' && old.get(folderKey(f.path)) !== 'rw'));
        if (widened) reasons.push('folders');
        const show = (list) => list.map((f) => `${f.path}${f.access === 'ro' ? ' (ro)' : ''}`).join(', ') || '-';
        if (show(bot.folders) !== show(next.folders)) row('folders', show(bot.folders), show(next.folders));
      }
      if (input.sendToOthers !== undefined && input.sendToOthers !== bot.sendToOthers) {
        next.sendToOthers = input.sendToOthers;
        if (input.sendToOthers === true) reasons.push('sendToOthers');
        row('sendToOthers', String(bot.sendToOthers), String(next.sendToOthers));
      }
      if (input.pulse !== undefined) {
        const p = input.pulse && typeof input.pulse === 'object' && !Array.isArray(input.pulse) ? input.pulse : null;
        if (!p) throw invalid('pulse: object');
        if (p.on !== undefined && typeof p.on !== 'boolean') throw invalid('pulse.on: boolean');
        if (p.everyMin !== undefined && !(Number.isInteger(p.everyMin) && p.everyMin >= PULSE_MIN_MINUTES && p.everyMin <= PULSE_MAX_MINUTES)) throw invalid(`pulse.everyMin: ${PULSE_MIN_MINUTES}-${PULSE_MAX_MINUTES}`);
        if (p.backend && !backendOf(p.backend)) throw invalid(`pulse.backend: unknown or disabled: ${p.backend}`);
        if (p.channelId) {
          const channel = await channels?.get?.({ channelId: p.channelId }).catch(() => null);
          if (!channel) throw new BotError('CHANNEL_NOT_FOUND', `channel not found: ${p.channelId}`, { id: p.channelId });
          if (channel.kind !== 'channel' || channel.archivedAt) throw invalid(`pulse.channelId: not a channel: ${p.channelId}`);
        }
        const before = bot.pulse ?? normalizePulse(null);
        next.pulse = normalizePulse({ ...before, ...p });
        const show = (v) => `${v.on ? 'on' : 'off'} · ${v.everyMin}min${v.backend ? ` · ${v.backend}${v.model ? `/${v.model}` : ''}` : ''}${v.channelId ? ` · ${v.channelId}` : ''}`;
        if (show(before) !== show(next.pulse)) row('pulse', show(before), show(next.pulse));
        // 自発の動きを始める・増やす向きは、広げる向き（AI が自分で心拍を入れられない。人が入れる）
        if ((!before.on && next.pulse.on) || (next.pulse.on && next.pulse.everyMin < before.everyMin)) reasons.push('pulse');
      }
      if (input.memory !== undefined) {
        const m = input.memory && typeof input.memory === 'object' && !Array.isArray(input.memory) ? input.memory : null;
        if (!m) throw invalid('memory: object');
        if (m.autoLearn !== undefined && typeof m.autoLearn !== 'boolean') throw invalid('memory.autoLearn: boolean');
        if (m.paused !== undefined && typeof m.paused !== 'boolean') throw invalid('memory.paused: boolean');
        if (m.at !== undefined && !(typeof m.at === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(m.at))) throw invalid('memory.at: HH:MM');
        if (m.backend && !backendOf(m.backend)) throw invalid(`memory.backend: unknown or disabled: ${m.backend}`);
        const before = bot.memory ?? normalizeBotMemory(null);
        const merged = { ...before, ...(m.autoLearn !== undefined ? { autoLearn: m.autoLearn } : {}), ...(m.paused !== undefined ? { paused: m.paused } : {}),
          ...(m.at !== undefined ? { at: m.at } : {}), ...(m.backend !== undefined ? { backend: m.backend } : {}) };
        // OFF から ON にするたびに世代（since）を進め、止めていた印を外す（世代は学習全体で 1 つ。core/memory/learn.mjs の botPrefs）
        if (m.autoLearn === true && !before.autoLearn) { merged.since = Math.max(now(), before.since ?? 0) + 1; if (m.paused === undefined) merged.paused = false; }
        next.memory = normalizeBotMemory(merged);
        // 記憶の整理を始める（OFF→ON）・止めていた整理を再開する（paused の true→false で、整理が実際に再び動くとき）・
        // 整理に使うエージェントを替える向きは広げる向き（AI が自分で入れられない。人が入れる）。OFF にする向き・止める向きは write のまま
        const starts = !before.autoLearn && next.memory.autoLearn;
        const resumes = before.autoLearn && before.paused && next.memory.autoLearn && !next.memory.paused;
        if (starts || resumes || (next.memory.backend ?? '') !== (before.backend ?? '')) reasons.push('memory');
        const show = (v) => `${v.autoLearn ? 'on' : 'off'}${v.paused ? ' (paused)' : ''} · ${v.at}${v.backend ? ` · ${v.backend}` : ''}`;
        if (show(before) !== show(next.memory) || before.since !== next.memory.since) row('memory', show(before), show(next.memory));
      }
      if (rows.some(({ path: field }) => ['backend', 'model', 'effort'].includes(field)) && !bot.onMainHost && !bot.ownRun) throw followsMain(bot.id);
      return {
        bot, next, rows, reasons, routineModes: planRoutineModes, loosens: reasons.length > 0, changed: rows.length > 0,
        // 受領証の元（承認のあとに読み直して、承認した変更と同じか確かめる）
        before: { name: bot.name, icon: bot.icon, iconImage: bot.iconImage, persona: bot.persona, color: bot.color, backend: bot.backend, model: bot.model, effort: bot.effort, mode: bot.mode, account: bot.account, endpoint: bot.endpoint,
          folders: bot.folders, sendToOthers: bot.sendToOthers, pulse: bot.pulse, memory: bot.memory },
      };
    },

    async update(input, _author) {
      const plan = await service.planUpdate(input);
      if (!plan.changed) return plan.bot;
      const nameChanged = plan.next.name !== plan.bot.name;
      // 変わった欄だけを重ねる（DM の id など、検査のあとに別の操作が書いた欄を巻き戻さない）
      const patch = Object.fromEntries(Object.keys(plan.before).filter((k) => JSON.stringify(plan.next[k]) !== JSON.stringify(plan.bot[k])).map((k) => [k, plan.next[k]]));
      const oldIcon = plan.bot.iconImage;
      if (Object.hasOwn(patch, 'iconImage') && patch.iconImage) patch.iconImage = await makeIcon(patch.iconImage, plan.bot.id);
      let bot;
      try { bot = await store.update(plan.bot.id, (b) => {
        return updateBotRouting(b, { ...patch, updatedAt: now() });
      }, (mirror, before, nextBot) => routineModeWrites(mirror, before.id, before.backend, nextBot.backend, nextBot.mode)); } catch (e) { if (patch.iconImage && patch.iconImage !== oldIcon) await removeIcon(patch.iconImage); throw e; }
      if (bot.iconImage !== oldIcon) await removeIcon(oldIcon);
      if (nameChanged) await renameDm(bot);
      return applied(bot.id);
    },

    async setRouting({ botId, settings, version }, { actor } = {}) {
      requireStore();
      const bot = getBot(botId);
      if (bot.plain) throw invalid('the built-in agent uses the settings of each thread');
      const routing = validateBotRouting(settings);
      if (!routing) throw invalid('invalid candidate levels');
      const [candidate] = botCandidates(routing);
      const firstLevel = routing.levels.find(({ id }) => routing.tiers[id].length).id;
      const first = parseCandidate(candidate, { allowDefault: true });
      const layer = { scope: 'bot', folder: botId };
      let versionBefore = null, beforeSettings = null, rejected = null;
      let next;
      try {
        next = await store.update(botId, b => {
          versionBefore = String(b.updatedAt ?? 0);
          beforeSettings = botRoutingSettings(b);
          if (typeof version === 'string' && version !== versionBefore) {
            rejected = { baseVersion: version, versionBefore };
            throw new BotError('STALE_SETTINGS', 'stale routing settings');
          }
          let mode = b.mode;
          if (first.backend !== b.backend) {
            mode = resolveBotRoutingMode(mode, backendOf(b.backend), backendOf(first.backend));
            if (!mode) throw invalid('the first candidate must support the bot approval mode');
          }
          const writeAt = Math.max(now(), (b.updatedAt ?? 0) + 1);
          return {
            ...b, routing, mode, backend: first.backend, model: first.model ?? '', account: first.account ?? '', endpoint: first.endpoint ?? '',
            effort: routing.efforts[firstLevel]?.[candidate] ?? routing.efforts[firstLevel]?.['*'] ?? '', updatedAt: writeAt,
          };
        }, (mirror, before, nextBot) => routineModeWrites(mirror, before.id, before.backend, nextBot.backend, nextBot.mode));
      } catch (error) {
        if (rejected) host?.routingHistory?.record({ outcome: 'rejected', layer, actor, ...rejected, changes: routingAttempt(routing) });
        throw error;
      }
      host?.routingHistory?.record({
        outcome: 'saved', layer, actor, changes: routingChanges(beforeSettings, botRoutingSettings(next)), versionBefore, versionAfter: String(next.updatedAt ?? 0),
      });
      return applied(botId);
    },

    async setMode({ botId, mode }, _author) {
      requireStore();
      const bot = getBot(botId);
      if (bot.plain) throw invalid('the built-in agent has no approval mode of its own; choose it in each thread');
      const modes = modesOf(bot.backend);
      // 途中で人に聞けないエージェント（Antigravity）は、modes() が確認なしの 1 つしか持たない（決定 4）ので、ここで断られる
      if (modes && !modes[mode]) throw invalid(`mode: unknown for ${bot.backend}: ${mode}`);
      if (mode === bot.mode) return bot;
      await store.update(botId, (b) => ({ ...b, mode, updatedAt: now() }));
      return applied(botId);
    },

    async setAccount({ botId, account, endpoint }, _author) {
      requireStore();
      const bot = getBot(botId);
      if (bot.plain) throw invalid('the built-in agent has no connection of its own; choose it in each thread');
      const id = typeof account === 'string' ? account : '';
      // 互換の接続先（'' = 公式。渡さなければ今のまま）。そのエージェントに登録のある id だけ（接続先を選べない backend・ほかのエージェントの接続先を選ばせない）。
      // 消した・確認に失敗した接続先を選び続けている bot が、アカウントだけ替えるのは止めない（今のままなら調べない）
      const wanted = endpoint === undefined ? bot.endpoint : typeof endpoint === 'string' ? endpoint : '';
      const endpointChanged = wanted !== bot.endpoint;
      if (wanted && endpointChanged) {
        if (!backendOf(bot.backend)?.capabilities?.compatEndpoints) throw invalid(`endpoint: not available for ${bot.backend}`);
        if (typeof host?.endpointHas !== 'function' || !(await host.endpointHas(bot.backend, wanted))) throw invalid(`endpoint: not registered: ${wanted}`);
      }
      // '' （CLI のログイン）はいつでも選べる。登録のアカウントは、bot のエージェントに今あって使えるもの
      // （Claude はトークン、ほかはログインして資格情報をしまった）だけ（使えないアカウント・ほかのエージェントのアカウントを選ばせない）。
      // 互換の接続先を選んでいる間は account を使わないので、今のままなら調べない
      if (id && (id !== bot.account || !wanted)) {
        if (typeof host?.accountList !== 'function') throw invalid(`account: not registered: ${id}`);
        const row = (await host.accountList(bot.backend)).find((a) => a.id === id);
        if (!row) throw invalid(`account: not registered: ${id}`);
        if (!row.ready) throw invalid(`account: not ready: ${id}`);
      }
      if (id === bot.account && !endpointChanged) return bot;
      // 接続先が変わると、モデルとエフォートは前の接続先の語彙なので既定に戻す（アカウントだけの変更は今までどおり保つ）
      await store.update(botId, (b) => updateBotRouting(b, { account: id, endpoint: wanted, ...(endpointChanged ? { model: '', effort: '' } : {}), updatedAt: now() }));
      return applied(botId);
    },

    /** このホストでの動かし方。own … 専用にする（true）・メインのホストと同じに戻す（false）、main … このホストをメインのホストにする */
    async setHost({ botId, own, main }) {
      requireStore();
      if (getBot(botId).plain) throw invalid('the built-in agent uses the settings of each thread');
      if ((own === undefined) === (main !== true)) throw invalid('exactly one of own and main: true is required');
      await store.setHost(botId, { own, main }, now());
      return applied(botId);
    },

    async remove({ botId }, _author) {
      requireStore();
      const bot = getBot(botId);
      if (bot.plain) throw invalid('the built-in agent cannot be removed');
      if (deleting.has(botId)) throw busy('botDeleting');
      if (activity.has(botId)) throw busy();
      deleting.add(botId);
      try {
        const ids = await sessionIdsOf(botId);
        await host?.refuseBotRemoval?.(botId);
        for (const id of ids) await host?.refuseBotDelete?.(id);
        await store.setLocal(botId, { deletionPending: true, name: bot.name, workspaceId: bot.workspaceId });
        // 会話や記憶は、正本から消せたのを見てから片付ける（finishRemoval）。
        // bot・DM・チャンネルの参加・ルーティンの停止は 1 回で書く。どれかだけが残ることは無い
        await store.remove(botId, (mirror) => [
          ...mirror.list('channel').filter(({ data }) => data.botId === botId || data.members.includes(botId)).map(({ id, data }) => mirror.change('channel', id, {
            ...data, members: data.members.filter((member) => member !== botId), ...(data.botId === botId ? { archivedAt: data.archivedAt ?? now() } : {}),
          })),
          ...mirror.list('routine').filter(({ data }) => data.botId === botId && !data.paused).map(({ id, data }) => mirror.change('routine', id, { ...data, paused: true })),
        ]).catch(async (e) => { await store.setLocal(botId, NOT_REMOVING); throw e; });
        // 片付けに失敗しても、bot はもう無い。残りは finishRemovals が続ける
        await applying.get(botId)?.catch(() => {});
      } finally { deleting.delete(botId); }
    },

    async overview({ botId } = {}) {
      const bots = botId ? [getBot(botId)] : store.list();
      const states = host?.runtime ? await stateByBot(bots) : new Map();
      return Promise.all(bots.map(async (bot) => ({ ...bot, state: states.get(bot.id)?.state ?? 'idle', rowState: states.get(bot.id)?.rowState ?? 'idle',
        ...(botId ? { hosts: store.hosts(botId), deletion: await service.deletionInfo({ botId }) } : {}) })));
    },

    async deletionInfo({ botId }) {
      const ids = await sessionIdsOf(botId);
      let blockedReason = deleting.has(botId) ? busy('botDeleting').message : activity.has(botId) ? busy().message : null;
      try { await host?.refuseBotRemoval?.(botId); } catch (e) { blockedReason = e.message; }
      let conversations = 0;
      for (const id of ids) {
        const meta = await host.store.get(id);
        if (!['learner', 'pulse'].includes(meta.bot?.kind)) conversations++;
        try { await host?.refuseBotDelete?.(id); } catch (e) { blockedReason = e.message; }
      }
      return { conversations, routines: (await host?.botRoutines?.() ?? []).filter(r => r.botId === botId).length, blockedReason };
    },
    acquire,
    withActivity,
    ensureDm: (args) => withActivity(args.botId, () => ensureDm(args)),

    async routingView({ botId }) {
      return host.botRoutingView(getBot(botId));
    },

    async routeSession({ bot, sessionId, ...options }) {
      if (bot.plain) return undefined;
      const meta = sessionId ? await host.store.get(sessionId) : null;
      return host.routeBotSession?.(bot, meta, { ...options, sessionId });
    },

    retargetSession: async (sessionId, selection) => {
      const meta = await host.store.get(sessionId).catch(() => null);
      const bot = meta?.bot?.botId ? (() => { try { return getBot(meta.bot.botId); } catch { return null; } })() : null;
      return sessions.retarget(sessionId, { ...selection, bot });
    },

    async createSession({ botId, channel = null, threadId = null, kind, routineId, rootText = '', backend = null, cwd = null, selection, needsFolder = false, handoff }) {
      if (!sessions) throw new Error('bots: createSession needs the host');
      return withActivity(botId, () => {
        const bot = getBot(botId);
        // メインでないホストの範囲を限るモードと、ホストを替えたルーティン（needsFolder）は、フォルダーが選ばれていなければ始めない（ホームなどの、選んでいない場所で動かさない）
        const modes = selection?.target?.backend.modes() ?? modesOf(bot.backend);
        const entry = modes?.[selection?.target?.mode ?? modeFor(modes, bot.mode)];
        if (!bot.plain && !cwd && !channel?.cwd && !bot.folders.length && (needsFolder || (!bot.onMainHost && !unrestrictedMode(entry)))) {
          throw new BotError('BOT_NEEDS_FOLDER', agentT(host.currentLocale?.() ?? 'ja', 'guide.bot.needsFolder', { bot: bot.name }), { id: bot.id });
        }
        return sessions.create({ bot, channel, threadId, kind, routineId, rootText, backend, cwd, selection, handoff });
      });
    },

    async turnSetup(turn) {
      if (!host) return null;
      return botTurnSetup({ host, bots: service, turn });
    },
    instructions: botInstructions,
  };
  for (const name of ['update', 'setMode', 'setAccount', 'setRouting', 'setHost']) {
    if (!service[name]) continue;
    const fn = service[name];
    service[name] = (args, ...rest) => withActivity(args.botId, () => fn(args, ...rest));
  }
  if (readOnly) {
    const writeMethods = ['ensurePlain', 'create', 'update', 'setRouting', 'setMode', 'setAccount', 'setHost', 'remove',
      'ensureDm', 'createSession', 'retargetSession'];
    for (const name of writeMethods) {
      service[name] = async () => { refuseWrite(); };
    }
  }
  return service;
}
