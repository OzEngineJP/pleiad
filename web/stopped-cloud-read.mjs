// 止まっているクラウドのホストを起こさずに、Plus の stopped-read から一覧と履歴を読む写し方。
// 画面の部品は実行中のホストと同じ命令を使い、ここで stopped-read の形に寄せる。
// 設定の画面が読む値は、1 回のまとめ読み（kind: 'settings'。core/stopped-read/settings.mjs）から鍵（stoppedSettingKey）で引く。

import { t } from './i18n.mjs';
import { stoppedTreatment } from './stopped-treatment.mjs';
import { STOPPED_MESSAGE_KEYS } from './stopped-when.mjs';
import { stoppedSettingKey } from './stopped-settings-key.mjs';
import { STOPPED_CLOUD_AGENTS } from './stopped-agents.generated.mjs';
import { listedSessions, sessionRow } from './rows/session-row.mjs';
import { storedWorkspace } from './workspace-key.mjs';

// wait: R2 から戻している間の読み直しの上限。画面が見なくなった後まで読み続けないための歯止めで、
// 1 回の待ちは retryAfter（最長 RESTORE_WAIT_MAX_S 秒）。尽きたら読み取りを打ち切り、次の更新・開き直しで読み直す
const RESTORE_POLL_LIMIT = 20;
const RESTORE_WAIT_MAX_S = 10;
const EMPTY_REASONS = new Set(['not_found', 'unsupported_backend', 'encrypted', 'too_large']);
// 設定のまとめ読みに失敗した後、次に読みに行くまでの時間。古い版のクラウド・Plus はこの種類を断るので、op ごとに読み直さない
const SETTINGS_RETRY_MS = 30_000;

function stoppedFailure(message, code = 'stopped-read') {
  return Object.assign(new Error(message), { code, state: 'cloud-stopped' });
}

/** Plus のブラウザーの窓口のパス（PC 版は core の plusCloudStoppedRead が同じ API 側のパスへ読み替える） */
export function stoppedCloudPath({ tenantId, hostId = null, kind, params = {} }) {
  const base = `/cloud-host/${encodeURIComponent(tenantId)}${hostId ? `/shared/${encodeURIComponent(hostId)}` : ''}/stopped/${kind}`;
  const query = new URLSearchParams();
  for (const key of ['sessionId', 'channelId', 'threadId', 'limit', 'offset', 'before', 'part']) {
    if (params[key] !== undefined && params[key] !== null && params[key] !== '') query.set(key, String(params[key]));
  }
  const text = query.toString();
  return text ? `${base}?${text}` : base;
}

// i18n-dynamic: chat.sys.bodyReason.
// チャットの本文を読めなかった理由のうち、文言を持つもの。ここに無い reason（Plus が新しく返すもの）も、同じ案内を総称の理由で出す
const CHAT_REASON_KEYS = new Set([
  'not_found', 'unsupported_backend', 'encrypted', 'too_large', 'restore_failed', 'restoring', 'no_snapshot',
]);

/** 「本文を読み込めません」の案内の文。reason は stopped-read が返した理由（知らないものは総称） */
export function chatBodyNotice(reason) {
  const key = CHAT_REASON_KEYS.has(reason) ? reason : 'unknown';
  return t('chat.sys.bodyUnavailable', { reason: t(`chat.sys.bodyReason.${key}`) });
}

function emptyPage(kind, reason = null) {
  // 読めなかった一覧で前回の成功分を上書きしない。
  if (kind === 'lists' || kind === 'settings') throw stoppedFailure(t('app.noReply'));
  // 理由つきで空のチャットは、空の会話ではなく案内を出させる（bodyReason に理由を載せ、readChat が案内の文にする）
  if (kind === 'chat') return { messages: [], total: 0, nextBefore: null, ...(reason ? { bodyReason: reason } : {}) };
  // 人を読めなかった・戻せなかったときは、人を出さない形（channels.people の enabled: false と同じ。呼び手は今までどおり人なしで動く）
  if (kind === 'people') return { enabled: false, people: [], candidates: [], canRemove: false, ownerUid: null, viewerUid: null };
  return { posts: [], total: 0, nextBefore: null };
}

