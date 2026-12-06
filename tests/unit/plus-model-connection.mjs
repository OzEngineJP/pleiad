// Pleiad Plus のモデル接続（core/plus/model-connection.mjs）。
//   一覧: Plus に /v1/models が無い（404・405）ときは組み込みの一覧を出し、ほかの誤りは隠さない。Plus が一覧を返すときはそちらを使う。
//   券（料金 v2・U-1-15）: AI の料金を払うワークスペース（billing.tenantId）と使った人（billing.actorUid）を Plus へ送る。
//     切り替え後の Plus（新しい券の口）には PC の証明を付けて送り、切り替え前・古い Plus には今までと同じ口・同じ本文で付く。
import assert from 'node:assert/strict';
import { createPlusModelConnection, PlusModelError } from '../../core/plus/model-connection.mjs';
import { createPlusClient } from '../../core/plus/client.mjs';
import { startFakePlus, installFakePlusModels } from '../lib/fake-plus.mjs';
import { generateKeyPair, hostIdFor } from '../../core/remote/noise.mjs';

export const name = 'plus-model-connection';
export const title = 'Plus のモデル接続: 一覧（無ければ組み込み）、券に払うワークスペースと使った人・PC の証明を付ける、切り替え前の Plus には今までと同じ要求';

const fail = status => Object.assign(new Error(`HTTP ${status}`), { status });
const connection = request => createPlusModelConnection({ apiBase: 'https://api.example', client: { request } });
const BUILT_IN = ['qwen/qwen3.8-27b', 'deepseek/deepseek-v4.1-flash-1017', 'z-ai/glm-5.3-flash'];

