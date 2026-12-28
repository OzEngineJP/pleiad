// 内部呼出し（各 backend の internalTurn）の「上限の印」を、AI によらず同じ形にする。
// 使用量の上限に当たったら error.backendLimit = { resetsAt, window } つきで投げ（ふだんのターンと同じ判定を使い回す）、
// 上限でない失敗には印を付けない。心拍はこの印で、呼んだ枠を上限の記録に載せて bot の次の候補へ進む。
// 実 CLI・実 SDK・LLM は呼ばない（Claude は SDK の query、Codex は RPC、OpenCode は一時サーバー、Grok は ACP を差し替える）。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { backend as claude, setClaudeSdkForTest } from '../../core/backends/claude.mjs';
import { backend as codex } from '../../core/backends/codex.mjs';
import { rpc } from '../../core/backends/codex-rpc.mjs';
import { backend as opencode, setOpencodeInternalServerForTest } from '../../core/backends/opencode.mjs';
import { createGrokBackend } from '../../core/backends/grok.mjs';
import { limitError, limitOf, markLimit } from '../../core/backends/limit-error.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { memoryPlaces } from '../lib/places.mjs';
import { createBrainStore } from '../../core/brain/store.mjs';
import { createPulse } from '../../core/brain/pulse.mjs';
import { normalizePulse } from '../../core/bots/store.mjs';
import { createSlotLimits } from '../../core/slot-limits.mjs';

export const name = 'internal-limit-mark';
export const title = '内部呼出しの上限の印: Claude・Codex・OpenCode が共通の印（backendLimit）で投げる・上限でない失敗には付けない・心拍が次の候補へ進む';