function pause(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * stopped-read の読み手。read(hostId, kind, params) は Plus の返り値の本文を返す。
 * restoring / restore_failed は loading のままに見せるため、ここで retryAfter 後に読み直す。
 * savedSettings が false の画面は、設定の保存値を読みに行かない（読めないのと同じ失敗にする）。
 */
export function createStoppedCloudAccess({ read, wait = pause, scope = () => '', onRunning = null, now = Date.now,
  savedSettings = () => false }) {
  const lists = new Map();        // hostId -> Map(読み方 -> 読み途中・読み済みの一覧)
  const settings = new Map();     // hostId -> { scope, reading, failedAt }（設定のまとめ読み）
  const running = new Set();      // 起きていると答えられ、つなぎ直しを頼んだホスト

  // signal: 画面がその一覧・会話を見なくなったら、読み直しをやめる（既存の呼び出しは渡さない）
  async function ready(hostId, kind, params = {}, { signal } = {}) {
    for (let polls = 0; ; polls++) {
      signal?.throwIfAborted();
      const body = await read(hostId, kind, params, signal);
      signal?.throwIfAborted();
      // 起きているホストは口から読む。止まった時の口のままなら、1 回だけつなぎ直させる
      if (body?.state === 'ready') running.delete(hostId);
      else if (body?.state === 'running' && !running.has(hostId)) {
        running.add(hostId);
        onRunning?.(hostId);
      }
      // 戻せなかった（restore_failed）ものは待っても戻らない。一覧は失敗、本文は空で返す
      if (body?.state === 'restore_failed') return emptyPage(kind, 'restore_failed');
      if (body?.state === 'restoring') {
        if (polls >= RESTORE_POLL_LIMIT) return emptyPage(kind, 'restoring');
        await wait(Math.min(RESTORE_WAIT_MAX_S, Math.max(1, Number(body.retryAfter) || 1)) * 1000);
        continue;
      }
      if (body?.state !== 'ready') throw stoppedFailure(`cloud host is ${body?.state ?? 'unavailable'}`, 'host-not-stopped');
      if (EMPTY_REASONS.has(body.reason)) return emptyPage(kind, body.reason);
      return body;
    }
  }

  async function fetchLists(hostId, params, options) {
    const body = await ready(hostId, 'lists', params, options);
    if (body.reason || !Array.isArray(body.channels) || !Array.isArray(body.sessions)) throw stoppedFailure(t('app.noReply'));
    return body;
  }

  // 止まっている間は中身が変わらない。同じ一覧はホストの状態が変わるまで 1 回だけ読み、同時の読みも 1 本にする
  async function readLists(hostId, params = {}, { signal } = {}) {
    const wanted = { limit: 50, ...params };
    // 中止できる読みは、ほかの読み手と分ける
    if (signal) return fetchLists(hostId, wanted, { signal });
    const key = JSON.stringify([scope(), wanted]);
    let held = lists.get(hostId);
    if (!held) lists.set(hostId, held = new Map());
    let reading = held.get(key);
    if (!reading) {
      held.set(key, reading = fetchLists(hostId, wanted));
      reading.catch(() => { if (held.get(key) === reading) held.delete(key); });
    }
    return structuredClone(await reading);
  }

  // 止まっている間は設定も変わらない。ホストの状態が変わるまで 1 回だけ読み、同時の読みも 1 本にする
  function readSettings(hostId) {
    const current = scope();
    let held = settings.get(hostId);
    if (!held || held.scope !== current || (held.failedAt !== undefined && now() - held.failedAt >= SETTINGS_RETRY_MS)) {
      const next = { scope: current };
      next.reading = ready(hostId, 'settings').then((body) => {
        if (body.reason || !body.entries || typeof body.entries !== 'object') throw stoppedFailure(t('app.noReply'));
        return body.entries;
      });
      next.reading.catch(() => { next.failedAt = now(); });
      settings.set(hostId, held = next);
    }
    return held.reading;
  }

  /** 保存してある答えを返す。無い・読めないときは「止まっている間は使えない」の失敗（起こさない） */
  async function readSetting(hostId, op, args, options) {
    let entry = null;
    try {
      const entries = options?.settingsPage || savedSettings(hostId) ? await readSettings(hostId) : {};
      const key = stoppedSettingKey(op, settingArgs(op, args));
      entry = Object.hasOwn(entries, key) ? entries[key] : null;
    } catch { /* 下で同じ失敗にする */ }
    if (!entry) {
      const messageKey = STOPPED_QUIET_OPS.has(op) ? STOPPED_MESSAGE_KEYS.background : STOPPED_MESSAGE_KEYS.unavailable;
      throw Object.assign(stoppedFailure(t(messageKey), 'stopped-unavailable'), { hostId, messageKey });
    }
    const result = structuredClone(entry.result);
    // 起きている時に読んだ値には、読んだ時刻を添える（候補の表のような、キーが値の一覧になる答えには足さない）
    if (entry.at && STOPPED_DATED_OPS.has(op) && result && typeof result === 'object') result.lastReadAt = entry.at;
    return result;
  }

  // クラウドの版が古いと、行に backend が無い。クラウドが選べるのは Pleiad エージェントだけなので、それとして名前を出す
  const withBackend = rows => (Array.isArray(rows) ? rows : [])
    .map(m => (m.role !== 'assistant' || m.backend ? m : { ...m, backend: STOPPED_CLOUD_AGENTS[0].id }));

  async function readChat(hostId, args = {}, options) {
    if (args.older && typeof args.older === 'object') {
      const older = args.older;
      // stopped-read の before は、画面の番号と同じ「先頭から数えた行の番号」
      const page = await ready(hostId, 'chat', { sessionId: args.sessionId, limit: older.count ?? 50, before: older.before }, options);
      const messages = withBackend(page.messages);
      const total = Number.isInteger(page.total) ? page.total : older.before;
      return {
        older: true, messages, presents: [],
        base: Math.max(0, older.before - messages.length), presentBase: 0,
        until: older.before, presentUntil: older.presentBefore ?? 0, total,
      };
    }
    const limit = Number.isInteger(args.tail) && args.tail > 0 ? args.tail : 50;
    const page = await ready(hostId, 'chat', { sessionId: args.sessionId, limit }, options);
    const messages = withBackend(page.messages);
    const total = Number.isInteger(page.total) ? page.total : messages.length;
    // 理由つきで本文が空なら、空の会話ではなく「本文を読み込めません」の案内を運ぶ（reason の無い空の messages は今までどおり空の会話）。
    // ready が空にしたもの（bodyReason）のほか、Plus が新しく返す reason（空の messages つき）も同じ案内にする
    const bodyReason = messages.length === 0
      ? page.bodyReason ?? (typeof page.reason === 'string' && page.reason ? page.reason : null)
      : null;
    return {
      messages, presents: [], compactions: [], rebuilds: [],
      base: Math.max(0, total - messages.length), total,
      presentBase: 0, presentTotal: 0,
      ...(bodyReason ? { bodyNotice: chatBodyNotice(bodyReason) } : {}),
    };
  }

  async function command(hostId, name, args = {}, options = {}) {
    if (name === 'invoke') return request(hostId, args.op, args.args ?? {}, options);
    // 画面の prefs は op ではない。設定のまとめ読みに入っている
    if (name === 'prefs' && (options.settingsPage || savedSettings(hostId))) return readSetting(hostId, 'prefs', {}, options);
    if (Object.hasOwn(STOPPED_LEGACY_OPS, name) && (name === 'backends' || options.settingsPage || savedSettings(hostId))) {
      return request(hostId, STOPPED_LEGACY_OPS[name], args, options);
    }
    // 止まっている間は流れてくる出来事が無い。見張りは何もせずに終える
    if (name === 'watchSession' || name === 'unwatchSession') return null;
    if (name === 'listSessions') return (await readLists(hostId, {}, options)).sessions;
    if (name === 'loadSession') {
      if (args.older || !options.timeoutMs) return readChat(hostId, args, options);
      // 復元中の待ちと全通信を合わせて打ち切る。read 自体が返らない場合も画面を解放する。
      const limit = RESTORE_POLL_LIMIT * RESTORE_WAIT_MAX_S * 1000 + options.timeoutMs;
      const controller = new AbortController();
      const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
      let timer;
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = Object.assign(stoppedFailure(t('app.noReply')), { noReply: true });
          controller.abort(error);
          reject(error);
        }, limit);
      });
      try {
        const reading = readChat(hostId, args, { signal });
        if (args.historyRequestId) console.info('[history-request]', args.historyRequestId, 'sent-stopped');
        return await Promise.race([reading, deadline]);
      } finally { clearTimeout(timer); }
    }
    throw stoppedFailure(`${name} is not readable from a stopped cloud host`, 'unsupported-stopped-read');
  }

  async function request(hostId, op, args = {}, options = {}) {
    const read = stoppedOps.get(op);
    if (read) return read({ readLists, ready, readSetting }, hostId, args, options);
    throw stoppedFailure(`${op} is not readable from a stopped cloud host`, 'unsupported-stopped-read');
  }

  return { command, request, read: ready, forget: hostId => { lists.delete(hostId); settings.delete(hostId); } };
}

