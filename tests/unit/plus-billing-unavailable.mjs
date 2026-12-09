// 判定・操作の判断・声の料金の払い先が読めないとき（core/plus/turn-billing.mjs の unavailable）。
// 偽の Plus の中継に 1 回も届かず止まることを、本物の呼び出し元（judgeDifficulty・askDecider・postOpenRouter）で確かめる。
// 通話の払い先（core/voice/billing.mjs）と、通話の口（core/voice/host.mjs）が送り先を引き直すことも見る。
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createApiKeys } from '../../core/api-keys.mjs';
import { createSecretStore, plainCipher } from '../../core/secret-store.mjs';
import { conversationBilling } from '../../core/plus/turn-billing.mjs';
import { createVoiceBilling } from '../../core/voice/billing.mjs';
import { createVoiceHost } from '../../core/voice/host.mjs';
import { postOpenRouter } from '../../core/voice/openrouter.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { judgeDifficulty } from '../../core/delegation-judges.mjs';
import { DEFAULT_JUDGE } from '../../core/delegation-routing.mjs';
import { askDecider } from '../../core/computer-use/decider.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';

export const name = 'plus-billing-unavailable';
export const title = '払い先が読めないときの判定・操作の判断・声は中継に届かず止まる・通話の払い先は引き直す';

