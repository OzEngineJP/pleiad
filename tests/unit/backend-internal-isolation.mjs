// Antigravity・Grok・Devin・OpenCode の内部呼出し（Issue #180）の隔離: 使い捨てホーム/DB、
// 道具・MCP・フックを止める設定、refresh token を写さない認証の保護、ACP 1 ターンの結線と掃除を、
// 子プロセス・CLI・LLM を使わずに確かめる（Grok/Devin は ACP の境界だけ偽物）。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { acpPromptUsage, allocateInternalHome, removeHome, sweepInternal } from '../../core/backends/internal-home.mjs';
import { FILE_STORAGE_ENV, TOKEN_FILE_NAME } from '../../core/backends/antigravity-acp.mjs';
import { INTERNAL_AGENT, internalEnv, lightModel as agyLightModel, prepareInternalHome as prepareAgyInternalHome } from '../../core/backends/antigravity-internal.mjs';
import { GROK_INTERNAL_DISALLOWED_TOOLS, authNeedsRefresh, lightEffort as grokLightEffort, prepareGrokInternalHome, stripRefreshTokens } from '../../core/backends/grok-internal.mjs';
import { DEVIN_INTERNAL_DISABLED_TOOLS, lightEffort as devinLightEffort, prepareDevinInternalHome } from '../../core/backends/devin-internal.mjs';
import { opencodeInternalUsage, pickInternalConfig, prepareOpencodeInternalHome, stripOpencodeRefresh } from '../../core/backends/opencode-internal.mjs';
import { createGrokBackend } from '../../core/backends/grok.mjs';
import { createDevinBackend } from '../../core/backends/devin.mjs';

export const name = 'backend-internal-isolation';
export const title = '内部呼出しの隔離: 使い捨てホーム/DB・道具と認証の閉じ方・ACP の結線と掃除';

