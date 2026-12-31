// 止まったクラウドホストの設定の読み出し（kind: 'settings'）。
// 設定の画面が読む op を、保存してあるファイルから組んだ依存で実行する。op の handler と読み出しの組み立て
// （core/settings-reads.mjs）は起きているホストと同じものを使うので、答えの形は起きている時と同じになる。
// ここではファイルを読むだけで、書き込み・通信・エージェントの起動はしない。起きている時にしか組めない値
// （使えるモデル・使用量・声の状態など）は、画面が最後に読んだ答え（core/settings-last.mjs）に時刻を付けて返す。
import os from 'node:os';
import path from 'node:path';
import { registry } from '../ops/index.mjs';
import { createContextSettings } from '../context-settings.mjs';
import { createContextAgents } from '../context-agents.mjs';
import { createContextSession } from '../context-session.mjs';
import { createMcpWas } from '../context-mcp-was.mjs';
import { createConnectorReader, readClaudePlugins } from '../context-claude-extras.mjs';
import { createHooksConfig, findNodeOnPath, UNIFY_TARGETS } from '../hooks-config.mjs';
import { createPleiadHooks } from '../pleiad-hooks.mjs';
import { createHooksAgents } from '../hooks-agents.mjs';
import { createSecretStore, defaultCipher } from '../secret-store.mjs';
import { createPleiadMcp } from '../pleiad-mcp.mjs';
import { createMcpOAuth } from '../mcp-oauth.mjs';
import { createPleiadSkills } from '../pleiad-skills.mjs';
import { createLayerFiles } from '../pleiad-account.mjs';
import { createSecrets } from '../secrets.mjs';
import { createApiKeys, PLUS_KEY_ID } from '../api-keys.mjs';
import { createCompatEndpoints } from '../compat-endpoints.mjs';
import { layerInstructions, normalizeAccountInstructions, normalizePleiadInstructions, screenState } from '../pleiad-instructions.mjs';
import { candidateStates, DIFFICULTIES, filterRoutingCandidates, normalizeSettings, SIGNALS } from '../delegation-routing.mjs';
import { routingVersion } from '../routing-history.mjs';
import { kindDescription } from '../agent-bridge.mjs';
import { normalizeCompactionSettings } from '../compaction-settings.mjs';
import { normalizeVoiceSettings } from '../voice/settings.mjs';
import { normalizePcSettings } from '../notify/policy.mjs';
import { allowedScopes, ACCOUNT, FOLDER, HOST, layersOf } from '../settings-scope.mjs';
import { parseSettingsLast, SETTINGS_LAST_FILE } from '../settings-last.mjs';
import {
  createContextReads, endpointsList, hooksScan, mcpRegistryAuthStatus, mcpRegistryList, prefsForScreen, RETIRED_PREFS,
} from '../settings-reads.mjs';
import { currentLocale, localeInfo, setLocale } from '../i18n.mjs';
import { backendAllowed, managedBackendIds, managedDefaultCandidates } from '../backends/host-policy.mjs';
import { agentShortName } from '../backends/agents.mjs';
import { STOPPED_CLOUD_AGENTS } from '../../web/stopped-agents.generated.mjs';
import { stoppedSettingKey } from '../../web/stopped-settings-key.mjs';
import { READ_INDEX_CAP, readTextSafe } from './safe-fs.mjs';

const HUMAN_PRINCIPAL = Object.freeze({ by: 'human', via: 'ui' });
// 答えの大きさの上限。中継（Plus の保存の係）は、非 ASCII を \uXXXX にした JSON の長さで 3 MB までしか通さない
export const SETTINGS_ANSWER_MAX = 2_500_000;

/** JSON にして非 ASCII を \uXXXX にしたときの長さ（区切りの後の空白も数える。多めに見積もる） */
export function escapedSize(value) {
  const text = JSON.stringify(value) ?? '';
  let extra = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 127) extra += 5;
    else if (c === 44 || c === 58) extra += 1;
  }
  return text.length + extra;
}

