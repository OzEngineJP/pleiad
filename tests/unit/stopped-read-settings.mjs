// 止まったクラウドの設定の読み出し（core/stopped-read/settings.mjs）。
// クラウドの方針のサーバーに本物の口で値を保存し、止めた後の読み手（cli.mjs）の答えを、同じデータで立て直したサーバーの答えと
// 1 件ずつ比べる。秘密の値が 1 文字も入らないこと・何も書かないこと・持ち主だけに返ることも確かめる。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { ROOT, startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { escapedSize } from '../../core/stopped-read/settings.mjs';
import { stoppedSettingKey } from '../../web/stopped-settings-key.mjs';
import { canReadStoppedCommand, createStoppedCloudAccess } from '../../web/stopped-cloud-read.mjs';

export const name = 'stopped-read-settings';
export const title = '止まったクラウドの設定の読み出し: 起きている時と同じ答え・秘密を返さない・書かない・持ち主だけ';

const SECRETS = ['FAKEsecretVALUE0001', 'FAKEloginPASS0002', 'sk-or-FAKEapiKEY0003', 'FAKEbearerTOKEN0004',
  'FAKEheaderVALUE0005', 'FAKEenvVALUE0006', 'FAKEqueryTOKEN0007'];
const OWNER = 'user-1';

/** 全ファイルの内容と更新時刻 */
function snapshot(dir) {
  const out = {};
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    out[path.relative(dir, file)] = `${fs.statSync(file).mtimeMs} ${createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`;
  }
  return out;
}

/** 最初に違う所（落ちたときの手掛かり） */
function firstDiff(a, b, at = '') {
  if (isDeepStrictEqual(a, b)) return null;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = firstDiff(a[key], b[key], `${at}.${key}`);
      if (found) return found;
    }
  }
  return `${at}: ${JSON.stringify(a)?.slice(0, 200)} / ${JSON.stringify(b)?.slice(0, 200)}`;
}

