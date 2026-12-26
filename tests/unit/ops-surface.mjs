import { fixtures as callsV2 } from '../../core/call/contract.mjs';
// 実際の操作の一覧（core/ops/index.mjs）の検査。
//   T3 口ごとの一覧の snapshot（tests/ops-surface.snap.json。更新は OPS_UPDATE_SNAPSHOT=1 npm test -- ops-surface）
//   T4 MCP に出す文の量の上限
//   T5 主体ごとの見え方（human-only はどの口にも出ない）
//   T6 伏せ字（全 read 操作の返りに秘密の目印が出ない）
//   T7 辞書キー（説明・引数・失敗の文が全言語にある）
//   T8 入力が JSON Schema になる（additionalProperties: false）
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registry } from '../../core/ops/index.mjs';
import { operationPrefixes, featureMap } from '../../core/ops/feature-map.mjs';
import { inputJsonSchema } from '../../core/ops/registry.mjs';
import { decide, RISKS } from '../../core/ops/policy.mjs';
import { LOCALES, readResources, agentT } from '../../core/i18n.mjs';
import { estimateTokens } from '../../web/token-estimate.mjs';
import { mcpTools } from '../../core/ops/surfaces/mcp.mjs';
import { controlInstructions, controlTexts } from '../../core/ops/surfaces/control.mjs';

export const name = 'ops-surface';
export const title = '操作の一覧の中身: snapshot・文の量・主体ごとの見え方・伏せ字・辞書・JSON Schema';

const SNAPSHOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ops-surface.snap.json');

// T4: pleiad_control が毎ターン文脈に載せる文（指示 + tools/list。直に出すツール・list_ops・call_op の定義）の上限。ja・en それぞれ。
const CONTROL_TOKEN_LIMIT = 1800;
const ERROR_CODES = ['NOT_FOUND', 'HOST_SCREEN_ONLY', 'INVALID', 'READ_ONLY_MODE', 'NEEDS_UI', 'NEEDS_APPROVAL', 'INVALID_RISK', 'INVALID_PRINCIPAL', 'SESSION_NOT_FOUND', 'MESSAGE_NOT_FOUND', 'CHANNEL_NOT_FOUND', 'POST_NOT_FOUND', 'NOT_YOUR_POST', 'CHANNEL_NAME_TAKEN', 'CHANNEL_ARCHIVED', 'SETTING_NOT_FOUND', 'TASK_NOT_FOUND', 'SETTING_READ_ONLY', 'MASKED', 'DENIED', 'STALE', 'sessionRequired', 'badCursor', 'BOT_NOT_FOUND', 'BOT_NAME_TAKEN', 'BOT_SEND_DISABLED', 'BOT_TURN_NOT_ALLOWED', 'MEMORY_SOURCE', 'MEMORY_REJECTED', 'MEMORY_NOT_FOUND'];
const CONTROL_KEYS = ['instructions', 'listOps', 'listOpsId', 'listOpsPrefix', 'callOp', 'callOpOp', 'callOpArgs'];

const hash = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12);

export function snapshotOf() {
  const principals = {
    human: { by: 'human' },
    'agent-unbound': { by: 'agent' },
    'agent-bound-ask': { by: 'agent', sessionId: 's', mode: { scope: 'workspace', autonomy: 'ask' } },
    'agent-bound-never-full': { by: 'agent', sessionId: 's', mode: { scope: 'full', autonomy: 'never' } },
    'agent-bound-readonly': { by: 'agent', sessionId: 's', mode: { scope: 'readonly', autonomy: 'ask' } },
  };
  return {
    ops: [...registry.ops].sort((a, b) => a.id.localeCompare(b.id)).map((op) => ({
      id: op.id, risk: op.risk, riskOf: Boolean(op.riskOf), scope: op.scope, modeGate: op.modeGate, hostScreenOnly: op.hostScreenOnly,
      surfaces: op.surfaces, legacyCommand: op.legacyCommand ?? null, ...(op.legacyAliases ? { legacyAliases: op.legacyAliases } : {}), input: hash(inputJsonSchema(op)),
    })),
    settings: [...registry.settings].sort((a, b) => a.key.localeCompare(b.key)).map((s) => ({ key: s.key, risk: s.risk, riskOf: Boolean(s.riskOf), writable: !s.readOnly, prefKeys: s.prefKeys })),
    // 全設定 × 全主体の判定（settings.set。向きで危険度が変わる設定は guarded になる向きも）。読むだけの設定は書けない
    settingPolicy: Object.fromEntries([...registry.settings].filter((s) => !s.readOnly).sort((a, b) => a.key.localeCompare(b.key)).map((s) => [s.key,
      Object.fromEntries(Object.entries(principals).map(([who, p]) => [who, (s.riskOf ? [s.risk, 'guarded'] : [s.risk]).map((risk) => {
        const v = decide(p, risk);
        return `${risk}=${v.code ? `${v.decision}:${v.code}` : v.decision}`;
      }).join(' ')]))])),
    // MCP の tools/list（pleiad_control・pleiad mcp 共通の生成器。名前と入力のハッシュ。説明の文は辞書なので載せない）と、CLI のコマンドの形
    mcp: mcpTools({ catalog: registry.describe({ by: 'agent', via: 'mcp' }, 'en'), texts: controlTexts('en') }).map((tool) => ({ name: tool.name, input: hash(tool.inputSchema) })),
    cli: registry.describe({ by: 'agent', via: 'cli' }, 'en').filter((e) => e.cli).map((e) => ({ id: e.id, path: e.cli.path.join(' '), positional: [].concat(e.cli.positional ?? []) })).sort((a, b) => a.path.localeCompare(b.path)),
    policy: Object.fromEntries(Object.entries(principals).map(([who, p]) => [who, Object.fromEntries(RISKS.map((risk) => {
      const v = decide(p, risk);
      return [risk, v.code ? `${v.decision}:${v.code}` : v.decision];
    }))])),
  };
}

