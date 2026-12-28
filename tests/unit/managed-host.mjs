import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRelay } from '../../relay/server.mjs';
import { createRemoteDevice } from '../../core/remote/device.mjs';
import { createRemoteAgentService } from '../../core/remote/agent-service.mjs';
import { route } from '../../core/delegation-routing.mjs';
import { createBotStore, normalizeBot } from '../../core/bots/store.mjs';
import { createRoutineStore, normalizeRoutine } from '../../core/routines/store.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { seedPlaces } from '../lib/test-places.mjs';
import { open, sleep } from '../lib/ws-client.mjs';

export const name = 'managed-host';
export const title = '管理下ホストのバックエンド制限と利用者の PC への委譲';

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-managed-host-'));
  const secret = crypto.randomBytes(32).toString('base64url');
  const relay = createRelay({ enrollSecret: secret, trustProxy: false, logger: () => {} });
  const relayPort = (await relay.listen(0, '127.0.0.1')).port;
  const device = createRemoteDevice({ dir: path.join(dir, 'device'), app: 'test', name: 'cloud-test' });
  const cloudDir = path.join(dir, 'cloud');
  await fs.mkdir(cloudDir);
  await seedPlaces(cloudDir, async ({ places, hostId }) => {
    const bots = createBotStore({ dataDir: cloudDir, places, hostId: () => hostId });
    await bots.put(normalizeBot({ id: 'old-bot', name: 'Old Bot', backend: 'fake', mode: 'ask' }));
    await bots.put(normalizeBot({
      id: 'mixed-bot', name: 'Mixed Bot', backend: 'devin', model: 'devin-model', mode: 'default',
      routing: { levels: [{ id: 'level_1', name: '' }], tiers: { level_1: ['devin:devin-model', 'antigravity:agy-model'] }, efforts: { level_1: {} } },
    }));
    await places.of(null).write((mirror) => {
      const row = mirror.get('bot', 'mixed-bot');
      return row ? [mirror.change('bot', 'mixed-bot', { ...row.data, usualHostId: 'pc-main' })] : [];
    });
    await createRoutineStore({ dataDir: cloudDir, places, hostId: () => hostId }).put(normalizeRoutine({ id: 'old-routine', name: 'Old Routine', botId: 'old-bot', channelId: 'old-channel',
      prompt: 'echo:unexpected', trigger: { kind: 'daily', at: '09:00' }, paused: true }), null);
  });
  const pc = await startServer({ dataDir: path.join(dir, 'pc'), env: { PLEIAD_BACKENDS: 'fake' } });
  const cloud = await startServer({
    dataDir: cloudDir,
    env: { PLEIAD_KIND: 'cloud', PLEIAD_BACKENDS: 'fake,claude', PLEIAD_ROUTING_USAGE: 'off' },
    entry: path.join(ROOT, 'tests/lib/managed-host.mjs'),
    ipc: true,
    lazy: true,
  });
  const service = createRemoteAgentService({
    getDevice: async () => device,
    post: message => { if (cloud.child.connected) cloud.child.send(message, () => {}); },
  });
  cloud.child.on('message', service.handle);
  let cloudWs, pcWs;
  try {
    await cloud.ready();
    cloudWs = await open({ ...cloud, autoAllow: true });
    pcWs = await open(pc);
    const cmd = (command, args) => cloudWs.cmd(command, args);
    const invoke = (op, args) => cmd('invoke', { op, args });
    const denied = async (label, call) => {
      const error = await call.then(() => null, err => err);
      t.ok(label, error?.code === 'MANAGED_BACKEND_DENIED' && /fake|codex|claude/.test(error.message), error?.message);
    };
    t.ok('管理下ホストは環境変数の登録候補を無視し、画面に Pleiad Agent だけを返す',
      (await cmd('backends')).map(b => b.id).join() === 'pleiad-agent'
      && (await cmd('onboardingStatus')).agents.map(b => b.id).join() === 'pleiad-agent');
    t.ok('管理下ホストだけが、初回案内を省くよう画面に伝える',
      (await cmd('onboardingStatus')).skipOnboarding === true
      && (await pcWs.cmd('onboardingStatus')).skipOnboarding === undefined);
    t.ok('印の無い PC は従来どおり指定されたバックエンドで会話を作れる',
      (await pcWs.cmd('backends')).map(b => b.id).join() === 'fake'
      && Boolean((await pcWs.cmd('newSession', { backend: 'fake', cwd: ROOT })).sessionId));
    const endpoints = await cmd('compatEndpoints', { agent: 'pleiad-agent' });
    t.ok('管理下ホストでは ChatGPT プランの接続先が出ない',
      endpoints.endpoints.every(e => e.kind !== 'chatgpt-plan'));
    const chatGptRun = await cmd('runTurn', {
      backend: 'pleiad-agent', cwd: ROOT, endpoint: 'chatgpt-' + 'a'.repeat(32), prompt: 'must not run',
    }).then(() => null, error => error);
    t.ok('管理下ホストで保存済みの ChatGPT プランを指定しても実行を拒否する', Boolean(chatGptRun), chatGptRun?.message);
    const made = await cmd('newSession', { backend: 'pleiad-agent', cwd: ROOT });
    t.ok('管理下ホストは Pleiad Agent で会話を作れる', Boolean(made.sessionId));
    await denied('起動後に環境変数を消しても会話の作成を拒む', cmd('newSession', { backend: 'fake', cwd: ROOT }));
    await denied('runTurn で他社バックエンドを指定できない', cmd('runTurn', { backend: 'fake', cwd: ROOT, prompt: 'echo:unexpected' }));
    await denied('保存済みの他社バックエンドの会話を再開できない', cmd('resume', { sessionId: 'managed-test-old-session' }));
    await denied('会話を他社バックエンドへ引き継げない', cmd('switchBackend', { sessionId: made.sessionId, backend: 'fake' }));
    await denied('設定の既定を他社バックエンドに変更できない', cmd('setPref', { key: 'backend', value: 'fake' }));
    await denied('委譲ルーティングに他社バックエンドを追加できない', cmd('setDelegationRouting', { settings: { tiers: { t1: ['fake:fake-model'] } } }));
    const routing = await cmd('setDelegationRouting', { settings: { enabled: false } });
    t.ok('委譲ルーティングの画面から他社候補を除き、どの段も空にせず設定の更新はできる',
      Object.values(routing.settings.tiers).every(candidates => candidates.length > 0 && candidates.every(candidate => candidate.startsWith('pleiad-agent:'))));
    // 段が空でなく、使用量の記録が無い Pleiad Agent でも実際に選べる（空の段のままだと「利用可能なターゲットがありません」になる）
    const pickedFor = kind => route({ kind, settings: routing.settings, usage: { 'pleiad-agent': { available: true, checkedAt: null, windows: [], models: {}, accountModels: {}, freeModels: {}, accountable: false } } }).routing?.target;
    t.ok('管理下ホストの自動委譲は Pleiad Agent を選べる（候補が空にならない）',
      Object.keys(routing.settings.table).every(kind => pickedFor(kind)?.backend === 'pleiad-agent'));
    await denied('保存済みの他社バックエンドを使うルーティンを起動できない', invoke('routines.run', { routineId: 'old-routine' }));
    await denied('試しの実行も他社バックエンドを拒む', invoke('routines.run', { routineId: 'old-routine', dryRun: true }));
    await denied('操作の直接呼び出しでも他社バックエンドを拒む', invoke('agents.models', { backend: 'fake' }));
    await denied('他社バックエンドの MCP 設定を読めない', cmd('listMcpConfig', { format: 'codex', scope: 'user' }));
    await denied('他社バックエンドの MCP 設定を取り込めない', invoke('mcp.import', { items: [{ format: 'codex', scope: 'user', name: 'test' }] }));
    await denied('他社 CLI のログインを起動できない', cmd('claudeLoginStart', { kind: 'claude', name: 'Blocked' }));
    await invoke('bots.setHost', { botId: 'mixed-bot', own: true });
    const mixedView = await invoke('bots.routing', { botId: 'mixed-bot' });
    const mixedIds = Object.values(mixedView.settings.tiers).flat();
    t.ok('クラウドで他社候補の bot を専用にすると、候補は Pleiad Agent だけになる',
      mixedIds.length > 0 && mixedIds.every(candidate => candidate.startsWith('pleiad-agent:')), mixedIds.join());
    // クラウドのホストは使用量の見回りを止めて配る。来ない読み取りを待たせると、画面の候補の状態が読み込み中のままになる
    t.ok('使用量を読まないホストの bot の並びは、読み込み中にせず使える候補として返す',
      mixedView.usageRead === true && mixedView.candidates.length > 0 && mixedView.candidates.every(c => c.usable),
      JSON.stringify({ usageRead: mixedView.usageRead, candidates: mixedView.candidates.map(c => [c.candidate, c.usable, c.reason]) }));
    const pickSettings = source => structuredClone({ levels: source.levels, tiers: source.tiers, efforts: source.efforts, ...(source.contexts ? { contexts: source.contexts } : {}) });
    const added = pickSettings(mixedView.settings);
    const level = added.levels.find(({ id }) => added.tiers[id]?.length)?.id;
    added.tiers[level] = [...added.tiers[level], 'pleiad-agent:example/other-model'];
    const saved = await invoke('bots.setRouting', { botId: 'mixed-bot', settings: added, version: mixedView.version });
    t.ok('Pleiad Agent の別のモデルを足した保存が通る', saved.routingVersion && saved.routingVersion !== mixedView.version);
    const removed = pickSettings(mixedView.settings);
    removed.tiers[level] = [...removed.tiers[level], 'pleiad-agent:example/other-model'];
    removed.tiers[level].splice(0, 1);
    const savedAgain = await invoke('bots.setRouting', { botId: 'mixed-bot', settings: removed, version: saved.routingVersion });
    t.ok('候補を 1 つ外した保存も通る', Boolean(savedAgain.routingVersion));
    const delegate = async args => {
      const r = await cloudWs.runTurn({
        backend: 'pleiad-agent', cwd: ROOT,
        prompt: 'ply:' + JSON.stringify({ name: 'pleiad_delegate', arguments: { kind: 'mechanical', task: 'echo:MANAGED_PC', ...args } }),
      }, { ms: 30_000 });
      return r.events.findLast(e => e.type === 'tool.result');
    };
    const local = await delegate({ backend: 'fake' });
    t.ok('MCP のローカル委譲は他社バックエンドを理由つきで拒む', local?.isError && /fake/.test(local.text), local?.text);
    const missing = await delegate({ host: 'missing-pc', backend: 'fake' });
    t.ok('条件に合うペアリング済み PC がない理由を返す', missing?.isError && /missing-pc/.test(missing.text), missing?.text);

    const settings = { relayUrl: `http://127.0.0.1:${relayPort}`, enrollSecret: secret, enabled: true };
    const pair = async (ws, dev, hostName) => {
      const from = ws.mark();
      await ws.cmd('setRemoteSettings', { ...settings, hostName });
      await ws.waitFor(e => e.type === 'remoteStatus' && e.status.connection.state === 'connected', { from, ms: 10_000 });
      const offer = await ws.cmd('remotePairingStart');
      const pending = dev.pair(offer.payload);
      const req = await ws.waitFor(e => e.type === 'remotePairing' && e.phase === 'request', { from, ms: 10_000 });
      await ws.cmd('remotePairingApprove', { id: req.request.id });
      return pending;
    };
    await pair(pcWs, device, 'managed-test-pc');
    await service.refresh();
    const repeat = async fn => {
      const end = Date.now() + 20_000;
      do { const value = await fn(); if (value) return value; await sleep(150); } while (Date.now() < end);
      return null;
    };
    t.ok('ランナーを介して利用者の PC に到達できる', Boolean(await repeat(async () => {
      const result = await delegate({ host: 'managed-test-pc', backend: 'fake' });
      return !result?.isError && JSON.parse(result?.text ?? 'null')?.taskId;
    })));
    const completed = await repeat(async () => (await pcWs.cmd('agentTasks')).find(row => row.status === 'completed' && row.result === 'MANAGED_PC'));
    t.ok('他社バックエンドを使う作業は PC 上で完了し、クラウドに結果が届く',
      Boolean(completed && await repeat(async () => (await cmd('agentTasks')).find(row => row.taskId === completed.taskId && row.result === 'MANAGED_PC'))));
    const unsupported = await delegate({ host: 'managed-test-pc', backend: 'codex' });
    t.ok('PC に指定のバックエンドが登録されていない理由を返す',
      unsupported?.isError && /バックエンド|backend/.test(unsupported.text), unsupported?.text);

    const inbound = createRemoteDevice({ dir: path.join(dir, 'inbound'), app: 'test', name: 'inbound-test' });
    try {
      const { hostId } = await pair(cloudWs, inbound, 'managed-test-cloud');
      await inbound.agentSync();
      const agent = await repeat(() => inbound.agent(hostId)?.usable && inbound.agent(hostId));
      if (!agent) throw new Error('クラウドへの委譲の接続が開かなかった');
      const requester = { sessionId: 'source-session', mode: { scope: 'workspace', autonomy: 'ask', enforced: true }, locale: 'en' };
      await denied('リモートの委譲を受け入れる入口も他社バックエンドを理由つきで拒む',
        agent.request('delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:unexpected' }, requester));
    } finally {
      await inbound.closeAll();
    }
  } finally {
    cloudWs?.close();
    pcWs?.close();
    service.close();
    await device.closeAll();
    await Promise.all([cloud.stop(), pc.stop()]);
    await relay.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