// 設定のまとめ読みから引く op。裏で読むものは、読めないときの文言も「起動すると反映されます」にする
const STOPPED_QUIET_OPS = new Set(['mcp.authStatus', 'agents.authStatus', 'notify.status']);
const STOPPED_DATED_OPS = new Set(['delegation.routing', 'voice.status', 'notify.status', 'context.scopes', 'agents.authStatus', 'delegation.usage']);
const STOPPED_SETTING_OPS = ['settings.list', 'settings.get', 'settings.schema', 'secrets.list', 'apiKeys.list', 'endpoints.list',
  'context.settings', 'context.plyInstructions', 'context.pleiadSkills', 'context.docMatrix', 'context.mcpMatrix', 'context.scopes',
  'mcp.list', 'mcp.read', 'hooks.matrix', 'hooks.list', 'hooks.readPly', 'hooks.scan', 'delegation.routing', 'voice.status',
  'agents.models', 'agents.modes', 'agents.efforts', 'agents.authStatus', 'notify.status', 'delegation.usage'];

/** 鍵を作る前に、止まっている間は効かない指定を落とす */
function settingArgs(op, args) {
  // hostId は振り分けの指定。読み直し・ログインの確かめ・信頼の確かめは、起こさないとできない
  const { hostId: _host, refresh: _refresh, probe: _probe, ...rest } = args ?? {};
  if (op.startsWith('hooks.')) delete rest.trust;
  if (op === 'hooks.scan' && !rest.cwd) rest.scope = 'user';
  return rest;
}