const MIN = 60_000;
const HOUR = 60 * MIN;
const settings = async () => ({ sources: [], effective: { disableAllHooks: true } });
const caught = async (run) => { try { await run(); } catch (e) { return e; } return null; };

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'internal-limit-mark-'));
  const savedEnv = {};
  const setEnv = (key, value) => {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key];
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  };
  let restoreSdk = () => {};
  const useSdk = (query) => { restoreSdk(); restoreSdk = setClaudeSdkForTest({ executable: () => 'claude-fake', resolveSettings: settings, query }); };
  const rpcOriginals = { request: rpc.request, attach: rpc.attach, claimOrphan: rpc.claimOrphan };
  const restoreOpencode = [];
  try {
    // ---- 共通の印: 作る・読む・足す。数でない解除時刻は null、印の無い例外は null
    const made = limitError('limit', { resetsAt: 5000, window: 'five_hour' });
    assert.deepEqual(limitOf(made), { resetsAt: 5000, window: 'five_hour' });
    assert.deepEqual(limitOf(limitError('x', { resetsAt: 'soon' })), { resetsAt: null, window: null });
    assert.equal(limitOf(new Error('plain')), null);
    assert.equal(limitOf(markLimit(Object.assign(new Error('a'), { code: 'X' }))).resetsAt, null);
    t.ok('共通の印: limitError / markLimit が { resetsAt, window } を付け、無い・読めない値は null、印の無い例外は null', true);

    // ================= Claude =================
    const resetSec = Math.floor((Date.now() + 3 * HOUR) / 1000);
    const rejected = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: resetSec, rateLimitType: 'five_hour' } };
    const refusal = (text) => ({ type: 'assistant', error: 'rate_limit', message: { content: [{ type: 'text', text }] } });

    // 断られた（rate_limit_event + assistant の error: rate_limit）: 断りの文は返事にせず、印つきで投げる。解除時刻と枠はふだんのターンと同じ読み
    useSdk(async function* () { yield rejected; yield refusal("You've hit your limit"); yield { type: 'result', is_error: true, api_error_status: 429, usage: { input_tokens: 1, output_tokens: 0 } }; });
    let err = await caught(() => claude.internalTurn({ prompt: 'p' }));
    assert.ok(err, 'Claude の上限は投げる（返事の text にしない）');
    assert.deepEqual(limitOf(err), { resetsAt: resetSec * 1000, window: 'five_hour' });
    assert.equal(err.message, "You've hit your limit");
    t.ok('Claude: 上限の断りは、解除時刻（ms）と枠つきの印で投げ、断りの文を text にしない', true);

    // 429 の result だけ（assistant の error が無い）でも印を付ける。時刻が無ければ null
    useSdk(async function* () { yield { type: 'result', is_error: true, api_error_status: 429, result: 'Too many requests' }; });
    err = await caught(() => claude.internalTurn({ prompt: 'p' }));
    assert.deepEqual(limitOf(err), { resetsAt: null, window: null });
    assert.equal(err.message, 'Too many requests');
    t.ok('Claude: 429 の result だけでも印を付ける（解除時刻が無ければ null）', true);

    // SDK が断りを見せた後に例外で終わっても、印は落とさない
    useSdk(async function* () { yield rejected; yield refusal('limit reached'); throw new Error('process exited with code 1'); });
    err = await caught(() => claude.internalTurn({ prompt: 'p' }));
    assert.equal(limitOf(err)?.resetsAt, resetSec * 1000);
    assert.equal(err.message, 'process exited with code 1');
    t.ok('Claude: 断りの後に SDK が例外で終わっても、その例外に印を付ける', true);

    // 秘密を消すために Error を作り直す接続先でも、印・code は落とさない
    useSdk(async function* () { yield rejected; yield refusal('limit key-secret-1'); yield { type: 'result', is_error: true, api_error_status: 429 }; });
    err = await caught(() => claude.internalTurn({ prompt: 'p', endpoint: { key: 'key-secret-1', baseUrl: 'http://127.0.0.1:1', roles: { main: 'm' } } }));
    assert.equal(limitOf(err)?.resetsAt, resetSec * 1000);
    assert.ok(!String(err.message).includes('key-secret-1'));
    t.ok('Claude: 接続先の秘密を消した例外にも、上限の印を残す', true);

    // rate_limit_event が rejected でなければ止まらない。返事はそのまま返す
    useSdk(async function* () {
      yield { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', resetsAt: resetSec, rateLimitType: 'five_hour' } };
      yield { type: 'assistant', message: { content: [{ type: 'text', text: '返事' }] } };
      yield { type: 'result', usage: { input_tokens: 1, output_tokens: 1 } };
    });
    assert.equal((await claude.internalTurn({ prompt: 'p' })).text, '返事');
    // 追加の使用量で走り続ける rejected（止まった印ではない）も、返事が取れていれば止めない
    useSdk(async function* () {
      yield rejected;
      yield { type: 'assistant', message: { content: [{ type: 'text', text: '続きの返事' }] } };
      yield { type: 'result', usage: { input_tokens: 1, output_tokens: 1 } };
    });
    assert.equal((await claude.internalTurn({ prompt: 'p' })).text, '続きの返事');
    t.ok('Claude: 警告・走り続ける rejected の知らせだけでは上限にしない（ふだんのターンと同じ）', true);

    // 上限でない失敗には印を付けない
    useSdk(async function* () { throw new Error('boom'); });
    err = await caught(() => claude.internalTurn({ prompt: 'p' }));
    assert.equal(err?.message, 'boom');
    assert.equal(limitOf(err), null);
    useSdk(async function* () { yield { type: 'result', is_error: true, api_error_status: 500, result: 'server error' }; });
    err = await caught(() => claude.internalTurn({ prompt: 'p' }));
    assert.equal(limitOf(err), null);
    t.ok('Claude: 上限でない失敗（例外・500）には印を付けない', true);

    // ================= Codex =================
    const handlersBox = { h: null };
    const rateReads = [];
    let turnOutcome = null;     // { notification, params }
    let sequence = 0;
    rpc.attach = (_id, h) => { handlersBox.h = h; return () => {}; };
    rpc.claimOrphan = (h) => { handlersBox.h = h; return () => {}; };
    rpc.request = async (method, params) => {
      if (method === 'config/read') return { config: {} };
      if (method === 'model/list') return { data: [] };
      if (method === 'account/rateLimits/read') {
        rateReads.push(method);
        return { rateLimits: { limitId: 'codex', primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: resetSec } } };
      }
      if (method === 'thread/start') return { thread: { id: `thread-${++sequence}` }, approvalPolicy: params.approvalPolicy, sandbox: params.sandbox };
      if (method === 'thread/resume') return { thread: { id: params.threadId } };
      if (method === 'turn/start') {
        const turnId = `turn-${++sequence}`;
        const h = handlersBox.h;
        queueMicrotask(() => {
          const { notification, params: p } = turnOutcome(turnId);
          h?.onNotification?.(notification, p);
        });
        return { turn: { id: turnId } };
      }
      return {};
    };
    const cwd = process.cwd();

    // turn/completed が failed で、上限の文: ふだんのターンと同じ failureResult（account/rateLimits/read で解除時刻と枠）の結果を印にする
    turnOutcome = (id) => ({ notification: 'turn/completed', params: { turn: { id, status: 'failed', error: { message: "You've hit your usage limit." } } } });
    err = await caught(() => codex.internalTurn({ prompt: 'p', cwd }));
    assert.equal(limitOf(err)?.resetsAt, resetSec * 1000);
    assert.ok(typeof limitOf(err)?.window === 'string' && limitOf(err).window, '枠の名前（言語によって違う）も付く');
    assert.ok(/usage limit/.test(err.message));
    assert.equal(rateReads.length, 1, '解除時刻は account/rateLimits/read（ふだんのターンと同じ）から読む');
    t.ok('Codex: turn/completed の上限の失敗は、解除時刻と枠つきの印で投げる', true);

    // error の通知（再試行しない）でも同じ
    turnOutcome = () => ({ notification: 'error', params: { willRetry: false, error: { message: 'Too many requests: rate limit exceeded' } } });
    err = await caught(() => codex.internalTurn({ prompt: 'p', cwd }));
    assert.equal(limitOf(err)?.resetsAt, resetSec * 1000);
    t.ok('Codex: error の通知（再試行しない）の上限でも、同じ印で投げる', true);

    // 上限でない失敗には印を付けず、解除時刻も読みに行かない
    rateReads.length = 0;
    turnOutcome = (id) => ({ notification: 'turn/completed', params: { turn: { id, status: 'failed', error: { message: 'internal server error' } } } });
    err = await caught(() => codex.internalTurn({ prompt: 'p', cwd }));
    assert.equal(limitOf(err), null);
    assert.ok(/internal server error/.test(err.message));
    assert.equal(rateReads.length, 0);
    t.ok('Codex: 上限でない失敗には印を付けない（解除時刻も読まない）', true);

    // ================= OpenCode =================
    const ocRoot = path.join(scratch, 'opencode');
    setEnv('PLEIAD_OPENCODE_INTERNAL_HOME', path.join(ocRoot, 'internal'));
    setEnv('PLEIAD_OPENCODE_DATA', path.join(ocRoot, 'data'));
    setEnv('XDG_CONFIG_HOME', path.join(ocRoot, 'config'));
    const fakeOpencode = (script) => () => {
      let listener = null;
      const send = (event) => setTimeout(() => listener?.(event), 0);
      const sid = { sessionID: 'ses_fake' };
      return {
        ensure: async () => {},
        begin() {},
        stop: async () => {},
        subscribe: (fn) => { listener = fn; return () => { listener = null; }; },
        onGone: () => () => {},
        request: async (method, url) => {
          if (method === 'POST' && url === '/session') return { id: 'ses_fake' };
          if (url.endsWith('/prompt_async')) { script(send, sid); return {}; }
          if (url.endsWith('/abort')) { send({ type: 'session.idle', properties: sid }); return {}; }
          return {};
        },
      };
    };
    const useOpencode = (script) => { restoreOpencode.push(setOpencodeInternalServerForTest(fakeOpencode(script))); };

    // session.error が 429（本文の resets_at）: ふだんのターンと同じ errorOf の limited / resetsAt
    const ocReset = Date.now() + 2 * HOUR;
    useOpencode((send, sid) => {
      send({ type: 'session.error', properties: { ...sid, error: { name: 'APIError', data: { message: 'quota exceeded', statusCode: 429, responseBody: JSON.stringify({ error: { code: 'usage_limit_reached', resets_at: Math.floor(ocReset / 1000) } }) } } } });
      send({ type: 'session.idle', properties: sid });
    });
    err = await caught(() => opencode.internalTurn({ prompt: 'p' }));
    assert.deepEqual(limitOf(err), { resetsAt: Math.floor(ocReset / 1000) * 1000, window: null });
    assert.equal(err.message, 'quota exceeded');
    t.ok('OpenCode: 429 / 上限のコードの session.error は、本文の resets_at つきの印で投げる', true);

    // 待っても通らない上限の再試行（session.status の retry・definite）: ターンを止めて印つきで投げる
    const retryNext = Date.now() + 90 * MIN;
    useOpencode((send, sid) => {
      send({ type: 'session.status', properties: { ...sid, status: { type: 'retry', attempt: 1, next: retryNext, message: 'Rate limit', action: { reason: 'account_rate_limit' } } } });
    });
    err = await caught(() => opencode.internalTurn({ prompt: 'p' }));
    assert.deepEqual(limitOf(err), { resetsAt: retryNext, window: null });
    t.ok('OpenCode: 待っても通らない上限の再試行は、ターンを止めて次の再試行の時刻つきの印で投げる', true);

    // 上限でない失敗（認証・5xx）には印を付けない
    useOpencode((send, sid) => {
      send({ type: 'session.error', properties: { ...sid, error: { name: 'APIError', data: { message: 'upstream down', statusCode: 503 } } } });
      send({ type: 'session.idle', properties: sid });
    });
    err = await caught(() => opencode.internalTurn({ prompt: 'p' }));
    assert.equal(err?.message, 'upstream down');
    assert.equal(limitOf(err), null);
    t.ok('OpenCode: 上限でない失敗（503）には印を付けない', true);

    // ================= Grok: 使用量の上限を見分ける判定がふだんのターンにも無いので、印は出せない（失敗は印なしのまま） =================
    const grokRoot = path.join(scratch, 'grok');
    await fs.mkdir(path.join(grokRoot, 'user'), { recursive: true });
    setEnv('PLEIAD_GROK_INTERNAL_HOME', path.join(grokRoot, 'internal'));
    setEnv('PLEIAD_GROK_HOME', path.join(grokRoot, 'user'));
    class RefusingAcp {
      constructor(options) { this.options = options; }
      async start() { return { _meta: { modelState: { currentModelId: 'grok', availableModels: [{ modelId: 'grok', _meta: { reasoningEfforts: [{ value: 'low' }] } }] } } }; }
      async call(method) {
        if (method === 'session/new') return { sessionId: 'grok-session', configOptions: [{ id: 'reasoning_effort', currentValue: 'high' }] };
        if (method === 'session/prompt') return { stopReason: 'max_tokens' };
        return {};
      }
      notify() {}
      async close() {}
    }
    const grok = createGrokBackend({ Acp: RefusingAcp, command: () => ['grok'], dataDir: scratch });
    err = await caught(() => grok.internalTurn({ prompt: 'p' }));
    assert.ok(err, 'Grok は end_turn で終わらなければ投げる');
    assert.equal(limitOf(err), null);
    t.ok('Grok: 使用量の上限を見分ける判定がふだんのターンにも無いため、失敗に印を付けない（上限として記録しない）', true);

    // ================= 心拍: 本物の Claude の internalTurn が上限の印を返したら、同じ心拍のうちに bot の次の候補へ進む =================
    let clock = new Date(2026, 9, 4, 12, 0, 0).getTime();
    const now = () => clock;
    const bot = { id: 'b_sora', name: 'ソラ', icon: '🦊', persona: '', backend: 'claude', model: '', pulse: normalizePulse({ on: true, everyMin: 10 }) };
    const bots = { list: async () => [bot], get: async () => bot };
    const channels = createChannelService({ places: memoryPlaces(), dir: path.join(scratch, 'channels'), now, listBots: bots.list });
    await channels.start();
    const brain = createBrainStore({ dataDir: scratch, now });
    const limits = createSlotLimits({ now });
    const candidates = [
      { candidate: 'claude:neon', backend: 'claude', model: 'neon', account: '', endpoint: '' },
      { candidate: 'claude@acct-2:neon', backend: 'claude', model: 'neon', account: 'acct-2', endpoint: '' },
    ];
    const heldOf = (slot) => limits.get(slot.backend, slot.model || null, slot.account);
    const botSlots = {
      next: async (_bot, { rejected: skip = {} } = {}) => {
        const target = candidates.find((c) => !skip[c.candidate] && !heldOf(c));
        if (target) return { target };
        const untils = candidates.map((c) => heldOf(c)?.until).filter(Number.isFinite);
        return { target: null, until: untils.length ? Math.min(...untils) : null };
      },
      held: (slot) => { const held = heldOf(slot); return held ? { until: held.until } : null; },
      limited: ({ resetsAt, window, ...slot }) => limits.record({ ...slot, resetsAt, window })?.until ?? null,
      passed: (slot) => limits.clear(slot.backend, slot.model || null, slot.account),
    };
    const called = [];
    let firstFails = 'limit';   // 候補 1（Claude）の失敗のしかた
    const host = {
      currentLocale: () => 'ja', store: { getPrefs: async () => ({}) }, listBackends: () => [{ id: 'claude' }],
      getBackend: () => ({ id: 'claude', capabilities: { internalCall: 'ephemeral', accounts: true }, internalTurn: async () => ({}), modes: () => ({ read: { scope: 'readonly', autonomy: 'ask' } }) }),
      resolveModel: async (_cwd, asked) => asked || 'light', resolveEffort: async () => '',
      internalCall: async ({ accountId }) => {
        called.push(accountId);
        // 候補 1 は本物の Claude の internalTurn（SDK だけ偽物）。候補 2 は返事を返す
        if (accountId === '') {
          useSdk(async function* () {
            if (firstFails === 'limit') { yield rejected; yield refusal("You've hit your limit"); yield { type: 'result', is_error: true, api_error_status: 429 }; }
            else throw new Error('boom');
          });
          return claude.internalTurn({ prompt: 'p' });
        }
        return { text: JSON.stringify({ do: 'none' }), usage: null, callId: 'next-call' };
      },
      botSlots,
    };
    const human = { kind: 'human' };
    const dispatch = { handoff: async () => ({ ok: true }) };
    const pulse = createPulse({ dataDir: scratch, brain, channels, bots, host, dispatch, clock: { now, setTimer: () => ({}), clearTimer: () => {} }, now });
    try {
      const home = await channels.create({ name: 'dev', members: [bot.id] }, human);
      await channels.post({ channelId: home.id, text: '最初の投稿' }, human);
      clock += 11 * MIN;
      const switched = await pulse.beat(bot.id);
      t.ok('心拍: 候補 1（Claude）が上限の印を返したら、同じ心拍のうちに候補 2 を呼んで判断が付く（失敗の待ちにしない）',
        called.join(',') === ',acct-2' && switched.did === 'none' && !brain.state(bot.id).failures, JSON.stringify({ called, switched }));
      t.ok('心拍: 上限を返した Claude の枠は、返った解除時刻まで止まった枠として記録される', limits.get('claude', 'neon', '')?.until === resetSec * 1000);
      called.length = 0;
      clock += 11 * MIN;
      await pulse.beat(bot.id);
      t.ok('心拍: 次の心拍は止まっている候補 1 を呼ばず、候補 2 だけを呼ぶ', called.join(',') === 'acct-2', JSON.stringify(called));

      // 上限でない失敗は、上限として記録しない（失敗の待ちに入る）
      limits.clear('claude', 'neon', '');
      called.length = 0;
      firstFails = 'boom';
      clock += 11 * MIN;
      const failed = await pulse.beat(bot.id);
      t.ok('心拍: 上限でない失敗（印なし）は、枠を上限として記録せず、次の候補へも進まない',
        !heldOf(candidates[0]) && failed.did === 'error' && called.length === 1 && (brain.state(bot.id).failures ?? 0) >= 1, JSON.stringify({ called, failed }));
    } finally {
      pulse.stop();
      brain.close();
      await channels.close();
    }
  } finally {
    restoreSdk();
    for (const restore of restoreOpencode.reverse()) restore();
    Object.assign(rpc, rpcOriginals);
    for (const [key, value] of Object.entries(savedEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
}