export default async function (t) {
  const dicts = readResources();
  for (const prefix of operationPrefixes(registry.ops)) {
    t.ok(`機能の地図: ${prefix} に全言語の呼び名がある`, LOCALES.every(lng => Boolean(dicts[lng].agent.ops.featureNames[prefix])));
  }
  const available = registry.list({ by: 'agent', via: 'mcp' });
  for (const lng of LOCALES) {
    const map = featureMap(available, lng);
    const instructions = controlInstructions(lng);
    const texts = controlTexts(lng);
    t.ok(`機能の地図は見える接頭辞を重複なく載せる（${lng}）`,
      operationPrefixes(available).every(prefix => map.split(',').filter(entry => entry.endsWith(`=${prefix}`)).length === 1)
      && !map.includes('=accounts') && !map.includes('\n'));
    t.ok(`指示だけに地図を 1 行足す（${lng}）`,
      instructions === `${agentT(lng, 'ops.control.instructions')}\n${map}`
      && texts.listOps === agentT(lng, 'ops.control.listOps'));
    const restricted = [{ id: 'workspace.readPage' }, { id: 'workspace.search' }];
    const want = lng === 'ja' ? 'ページ=workspace' : 'Pages=workspace';
    t.ok(`制限された一覧は使える機能だけ載せる（${lng}）`,
      featureMap(restricted, lng) === want && controlTexts(lng, restricted).instructions.endsWith(`\n${want}`)
      && controlInstructions(lng, restricted).endsWith(`\n${want}`));
    t.ok(`操作のない一覧は地図を足さない（${lng}）`,
      featureMap([], lng) === '' && controlInstructions(lng, []) === agentT(lng, 'ops.control.instructions'));
  }

  // ---- T3 snapshot
  const snap = JSON.stringify(snapshotOf(), null, 2) + '\n';
  if (process.env.OPS_UPDATE_SNAPSHOT) {
    fs.writeFileSync(SNAPSHOT, snap);
    t.note('tests/ops-surface.snap.json を更新した');
  }
  const saved = fs.existsSync(SNAPSHOT) ? fs.readFileSync(SNAPSHOT, 'utf8').replace(/\r\n/g, '\n') : null;
  t.ok('T3 口ごとの一覧が snapshot と一致する（危険度・出す口・入力・権限の表の変更は差分に出る）', saved === snap,
    saved === null ? 'snapshot が無い（OPS_UPDATE_SNAPSHOT=1 で作る）' : 'tests/ops-surface.snap.json と違う。意図した変更なら OPS_UPDATE_SNAPSHOT=1 npm test -- ops-surface で更新して差分をレビューする');

  // ---- T8 JSON Schema
  for (const op of registry.ops) {
    let schema = null, err = '';
    try { schema = inputJsonSchema(op); } catch (e) { err = e.message; }
    t.ok(`T8 ${op.id}: input が JSON Schema になり additionalProperties: false`, schema?.type === 'object' && schema.additionalProperties === false, err);
  }

  // ---- T7 辞書キー
  for (const lng of LOCALES) {
    const agent = dicts[lng].agent;
    const has = (key) => key.split('.').reduce((node, part) => node?.[part], agent) !== undefined;
    for (const op of registry.ops) {
      const keys = [op.summary, ...Object.values(inputJsonSchema(op).properties ?? {}).map((p) => p.description)];
      const missing = keys.filter((k) => typeof k !== 'string' || !k.startsWith('agent:') || !has(k.slice('agent:'.length)));
      t.ok(`T7 ${op.id}: 説明と引数の説明が ${lng} の agent 辞書にある`, missing.length === 0, missing.join(', '));
      const undescribed = Object.entries(inputJsonSchema(op).properties ?? {}).filter(([, p]) => !p.description).map(([k]) => k);
      t.ok(`T7 ${op.id}: 全ての引数に説明がある（${lng}）`, undescribed.length === 0, undescribed.join(', '));
    }
    for (const s of registry.settings) t.ok(`T7 設定 ${s.key}: 説明が ${lng} にある`, has(s.summary.slice('agent:'.length)));
    t.ok(`T7 pleiad_control の文（ops.control.*）が ${lng} にある`, CONTROL_KEYS.every((k) => has(`ops.control.${k}`)), CONTROL_KEYS.filter((k) => !has(`ops.control.${k}`)).join(', '));
    t.ok(`T7 失敗の文（ops.errors.*）が ${lng} にある`, ERROR_CODES.every((c) => has(`ops.errors.${c}`)), ERROR_CODES.filter((c) => !has(`ops.errors.${c}`)).join(', '));
  }

  // ---- T5 主体ごとの見え方
  const agents = [{ by: 'agent', via: 'mcp', sessionId: 's', mode: { scope: 'full', autonomy: 'never' } }, { by: 'agent', via: 'mcp-stdio' }, { by: 'agent', via: 'cli' }];
  for (const op of registry.ops) {
    for (const p of agents) {
      const shown = registry.list(p).some((o) => o.id === op.id);
      const wantSurface = p.via === 'cli' ? Boolean(op.surfaces.cli) : op.surfaces.mcp !== false;
      const want = wantSurface && op.risk !== 'human-only';
      t.ok(`T5 ${op.id}（${op.risk}）は agent（${p.via}）の一覧に${want ? '出る' : '出ない'}`, shown === want);
    }
    if (op.risk === 'human-only') t.ok(`T5 ${op.id}: human-only は MCP・CLI に出す設定が無い`, op.surfaces.mcp === false && op.surfaces.cli === false);
  }
  const mcpOps = new Set(registry.list(agents[0]).map(op => op.id));
  t.ok('送信予定の作成と即時送信を AI の MCP 操作一覧に出さない',
    !mcpOps.has('sessions.scheduleSend') && !mcpOps.has('sessions.sendScheduledNow')
    && Boolean(registry.get('sessions.scheduleSend') && registry.get('sessions.sendScheduledNow')));
  const endpoint = { id: 'saved', name: '保存済みの接続先', agent: 'codex', key: 'fake-test-key' };
  const calls = [];
  let deleteRequest;
  const compat = {
    get: () => endpoint,
    recheck: id => { calls.push(['recheck', id]); return { ok: true }; },
    deleteNote: () => '接続先を削除',
    remove: id => { calls.push(['remove', id]); delete endpoint.key; return { ok: true }; },
  };
  const endpointDeps = {
    locale: 'ja', compat, modeOf: async () => ({ scope: 'workspace', autonomy: 'ask' }),
    approve: async request => { deleteRequest = request; return { pending: true, requestId: 'setting-endpoint' }; },
  };
  const checked = await registry.invoke(agents[0], 'compatEndpoints.recheck', { id: endpoint.id }, endpointDeps);
  const deletingEndpoint = await registry.invoke(agents[0], 'compatEndpoints.delete', { id: endpoint.id }, endpointDeps);
  t.ok('保存済み互換接続先の再確認は承認なしで実行し、削除の承認まではキーを保持する',
    checked.ok && !checked.pending && deletingEndpoint.pending === true
    && calls.length === 1 && calls[0].join() === 'recheck,saved' && endpoint.key === 'fake-test-key');
  const deletedEndpoint = await deleteRequest?.proceed();
  t.ok('互換接続先の削除が承認されると保存済みキーを消す',
    deletedEndpoint?.ok === true && calls[1]?.join() === 'remove,saved' && !Object.hasOwn(endpoint, 'key'));
  const readonly = { by: 'agent', via: 'mcp', sessionId: 'own' };
  const compatDeps = { locale: 'ja', modeOf: async () => ({ scope: 'readonly', autonomy: 'ask' }),
    delegation: { call: async () => ({ stopped: true }) } };
  t.ok('読み取りモードでも自分の子を止められる', (await registry.invoke(readonly, 'delegation.taskCancel', { taskId: 'ply-task-1' }, compatDeps)).result?.stopped === true);
  t.ok('読み取りモードから子に追加指示は送れない', (await registry.invoke(readonly, 'delegation.taskSend', { taskId: 'ply-task-1', message: 'work' }, compatDeps)).code === 'READ_ONLY_MODE');

  // 鍵を渡す／渡さない・新しい鍵へ移るは、ホストの画面からだけ（遠隔の画面・AI からは呼べない）
  const screenOps = {
    'plus.syncApprove': { hostId: 'h', code: '123456' },
    'plus.syncDeny': { hostId: 'h' },
    'plus.syncAcceptRestart': { keyId: 'k' },
  };
  for (const [id, args] of Object.entries(screenOps)) {
    const called = [];
    const plus = new Proxy({}, { get: (_, name) => (...a) => { called.push(name); return { ok: true }; } });
    const remoteUi = await registry.invoke({ by: 'human', via: 'ui', local: false }, id, args, { locale: 'ja', plus });
    const agent = await registry.invoke({ by: 'agent', via: 'mcp', sessionId: 's' }, id, args, { locale: 'ja', plus, modeOf: async () => ({ scope: 'full', autonomy: 'never' }) });
    const local = await registry.invoke({ by: 'human', via: 'ui', local: true }, id, args, { locale: 'ja', plus });
    t.ok(`${id}: ホストの画面だけが呼べる（遠隔の画面は HOST_SCREEN_ONLY・AI には無い）`,
      remoteUi.code === 'HOST_SCREEN_ONLY' && agent.ok === false && local.ok === true && called.length === 1, JSON.stringify({ remote: remoteUi.code, agent: agent.code, local: local.code, called }));
  }

  // ---- T4 文の量: 実際に会話へ渡す指示と tools/list（pleiad mcp と同じ生成器）を数える
  for (const lng of LOCALES) {
    const tools = mcpTools({ catalog: registry.describe({ by: 'agent', via: 'mcp' }, lng), texts: controlTexts(lng) });
    const tokens = estimateTokens(JSON.stringify(tools) + controlInstructions(lng));
    t.ok(`T4 pleiad_control の指示と tools/list が ${CONTROL_TOKEN_LIMIT} トークン以内（${lng}）`, tokens <= CONTROL_TOKEN_LIMIT, `${tokens} トークン・${tools.length} 本`);
    t.note(`T4 pleiad_control の文の量（${lng}）: ${tokens} / ${CONTROL_TOKEN_LIMIT} トークン・${tools.length} 本`);
  }

  // ---- T6 伏せ字: 秘密の目印を入れた依存で、全 read 操作を既定の引数で呼ぶ。返りに目印が出ない
  // 段階 1 以降は、秘密の場所（mcp-secrets・アカウントのトークン・自動選択の鍵・ヘッダー値）に目印を入れた一時のデータ置き場へ広げる
  const MARKER = 'SECRET-MARKER-7f3a';
  const EMAIL = 'someone@example.invalid';
  // どの read 操作も、秘密らしい名前の欄に目印が入った生の値を受け取っても、返りに出さない（最後の網。実際のデータ置き場でのものは ops-control.mjs）
  const secret = { token: MARKER, apiKey: MARKER, authorization: MARKER };
  const todoList = { id: 'dad381b6-6cd4-4256-9ac4-a8aa08a97d80', name: 'Release' };
  const todoBoardRef = {
    tenantId: 'df49fbb5-40b4-4f6a-893e-f86b79290639',
    workspaceId: '713f58e2-0092-4ef2-9cd4-8219413d7bc3',
    databaseId: '411f2320-ee1d-4abe-aaf7-36dc154de3c5',
    viewId: '78c364ee-97c4-4140-9145-747a81fcff73',
  };
  const todoLink = { id: 'link_1', kind: 'file', path: 'draft.md' };
  const todoItem = {
    id: 'todo_1', text: '下書きを作る', status: 'todo', waiting: false, after: [], links: [{ ...todoLink, ...secret }],
    assignee: null, humanWaiting: false, taskId: null, taskIssue: null,
    order: 1, by: { kind: 'user' }, updatedBy: null, createdAt: 1, updatedAt: 1, ...secret,
  };
  const deps = {
    chrome: { status: () => ({ state: 'connected', reason: null, dialog: false, product: 'Chrome' }), windows: () => [],
      downloads: { list: () => [{ id: 'd1', state: 'completed', name: 'a.zip', receivedBytes: 1, totalBytes: 1, path: 'C:/x/a.zip', pageUrl: 'https://a.example/', startedAt: 'a', ...secret }], wait: async () => {}, stop: async () => ({ stopped: false }) } },
    chromeProfiles: { list: async () => ({ profiles: [{ browser: 'chrome', dir: 'Default', name: 'Personal', note: '', ...secret }], current: null, busy: null, ...secret }) },
    locale: 'ja',
    app: { status: async () => ({ version: '0', protocolVersion: 0, startedAt: 0, locale: { setting: 'auto', lang: 'ja' }, running: 0, ...secret }),
      running: async () => ({ count: 0, turns: [], tasks: [], waiting: 0, ...secret }),
      runningWork: async () => ({ count: 0, turns: [], permissions: [], tasks: [], subagents: [], background: [], ...secret }),
      cliSetup: () => ({ command: 'node', args: ['pleiad.mjs', 'mcp'], env: {}, json: '{}', claude: 'claude mcp add', ...secret }),
      searchSessions: async () => ({ total: 1, partial: false, sessions: [{ sessionId: 's1', title: 't', hits: [], ...secret }] }),
      sessionRoots: async () => ({ roots: [{ sessionId: 's1', title: 't', lastModified: 1, createdAt: null, first: { uuid: 'u', at: null, text: 'こんにちは' }, count: 2, ...secret }], nextBefore: null }),
      sentMessages: async () => ({ items: [{ sessionId: 's1', title: 't', uuid: 'u', at: null, text: 'こんにちは', ...secret }] }) },
    sessions: {
      list: async () => [{ id: 's1', title: 't', backend: 'x', status: null, claudeAccount: MARKER, compatEndpoint: MARKER, ...secret }],
      get: async () => ({ row: { id: 's1', title: 't', backend: 'x', claudeAccount: MARKER, ...secret }, children: [], history: [{ at: 'a', by: 'agent', field: 'title', from: 'x', to: 'y', ...secret }] }),
      read: async () => [{ uuid: 'm', role: 'user', text: 'こんにちは', at: 'a', ...secret }],
      messageBody: async () => ({ message: { uuid: 'm1', role: 'assistant', text: 'x', at: null, ...secret }, presents: [] }),
      childHosts: async () => ({ hosts: ['h1'], by: 'human', via: 'ui', at: 'a', ...secret }),
      rows: async () => [{ id: 's1', title: 't', backend: 'x', claudeAccount: MARKER, compatEndpoint: MARKER, draft: { text: MARKER }, ...secret }],
      history: async () => [{ at: 'a', by: 'agent', field: 'title', from: 'x', to: 'y', reason: null, ...secret }],
    },
    conversations: { outbox: async () => [{ id: 'm1', status: 'queued', at: 'a', args: { prompt: 'こんにちは', attached: [] }, ...secret }], suggestTitle: async () => ({ title: 't', ...secret }) },
    agents: {
      list: async () => [{ id: 'x', label: 'X', description: 'd', capabilities: { fork: true, login: false }, ...secret }],
      models: async () => ({ backend: 'x', models: { '': { label: 'L', note: 'n', ...secret } } }),
      modes: async () => ({ backend: 'x', modes: { default: { label: 'D', note: 'n', ...secret } } }),
      efforts: async () => ({ backend: 'x', efforts: { '': { label: 'E', ...secret } } }),
      authStatus: async () => ({ backend: 'x', status: { supported: true, installed: true, loggedIn: true, account: EMAIL, detail: 'ChatGPT / plus', path: MARKER, ...secret } }),
    },
    statuses: { list: async () => [{ status: 'a', count: 1, firstUsedAt: 'a', lastUsedAt: 'b', icon: null, kept: false, ...secret }], renames: async () => [{ from: 'a', to: 'b', at: '2026-01-01T00:00:00.000Z', by: 'human' }] },
    plus: { cloudStoppedRead: async () => ({ state: 'running', ...secret }) },
    voice: { status: async () => ({ hasKey: true, storage: { encrypted: true, backend: 'fake' }, today: { callSeconds: 0, ttsChars: 0 }, active: 0 }) },
    call: { actor: () => ({}), v2: { run: id => callsV2.responses[id] }, connectionId: 'conn-1',
      records: {
        policy: async () => ({ keep: true, ...secret }),
      } },
    // この PC の通話の記録（core/call/pages.mjs）
    callPages: { info: async (callIds) => callIds.map((callId) => ({ callId, pageId: 'page-1', title: 'general の通話', hostId: null, channelId: 'c_000000000aaaaaa', channelName: 'general', threadId: 'p_000000000aaaaaa', ...secret })) },
    ownerUid: () => null,
    // API キー。値は持たない（名前・プロバイダー・確認の結果・使っている所だけ）
    apiKeys: { list: async () => ({ migration: { state: 'done' }, storage: { encrypted: true, backend: 'fake' }, keys: [{ id: 'key-aaaaaaaaaaaa', provider: 'openrouter', label: 'OpenRouter', uses: [{ kind: 'voice' }], ...secret }], uses: { voice: 'key-aaaaaaaaaaaa', 'judge:routing': null }, guide: null }),
      check: async (id) => ({ id, ok: true, at: 'a' }) },
    // 秘密情報と変数。秘密の値は持たない（変数の値だけ）
    secrets: { store: {
      list: async () => ({ broken: false, storage: { encrypted: true, backend: 'fake' }, items: [{ id: 'sec-aaaaaaaaaaaa', kind: 'var', label: 'NODE_ENV', value: 'test', env: { name: 'NODE_ENV', scope: 'all' }, sites: [], ...secret }], keyUses: {} }),
      agentList: async () => ({ items: [{ id: 'sec-aaaaaaaaaaaa', kind: 'var', label: 'NODE_ENV', value: 'test', env: { name: 'NODE_ENV', scope: 'all' }, ...secret }] }),
      known: () => null } },
    prefs: async () => ({ agentSitePermissions: [{ origin: 'o', ...secret }], locale: 'ja' }),
    compactionSettings: () => ({ enabled: true, ...secret }),
    delegation: { list: () => [{ taskId: 't', status: 'completed', ...secret }], get: () => ({ taskId: 't', status: 'completed', result: 'done', ...secret }),
      instructions: () => ({ taskId: 't', revision: 1, instructions: [{ id: 'i', text: 'x', at: 1, state: 'queued', ...secret }] }),
      hostView: async () => ({ state: 'ok', messages: [], ...secret }),
      routing: async () => ({ settings: { enabled: true }, warnings: [], keys: { openrouter: { hasKey: true } }, candidates: [{ candidate: 'x:y' }], ...secret }),
      providerUsage: async () => ({ backend: 'x', label: 'X', quota: { ...secret }, local: {}, ...secret }) },
    // MCP・Hooks・コンテキスト・リモート・接続先。秘密の値の置き場（env・ヘッダー・bearer・clientSecret・URL のクエリ）に目印を入れる
    mcp: {
      native: { list: async () => ({ path: 'p', format: 'claude', scope: 'user', revision: 'r', servers: ['a'], ...secret }),
        get: async () => ({ name: 'a', revision: 'r', value: { command: 'node', env: { PLAIN_NAME: MARKER }, headers: { X: MARKER }, http_headers: { Y: MARKER }, url: `https://u:${MARKER}@x.example/m?k=${MARKER}`, oauth: { clientSecret: MARKER } } }) },
      list: async () => ({ file: 'f', revision: 'r', servers: [{ name: 'a', transport: 'http', url: `https://x.example/m?k=${MARKER}`, envKeys: ['A'], ...secret }], storage: { encrypted: true } }),
      read: async () => ({ name: 'a', revision: 'r', value: { transport: 'stdio', command: 'node', env: { PLAIN_NAME: MARKER }, bearerToken: MARKER, headers: { X: MARKER }, oauth: { clientSecret: MARKER } } }),
      authStatus: async () => ({ servers: [{ name: 'a', state: 'signed-in', ...secret }], storage: null }),
    },
    hooks: {
      scan: async () => ({ files: [], entries: [{ command: 'x', ...secret }] }),
      session: async () => ({ agent: null, runs: [], unify: { ...secret } }),
      view: async () => ({ hooks: [{ id: 'h', command: 'x', ...secret }] }),
      read: async () => ({ agent: 'claude', scope: 'user', path: 'p', command: 'echo', ...secret }),
      readPly: async () => ({ id: 'h-1', name: 'n', command: 'echo', ...secret }),
      unifyPreview: async () => ({ imports: [{ id: 'i', digest: 'd', command: 'x', ...secret }], revision: 'r' }),
      agents: { matrix: async () => ({ agents: [], adopted: false, revision: 'r', rows: [{ key: 'hk-0000000000000000', command: 'x', ...secret }] }) },
    },
    context: { view: async () => ({ defaults: { kinds: { instruction: { value: {} }, skill: { value: {} }, mcp: { value: { owner: 'native' } } }, ...secret }, places: [] }), plyInstructions: () => ({ items: [{ id: 'x', ...secret }] }),
      pleiadSkills: async () => ({ skills: [{ name: 's', description: 'd', body: 'b', on: true, places: 'all', ...secret }] }),
      // 中身を読む操作
      session: async () => ({ report: { entries: [{ kind: 'mcp', name: 'm', command: 'x', ...secret }] }, owners: {}, pinned: false, changed: null, ...secret }),
      diff: async () => ({ files: [{ path: 'p', before: 'a', after: 'b', ...secret }] }),
      scan: async () => ({ cwd: 'c', entries: [{ kind: 'instruction', content: 'x', ...secret }] }),
      skills: async () => [{ name: 's', description: 'd', ...secret }],
      agentMcp: async () => ({ cwd: 'c', agents: { claude: [{ name: 'm', command: 'node', ...secret }], codex: [] } }),
      claudeExtras: async () => ({ plugins: [], connectors: [], reading: false }),
      nativeInstructions: async () => ({ cwd: 'c', agent: 'claude', entries: [{ id: 'i', ...secret }] }),
      docMatrix: async () => ({ kind: 'instruction', agents: ['claude', 'codex'], summaryRow: null, rows: [{ key: 'k', kind: 'instruction', name: 'CLAUDE.md', path: 'p', content: 'x', scope: 'directory', tokens: 1, ...secret }], ...secret }),
      scopes: async () => ({ places: [{ id: 'p', path: 'C:/w', missing: false, changes: { total: 1 }, parent: null, ...secret }], ...secret }),
      findings: async () => ({ duplicates: [], missing: [], ...secret }) },
    notify: { status: async () => ({ pc: { done: true, reply: true, failed: true }, relayConnected: true, devices: [{ id: 'd', platform: 'ios', notify: { muted: true } }], ...secret }) },
    worktrees: { check: async () => ({ git: true, current: null, conflicts: [], canSplit: true, ...secret }) },
    git: { status: async () => ({ git: { branch: 'main', ...secret } }),
      panel: async () => ({ git: { branch: 'main' }, timeline: [], changes: { range: 'uncommitted', files: [{ path: 'a', add: 1, del: 0, ...secret }], total: { files: 1, add: 1, del: 0 } }, worktrees: { current: null, leftovers: [] }, at: 0 }),
      diff: async () => ({ diff: { range: 'uncommitted', path: 'a', hunks: [{ header: '@@', lines: [{ t: '+', s: 'x' }] }], binary: false, truncated: false, ...secret } }),
      history: async () => ({ history: { root: 'C:/r', head: 'abc1234', commits: [{ hash: 'abc1234', short: 'abc1234', parents: [], author: 'a', at: 0, refs: [], subject: 's', ...secret }], next: null, session: null } }),
      commit: async () => ({ commit: { commit: { hash: 'abc1234', subject: 's', ...secret }, merge: false, files: [{ path: 'a', state: 'M', add: 1, del: 0 }], total: { files: 1, add: 1, del: 0 } } }),
      worktrees: async () => ({ worktrees: { base: null, total: 1, rows: [{ path: 'C:/r', branch: 'main', kind: 'here', ...secret }] } }),
      prs: async () => ({ prs: [{ number: 1, url: 'https://github.com/o/r/pull/1', repo: 'o/r', title: 'fix', state: 'open', checks: 'pass' }], reason: null }),
      worktree: async () => ({ worktree: { path: 'C:/r', head: 'abc1234', committed: { files: [], total: { files: 0, add: 0, del: 0 } }, uncommitted: { files: [], total: { files: 0, add: 0, del: 0 } }, ...secret } }) },
    sessionWork: { backgroundTasks: async () => [{ id: 't', kind: 'shell', label: 'l', ...secret }], background: async () => ({ task: { id: 't', status: 'running', output: 'o', ...secret } }),
      subagents: async () => [{ agentId: 'a', origin: 'o', status: null, ...secret }],
      subagentPage: async () => ({ total: 1, children: [{ agentId: 'a', origin: null, description: null, status: null, ...secret }] }), findSubagent: async () => ({ agentId: null }),
      readSubagent: async () => ({ agentId: 'a', sessionId: 's1', origin: null, prompt: 'p', messages: [{ role: 'user', text: 'x', at: null, ...secret }] }) },
    files: { listDirs: async () => ({ path: 'C:/', parent: null, dirs: ['a'], files: [], truncated: false, roots: [], ...secret }) },
    remote: { status: async () => ({ enabled: false, connection: { ...secret }, devices: [], ...secret }) },
    endpoints: { list: async () => ({ endpoints: [{ id: 'e', baseUrl: 'https://e.example', ...secret }], defaults: {} }) },
    limitResume: { messages: () => [], schedules: () => [] },
    // bot・Channels・ルーティン（docs/specs/host.md）。read の操作を足すパッケージが、自分の領域の返り（秘密の目印を入れたもの）をここに足し、
    // 必須の引数がある操作は下の samples にも足す。足したパッケージの区画以外は触らない
    // 入力欄の書きかけのサーバーの写し（drafts.*）
    place: { status: async () => ({ current: null, left: [], split: null, ask: null, restore: null, move: null, previous: null, dismissed: [] }) },
    items: { view: () => ({ read: async () => ({ reset: true }), watch: async () => {} }) },
    rows: { view: () => ({ list: async () => ({ epoch: 'e', seq: 1, rows: [], next: null, olderThan: null, hosts: [] }), changes: async () => ({ reset: true, hosts: [] }), watch: async () => {} }) },
    drafts: { load: () => ({ text: 'こんにちは', at: 1 }), save: () => ({ saved: true, at: 1 }) },
    todos: {
      list: () => ({ rev: 1, items: [todoItem], ...secret }),
      checkLinks: () => ({ links: [{ id: todoLink.id, exists: true, ...secret }], ...secret }),
      lists: () => [{ ...todoList, ...secret }],
      listName: (id) => id === todoList.id ? todoList.name : undefined,
    },
    todoBoards: {
      targets: async () => ({ targets: [{
        tenantId: todoBoardRef.tenantId, workspaceId: todoBoardRef.workspaceId, workspaceName: 'Design Team', ...secret,
      }], ...secret }),
      catalog: async () => ({ boards: [{ ...todoBoardRef, title: 'Release', viewName: 'Tasks', workspaceName: 'Pleiad', ...secret }], ...secret }),
      board: async () => ({
        title: 'Release', viewName: 'Tasks', url: 'https://example.invalid/board',
        columns: [{ id: '85692624-7d16-4213-ba03-a2f606d417f0', label: 'To do', ...secret }],
        conversation: true, nextOffset: null,
        rows: [{ title: 'Draft', columnId: null, conversationStates: ['not_started'], ...secret }], ...secret,
      }),
    },
    channels: {     // S1
      list: async () => [{ id: 'c_000000000aaaaaa', kind: 'channel', name: 'general', unread: 0, mentions: 0, threadsWorking: 0, ...secret }],
      get: async () => ({ id: 'c_000000000aaaaaa', kind: 'channel', name: 'general', ...secret }),
      mentionsOf: async () => ['everyone'],
      read: async () => ({ posts: [{ id: 'p_000000000aaaaaa', text: 'こんにちは', ...secret }], threads: [{ threadId: 'p_000000000aaaaaa', ...secret }], summaries: {}, nextBefore: null }),
      search: async () => ({ hits: [{ postId: 'p_000000000aaaaaa', snippet: 'こんにちは', ...secret }] }),
      threadIndex: async () => ({ threads: [{ channelId: 'c_000000000aaaaaa', threadId: 'p_000000000aaaaaa', title: 'こんにちは', ...secret }], totals: { c_000000000aaaaaa: 1 } }),
      // エージェントに渡した原文（channels.deliveries）: 投稿とスレッドの bot の会話
      getPost: async () => ({ id: 'p_000000000aaaaaa', threadId: null, text: 'こんにちは' }),
      threads: { get: async () => ({ sessions: { b_1: 's1' } }) },
    },
    botEnablement: { load: async () => ({ enabled: true }) },
    bots: { get: async ({ botId }) => ({ id: botId, name: 'Owl', icon: '🦉', pulse: { on: false, everyMin: 10, backend: '', model: '', channelId: '' } }), overview: async ({ botId } = {}) => [{ id: botId ?? 'b_1', name: 'Owl', icon: '🦉', persona: '', backend: 'fake', model: '', effort: '', mode: 'default',
      folders: [], sendToOthers: true, pulse: { on: false, everyMin: 10, backend: '', model: '', channelId: '' }, dmChannelId: 'c_1', createdAt: 0, updatedAt: 0,
      state: 'idle', ...secret }] },   // S2
    memory: {       // S3
      list: async () => [{ id: 'm_x', layer: 'b_1', text: 'PR は小さく', sources: [], at: 1, updatedAt: 1, by: { kind: 'human' }, ...secret }],
      search: async () => [{ id: 'm_x', layer: 'b_1', text: 'PR は小さく', sources: [], at: 1, updatedAt: 1, by: { kind: 'human' }, ...secret }],
      get: async () => null,
      coreFit: async ({ layer }) => ({ layer, workspace: null, omitted: { untiered: 0, always: 1, workspace: 0 }, total: 1, inactiveWorkspace: 0, ...secret }),   // 段 2 単位 3（始まりに入りきらない件数）
    },
    brain: { list: () => [{ seq: 1, botId: 'b_1', at: 1, kind: 'think', text: '考える', ...secret }], loops: () => [{ id: 'l1', status: 'open', text: 'やりかけ', updatedAt: 1, ...secret }], count: () => 1 },   // 頭の中
    wakes: { list: () => [{ id: 'w1', botId: 'b_1', status: 'pending', at: 1, note: 'あとで確かめる', channelId: 'c_1', threadId: null, createdAt: 1, ...secret }], now: () => 1 },   // 予約
    pulse: { status: async () => ({ on: false, paused: false, running: false, nextAt: null, lastBeatAt: null, drives: null, home: null, ...secret }) },
    memoryLearner: {   // S3
      lastChanges: async () => [],
      status: async () => ({ at: '02:00', paused: false, running: false, lastRunAt: null, nextAt: 2, lastResult: null, skip: null, failure: null, ...secret }),
      sortStatus: async () => ({ status: 'done', running: false, untiered: 1, nights: 1, perNight: 500, processed: 2, left: 0, failures: 0, changed: 0, unknown: 1, tiers: { always: 1, workspace: 0, archive: 1 }, startedAt: 1, updatedAt: 2, undone: null, ...secret }),   // 段 2 単位 4（振り分けの様子。数だけ）
    },
    routines: {     // R1（P2）
      list: async () => [{ id: 'r_000000000aaaaaa', name: '朝のまとめ', botId: 'b_1', channelId: 'c_000000000aaaaaa', prompt: 'まとめて', trigger: { kind: 'daily', at: '09:00', weekdaysOnly: false },
        mode: 'default', approvalTimeoutMin: 30, paused: false, createdBy: { kind: 'human' }, createdAt: 1, nextAt: 2, ...secret }],
      get: async () => ({ id: 'r_000000000aaaaaa', name: '朝のまとめ', botId: 'b_1', channelId: 'c_000000000aaaaaa', prompt: 'まとめて', trigger: { kind: 'daily', at: '09:00', weekdaysOnly: false },
        mode: 'default', approvalTimeoutMin: 30, paused: false, createdBy: { kind: 'human' }, createdAt: 1, nextAt: 2, ...secret }),
    },
    botOfSession: async () => null,
    // 通知の一覧
    notifications: {
      list: () => ({ items: [{ id: 'n_1', seq: 1, kind: 'done', at: 1, unread: true, target: { sessionId: 's1' }, title: 'こんにちは', ...secret }], hasMore: false, unread: 1, waiting: 0 }),
      counts: () => ({ unread: 1, waiting: 0 }), markRead: () => ({ changed: 0 }),
      waits: () => ({ items: [{ id: 'n_2', seq: 2, kind: 'wait', at: 2, unread: true, target: { sessionId: 's1' }, title: '承認', ...secret,
        wait: { ask: 'approval', place: { kind: 'chat', id: 's/s1' }, source: { card: 'card-1' } } }], waiting: 1 }),
    },
  };
  // 人の画面には返すが agent には伏せるもの（引数の秘密・承認の URL・ペアリングの番号・URL のクエリ）は tests/unit/ops-mcp-hooks.mjs
  // 必須の引数がある read 操作に渡す引数（設定は全部の key）
  deps.workspace = {
    list: async () => ({ items: [], current: null, ...secret }),
    prepareScreen: async () => ({}),
    runScreen: async () => ({ pages: [], ...secret }),
    prepare: async () => ({ ticket: MARKER }),
    execute: async (op, input) => ({
      search: { pages: [], more: false },
      readPage: { pageId: input.pageId, title: 'Page', version: '1:0', markdown: '', blocks: [] },
      queryDatabase: { properties: [], rows: [], nextOffset: null },
    })[op],
  };
  const samples = {
    ...Object.fromEntries(['call.rooms', 'call.ended', 'call.transcript', 'call.snapshot', 'call.pending', 'call.candidates', 'call.bot.list'].map(id => [id, [callsV2.requests[id]]])),
    'browser.chromeWindows': [{ sessionId: 's1' }], 'browser.listDownloads': [{ sessionId: 's1' }],
    'settings.get': registry.settings.map((x) => ({ key: x.key })), 'settings.schema': registry.settings.map((x) => ({ key: x.key })),
    'sessions.search': [{ query: 'こんにちは' }], 'sessions.get': [{ sessionId: 's1' }], 'sessions.read': [{ sessionId: 's1' }], 'delegation.status': [{ taskId: 't' }],
    'sessions.listMessages': [{ sessionId: 's1' }], 'sessions.changes': [{ sessionId: 's1' }], 'sessions.lineage': [{ sessionId: 's1' }], 'sessions.suggestTitle': [{ sessionId: 's1' }],
    'delegation.instructions': [{ taskId: 't' }], 'delegation.hostView': [{ taskId: 't' }], 'delegation.usageRefresh': [{ backend: 'x' }],
    'mcp.nativeList': [{ format: 'claude', scope: 'user', cwd: 'x' }], 'mcp.nativeRead': [{ format: 'codex', scope: 'directory', cwd: 'x', name: 'a' }], 'mcp.read': [{ name: 'a' }],
    'context.docMatrix': [{ kind: 'instruction' }],
    'hooks.read': [{ agent: 'claude', scope: 'user', loc: { event: 'PreToolUse', group: 0, handler: 0 } }], 'hooks.readPly': [{ id: 'h-1' }],
    'git.diff': [{ path: 'a' }], 'sessions.readSubagent': [{ sessionId: 's1', agentId: 'a' }], 'sessions.background': [{ sessionId: 's1', taskId: 't' }],
    'sessions.subagents': [{ sessionId: 's1', toolId: 'x' }], 'sessions.subagentPage': [{ sessionIds: ['s1'] }, { sessionIds: ['s1'], offsets: { s1: 20 } }],
    'channels.get': [{ channelId: 'c_000000000aaaaaa' }], 'channels.read': [{ channelId: 'c_000000000aaaaaa' }], 'channels.search': [{ query: 'こんにちは' }],
    'channels.wakePreview': [{ channelId: 'c_000000000aaaaaa', text: '@everyone' }],
    'channels.people': [{ channelId: 'c_000000000aaaaaa' }],
    'channels.deliveries': [{ channelId: 'c_000000000aaaaaa', postId: 'p_000000000aaaaaa' }],
    'channels.pending': [{ channelId: 'c_000000000aaaaaa', threadId: 'p_000000000aaaaaa' }],
    'rows.changes': [{ epoch: 'e', since: 1 }], 'rows.watch': [{ on: true }],
    'drafts.load': [{ key: 'thread:c_000000000aaaaaa:p_000000000aaaaaa' }],
    'todos.list': [{ sessionId: 's1' }], 'todos.checkLinks': [{ sessionId: 's1', id: 'todo_1' }],
    'todoLists.list': [{ listId: todoList.id }], 'todoLists.checkLinks': [{ listId: todoList.id, id: todoItem.id }],
    'todoBoards.read': [todoBoardRef],
    'memory.list': [{ layer: 'b_1' }], 'memory.search': [{ query: 'PR' }], 'memory.coreFit': [{ layer: 'b_1' }],   // 記憶の層は bot ごとだけ。bot でない呼び出しは層が要る
    'git.commit': [{ hash: 'abc1234' }], 'git.worktree': [{ worktree: 'C:/r' }],
    'bots.get': [{ botId: 'b_1' }], 'brain.view': [{ botId: 'b_1' }], 'brain.wakeList': [{ botId: 'b_1' }],
    'routines.get': [{ routineId: 'r_000000000aaaaaa' }],
    'call.pagesPolicy': [{ channelId: 'c_000000000aaaaaa' }], 'callPages.info': [{ callIds: ['call-1'] }],
    'sessions.childHosts': [{ sessionId: 's1' }], 'plus.cloudStoppedRead': [{ kind: 'lists' }],
    'sessions.messageBody': [{ sessionId: 's1', messageId: 'm1' }],
    'workspace.listWorkspaces': [{ sessionId: 's1' }],
    'workspace.get': [{ sessionId: 's1', action: { operation: 'listPages' } }],
    'workspace.search': [{ sessionId: 's1' }],
    'workspace.readPage': [{ sessionId: 's1', pageId: '840733ab-841c-4d44-b3be-404ce7d01f11' }],
    'workspace.queryDatabase': [{ sessionId: 's1', databaseId: '840733ab-841c-4d44-b3be-404ce7d01f11' }],
  };
  for (const op of registry.ops.filter((o) => o.risk === 'read' && o.surfaces.ui)) {
    const needs = Object.keys(op.input.shape).length && Object.values(op.input.shape).some((f) => !f.safeParse(undefined).success);
    if (needs && !samples[op.id]) { t.ok(`T6 ${op.id}: 必須の引数の例がある`, false); continue; }
    for (const args of samples[op.id] ?? [{}]) {
      const r = await registry.invoke({ by: 'human', via: 'ui', local: true }, op.id, args, deps);
      // 画面向きの形（uiHandler）は、画面が今まで読んでいた行（アカウント・接続先の id・下書きの有無・実行ファイルの場所）をそのまま持つ。
      // 秘密の名前の欄は伏せ字になる。AI・CLI の形に出ないことは下の検査が見る。
      // sessions.get の画面向きの形は一覧の行と同じ欄（ほかのホストの開いている会話の入力欄が、その 1 行だけを読む）
      const raw = ['sessions.list', 'sessions.get', 'sessions.lineage', 'agents.authStatus'].includes(op.id);
      t.ok(`T6 ${op.id}${args.key ? `（${args.key}）` : ''}: 返りに秘密の目印が出ない${raw ? '（画面向きの形は id・場所を含む。秘密の名前の欄だけ伏せる）' : ''}`,
        r.ok && (raw ? !JSON.stringify(r.result).replace(new RegExp(`"(claudeAccount|compatEndpoint|path)":"${MARKER}"`, 'g'), '').replace(`"text":"${MARKER}"`, '').includes(MARKER) : !JSON.stringify(r.result).includes(MARKER)), r.ok ? '' : r.error);
    }
  }
  // 止まったクラウドの読み取りの中継は、読むだけの操作として登録されている。core/server.mjs は read で riskOf の無い命令を
  // 更新の待ち（updateGate の blocking）に数えない。ui-internal のままだと、これを繰り返し呼ぶ間、更新・再起動が断られる
  {
    const stoppedRead = registry.getLegacy('plusCloudStoppedRead');
    t.ok('plusCloudStoppedRead: 読むだけの操作（risk read・riskOf なし）。更新・再起動をふさがない', stoppedRead?.id === 'plus.cloudStoppedRead' && stoppedRead.risk === 'read' && !stoppedRead.riskOf, JSON.stringify(stoppedRead && { id: stoppedRead.id, risk: stoppedRead.risk }));
  }
  // 画面（人）に全量の形を返す操作（uiHandler）は、AI・CLI の形（上限のある形）でも秘密の目印・メールアドレスを返さない
  const agent = { by: 'agent', via: 'mcp', sessionId: 's1' };
  for (const op of registry.ops.filter((o) => o.risk === 'read' && o.uiHandler && o.surfaces.mcp !== false && o.id !== 'delegation.usage')) {
    for (const args of samples[op.id] ?? [{}]) {
      const r = await registry.invoke(agent, op.id, args, deps);
      const text = JSON.stringify(r.result);
      t.ok(`T6 ${op.id}: AI・CLI の形にも秘密の目印・メールアドレスが出ない`, r.ok && !text.includes(MARKER) && !text.includes(EMAIL), r.ok ? '' : r.error);
    }
  }
  const auth = await registry.invoke(agent, 'agents.authStatus', {}, deps);
  t.ok('agents.authStatus: AI にはログインの状態だけ（メールアドレス・詳細・パスは返さない）', JSON.stringify(auth.result) === JSON.stringify({ backend: 'x', supported: true, installed: true, loggedIn: true }), JSON.stringify(auth.result));
  const humanAuth = await registry.invoke({ by: 'human', via: 'ui', local: true }, 'agents.authStatus', {}, deps);
  t.ok('agents.authStatus: 画面には従来の形（アカウント名・詳細を含む）', humanAuth.result?.account === EMAIL && humanAuth.result?.loggedIn === true);
}