/** 画面の読み口（web/stopped-cloud-read.mjs）。画面が実際に呼ぶ名前と引数で、まとめ読みから引けること */
async function screen(t, reply) {
  let reads = 0, clock = 0, answer = reply;
  const access = createStoppedCloudAccess({ read: async () => { reads++; return structuredClone(answer); }, now: () => clock });
  const calls = [
    ['prefs', {}], ['contextSettings', {}], ['contextScopes', {}], ['plyInstructions', {}], ['listPlyMcp', {}],
    ['readPlyMcp', { name: 'fake-stdio' }], ['mcpAuthStatus', {}], ['mcpAuthStatus', { name: 'fake-http' }],
    ['docMatrix', { kind: 'instruction', place: 'default' }], ['docMatrix', { kind: 'skill', place: 'default' }],
    ['mcpMatrix', { place: null, refresh: false }], ['hooksMatrix', { trust: false }], ['plyHooks', {}], ['scanHooks', { scope: 'user' }],
    ['compatEndpoints', {}], ['delegationRouting', { refresh: true }], ['notifyStatus', {}], ['models', { backend: 'pleiad-agent', cwd: '/workspace' }],
    ['modes', { backend: 'pleiad-agent', hostId: 'h1' }],
    ['invoke', { op: 'settings.list', args: {} }], ['invoke', { op: 'settings.get', args: { key: 'botEnabled', scope: 'host' } }],
    ['invoke', { op: 'secrets.list', args: {} }], ['invoke', { op: 'apiKeys.list', args: {} }], ['invoke', { op: 'voice.status', args: {} }],
    ['invoke', { op: 'context.pleiadSkills', args: {} }], ['invoke', { op: 'context.pleiadSkills', args: { name: 'demo-skill' } }],
  ];
  const failed = [];
  for (const [command, args] of calls) {
    if (!canReadStoppedCommand(command, args)) failed.push(`${command} は停止中に読む扱いでない`);
    await access.command('h1', command, args).catch((e) => failed.push(`${command} ${JSON.stringify(args)} ${e.message}`));
  }
  t.ok('画面が呼ぶ名前と引数のまま、全部引ける（まとめ読みは 1 回）', failed.length === 0 && reads === 1, `reads=${reads} ${failed.join(' | ')}`);
  const voice = await access.command('h1', 'invoke', { op: 'voice.status', args: {} });
  const models = await access.command('h1', 'models', { backend: 'pleiad-agent' });
  t.ok('起きている時に読んだ値には lastReadAt が付き、モデルの一覧には足さない', typeof voice.lastReadAt === 'number' && !Object.hasOwn(models, 'lastReadAt'));
  const unread = await access.command('h1', 'efforts', { backend: 'pleiad-agent', model: 'x' }).then(() => null, (e) => e);
  const quiet = await access.command('h1', 'authStatus', { backend: 'pleiad-agent' }).then(() => null, (e) => e);
  t.ok('保存していない値は「止まっている間は使えない」の失敗（起こさない）', unread?.code === 'stopped-unavailable' && unread.messageKey === 'stopped.unavailable'
    && quiet?.messageKey === 'stopped.background', `${unread?.code} ${unread?.messageKey} ${quiet?.messageKey}`);
  // 古い版のクラウド・Plus は、この種類を断る
  answer = { state: 'error', ok: false, code: 'INVALID_REQUEST' };
  access.forget('h1');
  reads = 0;
  const refused = [];
  for (const [command, args] of calls.slice(0, 6)) refused.push(await access.command('h1', command, args).then(() => 'ok', (e) => e.code));
  t.ok('種類を断られたら、どれも同じ失敗にして、読み直し続けない', refused.every((c) => c === 'stopped-unavailable') && reads === 1, `reads=${reads} ${refused}`);
  clock += 60_000;
  answer = reply;
  await access.command('h1', 'prefs', {});
  t.ok('時間が経てば読み直す', reads === 2, String(reads));

  // 保存値を読まない画面（PC 版）は、まとめ読みに行かない
  answer = reply;
  reads = 0;
  const plain = createStoppedCloudAccess({ read: async () => { reads++; return structuredClone(answer); }, savedSettings: () => false });
  const codes = [];
  for (const [command, args] of [['prefs', {}], ['models', { backend: 'pleiad-agent' }], ['invoke', { op: 'settings.list', args: {} }]]) {
    codes.push(await plain.command('h1', command, args).then(() => 'ok', (e) => e.code));
  }
  const backends = await plain.command('h1', 'backends', {});
  t.ok('PC 版の画面は設定のまとめ読みに行かず、今までと同じ失敗にする（エージェントの一覧は今までどおり出る）',
    reads === 0 && backends.length > 0 && codes.join() === 'unsupported-stopped-read,unsupported-stopped-read,stopped-unavailable', `reads=${reads} ${codes}`);
}