// 一覧は会話・チャンネル・bot を 1 回で返し、チャンネルは 200 件ずつ。要る分だけ続きを読む
async function channelPage({ readLists }, hostId, args) {
  const { channelId, after, summaryOnly } = args;
  const limit = args.limit ?? 100;
  let { channels, moreChannels } = await readLists(hostId);
  const id = channelId || after;
  let offset = 0;
  while (id && moreChannels > 0 && channels.length && !channels.some(c => c.id === id)) {
    offset += channels.length;
    const page = await readLists(hostId, { offset });
    if (page.moreChannels >= moreChannels) break;
    ({ channels, moreChannels } = page);
  }
  if (channelId) {
    channels = channels.filter(c => c.id === channelId);
    return summaryOnly ? { channels: [], included: channels.length > 0 } : { channels };
  }
  if (after) {
    const index = channels.findIndex(c => c.id === after);
    if (index < 0) return { channels: [], next: null };
    if (index === channels.length - 1 && moreChannels > 0) {
      ({ channels, moreChannels } = await readLists(hostId, { offset: offset + channels.length }));
    } else channels = channels.slice(index + 1);
  }
  if (summaryOnly) return { channels: channels.filter(c => c.home), next: moreChannels || channels.some(c => !c.home) ? '' : null };
  const page = channels.slice(0, limit);
  return { channels: page, next: moreChannels || channels.length > limit ? page.at(-1)?.id ?? null : null };
}