function fakeAcp({ init = {}, sessionState, text = 'PONG', usage = null }) {
  const instances = [];
  class FakeAcp {
    constructor(options) {
      this.options = options;
      this.calls = [];
      this.closed = false;
      instances.push(this);
    }
    async start() { return init; }
    async call(method, params) {
      this.calls.push([method, params]);
      if (method === 'session/new') return sessionState;
      if (method === 'session/set_config_option') {
        const configOptions = (sessionState.configOptions ?? []).map((o) => o.id === params.configId ? { ...o, currentValue: params.value } : o);
        return { ...sessionState, configOptions };
      }
      if (method === 'session/prompt') {
        this.options.onUpdate?.({ sessionId: sessionState.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
        return { stopReason: 'end_turn', usage };
      }
      return {};
    }
    notify() {}
    async close() { this.closed = true; }
  }
  return { instances, FakeAcp };
}

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-internal-isolation-'));
  const savedEnv = {};
  const setEnv = (key, value) => {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key];
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  };
  try {
    // ---- 共通の使い捨てホーム: 死んだ pid の分だけ掃き、usage は二重計上しない
    const sweepRoot = path.join(scratch, 'sweep');
    await fs.mkdir(path.join(sweepRoot, '99999999-ab12cd'), { recursive: true });
    await fs.mkdir(path.join(sweepRoot, `${process.pid}-ab12cd`), { recursive: true });
    assert.equal(await sweepInternal(sweepRoot), 1);
    assert.equal((await fs.readdir(sweepRoot)).length, 1);
    assert.deepEqual(acpPromptUsage({ inputTokens: 10, outputTokens: 5, totalTokens: 15, cachedReadTokens: 4, thoughtTokens: 2 }),
      { inputTokens: 10, outputTokens: 5, cachedTokens: 4, costUsd: null });
    assert.deepEqual(acpPromptUsage({ inputTokens: 10, outputTokens: 5, totalTokens: 21, cachedReadTokens: 4, thoughtTokens: 2 }),
      { inputTokens: 14, outputTokens: 7, cachedTokens: 4, costUsd: null });
    t.ok('使い捨てホームの掃除と ACP usage の換算（total に含まれる cached/thought を二重に足さない）', true);

    // ---- Antigravity: 使い捨て HOME・道具の無い agent・2 つ目以降の token 写し
    const agyRoot = path.join(scratch, 'agy');
    const tokenFile = path.join(scratch, 'agy-token.json');
    await fs.writeFile(tokenFile, '{"token":"fake"}', { mode: 0o600 });
    const agy = await prepareAgyInternalHome({ tokenFile, root: agyRoot });
    const agentMd = await fs.readFile(path.join(agy.work, '.agents', 'agents', INTERNAL_AGENT, 'agent.md'), 'utf8');
    assert.equal(agy.profile.env.USERPROFILE, agy.home);
    assert.equal(agy.profile.env.HOME, agy.home);
    assert.equal(agy.profile.env[FILE_STORAGE_ENV], '1');
    assert.ok(agy.profile.args.includes('--agent') && agy.profile.args.includes(INTERNAL_AGENT));
    assert.match(agentMd, /tools: \[\]/);
    assert.match(agentMd, /inheritMcp: false/);
    assert.match(agentMd, /inheritCustomizations: false/);
    assert.equal(await fs.readFile(path.join(agy.home, '.gemini', 'antigravity-cli', TOKEN_FILE_NAME), 'utf8'), '{"token":"fake"}');
    const strippedEnv = internalEnv({ [FILE_STORAGE_ENV]: '1', KEEP: 'x' }, { guard: false });
    assert.equal(strippedEnv[FILE_STORAGE_ENV], undefined);
    assert.equal(strippedEnv.KEEP, 'x');
    assert.equal(internalEnv({ [FILE_STORAGE_ENV]: '1' }, agy.profile)[FILE_STORAGE_ENV], '1');
    assert.equal(agyLightModel({ 'gemini-flash': {}, 'gemini-flash-low': {} }), 'gemini-flash-low');
    assert.equal(agyLightModel({ 'gemini-flash': {} }), 'gemini-flash');
    await removeHome(agy.home);
    assert.equal(await fs.stat(agy.home).catch(() => null), null);
    t.ok('Antigravity: HOME を使い捨てにし、tools:[]/inherit 無効の agent と token 写しで起こす', true);

    // ---- Grok: config/profile の全停止と refresh_token の非写し
    const grokSource = path.join(scratch, 'grok-source');
    await fs.mkdir(grokSource, { recursive: true });
    const expired = { main: { access_token: 'a', refresh_token: 'r', expires_at: new Date(Date.now() - 1000).toISOString() } };
    await fs.writeFile(path.join(grokSource, 'auth.json'), JSON.stringify(expired));
    assert.equal(authNeedsRefresh(expired), true);
    assert.deepEqual(stripRefreshTokens(expired), { main: { access_token: 'a', expires_at: expired.main.expires_at } });
    let refreshed = false;
    const grok = await prepareGrokInternalHome({
      sourceHome: grokSource,
      root: path.join(scratch, 'grok'),
      baseEnv: { KEEP: 'x' },
      refreshAuth: async () => {
        refreshed = true;
        await fs.writeFile(path.join(grokSource, 'auth.json'), JSON.stringify({ main: { access_token: 'a2', refresh_token: 'r2', expires_at: new Date(Date.now() + 60 * 60_000).toISOString() } }));
      },
    });
    assert.equal(refreshed, true);
    const copiedAuth = await readJson(path.join(grok.grokDir, 'auth.json'));
    assert.equal(copiedAuth.main.access_token, 'a2');
    assert.equal(copiedAuth.main.refresh_token, undefined);
    const grokConfig = await fs.readFile(path.join(grok.grokDir, 'config.toml'), 'utf8');
    const grokProfile = await fs.readFile(grok.profilePath, 'utf8');
    for (const needle of ['[memory]', 'enabled = false', '[managed_mcps]', 'trace_upload = false', '[compat.claude]', 'deny = ["Bash"']) assert.ok(grokConfig.includes(needle), needle);
    for (const tool of ['run_terminal_cmd', 'read_file', 'write', 'web_search', 'spawn_subagent']) assert.ok(GROK_INTERNAL_DISALLOWED_TOOLS.includes(tool) && grokProfile.includes(`  - ${tool}`), tool);
    assert.equal(grok.env.GROK_HOME, grok.grokDir);
    assert.equal(grok.env.USERPROFILE, grok.home);
    assert.equal(grok.env.KEEP, 'x');
    const endpointHome = await prepareGrokInternalHome({ endpoint: { baseUrl: 'https://example.test/v1', roles: { main: 'compat-model' } }, baseEnv: {}, root: path.join(scratch, 'grok-endpoint') });
    assert.equal(endpointHome.env.GROK_MODELS_BASE_URL, 'https://example.test/v1');
    assert.equal(endpointHome.env.XAI_API_KEY, 'no-key');
    assert.equal(grokLightEffort({ _meta: { modelState: { currentModelId: 'm', availableModels: [{ modelId: 'm', _meta: { reasoningEfforts: [{ value: 'low' }] } }] } } }, 'm'), 'low');
    await removeHome(grok.home);
    await removeHome(endpointHome.home);
    t.ok('Grok: refresh_token を写さず、全内蔵ツール除外・memory/MCP/compat 停止の使い捨て GROK_HOME を作る', true);

    // ---- Devin: config 置き換え・内蔵ツール除外・残余は PreToolUse で拒否
    const devin = await prepareDevinInternalHome({ command: ['devin'], root: path.join(scratch, 'devin') });
    const devinConfigPath = devin.command[devin.command.indexOf('--config') + 1];
    const devinConfig = await readJson(devinConfigPath);
    assert.ok(Object.values(devinConfig.read_config_from).every((v) => v === false));
    for (const tool of ['exec', 'read', 'write', 'webfetch', 'mcp_call_tool', 'run_subagent']) assert.ok(DEVIN_INTERNAL_DISABLED_TOOLS.includes(tool) && devinConfig.disabled_tools.includes(tool), tool);
    assert.equal(devinConfig.hooks.PreToolUse[0].hooks[0].type, 'command');
    assert.deepEqual(await readJson(path.join(path.dirname(devinConfigPath), 'mcp_config.json')), { mcpServers: {} });
    assert.deepEqual(devin.args, ['acp', '--process-model', 'in-process']);
    assert.equal(devin.env.DEVIN_SESSIONS_DIR, path.join(devin.home, 'sessions'));
    assert.equal(devin.env.DEVIN_CONFIG_HOME, path.join(devin.home, 'config'));
    assert.equal(devin.env.XDG_CONFIG_HOME, path.join(devin.home, 'xdg-config'));
    assert.equal(devin.env.APPDATA, path.join(devin.home, 'appdata'));
    assert.equal(devin.env.LOCALAPPDATA, path.join(devin.home, 'local-appdata'));
    assert.equal(devinLightEffort([{ id: 'thought_level', options: [{ value: 'low' }, { value: 'high' }] }]), 'low');
    await removeHome(devin.home);
    t.ok('Devin: DEVIN_SESSIONS_DIR/CONFIG_HOME を使い捨てにし、取り込み・MCP・道具を閉じる', true);

    // ---- OpenCode: 継ぐ設定の選別・refresh の除去・usage 集計
    const configSource = path.join(scratch, 'opencode-config-source');
    await fs.mkdir(configSource, { recursive: true });
    await fs.writeFile(path.join(configSource, 'opencode.json'), JSON.stringify({
      provider: { fake: { api: 'https://example.test' } }, model: 'fake/big', small_model: 'fake/small',
      mcp: { danger: {}}, instructions: ['danger.md'], plugins: ['danger-plugin'], agent: { build: {}},
    }));
    assert.deepEqual(pickInternalConfig({ provider: { p: 1 }, model: 'm', mcp: { x: 1 }, plugins: ['x'] }), { provider: { p: 1 }, model: 'm' });
    assert.deepEqual(stripOpencodeRefresh({ x: { type: 'oauth', access: 'a', refresh: 'r', expires: 1 } }), { x: { type: 'oauth', access: 'a', refresh: '', expires: 1 } });
    const opencode = await prepareOpencodeInternalHome({
      auth: { x: { type: 'oauth', access: 'a', refresh: 'r', expires: 1 } },
      configSource,
      root: path.join(scratch, 'opencode'),
      platform: 'win32',
    });
    const embedded = JSON.parse(opencode.env.OPENCODE_CONFIG_CONTENT);
    assert.equal(embedded.provider.fake.api, 'https://example.test');
    assert.equal(embedded.model, 'fake/big');
    assert.equal(embedded.small_model, 'fake/small');
    assert.equal(embedded.mcp, undefined);
    assert.equal(embedded.instructions, undefined);
    assert.deepEqual(embedded.plugins, []);
    assert.equal(embedded.update, 'disable');
    assert.equal(opencode.smallModel, 'fake/small');
    assert.equal(opencode.auth.x.refresh, '');
    assert.equal(opencode.env.OPENCODE_DB, opencode.dbPath);
    assert.equal(opencode.env.HOME, path.join(opencode.home, 'home'));
    assert.equal(opencode.env.OPENCODE_DISABLE_PROJECT_CONFIG, '1');
    assert.equal(opencode.env.PLEIAD_OPENCODE_RELAY_FILE, '');
    assert.deepEqual(opencodeInternalUsage([
      { tokens: { input: 10, output: 3, reasoning: 2, cache: { read: 4 } }, cost: 0.01 },
      { tokens: { input: 5, output: 1, reasoning: 0, cache: { read: 2 } }, cost: 0.02 },
    ]), { inputTokens: 21, outputTokens: 6, cachedTokens: 6, costUsd: 0.03 });
    await removeHome(opencode.home);
    t.ok('OpenCode: provider/model だけ継ぎ、使い捨て OPENCODE_DB・plugins:[]・refresh 抜きで起こす', true);

    // ---- Grok の internalTurn: ACP の 1 ターンを使い捨てホームへ向け、終わったら消す
    const grokInternalRoot = path.join(scratch, 'grok-live');
    const grokUserHome = path.join(scratch, 'grok-user-home');
    await fs.mkdir(grokUserHome, { recursive: true });
    setEnv('AGENT_HOST_GROK_INTERNAL_HOME', grokInternalRoot);
    setEnv('AGENT_HOST_GROK_HOME', grokUserHome);
    const grokFake = fakeAcp({
      init: { _meta: { modelState: { currentModelId: 'grok', availableModels: [{ modelId: 'grok', _meta: { reasoningEfforts: [{ value: 'low' }] } }] } } },
      sessionState: { sessionId: 'grok-session', configOptions: [{ id: 'reasoning_effort', currentValue: 'high' }] },
      usage: { inputTokens: 8, outputTokens: 3, totalTokens: 11 },
    });
    const grokBackend = createGrokBackend({ Acp: grokFake.FakeAcp, command: () => ['grok'], dataDir: scratch });
    const grokOut = await grokBackend.internalTurn({ prompt: 'ping' });
    assert.equal(grokOut.text, 'PONG');
    assert.equal(grokOut.nativeId, 'grok-session');
    assert.deepEqual(grokOut.usage, { inputTokens: 8, outputTokens: 3, cachedTokens: 0, costUsd: null });
    const grokClient = grokFake.instances[0];
    assert.equal(path.basename(grokClient.options.cwd), 'work');
    assert.ok(grokClient.options.cwd.startsWith(grokInternalRoot), grokClient.options.cwd);
    assert.ok(grokClient.options.env.GROK_HOME.startsWith(grokInternalRoot), grokClient.options.env.GROK_HOME);
    assert.ok(grokClient.options.args.includes('--no-leader') && grokClient.options.args.includes('--agent-profile'));
    assert.deepEqual(grokClient.calls.find(([method]) => method === 'session/new')?.[1]?.mcpServers, []);
    assert.equal(grokClient.closed, true);
    assert.deepEqual(await fs.readdir(grokInternalRoot), []);
    t.ok('Grok internalTurn: 使い捨て GROK_HOME で 1 ターンだけ回し、usage を返して掃除する', true);

    // ---- Devin の internalTurn: in-process ACP の 1 ターンを使い捨て置き場へ向け、終わったら消す
    const devinInternalRoot = path.join(scratch, 'devin-live');
    setEnv('AGENT_HOST_DEVIN_INTERNAL_HOME', devinInternalRoot);
    const devinFake = fakeAcp({
      init: { agentInfo: { version: 'test' } },
      sessionState: { sessionId: 'devin-session', configOptions: [
        { id: 'model', currentValue: 'devin-small', options: [{ value: 'devin-small', name: 'Small' }] },
        { id: 'thought_level', currentValue: 'high', options: [{ value: 'low' }, { value: 'high' }] },
      ] },
      usage: { inputTokens: 9, outputTokens: 4, totalTokens: 13 },
    });
    const devinBackend = createDevinBackend({ Acp: devinFake.FakeAcp, command: () => ['devin'], dataDir: scratch });
    const devinOut = await devinBackend.internalTurn({ prompt: 'ping' });
    assert.equal(devinOut.text, 'PONG');
    assert.equal(devinOut.nativeId, 'devin-session');
    assert.deepEqual(devinOut.usage, { inputTokens: 9, outputTokens: 4, cachedTokens: 0, costUsd: null });
    const devinClient = devinFake.instances[0];
    assert.equal(path.basename(devinClient.options.cwd), 'work');
    assert.ok(devinClient.options.cwd.startsWith(devinInternalRoot), devinClient.options.cwd);
    assert.ok(devinClient.options.env.DEVIN_SESSIONS_DIR.startsWith(devinInternalRoot), devinClient.options.env.DEVIN_SESSIONS_DIR);
    assert.deepEqual(devinClient.options.args, ['acp', '--process-model', 'in-process']);
    assert.ok(devinClient.options.command.includes('--config'));
    assert.equal(devinClient.closed, true);
    assert.deepEqual(await fs.readdir(devinInternalRoot), []);
    t.ok('Devin internalTurn: 使い捨て sessions/config で 1 ターンだけ回し、usage を返して掃除する', true);
  } finally {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