export default async function (t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stopped-settings-')));
  const work = path.join(home, 'work');
  fs.mkdirSync(work);
  const env = {
    HOME: home, USERPROFILE: home, PLEIAD_DATA: home, PLEIAD_BACKENDS: 'pleiad-agent',
    // 言語は環境変数で決めず、下で設定に保存する。OS の言語は、読み手と同じ英語にそろえる（実行機の言語で変わらないように）
    PLEIAD_LOCALE: '', PLEIAD_SYSTEM_LOCALE: 'en',
    // 試験の土台はサーバーの探索の場所を差し替える。本番のクラウドには無いので外し、HOME（データ置き場）を探す
    PLEIAD_SCAN_HOME: '',
    PLEIAD_KIND: 'cloud', PLEIAD_CLOUD_TENANT_ID: '11111111-1111-4111-8111-111111111111',
    PLEIAD_CLOUD_HOST_ID: '22222222-2222-4222-8222-222222222222', PLEIAD_CLOUD_GENERATION: '1',
    PLEIAD_CLOUD_RUNTIME_TOKEN: 'r'.repeat(43), PLEIAD_CLOUD_UID: OWNER, PLEIAD_PLUS_API: 'http://127.0.0.1:9',
  };
  const entry = path.join(ROOT, 'tests/lib/cloud-host-main.mjs');
  let server = null, client = null;
  const start = async () => {
    server = await startServer({ dataDir: home, env, entry });
    client = await open(server);
  };
  const stop = async () => {
    client?.close();
    await server?.stop();
    client = server = null;
  };
  const invoke = (op, args = {}) => client.cmd('invoke', { op, args });
  const tried = [];
  const attempt = async (label, run) => {
    try { await run(); } catch (e) { tried.push(`${label}: ${e?.message ?? e}`); }
  };

  const ask = (request) => {
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(PLEIAD|AGENT_HOST|STOPPED_READ)_/i.test(key)));
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'stopped-settings-scratch-'));
    try {
      const run = spawnSync(process.execPath, [fileURLToPath(new URL('../../core/stopped-read/cli.mjs', import.meta.url)),
        '--data-dir', home, '--scratch-dir', scratch],
      // 本番の隔離コンテナと同じく、HOME はデータ置き場ではなく作業用の場所で、ホストの種類は渡さない
      { encoding: 'utf8', env: { ...inherited, HOME: scratch, USERPROFILE: scratch, TMPDIR: scratch, PLEIAD_SYSTEM_LOCALE: 'en',
        // 試験の土台がサーバーに差す、エージェントの置き場（本番のクラウドには無い指定）を読み手にもそろえる
        DEVIN_CONFIG_HOME: path.join(home, 'devin-config'), DEVIN_SESSIONS_DIR: path.join(home, 'devin-sessions'),
        GROK_HOME: path.join(home, 'grok-home'), COPILOT_HOME: path.join(home, 'copilot-home') }, input: JSON.stringify(request) + '\n', maxBuffer: 8 * 1024 * 1024 });
      if (run.status !== 0) throw new Error(run.stderr);
      return JSON.parse(run.stdout.trim());
    } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
  };

  try {
    await start();
    await attempt('locale', () => invoke('settings.set', { key: 'locale', value: 'ja' }));
    await attempt('botEnabled', () => invoke('settings.set', { key: 'botEnabled', value: true }));
    await attempt('delegation', () => invoke('settings.set', { key: 'delegationRouting', value: { enabled: true } }));
    await attempt('secret', () => invoke('secrets.save', { kind: 'secret', label: 'FAKE_SECRET', value: SECRETS[0] }));
    await attempt('login', () => invoke('secrets.save', { kind: 'login', label: 'fake site', username: 'someone', password: SECRETS[1], sites: ['example.com'] }));
    await attempt('var', () => invoke('secrets.save', { kind: 'var', label: 'FAKE_VAR', value: 'plain-variable' }));
    await attempt('apiKey', () => client.cmd('setApiKey', { provider: 'openrouter', label: 'fake key', key: SECRETS[2] }));
    await attempt('mcpBearer', () => invoke('mcp.save', { name: 'fake-http', mode: 'add', value: { transport: 'http', url: `https://mcp.invalid/mcp?token=${SECRETS[6]}`, auth: 'bearer', bearerToken: SECRETS[3], enabled: false } }));
    await attempt('mcpHeader', () => invoke('mcp.save', { name: 'fake-header', mode: 'add', value: { transport: 'http', url: 'https://mcp.invalid/other', auth: 'headers', headers: { 'X-Api-Key': SECRETS[4] }, enabled: false } }));
    await attempt('mcpStdio', () => invoke('mcp.save', { name: 'fake-stdio', mode: 'add', value: { transport: 'stdio', command: 'node', args: ['tool.js'], env: { TOKEN: SECRETS[5] }, enabled: false } }));
    await attempt('skill', () => invoke('context.savePleiadSkill', { name: 'demo-skill', description: 'デモの手順', body: '本文です' }));
    await attempt('instruction', () => invoke('context.setPlyInstructions', { action: 'save', name: '足した指示', body: '丁寧に答える', target: 'all', agents: ['claude'] }));
    await attempt('contextDefault', () => invoke('context.setSettings', { kind: 'instruction', value: { owner: 'ply', user: { sources: [], excludePaths: [] }, directory: { sources: [], excludePaths: [] } } }));
    await attempt('hook', () => client.cmd('savePlyHook', { value: { name: 'guard', agent: 'claude', event: 'Stop', command: 'node guard.mjs', targets: ['claude'] } }));
    const settings = await invoke('settings.list');
    const folderKeys = settings.settings.filter((s) => !s.readOnly && s.scopes.includes('folder')).map((s) => s.key);
    let folderSaved = false;
    for (const key of folderKeys) {
      if (folderSaved) break;
      await attempt(`folder ${key}`, async () => {
        const { value } = await invoke('settings.get', { key });
        const done = await invoke('settings.set', { key, value, scope: 'folder', folder: work, backend: 'pleiad-agent' });
        folderSaved = done !== null;
      });
    }
    const saved = await invoke('secrets.list');
    const mcp = await invoke('mcp.list');
    t.ok('起きているサーバーに値を保存できた（秘密・変数・外部 MCP・フォルダーの設定）',
      saved.items.length === 3 && mcp.servers.length === 3 && folderSaved
      // フォルダーに置けるキーのうち、値の無いものは断られる（次のキーで置けばよい）
      && tried.every((line) => line.startsWith('folder ')), JSON.stringify(tried));

    // 起きている時にしか組めない値は、画面が読んだ最後の答えを覚える
    await invoke('voice.status');
    await invoke('delegation.routing');
    await invoke('agents.models', { backend: 'pleiad-agent' });
    await invoke('agents.modes', { backend: 'pleiad-agent' });
    await invoke('notify.status');
    await invoke('context.scopes');
    await invoke('apiKeys.list');
    await new Promise((resolve) => setTimeout(resolve, 500));
    await stop();

    const before = snapshot(home);
    const who = { uid: OWNER, owner: true, workspaceId: null, hostOwnerUid: OWNER, kind: 'settings' };
    const started = performance.now();
    const reply = ask(who);
    const took = Math.round(performance.now() - started);
    t.ok('設定をまとめて読める', reply.state === 'ready' && reply.entries && !reply.omitted, JSON.stringify(reply).slice(0, 400));
    const after = snapshot(home);
    const written = Object.keys({ ...before, ...after }).filter((file) => before[file] !== after[file]);
    t.ok('読んでも、ファイルは増えず変わらない', written.length === 0, written.join(', '));
    console.log(`  stopped-read settings: ${Object.keys(reply.entries).length} entries, ${escapedSize(reply)} bytes (escaped), ${took} ms (process start included)`);
    t.ok('答えは中継の上限（3 MB）に余裕を持って収まる', escapedSize(reply) < 2_500_000, String(escapedSize(reply)));

    const text = JSON.stringify(reply);
    const leaked = SECRETS.filter((secret) => text.includes(secret));
    t.ok('秘密の値（秘密情報・ログイン・API キー・MCP のトークン・ヘッダー・環境変数・URL のクエリ）が答えに入らない', leaked.length === 0, leaked.join(', '));

    const stranger = ask({ uid: 'u-other', owner: false, workspaceId: null, hostOwnerUid: OWNER, kind: 'settings' });
    t.ok('持ち主でない人には何も返さない', stranger.state === 'ready' && Object.keys(stranger.entries).length === 0, JSON.stringify(stranger).slice(0, 200));

    const expected = [
      ['prefs'], ['settings.list'], ['settings.schema'], ['settings.get', { key: 'botEnabled' }],
      ['settings.get', { key: 'repoDefaults' }], ['secrets.list'], ['apiKeys.list'], ['endpoints.list'],
      ['context.settings'], ['context.plyInstructions'], ['context.pleiadSkills'], ['context.pleiadSkills', { name: 'demo-skill' }],
      ['context.docMatrix', { kind: 'instruction' }], ['context.docMatrix', { kind: 'skill' }], ['context.mcpMatrix'],
      ['context.scopes'], ['mcp.list'], ['mcp.read', { name: 'fake-http' }], ['mcp.read', { name: 'fake-stdio' }], ['mcp.authStatus'],
      ['hooks.matrix'], ['hooks.list'], ['hooks.scan', { scope: 'user' }], ['delegation.routing'], ['voice.status'],
      ['agents.models', { backend: 'pleiad-agent' }], ['agents.modes', { backend: 'pleiad-agent' }], ['notify.status'],
    ].map(([op, args]) => stoppedSettingKey(op, args));
    const missing = expected.filter((key) => !reply.entries[key]);
    t.ok('設定の画面が読むものがそろっている', missing.length === 0, missing.join(' | '));
    t.ok('起きている時に覚えた値は、読んだ時刻を付けて返す', ['voice.status', 'agents.models', 'notify.status', 'context.scopes', 'delegation.routing']
      .every((op) => Object.entries(reply.entries).some(([key, e]) => key.startsWith(`${op} `) && typeof e.at === 'number')));

    await screen(t, reply);

    await start();
    const differences = [];
    for (const [key, entry] of Object.entries(reply.entries)) {
      const op = key.slice(0, key.indexOf(' '));
      const args = JSON.parse(key.slice(key.indexOf(' ') + 1));
      // 鍵から落ちた、画面が渡す引数を戻す
      if (op === 'context.docMatrix') args.place = 'default';
      if (op === 'hooks.matrix') args.trust = false;
      let live;
      try { live = op === 'prefs' ? await client.cmd('prefs') : await invoke(op, args); }
      catch (e) { differences.push(`${key} running failed: ${e?.message}`); continue; }
      const diff = firstDiff(live, entry.result);
      if (diff) differences.push(`${key} ${diff}`);
    }
    t.ok(`起きている時の答えと同じ（${Object.keys(reply.entries).length} 件）`, differences.length === 0, `\n${differences.slice(0, 12).join('\n')}\n(${differences.length})`);
    await stop();

    // API キーを 1 つも持たないクラウドでも、暗号化できていないことは分かる（設定の左の列とページの警告が使う）
    fs.rmSync(path.join(home, 'api-keys.json'));
    const keyList = stoppedSettingKey('apiKeys.list');
    const bare = ask(who).entries[keyList].result;
    t.ok('API キーの台帳が無くても、秘密の保存の状態を返す', bare.keys.length === 0 && bare.storage.encrypted === false
      && isDeepStrictEqual(bare.storage, reply.entries[keyList].result.storage), JSON.stringify(bare.storage));

    // PC のホスト（クラウドの指定が無い）は、同じ op を読んでも覚えない
    const pc = path.join(home, 'pc');
    server = await startServer({ dataDir: pc, env: { HOME: pc, USERPROFILE: pc, PLEIAD_DATA: pc, PLEIAD_BACKENDS: 'pleiad-agent' } });
    client = await open(server);
    await invoke('voice.status');
    await invoke('delegation.routing');
    await new Promise((resolve) => setTimeout(resolve, 500));
    await stop();
    t.ok('最後の値のファイルを作るのはクラウドのホストだけ',
      fs.existsSync(path.join(home, 'settings-last.json')) && !fs.existsSync(path.join(pc, 'settings-last.json')));
  } finally {
    await stop();
    fs.rmSync(home, { recursive: true, force: true });
  }
}
