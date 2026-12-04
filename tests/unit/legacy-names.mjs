// #134 名前の移行（PR-2: core/legacy-names.mjs・環境変数・値/ID/Cookie/localStorage・起動出力、PR-3: MCP 改名・予約名・ツール名長・normalizer・context-scan 案内・codemod 冪等性）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  LEGACY_ENV_MAP, LEGACY_BOOT_ENV_MAP, BOOT_LEGACY_TO_NEW, LEGACY_SERVER_NAMES, LEGACY_TOOL_NAMES,
  RESERVED_MCP_NAMES, LEGACY_STORAGE_KEYS, LEGACY_STORAGE_PREFIXES, MAIN_COOKIE_NAME, LEGACY_MAIN_COOKIE_NAME,
  STARTUP_URL_RE, adoptLegacyEnv, legacyBootEnv, stripSecretsEnv,
  resolveLegacyToolName, normalizeLegacyToolName,
  isPleiadValue, readLegacyValue, acceptOwnerValueS1,
  isTaskId, isWorktreeId, isShellRunId, isLegacyId, findLegacyPlyRefs,
} from '../../core/legacy-names.mjs';
import { createAgentBridge, agentTools } from '../../core/agent-bridge.mjs';
import { createPlyMcp } from '../../core/pleiad-mcp.mjs';
import { createMcpConfig } from '../../core/mcp-config.mjs';
import { createSecretStore, plainCipher } from '../../core/secret-store.mjs';
import { scanContext } from '../../core/context-scan.mjs';
import { toolName as opencodeToolName } from '../../core/backends/opencode-normalize.mjs';
import { transcriptToMessages, stopHookFollowUps } from '../../core/backends/claude-normalize.mjs';
import { toolKindOf } from '../../core/voice/wait-voice.mjs';
import { computerDisplay } from '../../core/computer-use/display.mjs';
import { computerTools } from '../../core/computer-use/tools.mjs';
import { migrateLegacyStorage, LEGACY_LOCAL_STORAGE_KEYS, LEGACY_SESSION_STORAGE_KEYS, LEGACY_SESSION_STORAGE_PREFIXES } from '../../web/legacy-storage.mjs';
import { createConversationDelivery } from '../../web/ui/data/conversation-writes.mjs';
import { transformContent } from '../../scripts/codemods/rename-134.mjs';

export const name = 'legacy-names';
export const title = '#134 名前移行: legacy-names・環境変数・MCP 改名・normalizer・context-scan 案内・codemod 冪等性';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    dump: () => Object.fromEntries(map.entries()),
  };
}