const ORG = '4c2d7f94-0f6d-4f52-a193-cb3f31dfd0aa';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(10); } return fn(); }

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-billing-unavailable-'));
  const plus = await startFakePlus();
  let idTokens = 0;
  const tickets = [];
  const snap = { signedIn: true, available: true, state: 'on', uid: 'u-1', account: { status: 'plus', usage: { credits: 1 }, limits: { creditsPerMonth: 100 } } };
  const session = {
    snapshot: () => snap,
    getIdToken: async () => plus.issueIdToken('u-1', { jti: `tok-${++idTokens}` }),
    status: async () => snap,
  };
  const modelLink = {
    cloud: false, tenantId: null,
    authorization: async (model, signal, billing) => { tickets.push(billing); return { key: `ticket-${tickets.length}` }; },
    invalidate: () => {},
  };
  let server = null, host = null;
  const clients = [];
  try {
    const secrets = createSecretStore({ file: path.join(root, 'api-key-secrets.json'), cipher: plainCipher });
    const apiKeys = createApiKeys({ dataDir: root, secrets, plus: { apiBase: () => plus.url, session: () => session, model: () => modelLink } });
    await apiKeys.init();
    for (const use of ['judge:routing', 'computer:decider', 'voice']) await apiKeys.setUse(use, 'plus');

    const proxied = () => plus.state.calls.filter((c) => /^\/v[12]\/proxy\//.test(c.path)).length;
    // 3 つの用途を本物の呼び出し元で 1 回ずつ走らせる。どれも失敗してよい（見るのは中継に届いたか）
    const callAll = async (billingOf) => {
      const judged = await judgeDifficulty({ kind: 'review', task: 'x', judge: DEFAULT_JUDGE,
        endpointOf: async () => apiKeys.useEndpoint('judge:routing', await billingOf('judge')) });
      const route = await apiKeys.useRoute('computer:decider', await billingOf('computer'));
      const decided = await askDecider({ endpoint: route.endpoint, jpeg: Buffer.from('jpeg'), until: 'done' });
      const voice = await apiKeys.useEndpoint('voice', await billingOf('voice'));
      let voiceError = null;
      try { await postOpenRouter({ baseUrl: voice.baseUrl, kind: voice.kind, authorization: voice.authorization, headers: voice.headers },
        '/audio/speech', { model: 'qwen/qwen3-tts-1.7b', input: 'x' }, { headersTimeoutMs: 3000 }); }
      catch (e) { voiceError = e; }
      return { judged, decided, voiceError };
    };
    const stops = async (label, billingOf) => {
      const before = { proxy: proxied(), idTokens, tickets: tickets.length };
      const r = await callAll(billingOf);
      t.ok(`${label}: 判定・操作の判断・声のどれも中継に 1 回も届かない`, proxied() === before.proxy, `${proxied() - before.proxy} 回届いた`);
      t.ok(`${label}: 個人の ID トークンも券も取らない`, idTokens === before.idTokens && tickets.length === before.tickets);
      t.ok(`${label}: 3 つとも失敗として止まる`, r.judged.judge === 'none' && r.decided.ok === false && Boolean(r.voiceError));
    };

    // 対照: 記録があって個人の会話は、3 つとも個人の中継に届く
    const personal = (purpose) => conversationBilling(async () => ({ found: true, workspaceId: null }), 's1', { purpose });
    await callAll(personal);
    t.ok('対照（個人の会話）: 3 つとも /v1/proxy に届く', plus.state.calls.filter((c) => c.path.startsWith('/v1/proxy/')).length === 3,
      plus.state.calls.map((c) => c.path).join(' '));

    // (a) 会話の記録が読めない
    await stops('lookup が throw', (purpose) => conversationBilling(async () => { throw new Error('read failed'); }, 's1', { purpose }));
    await stops('lookup が found:false', (purpose) => conversationBilling(async () => ({ found: false, workspaceId: null }), 's1', { purpose }));

    // (b) スレッドの通話・まだ会話が無い通話の払い先が読めない
    const thread = { kind: 'thread', channelId: 'c1', threadId: 't1' };
    const newChat = { kind: 'chat', sessionId: null };
    const voiceOnly = async (label, billing) => {
      const before = { proxy: proxied(), idTokens };
      const ep = await apiKeys.useEndpoint('voice', billing);
      let error = null;
      try { await postOpenRouter({ baseUrl: ep.baseUrl, kind: ep.kind, authorization: ep.authorization, headers: ep.headers },
        '/audio/speech', { model: 'qwen/qwen3-tts-1.7b', input: 'x' }, { headersTimeoutMs: 3000 }); }
      catch (e) { error = e; }
      t.ok(`${label}: 中継に届かず、ID トークンも取らない`, billing.unavailable === true && Boolean(error) && proxied() === before.proxy && idTokens === before.idTokens);
    };
    const noSession = async () => { throw new Error('使わない'); };
    const throwing = createVoiceBilling({ sessionBilling: noSession, channelWorkspace: async () => { throw new Error('read failed'); } });
    await voiceOnly('スレッド: workspaceOf が失敗', await throwing(thread));
    await voiceOnly('スレッド: チャンネルが無い', await createVoiceBilling({ sessionBilling: noSession, channelWorkspace: async () => undefined })(thread));
    await voiceOnly('新しいチャット: 接続の作業場所が読めない', await throwing(newChat, async () => { throw new Error('read failed'); }));
    t.ok('新しいチャット: 接続の作業場所に付ける', (await throwing(newChat, async () => ORG)).tenantId === ORG);
    const bare = await throwing(newChat);
    t.ok('接続の作業場所が渡らない（設定の状態の確認など）ときは個人', bare.tenantId === null && !bare.unavailable);

    // DM の持ち主は bot に従う。bot の一覧が読めないときは個人と取り違えない
    let botsDown = false;
    const bot = { id: 'bot_0000000000000001', name: 'helper', workspaceId: ORG };
    const channels = createChannelService({ dir: path.join(root, 'channels'), listBots: async () => { if (botsDown) throw new Error('read failed'); return [bot]; } });
    const dm = await channels.createDm({ bot });
    t.ok('DM: bot の持ち主のワークスペース', (await channels.workspaceOf(dm.id)) === ORG);
    botsDown = true;
    const dmBilling = createVoiceBilling({ sessionBilling: noSession, channelWorkspace: (id) => channels.workspaceOf(id) });
    await voiceOnly('DM: bot の一覧が読めない', await dmBilling({ kind: 'thread', channelId: dm.id, threadId: 't1' }));

    // 通話の口: 送り先は引き直す。ほかの接続の作業場所を使い回さず、払い先が変わったら通話を終える
    const rows = { org: ORG, own: null };
    const voiceBilling = createVoiceBilling({
      sessionBilling: (id) => conversationBilling(async (key) => ({ found: key in rows, workspaceId: rows[key] ?? null }), id, { purpose: 'voice' }),
      channelWorkspace: async () => undefined,
    });
    let resolved = 0;
    host = createVoiceHost({
      dataDir: root,
      endpoint: async (target, workspace) => { const ep = await apiKeys.useEndpoint('voice', await voiceBilling(target, workspace)); resolved++; return ep; },
      getPrefs: async () => ({}), uiLang: () => 'ja', t: (key) => key, resolveThread: async () => null,
    });
    const workspaces = [];   // 接続ごとの作業場所（upgrade の順）
    server = http.createServer();
    server.on('upgrade', (req, socket, head) => {
      const workspaceId = workspaces.shift();
      host.upgrade(req, socket, head, { workspace: async () => workspaceId });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (workspaceId) => {
      workspaces.push(workspaceId);
      const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/voice-ws`);
      const got = [];
      ws.on('message', (data, isBinary) => { if (!isBinary) got.push(JSON.parse(data.toString())); });
      ws.on('error', () => {});
      clients.push(ws);
      await new Promise((r) => ws.once('open', r));
      ws.send(JSON.stringify({ t: 'hello', target: newChat }));
      await waitFor(() => got.some((m) => m.t === 'ready'));
      return { ws, got };
    };
    const move = async (c, sessionId) => {
      const before = resolved;
      c.ws.send(JSON.stringify({ t: 'target', target: { kind: 'chat', sessionId } }));
      await waitFor(() => resolved > before);
      await sleep(100);
    };
    const ended = (c) => c.got.find((m) => m.t === 'error' && m.fatal)?.code ?? null;

    const orgCall = await call(ORG);
    const ownCall = await call(null);
    await move(orgCall, 'org');
    await move(ownCall, 'own');
    t.ok('組織の画面の新しい通話は、できた組織の会話でも続く', ended(orgCall) === null && orgCall.ws.readyState === WebSocket.OPEN);
    t.ok('個人の画面の新しい通話は、組織の通話の払い先を使い回さない', ended(ownCall) === null && ownCall.ws.readyState === WebSocket.OPEN);
    await move(ownCall, 'missing');
    t.ok('払い先が読めない会話へ移ったら、個人と同じとみなさず通話を終える', await waitFor(() => ended(ownCall) === 'key-changed'));
    await move(orgCall, 'own');
    t.ok('払い先が変わる会話へ移ったら通話を終える', await waitFor(() => ended(orgCall) === 'key-changed'));
  } finally {
    for (const ws of clients) ws.terminate();
    await host?.close().catch(() => {});
    if (server) await new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); });
    await plus.close();
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
