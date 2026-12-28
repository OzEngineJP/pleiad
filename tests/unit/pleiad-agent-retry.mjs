// Plus（managed）のモデルの口の一時的な失敗（429・502・503）を、中継（relayModel）が Agent へヘッダを書く前にだけやり直す。
// Plus 自身の断り（credit_exhausted など）と、ストリームを受け始めた後の失敗はやり直さない。
// Pleiad Agent の実体（固定のモデル）を使い、Plus の口への fetch だけ差し替える
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { ADOPT_TURN_MARK } from '../../core/adopt.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startPleiadAgentFixture } from '../lib/pleiad-agent-fixture.mjs';
import { managedFailure, managedFailureBody, managedRetryWait, unmanagedOverflowFailure } from '../../core/backends/pleiad-agent-retry.mjs';

export const name = 'pleiad-agent-retry';
export const title = 'Plus のモデルの口の一時的な失敗をやり直す（429→200・502×3・credit_exhausted・ストリームの途中）';

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

export default async function (t) {
  // ---- 判断（純粋な関数）
  const wait = (status, code, retryAfterMs = null, attempt = 0) => managedRetryWait({ status, code, retryAfterMs, upstreamStatus: null }, attempt);
  t.ok('上流の 429 は Retry-After の秒だけ待つ', wait(429, 'upstream_rate_limited', 2000) === 2000);
  t.ok('Retry-After が無ければ短い待ち（回ごとに倍）', wait(502, 'upstream_error') === 1000 && wait(502, 'upstream_error', null, 1) === 2000);
  t.ok('2 回やり直したら止める', wait(503, null, null, 2) === null);
  t.ok('Retry-After が長すぎるときは待たずに失敗を返す', wait(429, 'upstream_rate_limited', 60_000) === null);
  t.ok('Plus 自身の 429（credit_exhausted・rate_limited）はやり直さない',
    wait(429, 'credit_exhausted') === null && wait(429, 'rate_limited') === null);
  t.ok('503 model_unavailable（提供元が無い）はやり直さない', wait(503, 'model_unavailable') === null);
  t.ok('400・401 はやり直さない', wait(400, null) === null && wait(401, 'unauthenticated') === null);
  const parsed = await managedFailure(json(502, { error: { code: 'upstream_error', message: 'secret-in-body sk-or-xyz', upstreamStatus: 429 } }, { 'retry-after': '2' }));
  assert.deepEqual(parsed, { status: 502, code: 'upstream_error', retryAfterMs: 2000, upstreamStatus: 429 });
  const sent = managedFailureBody(parsed);
  t.ok('Agent へ渡す本文は status・code・upstreamStatus・Retry-After だけ（本文の message は渡さない）',
    !sent.includes('secret') && JSON.parse(sent).error.code === 'upstream_error' && JSON.parse(sent).error.retryAfterSeconds === 2, sent);

  const overflow = await managedFailure(json(400, { error: { code: 'context_length_exceeded', message: 'secret-in-managed-body', upstreamStatus: 400 } }));
  const overflowSent = managedFailureBody(overflow);
  t.ok('Plus が返す context_length_exceeded は code を通し、やり直しの対象にしない',
    overflow.code === 'context_length_exceeded' && managedRetryWait(overflow, 0) === null &&
    JSON.parse(overflowSent).error.code === 'context_length_exceeded' && !overflowSent.includes('secret'), overflowSent);
  const tooLarge = await managedFailure(json(413, { error: { code: 'too_large', message: 'secret-in-plus-body' } }));
  const tooLargeSent = managedFailureBody(tooLarge);
  t.ok('Plus 自身の 413 too_large は context_length_exceeded として Agent へ渡し、やり直しの対象にしない',
    tooLarge.code === 'context_length_exceeded' && managedRetryWait(tooLarge, 0) === null &&
    JSON.parse(tooLargeSent).error.code === 'context_length_exceeded' && !tooLargeSent.includes('secret') && !tooLargeSent.includes('too_large'), tooLargeSent);

  const direct = await unmanagedOverflowFailure(json(400, { error: { message: 'maximum context length is 4 tokens; direct-secret-never-send' } }));
  const directSent = direct ? managedFailureBody(direct) : '';
  t.ok('自分の接続先の 400 は長すぎる語があるとき status と context_length_exceeded だけを Agent へ渡す',
    Boolean(direct) && assert.deepEqual(JSON.parse(directSent), { error: { status: 400, code: 'context_length_exceeded' } }) === undefined &&
    !directSent.includes('secret') && !directSent.includes('maximum context length'), directSent);
  t.ok('自分の接続先の 400 で長すぎる語が無ければ今までどおり本文を作らない',
    await unmanagedOverflowFailure(json(400, { error: { message: 'invalid request; direct-secret-never-send' } })) === null);
  t.ok('429 は長すぎる語があっても対象外',
    await unmanagedOverflowFailure(json(429, { error: { message: 'maximum context length is 4 tokens' } })) === null);
  const plain413 = await unmanagedOverflowFailure(json(413, { error: { message: 'request entity too large' } }));
  t.ok('自分の接続先の 413 は語が無くても context_length_exceeded として渡す',
    plain413?.code === 'context_length_exceeded' && JSON.parse(managedFailureBody(plain413)).error.code === 'context_length_exceeded');
  t.ok('自分の接続先の本文は決めた先頭だけを読む',
    await unmanagedOverflowFailure(new Response('x'.repeat(20 * 1024) + ' maximum context length', { status: 400 })) === null);

  const require = createRequire(import.meta.url);
  const agentOverflow = await import(pathToFileURL(path.join(path.dirname(require.resolve('pleiad-agent/cli')), 'providers/context-overflow.mjs')).href);
  const phrases = [
    ['prompt is too long: 200 tokens > 100 maximum', true],
    ['context_length_exceeded', true],
    ['request_too_large', true],
    ['maximum context length is 100 tokens', true],
    ['input is too long', true],
    ['input token count 12000 exceeds the limit', true],
    ['context window exceeded', true],
    ['exceeds the context length', true],
    ['invalid api key', false],
    ['rate limit reached', false],
    ['maximum completion length is 100 tokens', false],
  ];
  const mismatches = [];
  for (const [phrase, expected] of phrases) {
    const text = JSON.stringify({ error: { message: phrase } });
    const directCase = await unmanagedOverflowFailure(new Response(text, { status: 400 }));
    const agentError = Object.assign(new Error(`Provider request failed: 400 Bad Request\n${text}`), { status: 400 });
    if (Boolean(directCase) !== agentOverflow.isContextOverflowError(agentError) || Boolean(directCase) !== expected) mismatches.push(phrase);
  }
  t.ok('自分の接続先の 400 の語の判定は Pleiad Agent と食い違わない', mismatches.length === 0, mismatches.join(', '));

  // ---- 中継（本物の Pleiad Agent と固定のモデル。Plus の口への fetch を差し替える）
  // 強制終了タイマーの試験では、モデルの応答を試験が開けるまで待たせる（[slow-completion] を含むお題だけ）
  const slow = { active: false, invoked: null, gate: null, release: null };
  const fixture = await startPleiadAgentFixture({ token: 'retry-key', reply: async body => {
    const prompt = body.messages.at(-1)?.content;
    if (slow.active && typeof prompt === 'string' && prompt.includes('[slow-completion]')) {
      slow.invoked?.();
      await slow.gate;
      return 'slow completion';
    }
    return 'ok';
  } });
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-retry-'));
  const saved = {};
  for (const key of Object.keys(fixture.env)) saved[key] = process.env[key];
  const realFetch = globalThis.fetch;
  const url = new URL(fixture.model.baseUrl + '/chat/completions');
  let script = [];
  let calls = 0;
  globalThis.fetch = (input, init) => {
    if (String(input) !== url.href) return realFetch(input, init);
    calls++;
    const next = script.shift();
    return next ? Promise.resolve(next()) : realFetch(input, init);
  };
  const run = async (steps) => {
    script = steps;
    calls = 0;
    try { return { result: await backend.internalTurn({ prompt: 'hello', model: 'fixture', cwd: scratch }) }; }
    catch (error) { return { error }; }
  };
  let backend;
  try {
    Object.assign(process.env, fixture.env, { PLEIAD_AGENT_MODEL: '', PLEIAD_AGENT_BASE_URL: '', PLEIAD_AGENT_API_KEY: '' });
    ({ backend } = await import('../../core/backends/pleiad-agent.mjs'));
    backend.attachHost({
      pleiadAgentModelKey: async () => null,
      pleiadAgentPlus: {
        url,
        async models() { return { fixture: { label: 'Fixture', vision: false, context: 32_000 } }; },
        async authorization() { return { key: 'retry-key', headers: {} }; },
      },
    });

    const billing = { tenantId: 'org', source: 'conversation', purpose: 'conversation' };
    let restored;
    const control = { touch() { restored = control.backendCard?.()?.pleiadAgent; } };
    const source = {
      state: { marks: { [ADOPT_TURN_MARK]: 1 } }, client: new EventEmitter(),
      write() {}, release() {}, dispose() {},
      async *attach() { yield { exit: { code: 0 } }; },
    };
    await backend.adoptTurn({ sessionId: 'resume', cwd: scratch, control, source, emit() {},
      card: { held: true, pleiadAgent: { turnId: 'turn', model: 'fixture', billing } } });
    t.ok('再接続したターンも同じ組織に課金する', restored?.billing?.tenantId === billing.tenantId, JSON.stringify(restored));

    const limited = await run([() => json(429, { error: { code: 'upstream_rate_limited', message: 'busy', upstreamStatus: 429 } })]);
    t.ok('上流の 429 の次の 200 で、ターンは成功する（送ったのは 2 回）', !limited.error && (limited.result?.text ?? limited.result) === 'ok' && calls === 2,
      `${limited.error?.message} calls=${calls}`);

    const bad = () => json(502, { error: { code: 'upstream_error', upstreamStatus: 429 } }, { 'retry-after': '0' });
    const down = await run([bad, bad, bad]);
    t.ok('502 が続くと 2 回やり直して（計 3 回）失敗を返す', down.error && calls === 3 && !down.error.plusStop, `${down.error?.message} calls=${calls}`);

    const busy = () => json(429, { error: { code: 'upstream_rate_limited' } }, { 'retry-after': '0' });
    const crowded = await run([busy, busy, busy]);
    t.ok('上流の 429 で諦めても、Plus の断り（plusStop）にしない', crowded.error && calls === 3 && !crowded.error.plusStop,
      `${crowded.error?.message} calls=${calls}`);

    const credit = await run([() => json(429, { error: { code: 'credit_exhausted', message: 'used up' } }, { 'retry-after': '0' })]);
    t.ok('credit_exhausted はやり直さず、Plus の断りとして code を持ち帰る',
      credit.error?.plusStop === true && credit.error.code === 'credit_exhausted' && credit.error.status === 429 && calls === 1,
      `${credit.error?.message} code=${credit.error?.code} calls=${calls}`);

    const broken = () => {
      let sentOnce = false;
      const stream = new ReadableStream({
        pull(controller) {
          if (!sentOnce) {
            sentOnce = true;
            controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"par"}}]}\n\n'));
          } else controller.error(new Error('connection reset mid-stream'));
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    const midway = await run([broken]);
    t.ok('ストリームを受け始めた後の失敗はやり直さない（送ったのは 1 回）', midway.error && calls === 1, `${midway.error?.message} calls=${calls}`);

    // ---- 起動の待ちタイマー（Issue #1251）: 内部の呼び出しでは、complete を送る時点で外れる。
    // 外れないと、opened の来ない内部の呼び出しは 15 秒で子が止められ、長い応答が返らない。
    // 実時間で 15 秒待たない: タイマー（15000ms）を捕まえて発火を試験が握り、モデルが応答を待っている間に「期限が来た」ことにする
    const nativeSetTimeout = globalThis.setTimeout;
    const nativeClearTimeout = globalThis.clearTimeout;
    const killTimer = { fn: null, cleared: false };
    globalThis.setTimeout = (fn, ms, ...args) => {
      if (ms === 15_000 && !killTimer.fn) { killTimer.fn = fn; return killTimer; }
      return nativeSetTimeout(fn, ms, ...args);
    };
    globalThis.clearTimeout = id => {
      if (id === killTimer) { killTimer.cleared = true; return; }
      return nativeClearTimeout(id);
    };
    try {
      slow.active = true;
      slow.gate = new Promise(resolve => { slow.release = resolve; });
      const invoked = new Promise(resolve => { slow.invoked = resolve; });
      const turn = backend.internalTurn({ prompt: '[slow-completion] slow', model: 'fixture', cwd: scratch })
        .then(result => ({ result }), error => ({ error }));
      await Promise.race([invoked, new Promise((resolve, reject) =>
        nativeSetTimeout(() => reject(new Error('モデルの口に要求が届かない')), 20_000))]);
      // 応答を待っている間に起動の待ちの期限が来たことにする。外れていれば捕まえたまま発火しない（子は生きたまま）
      const clearedBeforeDeadline = killTimer.cleared;
      if (!clearedBeforeDeadline && killTimer.fn) killTimer.fn();
      slow.release();
      const slowTurn = await turn;
      t.ok('内部の呼び出しでは、complete を送る時点で起動の待ちタイマーが外れる', clearedBeforeDeadline);
      t.ok('応答が強制終了の期限を越えても、子は止められず completion を返す',
        !slowTurn.error && (slowTurn.result?.text ?? slowTurn.result) === 'slow completion',
        slowTurn.error?.message ?? JSON.stringify(slowTurn.result));
    } finally {
      globalThis.setTimeout = nativeSetTimeout;
      globalThis.clearTimeout = nativeClearTimeout;
      slow.active = false;
      slow.release?.();
    }
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await fixture.close();
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