export default async function (t) {
  // 1. adoptLegacyEnv: 旧名→新名、新名優先、衝突回避マッピング、一意性
  {
    const targets = Object.values(LEGACY_ENV_MAP);
    t.ok('LEGACY_ENV_MAP の新名はすべて PLEIAD_ で始まる', targets.every(n => n.startsWith('PLEIAD_')));
    t.ok('LEGACY_ENV_MAP の新名に重複（ぶつかり）がない', new Set(targets).size === targets.length,
      `total=${targets.length}, unique=${new Set(targets).size}`);

    const env = {
      AGENT_HOST_PORT: '3100',
      PLEIAD_PORT: '4200',
      AGENT_HOST_DATA: '/tmp/old-data',
      AGENT_HOST_PLY_SHELL_HOLDER: 'on',
      AGENT_HOST_SHELL_HOLDER: 'off',
      AGENT_HOST_HOLDER_IDLE_MS: '5000',
      AGENT_HOST_PLEIAD_AGENT_MODEL: 'demo-model',
      PLY_CONTROL_URL: 'http://127.0.0.1:9999/mcp/control', // legacy-name-ok
      PLEIAD_CONTROL_URL: 'http://127.0.0.1:8888',
    };
    const adopted = adoptLegacyEnv(env);
    t.ok('新名が既にある場合は上書きしない', env.PLEIAD_PORT === '4200');
    t.ok('AGENT_HOST_DATA が PLEIAD_DATA に写る', env.PLEIAD_DATA === '/tmp/old-data');
    t.ok('AGENT_HOST_PLY_SHELL_HOLDER → PLEIAD_TOOL_SHELL_HOLDER', env.PLEIAD_TOOL_SHELL_HOLDER === 'on');
    t.ok('AGENT_HOST_SHELL_HOLDER → PLEIAD_LINE_SHELL_HOLDER', env.PLEIAD_LINE_SHELL_HOLDER === 'off');
    t.ok('AGENT_HOST_HOLDER_IDLE_MS → PLEIAD_HOLDER_BOOT_IDLE_MS', env.PLEIAD_HOLDER_BOOT_IDLE_MS === '5000');
    t.ok('AGENT_HOST_PLEIAD_AGENT_MODEL → PLEIAD_AGENT_MODEL', env.PLEIAD_AGENT_MODEL === 'demo-model');
    t.ok('agy 中継の子の変数（PLEIAD_MCP_RELAY_*）は旧名から写さず、PLEIAD_CONTROL_URL にも触らない',
      !('PLEIAD_MCP_RELAY_CONTROL_URL' in env) && env.PLEIAD_CONTROL_URL === 'http://127.0.0.1:8888');
    t.ok('LEGACY_ENV_MAP の新名に PLEIAD_MCP_RELAY_ が無い（利用者向けの PLEIAD_RELAY_URL・PLEIAD_RELAY_SECRET とも別の接頭辞）',
      !Object.values(LEGACY_ENV_MAP).some(n => n.startsWith('PLEIAD_MCP_RELAY_')));
    t.ok('AGENT_HOST_PLEIAD_AGENT・AGENT_HOST_PLEIAD_AGENT_VISION の行は無い（旧名の版には無かった）',
      !('AGENT_HOST_PLEIAD_AGENT' in LEGACY_ENV_MAP) && !('AGENT_HOST_PLEIAD_AGENT_VISION' in LEGACY_ENV_MAP)); // legacy-name-ok
    t.ok('保持役の起動の変数は別名に分かれる: 旧 AGENT_HOST_HOLDER_IDLE_MS の写し先は PLEIAD_HOLDER_BOOT_IDLE_MS（保持役の子へ渡す PLEIAD_HOLDER_IDLE_MS とは別）', // legacy-name-ok
      LEGACY_ENV_MAP.AGENT_HOST_HOLDER_IDLE_MS === 'PLEIAD_HOLDER_BOOT_IDLE_MS' && !Object.values(LEGACY_ENV_MAP).includes('PLEIAD_HOLDER_IDLE_MS')); // legacy-name-ok
    t.ok('adopted に写した組が返る', adopted.some(a => a.from === 'AGENT_HOST_DATA' && a.to === 'PLEIAD_DATA') && !adopted.some(a => a.from === 'AGENT_HOST_PORT'));
  }

  // 2. legacyBootEnv と stripSecretsEnv
  {
    const base = { PLEIAD_PORT: '3333', PLEIAD_TOKEN: 'secret-new', PLEIAD_TOOL_SHELL_HOLDER: 'on', PLEIAD_DATA: '/data/p' };
    const dual = legacyBootEnv(base);
    t.ok('起動で外す旧名の一覧（BOOT_LEGACY_TO_NEW）に AGENT_HOST_DATA は入らない（子へ渡す値）', !('AGENT_HOST_DATA' in BOOT_LEGACY_TO_NEW) && BOOT_LEGACY_TO_NEW.AGENT_HOST_PORT === 'PLEIAD_PORT');
    t.ok('legacyBootEnv は元のオブジェクトを書き換えない', !('AGENT_HOST_PORT' in base));
    t.ok('legacyBootEnv は新旧両方を持ち、衝突回避名も正しく戻す',
      dual.PLEIAD_PORT === '3333' && dual.AGENT_HOST_PORT === '3333'
      && dual.AGENT_HOST_TOKEN === 'secret-new'
      && dual.AGENT_HOST_PLY_SHELL_HOLDER === 'on'
      && dual.AGENT_HOST_DATA === '/data/p');
    t.ok('LEGACY_BOOT_ENV_MAP のすべての新名が LEGACY_ENV_MAP と往復一致する',
      Object.entries(LEGACY_BOOT_ENV_MAP).every(([next, old]) => LEGACY_ENV_MAP[old] === next));

    const env = { PLEIAD_TOKEN: 'a', agent_host_token: 'b', PLEIAD_PORT: '3000' };
    stripSecretsEnv(env);
    t.ok('stripSecretsEnv は新旧両方のトークンを大小無視で抜く', !('PLEIAD_TOKEN' in env) && !('agent_host_token' in env) && env.PLEIAD_PORT === '3000');
  }

  // 3. 値・ID・Cookie・起動出力・localStorage
  {
    t.ok('isPleiadValue は ply / pleiad のみ true', isPleiadValue('ply') && isPleiadValue('pleiad') && !isPleiadValue('native'));
    t.ok('readLegacyValue は ply → pleiad', readLegacyValue('ply') === 'pleiad' && readLegacyValue('native') === 'native');
    t.ok('acceptOwnerValueS1 は pleiad → ply（S1 書込互換）', acceptOwnerValueS1('pleiad') === 'ply' && acceptOwnerValueS1('ply') === 'ply');

    const uuid = '11111111-2222-3333-4444-555555555555';
    t.ok('isTaskId は新旧両方を受ける', isTaskId(`pleiad-task-${uuid}`) && isTaskId(`ply-task-${uuid}`) && !isTaskId('other-task'));
    t.ok('isWorktreeId は新旧両方を受ける', isWorktreeId('pleiad-a1b2') && isWorktreeId('ply-1de0') && !isWorktreeId('main'));
    t.ok('isShellRunId は新旧両方を受ける', isShellRunId(`pleiad-${uuid}`) && isShellRunId(`ply-${uuid}`));
    t.ok('isLegacyId は旧形式だけ true', isLegacyId(`ply-task-${uuid}`) && isLegacyId('ply-1de0') && !isLegacyId(`pleiad-task-${uuid}`));

    t.ok('Cookie 名の新旧定数が正しい', MAIN_COOKIE_NAME === 'pleiad_token' && LEGACY_MAIN_COOKIE_NAME === 'agent_host_token');
    t.ok('STARTUP_URL_RE は新旧両方の起動出力を受ける',
      STARTUP_URL_RE.exec('  pleiad      http://127.0.0.1:4123/')?.[1] === '4123'
      && STARTUP_URL_RE.exec('  agent-host  http://127.0.0.1:5234/')?.[1] === '5234');

    const local = memoryStorage({ 'agent-host-theme': 'dark', 'agent-host-lang': 'en', 'pleiad-lang': 'ja' });
    const session = memoryStorage({ 'ply-version-reload': '1' });
    const copied = migrateLegacyStorage({ local, session });
    t.ok('migrateLegacyStorage は未設定の新キーだけ写し、既存新キーと旧キーを残す',
      copied === 2
      && local.getItem('pleiad-theme') === 'dark'
      && local.getItem('agent-host-theme') === 'dark'
      && local.getItem('pleiad-lang') === 'ja'
      && session.getItem('pleiad-version-reload') === '1');
    const allWebKeys = { ...LEGACY_LOCAL_STORAGE_KEYS, ...LEGACY_SESSION_STORAGE_KEYS };
    t.ok('web/legacy-storage.mjs と core/legacy-names.mjs のストレージ表が一致する（個別のキー・接頭辞の両方、過不足なし）',
      Object.keys(LEGACY_STORAGE_KEYS).length === Object.keys(allWebKeys).length
      && Object.keys(LEGACY_STORAGE_KEYS).every(k => allWebKeys[k] === LEGACY_STORAGE_KEYS[k])
      && JSON.stringify(LEGACY_STORAGE_PREFIXES) === JSON.stringify(LEGACY_SESSION_STORAGE_PREFIXES));
    t.ok('ストレージの表に ply-message-receipts（localStorage）と ply-update-notice（sessionStorage）がある',
      LEGACY_LOCAL_STORAGE_KEYS['ply-message-receipts'] === 'pleiad-message-receipts'
      && LEGACY_SESSION_STORAGE_KEYS['ply-update-notice'] === 'pleiad-update-notice');

    // 旧版が書いた「届いたか未確認の送信の控え」を、新版が読める（写さないと再送の合図を失う）
    {
      const receipt = [['', { messageId: 'm-old-1', sessionId: 's-old-1', prompt: 'まだ確認前の送信' }]];
      const oldLocal = memoryStorage({ 'ply-message-receipts': JSON.stringify(receipt) });
      migrateLegacyStorage({ local: oldLocal, session: memoryStorage() });
      const delivery = createConversationDelivery({ storage: oldLocal, commands: {}, generation: () => 0, settleSend: () => {}, changed: () => {} });
      t.ok('旧版が書いた未確認の送信の控え（ply-message-receipts）を、新版の配送が読める',
        delivery.getReceipt('')?.messageId === 'm-old-1' && delivery.getReceipt('s-old-1')?.messageId === 'm-old-1'
        && oldLocal.getItem('ply-message-receipts') === JSON.stringify(receipt));
      const fresh = memoryStorage({ 'ply-message-receipts': JSON.stringify(receipt), 'pleiad-message-receipts': '[]' });
      migrateLegacyStorage({ local: fresh, session: memoryStorage() });
      t.ok('新キーが既にあれば控えを上書きしない', fresh.getItem('pleiad-message-receipts') === '[]');
    }

    // sessionStorage: ply-update-notice と、接頭辞つきの ply-update-deferred:*
    {
      const session = memoryStorage({
        'ply-update-notice': '0.48.0',
        'ply-update-deferred:1.0.0:downloaded': 'yes',
        'ply-update-deferred:1.1.0:available': 'yes',
        'pleiad-update-deferred:1.1.0:available': 'kept',
        'other-key': 'x',
      });
      const copiedSession = migrateLegacyStorage({ local: memoryStorage(), session });
      t.ok('ply-update-notice と ply-update-deferred:* を新名へ写す（既にある新キーは残し、旧キーも消さない）',
        copiedSession === 2
        && session.getItem('pleiad-update-notice') === '0.48.0'
        && session.getItem('pleiad-update-deferred:1.0.0:downloaded') === 'yes'
        && session.getItem('pleiad-update-deferred:1.1.0:available') === 'kept'
        && session.getItem('ply-update-deferred:1.0.0:downloaded') === 'yes'
        && session.getItem('pleiad-other-key') === null);
      const again = migrateLegacyStorage({ local: memoryStorage(), session });
      t.ok('もう一度流しても写す件数は 0（一度だけ）', again === 0);
    }
  }

  // 4. MCP ツール名解決・履歴 normalizer・64 字上限・予約名
  {
    t.ok('resolveLegacyToolName は旧ツール名と agy 旧接頭辞を解決する',
      resolveLegacyToolName('ply_delegate') === 'pleiad_delegate'
      && resolveLegacyToolName('ply_task_wait') === 'pleiad_task_wait'
      && resolveLegacyToolName('ply_usage') === 'pleiad_usage'
      && resolveLegacyToolName('ply_computer_screenshot') === 'pleiad_computer_screenshot'
      && resolveLegacyToolName('ply_control_list_ops') === 'pleiad_control_list_ops');
    t.ok('normalizeLegacyToolName は Claude / agy / 単体の旧名を正規化する',
      normalizeLegacyToolName('mcp__ply_computer__screenshot') === 'mcp__pleiad_computer__screenshot'
      && normalizeLegacyToolName('mcp__ply_agents__ply_delegate') === 'mcp__pleiad_agents__pleiad_delegate'
      && normalizeLegacyToolName('mcp_ply_context_ply_computer_screenshot') === 'mcp_pleiad_context_pleiad_computer_screenshot'
      && normalizeLegacyToolName('ply_computer') === 'pleiad_computer');
    t.ok('opencode-normalize は新旧両方の接頭辞を mcp__pleiad_* へ正規化する',
      opencodeToolName('pleiad_computer_screenshot') === 'mcp__pleiad_computer__screenshot'
      && opencodeToolName('ply_computer_screenshot') === 'mcp__pleiad_computer__screenshot'
      && opencodeToolName('ply_agents_ply_delegate') === 'mcp__pleiad_agents__pleiad_delegate');
    t.ok('wait-voice は新旧両方の MCP ツール名を同じ種類に分類する',
      toolKindOf('mcp__pleiad_agents__pleiad_delegate') === 'delegate'
      && toolKindOf('mcp__ply_agents__ply_delegate') === 'delegate'
      && toolKindOf('mcp__pleiad_computer__screenshot') === 'computer'
      && toolKindOf('mcp__ply_computer__screenshot') === 'computer'
      && toolKindOf('mcp__ply_context__load_skill') === null);
    t.ok('computerDisplay は新旧両方の印の行を読む',
      computerDisplay('ok\n[pleiad_computer] {"v":1,"tool":"screenshot","state":"ok","title":"撮る"}')?.computer?.tool === 'screenshot'
      && computerDisplay('ok\n[ply_computer] {"v":1,"tool":"screenshot","state":"ok","title":"撮る"}')?.computer?.tool === 'screenshot');

    // Claude transcript normalizer: 旧名ツールが新名に正規化され LOOKUP_TOOLS も当たる
    const msgs = transcriptToMessages([
      { type: 'assistant', uuid: 'u1', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__ply_agents__ply_delegate', input: { task: 'x' } }] } },
      { type: 'user', uuid: 'u2', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: '{"taskId":"ply-task-11111111-2222-3333-4444-555555555555"}' }] } },
    ]);
    t.ok('claude-normalize の履歴読み取りで旧 MCP 名が新名へ正規化される',
      msgs[0]?.toolCalls?.[0]?.name === 'mcp__pleiad_agents__pleiad_delegate');
    const followUpJsonl = [
      JSON.stringify({ type: 'system', subtype: 'stop_hook_summary', hookErrors: ['check'] }),
      JSON.stringify({ type: 'assistant', uuid: 'a-follow', message: { content: [{ type: 'tool_use', id: 't2', name: 'mcp__ply_context__load_skill', input: {} }] } }),
    ].join('\n');
    t.ok('stopHookFollowUps は旧 mcp__ply_context__load_skill も LOOKUP_TOOLS として扱う', stopHookFollowUps(followUpJsonl).has('a-follow'));

    // agy ツール名 64 字上限のガード（plan-v2 §6.1 G16）
    const agyLongest = [
      ...computerTools('en').map(tool => `mcp_pleiad_context_pleiad_computer_${tool.name}`),
      ...agentTools('en').map(tool => `mcp_pleiad_context_${tool.name}`),
    ];
    const tooLong = agyLongest.filter(n => n.length > 64);
    t.ok('agy の全 Pleiad ツール名が 64 字以内', tooLong.length === 0, tooLong.join(', '));
    t.ok('最長の agy ツール名は 60 字以内', Math.max(...agyLongest.map(n => n.length)) <= 60);
  }

  // 5. agent-bridge: 案内は新名のみ、tools/call は旧名も受ける
  {
    const called = [];
    const bridge = createAgentBridge({
      call: async (_owner, toolName, args) => { called.push({ toolName, args }); return { ok: true }; },
    });
    const server = http.createServer((req, res) => bridge.handle(req, res));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const conn = bridge.open({ origin: `http://127.0.0.1:${port}`, owner: () => ({ id: 's1' }), locale: 'ja' });
    try {
      const rpc = async (method, params) => {
        const res = await fetch(conn.url, {
          method: 'POST',
          headers: { ...conn.headers, 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        });
        return res.json();
      };
      const listed = await rpc('tools/list');
      const names = listed.result.tools.map(x => x.name);
      t.ok('tools/list は新しい pleiad_* だけを案内し旧名を出さない',
        names.every(n => n.startsWith('pleiad_')) && !names.some(n => n.startsWith('ply_')));
      const legacyCall = await rpc('tools/call', { name: 'ply_task_list', arguments: {} });
      t.ok('tools/call は旧名 ply_task_list を受けて pleiad_task_list として実行する',
        !legacyCall.result?.isError && called[0]?.toolName === 'pleiad_task_list');
    } finally {
      conn.close();
      await new Promise(resolve => server.close(resolve));
    }
  }

  // 6. 予約名（ply_*・pleiad_* 両方。ply_shell / pleiad_shell を含む）と context-scan の旧名検出
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-legacy-names-'));
  try {
    const ply = createPlyMcp({ dataDir: path.join(tmp, 'mcp'), secrets: createSecretStore({ file: path.join(tmp, 'mcp', 'mcp-secrets.json'), cipher: plainCipher }) });
    for (const reserved of ['ply_shell', 'pleiad_shell', 'ply_context', 'pleiad_context', 'ply_agents', 'pleiad_agents', 'ply', 'pleiad']) {
      t.ok(`RESERVED_MCP_NAMES に ${reserved} が含まれる`, RESERVED_MCP_NAMES.includes(reserved));
      let err = null;
      try { await ply.save({ name: reserved, mode: 'add', value: { transport: 'http', url: 'https://mcp.example/mcp', auth: 'none' } }); } catch (e) { err = e; }
      t.ok(`createPlyMcp は予約名 ${reserved} を断る`, err?.code === 'INVALID');
    }
    const cfg = createMcpConfig({ home: path.join(tmp, 'home') });
    let cfgErr = null;
    try { await cfg.save({ scope: 'user', format: 'claude', name: 'pleiad_shell', mode: 'add', revision: (await cfg.list({ scope: 'user', format: 'claude' })).revision, value: { url: 'https://mcp.example/mcp' } }); } catch (e) { cfgErr = e; }
    t.ok('createMcpConfig も予約名 pleiad_shell を断る', Boolean(cfgErr));

    // context-scan の旧 ply_* 検出（利用者のファイルは書き換えない）
    const homeDir = path.join(tmp, 'scan-home');
    const projDir = path.join(tmp, 'scan-proj');
    await fs.mkdir(path.join(homeDir, '.claude'), { recursive: true });
    await fs.mkdir(projDir, { recursive: true });
    const claudeMd = path.join(projDir, 'CLAUDE.md');
    const original = 'Use ply_delegate and mcp__ply_computer__screenshot when needed.\n';
    await fs.writeFile(claudeMd, original, 'utf8');
    const kinds = { instruction: { sources: ['claude'], excludePaths: [] }, skill: { sources: ['claude'], excludePaths: [] }, mcp: null };
    const report = await scanContext({ cwd: projDir, plan: { user: { roots: [], kinds }, directory: { roots: [], kinds }, mcp: { disabled: [], prefer: {} }, skill: { prefer: {} } } }, { home: homeDir });
    t.ok('scanContext が利用者ファイルの旧 ply_* 参照を legacyPlyRefs に報告する',
      report.legacyPlyRefs?.length === 1
      && report.legacyPlyRefs[0].names.includes('ply_delegate')
      && report.legacyPlyRefs[0].names.includes('mcp__ply_computer__screenshot'));
    t.ok('scanContext は利用者のファイルを書き換えない', (await fs.readFile(claudeMd, 'utf8')) === original);
    t.ok('findLegacyPlyRefs は新名 pleiad_* には反応しない', findLegacyPlyRefs('Use pleiad_delegate and pleiad_context').length === 0);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }

  // 7. codemod スクリプトの冪等性と legacy-name-ok の保護
  {
    const sample = [
      'const a = process.env.AGENT_HOST_PORT;',
      'const b = process.env.AGENT_HOST_PLY_SHELL_HOLDER;',
      'const c = process.env.PLY_CONTROL_URL;',
      'const d = "mcp__ply_agents__ply_delegate";',
      'const e = "agent_host_token"; // legacy-name-ok',
      'import { x } from "./ply-mcp.mjs";',
    ].join('\n');
    const phases = new Set(['env', 'mcp', 'storage', 'imports']);
    const once = transformContent(sample, 'core/example.mjs', phases);
    const twice = transformContent(once.text, 'core/example.mjs', phases);
    t.ok('codemod 1 回目で環境変数・MCP・モジュールパスが新名へ変換され、legacy-name-ok 行は残る',
      once.changed
      && once.text.includes('PLEIAD_PORT')
      && once.text.includes('PLEIAD_TOOL_SHELL_HOLDER')
      && once.text.includes('PLEIAD_MCP_RELAY_CONTROL_URL')
      && once.text.includes('mcp__pleiad_agents__pleiad_delegate')
      && once.text.includes('"agent_host_token"; // legacy-name-ok')
      && once.text.includes('./pleiad-mcp.mjs'));
    t.ok('codemod は冪等（2 回目で変更 0）', !twice.changed && twice.text === once.text);

    const mixed = 'const a = process.env.AGENT_HOST_PORT;\r\nconst keep = 1;\nconst d = "mcp__ply_agents__ply_delegate";\r\n';
    const mixedOut = transformContent(mixed, 'core/example.mjs', phases).text;
    t.ok('codemod は行ごとの行末（LF / CRLF の混在）を保つ',
      mixedOut === 'const a = process.env.PLEIAD_PORT;\r\nconst keep = 1;\nconst d = "mcp__pleiad_agents__pleiad_delegate";\r\n');
  }
}
