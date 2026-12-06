import assert from 'node:assert/strict';
import { GrokAcp } from '../../core/backends/grok-acp.mjs';
import { DevinAcp } from '../../core/backends/devin-acp.mjs';
import { AgyAcp } from '../../core/backends/antigravity-acp.mjs';
import { acpRequestFailure, acpTurnLimit, WIRE_DETAIL } from '../../core/backends/acp-error.mjs';
import { COGNITION_VENDOR_KINDS } from '../../core/backends/devin-acp.mjs';
import { currentLocale, setLocale, t as translate } from '../../core/i18n.mjs';

export const name = 'acp-error';
export const title = 'ACP provider limits and failures retain actionable reasons (redacted, truncated) without exposing RPC data or secrets';

export default async function test(t) {
  const previousLocale = currentLocale();
  const secret = 'SYNTHETIC_ACP_SECRET';
  const cases = [
    [{ code: -32603, message: `API error (status 402 Payment Required): Grok Build usage balance exhausted ${secret}` }, 'usageExhausted'],
    [{ code: -32000, message: secret, data: { message: `insufficient_quota ${secret}` } }, 'usageExhausted'],
    [{ code: -32603, message: 'Internal error', data: `Grok Build usage balance exhausted ${secret}` }, 'usageExhausted'],
    [{ code: -32603, message: 'Internal error', data: { details: `Grok Build usage balance exhausted ${secret}` } }, 'usageExhausted'],
    [{ code: -32000, message: secret, data: { error: { message: `quota exceeded ${secret}` } } }, 'usageExhausted'],
    // 日次の有料モデル枠（実機の種別）。次の行は同じ文言だけ（種別が無いときの保険）
    [{ code: -32011, message: `Your daily usage quota has been exhausted. Visit https://app.devin.ai/settings/usage ${secret}`, data: { 'cognition.ai/errorKind': 'resource_exhausted', 'cognition.ai/retryable': true } }, 'usageExhausted'],
    [{ code: -32011, message: `Your daily usage quota has been exhausted. Visit https://app.devin.ai/settings/usage ${secret}` }, 'usageExhausted'],
    [{ code: -32000, message: `API error (status 402 Payment Required): ${secret}` }, 'paymentRequired'],
    [{ code: -32000, message: secret, data: { statusCode: 402 } }, 'paymentRequired'],
    [{ code: -32000, message: secret, data: { httpStatus: 402 } }, 'paymentRequired'],
    [{ code: -32000, message: `rate limit exceeded ${secret}` }, 'rateLimited'],
    [{ code: -32000, message: secret, data: { status: 429 } }, 'rateLimited'],
    // 種類に当たらないもの: 番号と、伏せて切った文面を付ける。形のある秘密（token=…・sk-…）は伏せ、data は丸ごとは載せない
    [{ code: -32042, message: `upstream rejected token=${secret} with sk-${'A'.repeat(24)}`, data: { token: secret } }, null, 'upstream rejected token=*** with sk-***'],
    [{ code: -32601, message: 'Method not found' }, null, 'Method not found'],
    [{ code: -32002, message: `Session not found: password=${secret}` }, null, 'Session not found: password=***'],
    [{ code: 1e21, message: 'Internal error\n  at step 2\r\n' }, null, 'Internal error at step 2'],
    [{ code: -32603, message: 'Internal error', data: { 'cognition.ai/traceId': 'tr-4f2a_9', token: secret, nested: { token: secret } } }, null, 'Internal error', { idName: 'trace ID', id: 'tr-4f2a_9' }],
    [{ code: -32603, message: 'Internal error', data: { error: { request_id: 'req_01H8' } } }, null, 'Internal error', { idName: 'request ID', id: 'req_01H8' }],
  ];
  try {
    for (const locale of ['ja', 'en']) {
      setLocale(locale);
      for (const [Client, agent] of [[GrokAcp, 'Grok'], [DevinAcp, 'Devin'], [AgyAcp, 'Antigravity']]) {
        const client = new Client({ timeoutMs: 0 });
        client.proc = { stdin: { writable: true, write() {} } };
        for (const [error, key, detail, trace] of cases) {
          const pending = client.call('session/prompt', { prompt: [{ type: 'text', text: secret }] });
          client.reader.push(Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: `pleiad-${client.nextId}`, error }) + '\n'));
          await assert.rejects(pending, result => {
            const code = Number.isSafeInteger(error.code) ? error.code : -32000;
            assert.equal(result.message, key ? translate(`acp.errors.${key}`, { agent })
              : trace ? translate('acp.errors.failedWithId', { agent, code, detail, ...trace }) : translate('acp.errors.failed', { agent, code, detail }));
            assert.equal(result.code, code);
            assert.equal(Object.hasOwn(result, 'data'), false);
            assert.equal(result.message.includes(secret), false);
            assert.equal(JSON.stringify(result).includes(secret), false);
            assert.equal(result[WIRE_DETAIL], true);
            return true;
          });
          assert.equal(client.pending.size, 0);
        }
        t.ok(`${agent} ${locale}: provider limits are localized and other failures keep a redacted reason without data`, true);
      }
    }
  } finally { setLocale(previousLocale); }

  // acpRequestFailure を直に: 秘密の形の伏せ・300 字の切り・種類の見分け・追跡用 ID の許可リスト・固定の 1 行への戻り
  try {
    setLocale('en');
    const fail = (error, options) => acpRequestFailure(error, 'Devin', 'Devin ACP request failed', options);
    const sample = {
      bearer: 'Authorization: Bearer abcdef0123456789abcdef', openai: 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUV', github: 'ghp_ABCDEFGHIJKLMNOPQRSTUV0123456789',
      query: 'https://api.example.test/v1?api_key=SYNTHETICKEY&user=1', jwt: 'eyJhbGciOi.eyJzdWIiOiIx.SflKxwRJSMeKKF2QT4',
    };
    const redacted = fail({ code: -32603, message: Object.values(sample).join(' | ') }).message;
    for (const leaked of ['abcdef0123456789abcdef', 'ABCDEFGHIJKLMNOPQRSTUV', 'SYNTHETICKEY', 'SflKxwRJSMeKKF2QT4', 'eyJzdWIiOiIx']) assert.equal(redacted.includes(leaked), false, leaked);
    assert.match(redacted, /^Devin ACP request failed \(code -32603\): /);
    t.ok('token・sk-・ghp_・URL の key・JWT の形の値は文面から伏せる', true);

    const long = fail({ code: -32603, message: 'x'.repeat(5000) }).message;
    assert.equal(long, `Devin ACP request failed (code -32603): ${'x'.repeat(300)}…`);
    assert.equal(fail({ code: -32603, message: `${'y'.repeat(295)} sk-${'B'.repeat(40)}` }).message.includes('B'.repeat(10)), false);
    t.ok('文面は 300 字で切る。途中で切れたトークンが残らないよう、伏せてから切る', true);

    const idOnly = { code: -32603, message: 'boom', data: { requestId: 'r-1', trace_id: 't-2', apiKey: 'DATA_ONLY_MARKER', details: { x: 'DATA_ONLY_MARKER' } } };
    const withId = fail(idOnly).message;
    assert.equal(withId, 'Devin ACP request failed (code -32603, request ID r-1): boom');
    assert.equal(withId.includes('DATA_ONLY_MARKER'), false);
    assert.equal(fail({ code: -32603, message: 'boom', data: { trace_id: 12345 } }).message, 'Devin ACP request failed (code -32603, trace ID 12345): boom');
    assert.equal(fail({ code: -32603, message: 'boom', data: { requestId: 'has space', traceId: `sk-${'C'.repeat(30)}`, other: 'o-1' } }).message, 'Devin ACP request failed (code -32603): boom');
    assert.equal(fail({ code: -32603, message: 'boom', data: { requestId: 'r'.repeat(200) } }).message, 'Devin ACP request failed (code -32603): boom');
    assert.equal(fail({ code: -32603, message: 'boom', data: ['requestId', 'r-1'] }).message, 'Devin ACP request failed (code -32603): boom');
    t.ok('追跡用の ID は許可したキーの短い ID だけ。data は丸ごと載せず、許可外のキー・長い値・形の合わない値は捨てる', true);

    for (const message of ['', '   \n ', null, 42, { text: 'x' }, undefined]) {
      assert.deepEqual(fail({ code: -32603, message, data: { requestId: 'r-1' } }), { message: 'Devin ACP request failed', code: -32603 });
    }
    assert.deepEqual(fail(undefined), { message: 'Devin ACP request failed', code: -32000 });
    t.ok('文面が空・文字列でないときは、今の固定の 1 行（ID だけは付けない）', true);

    // 種類の見分けと戻り値は、文面を付ける前と同じ（固定の文言だけで、届いた文面は混ぜない）
    for (const [error, key] of [
      [{ code: -32011, message: `quota has been exhausted ${secret}`, data: { requestId: 'r-1' } }, 'usageExhausted'],
      [{ code: 402, message: `pay up ${secret}`, data: { traceId: 't-1' } }, 'paymentRequired'],
      [{ code: -32000, message: `too many requests ${secret}` }, 'rateLimited'],
      [{ code: 429, message: secret }, 'rateLimited'],
    ]) {
      assert.deepEqual(fail(error), { message: translate(`acp.errors.${key}`, { agent: 'Devin' }), code: error.code });
    }
    assert.equal(fail({ code: -32000, message: secret, data: { 'cognition.ai/errorKind': 'resource_exhausted' } }, { vendorKinds: COGNITION_VENDOR_KINDS }).message, translate('acp.errors.usageExhausted', { agent: 'Devin' }));
    assert.match(fail({ code: -32000, message: 'x', data: { 'cognition.ai/errorKind': 'resource_exhausted' } }).message, /^Devin ACP request failed \(code -32000\): x$/);
    t.ok('上限・支払い・回数制限の見分けと戻り値の code は今のまま（種類に当たれば固定の文言だけ）', true);

    // Pleiad から AI のサービスへ返す答え（PC の外へ出る）には、届いたエラーの中身も onRequest が投げた文面も入れない
    const reason = `upstream said token=${secret} and stop`;
    const sent = [];
    const answering = new GrokAcp({
      timeoutMs: 0,
      onRequest: async () => { throw Object.assign(new Error(`handler ${reason}`), { code: 123456, data: { token: secret } }); },
    });
    let replied;
    const answered = new Promise(resolve => { replied = resolve; });
    answering.proc = { stdin: { writable: true, write(chunk, cb) { const frame = JSON.parse(String(chunk)); sent.push(frame); if (frame.id === 'srv-1') replied(); cb?.(); } } };
    const pending = answering.call('session/prompt', {});
    answering.reader.push(Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', id: 'srv-1', method: 'fs/read_text_file', params: { path: reason } })}\n`));
    await answered;
    answering.reader.push(Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', id: `pleiad-${answering.nextId}`, error: { code: -32603, message: reason } })}\n`));
    await assert.rejects(pending, error => error.message.includes('upstream said') && !error.message.includes(secret));
    const reply = sent.find(f => f.id === 'srv-1');
    assert.deepEqual(reply.error, { code: -32603, message: 'Grok ACP client request failed' });
    assert.equal(JSON.stringify(sent).includes(secret), false);
    assert.equal(JSON.stringify(sent).includes('upstream said'), false);
    t.ok('AI のサービスへ返す答えは固定の文と code だけ（届いたエラーの文面も onRequest の文面も入らない）', true);
  } finally { setLocale(previousLocale); }

  const now = 1_792_425_600_000;
  const retryable = { 'cognition.ai/errorKind': 'unavailable', 'cognition.ai/retryable': true };
  const rateMsg = 'Reached free model rate limit. Upgrade to Max for higher limits, or switch to a different model. Your limit will reset in 12 seconds (at 15:58 UTC). (trace ID: 0000)';
  assert.deepEqual(acpTurnLimit({ code: -32010, message: rateMsg, data: retryable }, now), { resetsAt: now + 12_000 });
  t.ok('retryable + 既知の rate limit 文言 + 相対秒数 → 受信時刻+秒数の有限 resetsAt', true);

  // 実機の文面（Issue #111。2026-10-20〜21 のログに出た形: N seconds・N second・N minute・N minutes・N hours N minutes）
  const real = (span, at) => ({ code: -32010, data: retryable,
    message: `Reached free model rate limit. Upgrade to Max for higher limits, or switch to a different model. Your limit will reset in ${span} (at ${at} UTC). (trace ID: 0000)` });
  // now は 16:00:00 UTC。併記の時刻は分に切り上がっている
  assert.deepEqual(acpTurnLimit(real('1 second', '16:01'), now), { resetsAt: now + 60_000 });
  assert.deepEqual(acpTurnLimit(real('45 seconds', '16:01'), now), { resetsAt: now + 60_000 });
  t.ok('秒の形（second・seconds）は limited。分に切り上がった併記の時刻（2 分以内）の方が遅ければそちら', true);
  assert.deepEqual(acpTurnLimit(real('1 minute', '16:01'), now), { resetsAt: now + 60_000 });
  assert.deepEqual(acpTurnLimit(real('3 minutes', '16:03'), now), { resetsAt: now + 180_000 });
  t.ok('分の形（minute・minutes）も limited で、解除の見込みを残す', true);
  assert.deepEqual(acpTurnLimit(real('10 hours 50 minutes', '02:50'), now), { resetsAt: now + (10 * 60 + 50) * 60_000 });
  assert.deepEqual(acpTurnLimit(real('2 hours, 1 minute and 5 seconds', '18:02'), now), { resetsAt: Date.UTC(2026, 9, 19, 18, 2) });
  t.ok('時と分の組み合わせ（10 hours 50 minutes）も limited（600 秒を超える見込みを捨てない）', true);
  assert.deepEqual(acpTurnLimit(real('0 seconds', '16:00'), now), { resetsAt: now + 1000 });
  t.ok('0 seconds も limited（過去の時刻にせず、少し先にする）', true);
  const timeOnly = msg => ({ code: -32010, data: retryable, message: msg });
  assert.deepEqual(acpTurnLimit(timeOnly('Reached free model rate limit. Your limit will reset at 18:01 UTC.'), now), { resetsAt: Date.UTC(2026, 9, 19, 18, 1) });
  assert.deepEqual(acpTurnLimit(timeOnly('Reached free model rate limit. Your limit will reset at 09:30 UTC.'), now), { resetsAt: Date.UTC(2026, 9, 20, 9, 30) });
  t.ok('時刻だけの形（at HH:MM UTC）も読む。今より前の時刻は翌日', true);
  assert.deepEqual(acpTurnLimit(real('12 seconds', '23:59'), now), { resetsAt: now + 12_000 });
  t.ok('相対の見込みと大きく離れた併記の時刻（時計・日付の食い違い）は採らない', true);

  assert.deepEqual(acpTurnLimit({ code: -32010, message: 'Reached free model rate limit. Your limit will reset soon.', data: retryable }, now), { resetsAt: null });
  t.ok('解除の見込みが読めない rate limit も limited（resetsAt: null。error にすると枠が止まらず、自動の振り分けが選び直す）', true);
  assert.equal(acpTurnLimit({ code: -32010, message: rateMsg, data: { 'cognition.ai/errorKind': 'unavailable' } }, now), null);
  assert.equal(acpTurnLimit({ code: -32010, message: rateMsg }, now), null);
  t.ok('provider の retryable 印が無い同じ文言は対象外', true);
  assert.equal(acpTurnLimit({ code: -32010, message: 'Internal error', data: retryable }, now), null);
  t.ok('retryable でも rate limit でない文言は対象外', true);
  const quota = { code: -32011, message: `Your daily usage quota has been exhausted. Visit https://app.devin.ai/settings/usage ${secret}`,
    data: { 'cognition.ai/errorKind': 'resource_exhausted', 'cognition.ai/retryable': true } };
  assert.deepEqual(acpTurnLimit(quota, now), { resetsAt: null });
  t.ok('日次クォータ枯渇（resource_exhausted・retryable）は時刻が無くても limited（resetsAt: null）', true);
  assert.equal(acpTurnLimit({ ...quota, data: { 'cognition.ai/errorKind': 'resource_exhausted' } }, now), null);
  assert.equal(acpTurnLimit({ ...quota, data: { 'cognition.ai/errorKind': 'resource_exhausted', 'cognition.ai/retryable': 'true' } }, now), null);
  assert.equal(acpTurnLimit({ ...quota, data: { 'cognition.ai/errorKind': 'unavailable', 'cognition.ai/retryable': true } }, now), null);
  t.ok('resource_exhausted でも retryable が真でない・文字列の "true"・種別が違うものは対象外', true);
  assert.deepEqual(acpTurnLimit({ code: -32010, message: 'reset in 99999999999999999999 seconds rate limit', data: retryable }, now), { resetsAt: now + 24 * 3600_000 });
  assert.deepEqual(acpTurnLimit({ code: -32010, message: 'rate limit reset in 3 days', data: retryable }, now), { resetsAt: now + 24 * 3600_000 });
  t.ok('桁あふれ・1 日を超える見込みは 1 日で切る（枠を何日も外さない）', true);
  assert.equal(acpTurnLimit({ code: -32010, message: rateMsg, data: retryable }, Number.NaN), null);
  assert.equal(acpTurnLimit({ code: -32010, message: rateMsg, data: { 'cognition.ai/retryable': 'true' } }, now), null);
  assert.equal(acpTurnLimit({ code: -32010, message: rateMsg, data: 'x' }, now), null);
  assert.equal(acpTurnLimit({ code: -32010, message: rateMsg, data: retryable }, 8640000000000000), null);
  assert.equal(acpTurnLimit({ code: -32010, message: rateMsg, data: retryable }, -Number.MAX_SAFE_INTEGER), null);
  const finite = acpTurnLimit({ code: -32010, message: rateMsg, data: retryable }, now);
  t.ok('無効な now・文字列の "true"・非オブジェクト data を退け、受理したものは有限の safe integer', Number.isSafeInteger(finite.resetsAt));
}