// 振り分けと実行で同じ読み取り処理の表を使う。
const stoppedOps = new Map([
  ['channels.list', channelPage],
  ['channels.get', async (deps, hostId, args) => {
    const page = await channelPage(deps, hostId, { channelId: args.channelId });
    return page.channels[0] ?? null;
  }],
  ['channels.read', async ({ ready }, hostId, args, options) => {
    const page = await ready(hostId, 'channel', {
      channelId: args.channelId,
      ...(args.threadId ? { threadId: args.threadId } : {}),
      ...(args.limit ? { limit: args.limit } : {}),
      ...(args.before !== undefined && args.before !== null ? { before: args.before } : {}),
    }, options);
    return { posts: page.posts ?? [], summaries: page.summaries ?? {}, total: page.total ?? 0, nextBefore: page.nextBefore ?? null };
  }],
  // 止まっている間の人（channels.people と同じ形）。外す操作は起こしてからなので、ここでは canRemove を立てない。
  // Plus が people を持たない（404 など）ときは read が失敗する。読み手（loadChannelPeople）が握りつぶして人なしにする
  ['channels.people', async ({ ready }, hostId, args, options) => {
    const page = await ready(hostId, 'people', { channelId: args.channelId }, options);
    const enabled = page.enabled === true;
    const people = Array.isArray(page.people) ? page.people : [];
    // Plus は ownerUid を返さない。ホストの持ち主は people の先頭（実行中の channels.people と同じ ownerUid に写す）
    const ownerUid = enabled ? page.ownerUid ?? people[0]?.uid ?? null : null;
    return {
      enabled,
      people,
      candidates: Array.isArray(page.candidates) ? page.candidates : [],
      canRemove: false,
      ownerUid,
      viewerUid: typeof page.viewerUid === 'string' ? page.viewerUid : null,
    };
  }],
  ['routines.list', async ({ readLists }, hostId) => {
    const { routines } = await readLists(hostId);
    if (!Array.isArray(routines)) throw stoppedFailure(t('app.noReply'), 'routines-unavailable');
    return { routines, fromSnapshot: true };
  }],
  ['bots.list', async ({ readLists }, hostId) => {
    let lists = await readLists(hostId);
    // bot の DM が、一覧の先頭 200 件のチャンネルに入っていないことがある
    if (lists.moreChannels > 0) lists = await readLists(hostId, { part: 'bots' });
    if (!Array.isArray(lists.bots)) throw stoppedFailure(t('app.noReply'), 'bots-unavailable');
    // 停止中の名簿には DM の ID がない。同じ応答で閲覧を許された DM だけを結び付ける。
    const dm = new Map(lists.channels.filter(c => c.kind === 'dm' && c.botId).map(c => [c.botId, c.id]));
    return { bots: lists.bots.map(bot => dm.has(bot.id) ? { ...bot, dmChannelId: dm.get(bot.id) } : bot) };
  }],
  // 一覧の行（core/ops/rows.mjs と同じ形）。起きたら epoch が違うので、読み直しになる
  ['rows.list', async ({ readLists }, hostId) => ({
    epoch: 'stopped', seq: 0, next: null, olderThan: null, hosts: [{ hostId, online: false, seenAt: null }],
    rows: listedSessions((await readLists(hostId)).sessions).map(s => sessionRow(s, { hostId, workspaceId: storedWorkspace(s.workspaceId) })),
  })],
  ['statuses.list', () => ([])],
  // 止まっているクラウドが選べるエージェント。クラウドが選べるのは Pleiad エージェントだけ（core/backends/host-policy.mjs）なので、
  // 起きている時の agents.list と同じ形の一覧（web/stopped-agents.generated.mjs。正本は describeBackends）を返す。起こして本物の答えが取れたら置き換わる。
  // モデル・承認モード・思考の強さ（agents.models など）はホストに聞かないと分からないので、ここでは答えない
  ['agents.list', () => structuredClone(STOPPED_CLOUD_AGENTS)],
  ...STOPPED_SETTING_OPS.map(op => [op, ({ readSetting }, hostId, args, options) => readSetting(hostId, op, args, options)]),
  // 名前を指定した認証の状態は、全部の答えから引く
  ['mcp.authStatus', async ({ readSetting }, hostId, args) => {
    const all = await readSetting(hostId, 'mcp.authStatus', {});
    return args?.name ? { ...all, servers: all.servers.filter(s => s.name === args.name) } : all;
  }],
]);

// 画面が今も使う従来の命令名（op ではなく、サーバーが opsRegistry の legacyCommand で op に読み替える口）のうち、止まっていても読めるもの
const STOPPED_LEGACY_OPS = {
  backends: 'agents.list', models: 'agents.models', modes: 'agents.modes', efforts: 'agents.efforts', authStatus: 'agents.authStatus',
  compatEndpoints: 'endpoints.list', contextSettings: 'context.settings', plyInstructions: 'context.plyInstructions',
  docMatrix: 'context.docMatrix', mcpMatrix: 'context.mcpMatrix', contextScopes: 'context.scopes', listPlyMcp: 'mcp.list',
  readPlyMcp: 'mcp.read', mcpAuthStatus: 'mcp.authStatus', hooksMatrix: 'hooks.matrix', plyHooks: 'hooks.list',
  readPlyHook: 'hooks.readPly', scanHooks: 'hooks.scan', providerUsage: 'delegation.usage', delegationRouting: 'delegation.routing', notifyStatus: 'notify.status',
};

/** 止まっているクラウドでも、起こさずに答えられる命令か（op ではない従来の命令名を含む。振り分けの門） */
export function canReadStoppedCommand(command, payload) {
  if (command === 'listSessions' || command === 'loadSession' || command === 'prefs') return true;
  if (command === 'invoke') return canReadStoppedOp(payload?.op);
  return Object.hasOwn(STOPPED_LEGACY_OPS, command) && canReadStoppedOp(STOPPED_LEGACY_OPS[command]);
}

// 止まっていても読めるかは各 op の whenStopped（read）が決める。ここ（stoppedOps）は読み方だけ持ち、
// whenStopped が read の op と同じ op が並ぶことは tests/unit/stopped-ops.mjs が確かめる
export function canReadStoppedOp(op) { return stoppedTreatment(op) === 'read' && stoppedOps.has(op); }
/** 読み方を持つ op（試験用） */
export function stoppedReaderOps() { return [...stoppedOps.keys()]; }