const UID = 'fixture-user';
const ORG = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';
const b64url = buf => Buffer.from(buf).toString('base64url');
const claimsOf = token => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export default async function (t) {
  const calls = [];
  const builtIn = await connection(async (method, resource, options) => {
    calls.push([method, resource, options.auth]);
    throw fail(404);
  }).models();
  assert.deepEqual(calls, [['GET', '/v1/models', false]]);
  assert.deepEqual(Object.keys(builtIn), BUILT_IN);
  for (const model of Object.values(builtIn)) assert.deepEqual(model.efforts, ['low', 'medium', 'high']);
  assert.equal(builtIn['deepseek/deepseek-v4.1-flash-1017'].label, 'DeepSeek V4.1 Flash');
  assert.equal(builtIn['qwen/qwen3.8-27b'].label, 'Qwen3.8 27B');
  assert.equal(builtIn['z-ai/glm-5.3-flash'].label, 'GLM 5.3 Flash');
  t.ok('/v1/models が 404 なら組み込みの Qwen・DeepSeek V4.1 Flash・GLM 5.3 Flash を、推論の強さ low・medium・high と名前付きで出す', true);

  assert.deepEqual(Object.keys(await connection(async () => { throw fail(405); }).models()), BUILT_IN);
  t.ok('405 も組み込みの一覧', true);

  await assert.rejects(connection(async () => { throw fail(500); }).models(), /HTTP 500/);
  t.ok('500 は組み込みに逃げずに投げる', true);

  const served = await connection(async () => ({ data: [{ id: 'vendor/model-a', name: 'Model A', reasoning_efforts: ['high'] }] })).models();
  assert.deepEqual(served, { 'vendor/model-a': { name: 'Model A', label: 'Model A', efforts: ['high'] } });
  t.ok('Plus が一覧を返せば組み込みは混ぜない', true);

  // Plus API の GET /v1/models の形（料金の目安と先に試す提供元も付く）。名前と推論の強さだけを使う。
  const plusList = await connection(async () => ({
    object: 'list',
    data: [
      { id: 'vendor/model-b', object: 'model', name: 'Model B', reasoning_efforts: ['low', 'medium', 'high'],
        pricing: { unit: 'credits_per_million_tokens', input: 0.3, output: 1 }, provider_order: ['example'] },
      { id: 'vendor/model-c', object: 'model', name: 'vendor/model-c', reasoning_efforts: [],
        pricing: { unit: 'credits_per_million_tokens', input: 2, output: 4 }, provider_order: [] },
    ],
  })).models();
  assert.deepEqual(plusList, {
    'vendor/model-b': { name: 'Model B', label: 'Model B', efforts: ['low', 'medium', 'high'] },
    'vendor/model-c': { label: 'vendor/model-c', efforts: [] },
  });
  t.ok('Plus API の一覧の形（pricing・provider_order 付き）から名前と推論の強さを読む（名前が ID と同じなら ID を出す）', true);

  // ---- 券: 偽の Plus（PC の証明・新しい券の口つき）----------------------------------------------------------------
  const plus = await startFakePlus();
  try {
    plus.state.accounts[UID] = { uid: UID, status: 'plus', plan: 'plus', limits: { hosts: 3, devicesPerHost: 5 }, usage: null, sync: null };
    const runtime = { tenantId: '11111111-1111-4111-8111-111111111111', cloudHostId: '22222222-2222-4222-8222-222222222222', generation: 2, token: 'r'.repeat(43) };
    const desktopToken = plus.issueIdToken(UID);
    const pc = generateKeyPair();
    const hostId = hostIdFor(pc.publicKey);
    plus.state.hosts[hostId] = { hostId, publicKey: b64url(pc.publicKey), name: 'desk', platform: 'win32', online: true, lastSeenAt: null,
      syncPublicKey: null, createdAt: new Date().toISOString(), deviceCount: 0, uid: UID };
    const v2 = { tenants: [{ id: ORG, kind: 'organization' }], actors: ['member-2'] };
    installFakePlusModels(plus, { upstream: plus.url + '/unused', upstreamKey: 'unused', runtime, desktopToken, v2 });
    plus.state.modelTickets = true;
    const PERSONAL = runtime.tenantId;

    const real = createPlusClient({ config: { apiBase: plus.url }, getIdToken: async () => desktopToken });
    const seen = [];                 // { method, path, body }
    const inject = [];               // { path, error }: その道の次の 1 回をこの誤りで落とす
    const client = { async request(method, path, options = {}) {
      seen.push({ method, path, body: options.body });
      const at = inject.findIndex(row => row.path === path);
      if (at >= 0) throw inject.splice(at, 1)[0].error;
      return real.request(method, path, options);
    } };
    const clock = { off: 0 };
    const make = (extra = {}) => createPlusModelConnection({ apiBase: plus.url, client, now: () => Date.now() + clock.off,
      identity: async () => ({ hostId, publicKey: pc.publicKey, privateKey: pc.privateKey }), ...extra });
    const signal = () => new AbortController().signal;
    const posts = path => seen.filter(row => row.method === 'POST' && row.path === path);
    const reset = () => { seen.length = 0; v2.issued.length = 0; };
    const status = (code, status = 403) => Object.assign(new Error(code), { status, code });

    // 払う先: 何も付けない・個人 → 個人。新しい口で、PC の証明を付ける
    let conn = make();
    const personal = await conn.authorization('fixture', signal());
    assert.equal(personal.headers['x-pleiad-tenant'], PERSONAL);
    assert.equal(personal.headers['x-pleiad-model-purpose'], 'conversation');
    assert.match(personal.headers['x-request-id'], uuid);
    assert.equal(posts('/v1/model-tickets').length, 0);
    assert.equal(v2.issued.length, 1);
    assert.deepEqual(Object.keys(v2.issued[0]).sort(), ['model', 'pcProof', 'purpose', 'source', 'tenantId']);
    assert.equal(v2.issued[0].tenantId, PERSONAL);
    assert.equal(v2.issued[0].source, 'conversation');
    t.ok('払うワークスペースを付けないターンは個人の券を、新しい口で（使った人は付けない）', true);

    // PC の証明は呼んだ人とこの PC に結ばれる（他の人・他の PC の名で出せない）
    const proofClaims = claimsOf(v2.issued[0].pcProof);
    assert.equal(proofClaims.aud, 'pleiad-model-host');
    assert.equal(proofClaims.uid, UID);
    assert.equal(proofClaims.hostId, hostId);
    t.ok('PC の証明は呼んだ人の uid とこの PC の hostId に結ばれている', true);

    // 組織: 会話のワークスペースを送る。使った人は本人なら省く
    reset();
    const org = await conn.authorization('fixture', signal(), { tenantId: ORG, purpose: 'conversation', source: 'bot' });
    assert.equal(org.headers['x-pleiad-tenant'], ORG);
    assert.equal(v2.issued.length, 1);
    assert.equal(v2.issued[0].tenantId, ORG);
    assert.equal(v2.issued[0].source, 'bot');
    assert.ok(!('actorUid' in v2.issued[0]));
    assert.equal(posts('/v1/tickets/challenge').length, 0, '証明は取り置いたものを使う');
    t.ok('組織の会話は組織のワークスペースの券を取り、bot の出どころを添える（証明は使い回す）', true);

    // 使った人
    reset();
    await conn.authorization('fixture', signal(), { tenantId: ORG, actorUid: 'member-2', purpose: 'conversation', source: 'conversation' });
    assert.equal(v2.issued.at(-1).actorUid, 'member-2');
    for (const bad of [null, '', 7, {}]) {
      reset();
      await make().authorization('fixture', signal(), { tenantId: ORG, actorUid: bad, purpose: 'title', source: 'internal' });
      assert.ok(!('actorUid' in v2.issued.at(-1)));
    }
    t.ok('使った人は文字列のときだけ送る（空・数・オブジェクトは送らない）', true);

    // 用途と出どころ
    reset();
    const titled = await conn.authorization('fixture', signal(), { tenantId: PERSONAL, purpose: 'suggestions', source: 'internal' });
    assert.equal(titled.headers['x-pleiad-model-purpose'], 'suggestions');
    assert.equal(v2.issued.at(-1).purpose, 'suggestions');
    reset();
    await make().authorization('fixture', signal(), { tenantId: PERSONAL, purpose: 'conversation', source: 'forged' });
    assert.equal(v2.issued.at(-1).source, 'conversation');
    t.ok('用途は券と x-pleiad-model-purpose に同じ値で載り、知らない出どころは conversation に直す', true);

    // 券の使い回し（60 秒の券は切れる 10 秒前まで）
    conn = make();
    reset();
    const first = await conn.authorization('fixture', signal(), { tenantId: ORG, source: 'conversation' });
    const second = await conn.authorization('fixture', signal(), { tenantId: ORG, source: 'conversation' });
    assert.equal(v2.issued.length, 1);
    assert.equal(second.key, first.key);
    assert.notEqual(second.headers['x-request-id'], first.headers['x-request-id']);
    await conn.authorization('fixture', signal(), { tenantId: PERSONAL, source: 'conversation' });
    await conn.authorization('fixture', signal(), { tenantId: ORG, actorUid: 'member-2', source: 'conversation' });
    await conn.authorization('fixture', signal(), { tenantId: ORG, purpose: 'title', source: 'internal' });
    assert.equal(v2.issued.length, 4, 'ワークスペース・使った人・用途が違えば別の券');
    clock.off = v2.clockOffsetMs = 51_000;
    const refreshed = await conn.authorization('fixture', signal(), { tenantId: ORG, source: 'conversation' });
    assert.notEqual(refreshed.key, first.key);
    assert.equal(v2.issued.length, 5);
    clock.off = v2.clockOffsetMs = 0;
    t.ok('券は同じ払う先・使った人・用途・モデルの間は使い回し（要求の ID は毎回新しい）、切れる 10 秒前に取り直す', true);

    // 一覧に無いワークスペース（抜けた・外された）は別の所へ付けずに止める。一覧は 1 回だけ読み直す
    conn = make();
    reset();
    await assert.rejects(conn.authorization('fixture', signal(), { tenantId: OTHER }), error => error instanceof PlusModelError && error.code === 'workspace_unavailable');
    assert.equal(seen.filter(row => row.path === '/v1/tenants').length, 2);
    assert.equal(v2.issued.length, 0);
    await assert.rejects(conn.authorization('fixture', signal(), { tenantId: 'not-a-uuid' }), error => error.code === 'workspace_unavailable');
    t.ok('自分の一覧に無いワークスペースは、一覧を読み直しても無ければ止める（個人や別の所へ落とさない）', true);

    // 403 pc_proof: 証明を取り直して 1 回だけやり直す
    conn = make();
    reset();
    inject.push({ path: '/v1/workspace-model-tickets', error: status('pc_proof') });
    const retried = await conn.authorization('fixture', signal(), { tenantId: ORG });
    assert.equal(posts('/v1/tickets/challenge').length, 2);
    assert.equal(posts('/v1/workspace-model-tickets').length, 2);
    assert.ok(retried.key);
    conn = make();
    inject.push({ path: '/v1/workspace-model-tickets', error: status('pc_proof') }, { path: '/v1/workspace-model-tickets', error: status('pc_proof') });
    await assert.rejects(conn.authorization('fixture', signal(), { tenantId: ORG }), error => error.code === 'pc_proof');
    inject.length = 0;
    t.ok('403 pc_proof は証明を取り直して 1 回だけやり直し、二度目は投げる', true);

    // ほかの 403（メンバーでない・使った人の拒否・SSO）は古い Plus と見ず、個人へも落とさない
    for (const code of ['membership', 'actor_not_allowed', 'actor_proof_required', 'pc_not_in_workspace', 'sso_required', 'model']) {
      conn = make();
      reset();
      inject.push({ path: '/v1/workspace-model-tickets', error: status(code) });
      await assert.rejects(conn.authorization('fixture', signal(), { tenantId: ORG }), error => error.code === code);
      assert.equal(posts('/v1/model-tickets').length, 0);
      assert.equal(conn.oldPlus(), false);
    }
    inject.length = 0;
    t.ok('メンバーでない・使った人の拒否・SSO などの 403 はそのまま投げ、古い口へも個人へも落とさない', true);

    // 券の口の 400 は入力の誤り（古い Plus ではない）
    conn = make();
    inject.push({ path: '/v1/workspace-model-tickets', error: status('bad_request', 400) });
    await assert.rejects(conn.authorization('fixture', signal(), { tenantId: ORG }), error => error.status === 400);
    assert.equal(conn.oldPlus(), false);
    t.ok('券の口の 400 は古い Plus と見ない', true);

    // 古い Plus（新しい口が無い）: 個人は今までの口へ、組織は待つ。5 分は覚える
    for (const kind of ['ticket-route-404', 'proof-400']) {
      conn = make();
      reset();
      const stale = kind === 'ticket-route-404'
        ? { path: '/v1/workspace-model-tickets', error: status('not_found', 404) }
        : { path: '/v1/tickets/challenge', error: status('bad_request', 400) };
      inject.push(stale);
      const old = await conn.authorization('fixture', signal(), { tenantId: PERSONAL, purpose: 'conversation', source: 'bot' });
      assert.equal(conn.oldPlus(), true);
      assert.deepEqual(posts('/v1/model-tickets').map(row => row.body), [{ tenantId: PERSONAL, model: 'fixture', purpose: 'conversation' }]);
      assert.equal(old.headers['x-pleiad-tenant'], PERSONAL);
      assert.equal(old.headers['x-pleiad-model-purpose'], 'conversation');
      await assert.rejects(conn.authorization('fixture', signal(), { tenantId: ORG }), error => error instanceof PlusModelError && error.code === 'plus_update_waiting');
      await assert.rejects(conn.authorization('fixture', signal(), { tenantId: PERSONAL, actorUid: 'member-2' }), error => error.code === 'plus_update_waiting');
      const before = seen.length;
      await conn.authorization('fixture', signal(), { tenantId: PERSONAL });
      assert.ok(!seen.slice(before).some(row => row.path === '/v1/workspace-model-tickets' || row.path === '/v1/tickets/challenge'), '覚えている間は新しい口を叩かない');
      clock.off = v2.clockOffsetMs = 5 * 60_000 + 1000;
      reset();
      await conn.authorization('fixture', signal(), { tenantId: ORG });
      assert.equal(conn.oldPlus(), false);
      assert.equal(v2.issued.length, 1, '5 分たてば新しい口をもう一度試す');
      clock.off = v2.clockOffsetMs = 0;
    }
    t.ok('古い Plus（券の口の 404・証明の段の 400）は 5 分覚え、個人は今までの口と同じ本文で、組織・使った人が別なら待つ（plus_update_waiting）', true);

    // この PC の鍵が無い: 個人（使った人が本人）は今までの口、組織・別の人の使用は止める
    conn = make({ identity: async () => null });
    reset();
    await conn.authorization('fixture', signal(), { tenantId: PERSONAL });
    assert.deepEqual(posts('/v1/model-tickets').map(row => row.body), [{ tenantId: PERSONAL, model: 'fixture', purpose: 'conversation' }]);
    await assert.rejects(conn.authorization('fixture', signal(), { tenantId: ORG }), error => error.code === 'pc_identity_missing');
    await assert.rejects(conn.authorization('fixture', signal(), { tenantId: PERSONAL, actorUid: 'member-2' }), error => error.code === 'pc_identity_missing');
    t.ok('この PC の鍵が無いとき、個人は今までの口へ付け、組織・別の人の使用は止める', true);

    // サインインが変わったら覚えを捨てる
    conn = make();
    await conn.authorization('fixture', signal(), { tenantId: ORG });
    reset();
    conn.forget();
    await conn.authorization('fixture', signal(), { tenantId: ORG });
    assert.equal(seen.filter(row => row.path === '/v1/tenants').length, 1);
    assert.equal(posts('/v1/tickets/challenge').length, 1);
    assert.equal(v2.issued.length, 1);
    t.ok('forget() で一覧・証明・券・古い Plus の覚えを捨てる（別の人の券を使い回さない）', true);

    // クラウド: 券は今までの口。会話のワークスペースがこのホストのと違えば止める
    const cloud = createPlusModelConnection({ apiBase: plus.url, client, cloud: true, runtime });
    reset();
    const cloudAuth = await cloud.authorization('fixture', signal(), { tenantId: runtime.tenantId });
    assert.equal(cloudAuth.headers['x-pleiad-tenant'], runtime.tenantId);
    assert.equal(posts('/v1/cloud-runtime/model-tickets').length, 1);
    await cloud.authorization('fixture', signal());
    await assert.rejects(cloud.authorization('fixture', signal(), { tenantId: ORG }), error => error instanceof PlusModelError && error.code === 'workspace_mismatch');
    assert.equal(posts('/v1/cloud-runtime/model-tickets').length, 2);
    t.ok('クラウドのホストは今までの券の口を使い、別のワークスペースの会話は止める', true);

    // 切り替え前の Plus: 新しい口が無いので、今までと同じ要求が同じ順で出る
    //   今まで = GET /v1/tenants → POST /v1/model-tickets { tenantId, model, purpose: 'conversation' }（それ以外の要求・欄は無い）
    plus.state.modelTickets = false;
    for (const billing of [undefined, {}, { tenantId: null, purpose: 'conversation', source: 'conversation' },
      { tenantId: PERSONAL, purpose: 'conversation', source: 'bot' }, { tenantId: PERSONAL, purpose: 'title', source: 'internal' }]) {
      for (const identity of [async () => null, async () => ({ hostId, publicKey: pc.publicKey, privateKey: pc.privateKey })]) {
        conn = make({ identity });
        reset();
        const auth = await conn.authorization('fixture', signal(), billing);
        assert.deepEqual(posts('/v1/model-tickets').map(row => row.body), [{ tenantId: PERSONAL, model: 'fixture', purpose: 'conversation' }]);
        assert.deepEqual(Object.keys(auth.headers).sort(), ['x-pleiad-model-purpose', 'x-pleiad-tenant', 'x-request-id']);
        assert.equal(auth.headers['x-pleiad-tenant'], PERSONAL);
        assert.equal(auth.headers['x-pleiad-model-purpose'], 'conversation');
        assert.ok(!seen.some(row => row.path === '/v1/workspace-model-tickets'));
      }
    }
    t.ok('切り替え前の Plus には、払う先・用途・出どころを付けても今までと同じ要求（個人の券の口・同じ本文・同じヘッダー）で付き、払う人は変わらない', true);
  } finally {
    await plus.close();
  }
}