/**
 * dataDir は止まったホストのデータ置き場。起きている時と同じ場所を読むように、呼び手（cli.mjs）は HOME を dataDir にする。
 */
export function createStoppedSettings({ dataDir, opRegistry = registry,
  hasBackend = (id) => STOPPED_CLOUD_AGENTS.some((a) => a.id === id),
  agentLabel = (id) => STOPPED_CLOUD_AGENTS.find((a) => a.id === id)?.label ?? agentShortName(id),
  sizeMax = SETTINGS_ANSWER_MAX }) {
  const at = (...parts) => path.join(dataDir, ...parts);

  async function readFile(name) {
    try { return await readTextSafe(dataDir, at(name), READ_INDEX_CAP); }
    catch (e) { if (e?.code === 'ENOENT') return null; throw e; }
  }

  async function readPrefs() {
    const prefs = JSON.parse((await readFile('prefs.json')) ?? '{}');
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) throw new Error('invalid prefs');
    for (const key of RETIRED_PREFS) delete prefs[key];
    return prefs;
  }

  async function botEnablement(botExisting, prefs = null) {
    const saved = (prefs ?? await readPrefs()).botEnablement;
    if (typeof saved?.enabled === 'boolean') return saved;
    if (!botExisting) throw new Error('bot enablement is not saved');
    return { enabled: await botExisting(), since: 0 };
  }

  const managed = (routing) => (managedBackendIds ? filterRoutingCandidates(routing, backendAllowed, managedDefaultCandidates) : routing);

  /** 1 回の要求分の依存。ファイルは要求のたびに読み直す */
  async function build(who, { botExisting }) {
    // 設定画面だけは、読めない場合も既定値でほかの設定を返す。
    const prefs = await readPrefs().catch(() => ({}));
    const locale = localeInfo(prefs, process.env).lang;
    setLocale(locale);
    let compaction;
    try { compaction = normalizeCompactionSettings(prefs.autoCompaction ?? {}); } catch { compaction = normalizeCompactionSettings(); }
    const routing = managed(normalizeSettings(prefs.delegationRouting));
    const last = parseSettingsLast(await readFile(SETTINGS_LAST_FILE).catch(() => null) ?? '');
    const remembered = (op, args) => last[stoppedSettingKey(op, args)] ?? null;

    const cipher = defaultCipher();
    const secretStore = (name) => createSecretStore({ file: at(name), cipher });
    const contextSettings = createContextSettings(dataDir);
    const contextAgents = createContextAgents(dataDir);
    const mcpSecrets = secretStore('mcp-secrets.json');
    const plyMcp = createPleiadMcp({ dataDir, secrets: mcpSecrets });
    const mcpOAuth = createMcpOAuth({ secrets: mcpSecrets, lockDir: at('mcp-locks'),
      clientMetadataUrl: async () => (await plyMcp.settings().catch(() => ({}))).clientMetadataUrl ?? undefined });
    const hooksConfig = createHooksConfig();
    const plyHooks = createPleiadHooks(dataDir);
    const targets = UNIFY_TARGETS.filter(backendAllowed);
    const hooksAgents = createHooksAgents({ dataDir, hooksConfig, plyHooks, targets, findNode: findNodeOnPath,
      scanRoots: async (cwd) => {
        const s = await contextSettings.get(cwd ?? os.homedir(), cwd ? {} : { level: 'default' }).catch(() => null);
        const list = (v) => (Array.isArray(v) ? v.filter((p) => typeof p === 'string') : []);
        return { user: list(s?.plan?.user?.roots?.hooks), directory: cwd ? list(s?.plan?.directory?.roots?.hooks) : [] };
      } });
    const contextSession = createContextSession({ store: null, snapshots: at('context-snapshots'), plyServers: () => plyMcp.scanInput() });
    const mcpWas = createMcpWas(dataDir);
    const connectors = createConnectorReader({ file: at('claude-connectors.json'),
      probe: async () => { throw new Error('the host is stopped'); } });
    const layerFiles = createLayerFiles(dataDir);
    const pleiadSkills = createPleiadSkills(dataDir, { files: layerFiles });
    const hostInstructions = normalizePleiadInstructions(prefs.plyInstructions, locale, { keepStubs: true });

    // API キーの台帳がまだ無ければ、移行（書き込み）を起こさず、空の一覧にする
    const hasKeys = (await readFile('api-keys.json')) !== null;
    let compatEndpoints = null;
    const apiKeys = hasKeys
      ? createApiKeys({ dataDir, secrets: secretStore('api-key-secrets.json'),
        legacy: { compat: secretStore('compat-endpoint-secrets.json'), voice: secretStore('voice-secrets.json') },
        // 消したキーを指す接続先の掃除（書き込み）はしない。使っている接続先を読むだけ
        endpoints: () => ({ keyUsers: () => compatEndpoints.keyUsers() }), plus: null })
      : {
        list: async () => {
          const { encrypted, backend, reason, cause } = await secretStore('api-key-secrets.json').status();
          return { migration: { state: 'done' }, storage: { encrypted, backend, ...(reason ? { reason } : {}), ...(cause ? { cause } : {}) },
            keys: [], uses: {}, guide: null, virtual: [{ id: PLUS_KEY_ID, provider: 'plus', label: 'Pleiad Plus', virtual: true, uses: [] }] };
        },
        keyValue: async () => null,
      };
    compatEndpoints = createCompatEndpoints({ dataDir, secrets: secretStore('compat-endpoint-secrets.json'), apiKeys,
      managed: Boolean(managedBackendIds) });
    const secrets = createSecrets({ dataDir, values: secretStore('secret-values.json'), apiKeys: () => apiKeys,
      accountUid: () => who.hostOwnerUid });

    const contextReads = createContextReads({ contextSettings, contextAgents, hooksAgents, plyServers: () => plyMcp.scanInput(),
      fallbackDir: dataDir, getPrefs: async () => prefs,
      // データ置き場の外（起きている時の /workspace など）は、この読み手からは中が見えない
      pathHidden: (p) => {
        const rel = path.relative(dataDir, path.resolve(p));
        return rel.startsWith('..') || path.isAbsolute(rel);
      } });

    const registryDeps = {
      list: mcpRegistryList.bind(null, { plyMcp, mcpOAuth, mcpSecrets }),
      read: (name) => plyMcp.read(name),
      authStatus: (name) => mcpRegistryAuthStatus({ plyMcp, mcpOAuth, mcpSecrets }, name),
    };

    const deps = {
      locale,
      prefs: async () => structuredClone(prefs),
      botEnablement: { load: () => botEnablement(botExisting, prefs) },
      compactionSettings: () => compaction,
      routingSettings: () => routing,
      plyInstructions: () => hostInstructions,
      contextDefaults: () => contextSettings.get(os.homedir(), { level: 'default' }),
      host: {
        firstBackend: () => STOPPED_CLOUD_AGENTS[0]?.id,
        folderKey: (folder) => path.resolve(folder),
        loginItem: { get: async () => ({ enabled: false, supported: false }) },
        hasBackend,
      },
      secrets: { store: secrets },
      apiKeys: {
        list: async () => {
          const plus = remembered('apiKeys.list', {})?.result?.plus;
          return { ...await apiKeys.list(), ...(plus ? { plus } : {}) };
        },
      },
      context: {
        view: (cwd) => contextReads.view(cwd),
        agentMcp: async (cwd) => contextSession.agentMcp((await contextSettings.get(cwd ?? process.cwd())).cwd),
        claudeExtras: async ({ cwd = null } = {}) => {
          const plugins = await readClaudePlugins({ cwd }).catch(() => []);
          const got = await connectors.get();
          return { plugins, connectors: got.connectors, needsAuth: got.needsAuth ?? [], reading: false, readFailed: false, connectorAccounts: [] };
        },
        mcpRestore: { get: (place) => mcpWas.get(place) },
        docMatrix: (args) => contextReads.docMatrix(args),
        scopes: () => contextReads.scopes(),
        plyInstructions: async () => {
          const account = normalizeAccountInstructions(await layerFiles.account.read('instructions').catch(() => null));
          return screenState(layerInstructions(hostInstructions, account), currentLocale(), { routing: routing.enabled });
        },
        pleiadSkills: async ({ name } = {}) => (name ? pleiadSkills.get(name) : { skills: await pleiadSkills.list() }),
      },
      mcp: registryDeps,
      hooks: {
        agents: hooksAgents,
        view: (cwd) => plyHooks.view(cwd),
        readPly: (id) => plyHooks.readHook(id),
        scan: (args) => hooksScan({ hooksConfig, targets, label: agentLabel }, args),
      },
      endpoints: { list: (agent) => endpointsList(compatEndpoints, agent) },
    };
    return { deps, prefs, compaction, routing, locale, last, remembered };
  }

  /** 覚えている delegation.routing の答えに、今の保存内容（設定・版・候補の並び）を重ねる */
  function delegationState({ prefs, routing, remembered, locale }) {
    const before = remembered('delegation.routing', {});
    const old = before?.result ?? {};
    const seen = new Map((Array.isArray(old.candidates) ? old.candidates : []).map((c) => [c.candidate, c]));
    const candidates = candidateStates({ settings: routing, usage: {}, blocked: () => false, endpoints: [], allowedBackend: backendAllowed })
      .map((c) => seen.get(c.candidate) ?? c);
    return {
      at: before?.at,
      result: {
        key: null, limit: null, storage: null, warnings: [], accounts: {}, endpoints: {}, usageRead: false, ...old,
        settings: routing,
        version: routingVersion(prefs, { scope: HOST }),
        defaults: normalizeSettings({}),
        difficulties: DIFFICULTIES,
        signals: SIGNALS,
        kindDescriptions: Object.fromEntries(routing.kinds.map((k) => [k.id, kindDescription(locale, k)])),
        conversationEfforts: Object.fromEntries(STOPPED_CLOUD_AGENTS.map((a) => [a.id, prefs.backends?.[a.id]?.effort ?? ''])),
        candidates,
      },
    };
  }

  /** 読む op と引数の並び。名前ごとの読み出し（skill・MCP・Hooks）は、一覧の答えから足す */
  async function collect(context, add) {
    const { deps, prefs, compaction } = context;
    const invoke = async (op, args) => {
      const r = await opRegistry.invoke(HUMAN_PRINCIPAL, op, args, deps);
      if (!r.ok) throw new Error(r.code ?? 'failed');
      return r.result;
    };
    const run = (op, args = {}) => add(stoppedSettingKey(op, args), async () => ({ result: await invoke(op, args) }));

    // 画面の prefs は op ではない（WS の prefs コマンド）
    await add(stoppedSettingKey('prefs', {}), async () => ({ result: prefsForScreen(structuredClone(prefs), { hasBackend, compaction }) }));
    await run('settings.list');
    await run('settings.schema');
    const folders = Object.keys(layersOf(prefs).folders);
    if (folders.length && !folders.includes(os.homedir())) folders.push(os.homedir());
    for (const setting of opRegistry.settings) {
      const key = setting.key;
      const scopes = allowedScopes(setting.prefKeys);
      await run('settings.get', { key });
      await run('settings.get', { key, scope: HOST });
      if (scopes.includes(ACCOUNT)) await run('settings.get', { key, scope: ACCOUNT });
      if (scopes.includes(FOLDER)) for (const folder of folders) await run('settings.get', { key, scope: FOLDER, folder });
    }
    await run('secrets.list');
    await run('apiKeys.list');
    await run('endpoints.list');
    await run('context.settings');
    await run('context.plyInstructions');
    const skills = await run('context.pleiadSkills');
    for (const skill of skills?.result?.skills ?? []) await run('context.pleiadSkills', { name: skill.name });
    await run('context.docMatrix', { kind: 'instruction', place: 'default' });
    await run('context.docMatrix', { kind: 'skill', place: 'default' });
    await run('context.mcpMatrix');
    const servers = await run('mcp.list');
    for (const server of servers?.result?.servers ?? []) await run('mcp.read', { name: server.name });
    await run('mcp.authStatus');
    await run('hooks.matrix', { trust: false });
    const hooks = await run('hooks.list');
    for (const hook of hooks?.result?.hooks ?? []) await run('hooks.readPly', { id: hook.id });
    await run('hooks.scan', { scope: 'user' });

    // 場所の一覧は、起きている時に読んだ答えがあればそれを返す（この読み手から見えない場所の数が数えられないため）
    const scopes = context.remembered('context.scopes', {});
    if (scopes) await add(stoppedSettingKey('context.scopes', {}), async () => ({ result: scopes.result, at: scopes.at }));
    else await run('context.scopes');
  }

  /** 起きている時に画面が読んだ答えだけで返すもの */
  async function collectRemembered(context, add) {
    const { last, prefs } = context;
    for (const [key, entry] of Object.entries(last)) {
      const op = key.slice(0, key.indexOf(' '));
      if (op === 'voice.status') {
        await add(key, async () => ({ result: { ...entry.result, settings: normalizeVoiceSettings(prefs.voice) }, at: entry.at }));
      } else if (['agents.models', 'agents.modes', 'agents.efforts', 'agents.authStatus', 'delegation.usage'].includes(op)) {
        await add(key, async () => ({ result: entry.result, at: entry.at }));
      }
    }
    await add(stoppedSettingKey('delegation.routing', {}), async () => {
      const { at, result } = delegationState(context);
      return { result, ...(at ? { at } : {}) };
    });
    await add(stoppedSettingKey('notify.status', {}), async () => {
      const before = context.remembered('notify.status', {});
      const pc = prefs.notifyEvents ? normalizePcSettings(prefs.notifyEvents) : null;
      if (before) return { result: { ...before.result, ...(pc ? { pc } : {}) }, at: before.at };
      // 端末の一覧は起きている時にしか分からない
      return { result: { pc: pc ?? normalizePcSettings(), devices: [], relayConnected: true, devicesUnknown: true } };
    });
  }

  /** 大きさの上限を超えたら大きい物から外し、外した鍵を omitted に入れる */
  function fit(entries) {
    const sizes = new Map(Object.entries(entries).map(([key, entry]) => [key, escapedSize({ [key]: entry })]));
    let total = [...sizes.values()].reduce((a, b) => a + b, 0);
    const omitted = [];
    for (const [key, size] of [...sizes].sort((a, b) => b[1] - a[1])) {
      if (total <= sizeMax) break;
      delete entries[key];
      total -= size;
      omitted.push(key);
    }
    return { state: 'ready', entries, ...(omitted.length ? { omitted } : {}) };
  }

  /**
   * 設定の画面が読む答えをまとめて返す: { state: 'ready', entries: { 鍵: { result, at? } } }。鍵は stoppedSettingKey。
   * 設定はホストの持ち主だけのもの（起きている時と同じ）。読めなかった op は入れない
   */
  async function read(who, { botExisting = null } = {}) {
    if (!who.owner) return { state: 'ready', entries: {} };
    const before = currentLocale();
    try {
      const context = await build(who, { botExisting });
      const entries = {};
      const add = async (key, make) => {
        try {
          const entry = await make();
          if (entry.result === undefined) return null;
          entries[key] = entry;
          return entry;
        } catch { return null; }
      };
      await collect(context, add);
      await collectRemembered(context, add);
      return fit(entries);
    } finally {
      setLocale(before);
    }
  }

  return { read, botEnablement };
}
