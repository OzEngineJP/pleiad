// Pleiad Plus のモデル接続（core/plus/model-connection.mjs）。
//   一覧: Plus に /v1/models が無い（404・405）ときは組み込みの一覧を出し、ほかの誤りは隠さない。Plus が一覧を返すときはそちらを使う。
//   券（料金 v2・U-1-15）: AI の料金を払うワークスペース（billing.tenantId）と使った人（billing.actorUid）を Plus へ送る。
//     切り替え後の Plus（新しい券の口）には PC の証明を付けて送り、切り替え前・古い Plus には今までと同じ口・同じ本文で付く。
import assert from 'node:assert/strict';
import { createPlusModelConnection, PlusModelError } from '../../core/plus/model-connection.mjs';
import { createPlusClient } from '../../core/plus/client.mjs';
import { startFakePlus, installFakePlusModels } from '../lib/fake-plus.mjs';
import { generateKeyPair, hostIdFor } from '../../core/remote/noise.mjs';
import { createActorProofStore, isActorProofRef } from '../../core/plus/actor-proofs.mjs';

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
// ターンに結び付いた証の札（本物は core/plus/actor-proofs.mjs が出す。形だけ同じ）
const REF = 'ap_AAAAAAAAAAAAAAAAAAAAAA';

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
    // relayHostId はクラウドのホストのリレーの ID（使った人の証のホスト。偽の Plus だけが読む）
    const runtime = { tenantId: '11111111-1111-4111-8111-111111111111', cloudHostId: '22222222-2222-4222-8222-222222222222', generation: 2, token: 'r'.repeat(43),
      relayHostId: 'cloud-relay-host' };
    const desktopToken = plus.issueIdToken(UID);
    const pc = generateKeyPair();
    const hostId = hostIdFor(pc.publicKey);
    plus.state.hosts[hostId] = { hostId, publicKey: b64url(pc.publicKey), name: 'desk', platform: 'win32', online: true, lastSeenAt: null,
      syncPublicKey: null, createdAt: new Date().toISOString(), deviceCount: 0, uid: UID };
    // 偽の Plus は本物と同じに、別の人の使用に「使った人の証」を求める（下で確かめる）
    const v2 = { tenants: [{ id: ORG, kind: 'organization' }], actors: ['member-2'] };
    // 使った人の証（本物は、そのメンバーがつないだときに hello で届き、core/plus/actor-proofs.mjs に覚える）。
    // 既定は、この PC・ORG の member-2 の本物の証だけを返す
    const memberProof = plus.actorProof({ uid: 'member-2', tenantId: ORG, hostId });
    const proofs = { fn: (tenantId, uid) => tenantId === ORG && uid === 'member-2' ? memberProof : null };
    // 証はターンに結び付いた札（actorProofRef）から引く。札が REF のときだけ、使った人（tenantId・uid）を添えて proofs.fn に聞く
    const asked = [];
    const byRef = (fn) => (ref, who) => { asked.push({ ref, ...who }); return ref === REF ? fn(who.tenantId, who.uid) : null; };
    installFakePlusModels(plus, { upstream: plus.url + '/unused', upstreamKey: 'unused', runtime, desktopToken, v2 });
    plus.state.modelTickets = true;
    const PERSONAL = runtime.tenantId;

    const real = createPlusClient({ config: { apiBase: plus.url }, getIdToken: async () => desktopToken });
    const seen = [];                 // { method, path, body }
    const inject = [];               // { path, error }: その道の次の 1 回をこの誤りで落とす
    const hold = { promise: null };  // 真の間、券の口の返事を止める（途中で forget() する試験）
    const client = { async request(method, path, options = {}) {
      seen.push({ method, path, body: options.body });
      const at = inject.findIndex(row => row.path === path);
      if (at >= 0) throw inject.splice(at, 1)[0].error;
      if (hold.promise && path === '/v1/workspace-model-tickets') await hold.promise;
      return real.request(method, path, options);
    } };
    const clock = { off: 0 };
    const make = (extra = {}) => createPlusModelConnection({ apiBase: plus.url, client, now: () => Date.now() + clock.off, log: () => {},
      identity: async () => ({ hostId, publicKey: pc.publicKey, privateKey: pc.privateKey }), actorProof: byRef((tenantId, uid) => proofs.fn(tenantId, uid)), ...extra });
    const signal = () => new AbortController().signal;
    const posts = path => seen.filter(row => row.method === 'POST' && row.path === path);
    const reset = () => { seen.length = 0; v2.issued.length = 0; };
    // 本物の Plus の 403 は code が forbidden・理由は message（PlusError と同じ形）。403 以外は code に入れる
    const status = (code, status = 403) => Object.assign(new Error(code), { status, code: status === 403 ? 'forbidden' : code });

    const guest = make({ client: { request: (method, path, options) => path === '/v1/tenants'
      ? { tenants: [{ id: OTHER }, { id: ORG }] } : client.request(method, path, options) } });
    const ticket = await guest.authorization('fixture', signal(), { tenantId: ORG });
    t.ok('自分の個人枠が一覧に無くても組織で使える', ticket.headers['x-pleiad-tenant'] === ORG);
    reset();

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
    await conn.authorization('fixture', signal(), { tenantId: ORG, actorUid: 'member-2', actorProofRef: REF, purpose: 'conversation', source: 'conversation' });
    assert.equal(v2.issued.at(-1).actorUid, 'member-2');
    assert.equal(v2.issued.at(-1).actorProof, memberProof, '使った人の証も付ける');
    for (const bad of [null, '', 7, {}]) {
      reset();
      await make().authorization('fixture', signal(), { tenantId: ORG, actorUid: bad, purpose: 'title', source: 'internal' });
      assert.ok(!('actorUid' in v2.issued.at(-1)));
      assert.ok(!('actorProof' in v2.issued.at(-1)));
    }
    t.ok('使った人は文字列のときだけ、その人の証と一緒に送る（空・数・オブジェクトは送らない）', true);

    // B1-3: 証はターンに結び付いた札から引く。同じ人がつないでいて証を持っていても、札の無いターン（再起動の後の続き・札の切れた続き）には
    // 付けず、Plus の actor_proof_required で止める（持ち主の分・組織の分には回さない）。前の作り（uid で今の接続の証を引く）なら通ってしまう
    {
      reset();
      asked.length = 0;
      const fresh = make();
      await fresh.authorization('fixture', signal(), { tenantId: ORG, actorUid: 'member-2', actorProofRef: REF, source: 'conversation' });
      assert.deepEqual(asked, [{ ref: REF, tenantId: ORG, uid: 'member-2' }], '札と使った人（ワークスペース・uid）を一緒に渡して証を引く');
      const issuedWithProof = v2.issued.length;
      for (const ref of [undefined, null, '', 'ap_other_ref_not_ours_000']) {
        await assert.rejects(fresh.authorization('fixture', signal(), { tenantId: ORG, actorUid: 'member-2', ...(ref === undefined ? {} : { actorProofRef: ref }), source: 'conversation' }),
          error => error instanceof PlusModelError && error.code === 'actor_proof_required', `札 ${String(ref)} のターンは止める`);
        assert.ok(!('actorProof' in v2.issued.at(-1)));
        assert.equal(v2.issued.at(-1).actorUid, 'member-2', '使った人は載せたまま（持ち主の分へ寄せない）');
      }
      assert.ok(v2.issued.length > issuedWithProof, '証付きで取った券を、札の無いターンに使い回さない（券の覚えの鍵が分かれる）');
      assert.equal(fresh.oldPlus(), false);
    }
    t.ok('B1-3: 証はターンの札から引き、札の無い・合わないメンバーのターンは、同じ人の証付きの券を使い回さず actor_proof_required で止める', true);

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
    await conn.authorization('fixture', signal(), { tenantId: ORG, actorUid: 'member-2', actorProofRef: REF, source: 'conversation' });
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
      await assert.rejects(conn.authorization('fixture', signal(), { tenantId: ORG }), error => error.code === code && error.status === 403);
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
      await assert.rejects(conn.authorization('fixture', signal(), { tenantId: PERSONAL, actorUid: 'member-2', actorProofRef: REF }), error => error.code === 'plus_update_waiting');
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

    // 外された PC（墓石）: 個人の使った人なしだけ今までの口（持ち主の個人から払う）。組織・別の人は個人へ回さず pc_removed で止める
    {
      const lines = [];
      plus.state.hostsRemoved[hostId] = true;
      try {
        conn = make({ log: line => lines.push(line) });
        reset();
        const viaOld = await conn.authorization('fixture', signal(), { tenantId: PERSONAL });
        assert.equal(viaOld.headers['x-pleiad-tenant'], PERSONAL);
        assert.deepEqual(posts('/v1/model-tickets').map(row => row.body), [{ tenantId: PERSONAL, model: 'fixture', purpose: 'conversation' }]);
        assert.equal(conn.oldPlus(), false, '外された PC は古い Plus と覚えない');
        const challenges = posts('/v1/tickets/challenge').length;
        await assert.rejects(conn.authorization('fixture', signal(), { tenantId: ORG }), error => error instanceof PlusModelError && error.code === 'pc_removed');
        await assert.rejects(conn.authorization('fixture', signal(), { tenantId: PERSONAL, actorUid: 'member-2', actorProofRef: REF }), error => error.code === 'pc_removed');
        assert.equal(posts('/v1/model-tickets').length, 1, '組織・別の人の呼びは個人の口へ回さない');
        assert.equal(posts('/v1/workspace-model-tickets').length, 0);
        assert.equal(posts('/v1/tickets/challenge').length, challenges, 'PC ごとの覚えの間は Plus に聞き直さない');
        await conn.authorization('fixture', signal(), { tenantId: PERSONAL, purpose: 'title', source: 'internal' });
        assert.equal(posts('/v1/model-tickets').length, 2, '個人は外された間も今までの口で続く');
        assert.ok(lines.some(line => line.includes('pc_removed')), '止めた理由のコードを記録に残す');
        assert.ok(lines.every(line => !line.includes(ORG) && !line.includes(PERSONAL) && !line.includes(hostId)), '記録に ID を載せない');
        // 覚えは PC ごと: 別の PC は影響を受けない
        const other = generateKeyPair();
        const otherHost = hostIdFor(other.publicKey);
        plus.state.hosts[otherHost] = { ...plus.state.hosts[hostId], hostId: otherHost, publicKey: b64url(other.publicKey) };
        const sibling = make({ identity: async () => ({ hostId: otherHost, publicKey: other.publicKey, privateKey: other.privateKey }) });
        reset();
        assert.ok((await sibling.authorization('fixture', signal(), { tenantId: ORG })).key);
        assert.equal(v2.issued.length, 1);
        delete plus.state.hosts[otherHost];
        // 証明を持っている間に外された: 予約の 403 pc_proof → 取り直しの 403 host_removed でも同じ
        plus.state.hostsRemoved[hostId] = false;
        conn = make();
        await conn.authorization('fixture', signal(), { tenantId: ORG });
        plus.state.hostsRemoved[hostId] = true;
        reset();
        await assert.rejects(conn.authorization('fixture', signal(), { tenantId: ORG, purpose: 'title', source: 'internal' }), error => error.code === 'pc_removed');
        assert.equal(posts('/v1/workspace-model-tickets').length, 1);
        assert.equal(posts('/v1/tickets/challenge').length, 1);
        assert.equal(posts('/v1/model-tickets').length, 0);
        const viaOldAgain = await conn.authorization('fixture', signal(), { tenantId: PERSONAL, purpose: 'title', source: 'internal' });
        assert.equal(viaOldAgain.headers['x-pleiad-tenant'], PERSONAL);
        assert.equal(posts('/v1/model-tickets').length, 1);
        // 覚えは 60 秒で切れる（登録し直しを拾う）
        plus.state.hostsRemoved[hostId] = false;
        clock.off = v2.clockOffsetMs = 61_000;
        reset();
        assert.ok((await conn.authorization('fixture', signal(), { tenantId: ORG, purpose: 'suggestions', source: 'internal' })).key);
        clock.off = v2.clockOffsetMs = 0;
      } finally { plus.state.hostsRemoved[hostId] = false; clock.off = v2.clockOffsetMs = 0; }
    }
    t.ok('外された PC（墓石 403 host_removed）: 個人で使った人が無い呼びだけ今までの口、組織・別の人は pc_removed で止めて個人へ回さない。古い Plus とは覚えず、PC ごとに覚える', true);

    // 登録の無い PC（証明の段の 404）: 古い Plus とは別。個人は今までの口、組織は pc_not_registered
    {
      const saved = plus.state.hosts[hostId];
      delete plus.state.hosts[hostId];
      try {
        conn = make();
        reset();
        await conn.authorization('fixture', signal(), { tenantId: PERSONAL });
        assert.equal(posts('/v1/model-tickets').length, 1);
        assert.equal(conn.oldPlus(), false, '証明の段の 404 は古い Plus の印ではない');
        await assert.rejects(conn.authorization('fixture', signal(), { tenantId: ORG }), error => error instanceof PlusModelError && error.code === 'pc_not_registered');
        assert.equal(posts('/v1/workspace-model-tickets').length, 0);
        assert.equal(posts('/v1/model-tickets').length, 1);
      } finally { plus.state.hosts[hostId] = saved; }
      // 券の口の 404 だけが古い Plus の印
      conn = make();
      inject.push({ path: '/v1/workspace-model-tickets', error: status('not_found', 404) });
      await conn.authorization('fixture', signal(), { tenantId: PERSONAL });
      assert.equal(conn.oldPlus(), true);
    }
    t.ok('証明の段の 404（PC の登録が無い）は pc_not_registered（個人は今までの口、組織は止める）。古い Plus の覚えは券の口の 404 だけ', true);

    // 払う先を読めなかったターン（billing.unavailable）は、券を取る前に止める。個人へ寄せない
    {
      const lines = [];
      conn = make({ log: line => lines.push(line) });
      reset();
      await assert.rejects(conn.authorization('fixture', signal(), { tenantId: null, unavailable: true, purpose: 'title', source: 'internal' }),
        error => error instanceof PlusModelError && error.code === 'workspace_unavailable');
      assert.equal(seen.length, 0, 'Plus へは何も送らない');
      assert.ok(lines.some(line => line.includes('workspace_unavailable')));
      const cloudConn = createPlusModelConnection({ apiBase: plus.url, client, cloud: true, runtime, log: () => {} });
      await assert.rejects(cloudConn.authorization('fixture', signal(), { unavailable: true }), error => error.code === 'workspace_unavailable');
      assert.equal(seen.length, 0);
    }
    t.ok('払う先を読めなかったターンは workspace_unavailable で、券の要求を出さずに止める（クラウドも）', true);

    // 使った人の証が無い（その人がまだつないでいない・覚えが切れた）: 証を付けずに送り、Plus の actor_proof_required で止める。古い口・個人へは落とさない
    {
      const keep = proofs.fn;
      try {
        proofs.fn = () => null;
        conn = make();
        reset();
        await assert.rejects(conn.authorization('fixture', signal(), { tenantId: ORG, actorUid: 'member-2', actorProofRef: REF }), error => error.code === 'actor_proof_required');
        assert.ok(!('actorProof' in v2.issued.at(-1)));
        assert.equal(posts('/v1/model-tickets').length, 0);
        assert.equal(conn.oldPlus(), false);
        assert.ok((await conn.authorization('fixture', signal(), { tenantId: ORG })).key, '呼んだ人本人の呼びは通る');
        // 覚えを読む関数が投げても、証なしとして送る
        proofs.fn = () => { throw new Error('store broken'); };
        await assert.rejects(make().authorization('fixture', signal(), { tenantId: ORG, actorUid: 'member-2', actorProofRef: REF }), error => error.code === 'actor_proof_required');
        // 合わない証（ほかの人・ほかのホスト・ほかのワークスペース・期限切れ・別の種類の券）は Plus が actor_proof_invalid で断る
        const pcToken = v2.issued.find(row => row.pcProof)?.pcProof;
        assert.ok(pcToken);
        const wrong = [
          plus.actorProof({ uid: 'someone-else', tenantId: ORG, hostId }),
          plus.actorProof({ uid: 'member-2', tenantId: ORG, hostId: 'another-host' }),
          plus.actorProof({ uid: 'member-2', tenantId: OTHER, hostId }),
          plus.actorProof({ uid: 'member-2', tenantId: ORG, hostId, ttlSec: -10 }),
          pcToken,
        ];
        for (const token of wrong) {
          proofs.fn = () => token;
          conn = make();
          await assert.rejects(conn.authorization('fixture', signal(), { tenantId: ORG, actorUid: 'member-2', actorProofRef: REF }),
            error => error instanceof PlusModelError && error.code === 'actor_proof_invalid');
          assert.equal(conn.oldPlus(), false);
        }
        // 本物の証で通る（合わない証の後も、古い Plus とは覚えていない）
        proofs.fn = () => memberProof;
        conn = make();
        assert.ok((await conn.authorization('fixture', signal(), { tenantId: ORG, actorUid: 'member-2', actorProofRef: REF })).key);
      } finally { proofs.fn = keep; }
    }
    t.ok('使った人の証が無ければ actor_proof_required、合わなければ actor_proof_invalid で止まる（個人へ落とさない）', true);

    // PC の時計に頼らない使い回し: Plus の expiresAt が遠くても、受け取ってから 50 秒（40 秒で取り直し）
    {
      clock.off = -30_000;                  // PC の時計が Plus より 30 秒遅れている（券の expiresAt が 90 秒先に見える）
      conn = make();
      reset();
      const early = await conn.authorization('fixture', signal(), { tenantId: ORG });
      clock.off = -30_000 + 30_000;         // 30 秒たつ: まだ使い回す
      assert.equal((await conn.authorization('fixture', signal(), { tenantId: ORG })).key, early.key);
      clock.off = -30_000 + 45_000;         // 45 秒たつ: Plus の expiresAt はまだ先に見えるが、受け取ってから 50 秒の期限が 10 秒を切る
      const late = await conn.authorization('fixture', signal(), { tenantId: ORG });
      assert.notEqual(late.key, early.key);
      assert.equal(v2.issued.length, 2);
      // チャットが 401 で断った券は使い回さない
      conn.invalidate(late.key);
      const again = await conn.authorization('fixture', signal(), { tenantId: ORG });
      assert.notEqual(again.key, late.key);
      assert.equal(v2.issued.length, 3);
      clock.off = 0;
    }
    t.ok('券の使い回しは expiresAt と「受け取ってから 50 秒」の早いほう（PC の時計が遅れていても 60 秒を超えない）。401 の券は捨てる', true);

    // PC の時計が 6 分遅れている: 証明は Plus の時計では切れているのに、PC は切れたと気づけない。Plus の 403（code forbidden・理由 pc_proof）で取り直して通る
    {
      const lines = [];
      clock.off = -6 * 60_000;
      conn = make({ log: line => lines.push(line) });
      reset();
      const before = await conn.authorization('fixture', signal(), { tenantId: PERSONAL });
      const stale = v2.issued.at(-1).pcProof;
      v2.expiredProofs = new Set([stale]);
      try {
        clock.off = -6 * 60_000 + 55_000;   // 使い回しの券は切れた。PC の時計では証明はまだ 60 分近く残っている
        const after = await conn.authorization('fixture', signal(), { tenantId: PERSONAL });
        assert.notEqual(after.key, before.key);
        assert.equal(posts('/v1/tickets/challenge').length, 2, '証明を取り直した');
        assert.equal(posts('/v1/workspace-model-tickets').length, 3, '切れた証明で 1 回断られ、新しい証明でやり直した');
        assert.notEqual(v2.issued.at(-1).pcProof, stale);
        assert.equal(posts('/v1/model-tickets').length, 0, '古い口へは回らない');
        assert.equal(conn.oldPlus(), false);
        // 組織でも同じ
        clock.off = -6 * 60_000 + 110_000;
        v2.expiredProofs = new Set([v2.issued.at(-1).pcProof]);
        assert.ok((await conn.authorization('fixture', signal(), { tenantId: ORG })).key);
        assert.equal(posts('/v1/tickets/challenge').length, 3);
      } finally { v2.expiredProofs = null; clock.off = 0; }
      assert.equal(lines.length, 0, '取り直しで通ったので、止めた記録は残らない');
    }
    t.ok('PC の時計が 6 分遅れて証明が切れた後の呼びは、Plus の 403 forbidden（理由 pc_proof）で証明を取り直して通る（個人も組織も古い口へ落ちない）', true);

    // 使い回しの鍵に出どころ（source）を含める
    conn = make();
    reset();
    await conn.authorization('fixture', signal(), { tenantId: ORG, source: 'conversation' });
    await conn.authorization('fixture', signal(), { tenantId: ORG, source: 'bot' });
    assert.deepEqual(v2.issued.map(row => row.source), ['conversation', 'bot']);
    await conn.authorization('fixture', signal(), { tenantId: ORG, purpose: 'compaction', source: 'conversation' });
    assert.equal(v2.issued.at(-1).purpose, 'compaction');
    t.ok('出どころが違えば別の券（使用量の内訳が混ざらない）。圧縮の用途 compaction もそのまま送る', true);

    // forget() と飛んでいる要求: 前のサインインの要求の結果は覚えに入れない
    {
      conn = make();
      reset();
      let release;
      hold.promise = new Promise(resolve => { release = resolve; });
      const pending = conn.authorization('fixture', signal(), { tenantId: ORG });
      for (let i = 0; i < 400 && !posts('/v1/workspace-model-tickets').length; i++) await new Promise(resolve => setTimeout(resolve, 5));
      assert.equal(posts('/v1/workspace-model-tickets').length, 1, '券の要求が飛んでいる');
      conn.forget();
      hold.promise = null;
      release();
      assert.ok((await pending).key, '飛んでいた呼び自身は券を受け取る');
      const next = await conn.authorization('fixture', signal(), { tenantId: ORG });
      assert.equal(v2.issued.length, 2, '前の世代の券は覚えに入っていない');
      assert.equal(seen.filter(row => row.path === '/v1/tenants').length, 2, '一覧も前の世代の結果を覚えない');
      assert.ok(next.key);
    }
    t.ok('forget() の後に返った前の世代の要求（券・一覧・証明）は覚えに入れない', true);

    // この PC の鍵が無い: 個人（使った人が本人）は今までの口、組織・別の人の使用は止める
    conn = make({ identity: async () => null });
    reset();
    await conn.authorization('fixture', signal(), { tenantId: PERSONAL });
    assert.deepEqual(posts('/v1/model-tickets').map(row => row.body), [{ tenantId: PERSONAL, model: 'fixture', purpose: 'conversation' }]);
    await assert.rejects(conn.authorization('fixture', signal(), { tenantId: ORG }), error => error.code === 'pc_identity_missing');
    await assert.rejects(conn.authorization('fixture', signal(), { tenantId: PERSONAL, actorUid: 'member-2', actorProofRef: REF }), error => error.code === 'pc_identity_missing');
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

    // クラウド: 共有のメンバーが始めたターンは actorUid とその人の証（ホストはクラウドのホストのリレーの ID）を載せる。オーナーのターンは載せない
    {
      const cloudProof = plus.actorProof({ uid: 'member-2', tenantId: runtime.tenantId, hostId: runtime.relayHostId });
      const cloudProofs = { fn: (tenantId, uid) => tenantId === runtime.tenantId && uid === 'member-2' ? cloudProof : null };
      const shared = createPlusModelConnection({ apiBase: plus.url, client, cloud: true, runtime, log: () => {},
        actorProof: byRef((tenantId, uid) => cloudProofs.fn(tenantId, uid)) });
      reset();
      await shared.authorization('fixture', signal(), { tenantId: runtime.tenantId, actorUid: 'member-2', actorProofRef: REF });
      await shared.authorization('fixture', signal(), { tenantId: runtime.tenantId });
      await shared.authorization('fixture', signal(), { tenantId: runtime.tenantId, actorUid: '' });
      const cloudBodies = posts('/v1/cloud-runtime/model-tickets').map(row => row.body);
      assert.equal(cloudBodies.length, 3);
      assert.equal(cloudBodies[0].actorUid, 'member-2');
      assert.equal(cloudBodies[0].actorProof, cloudProof);
      assert.ok(!Object.hasOwn(cloudBodies[1], 'actorUid') && !Object.hasOwn(cloudBodies[2], 'actorUid'));
      assert.ok(!Object.hasOwn(cloudBodies[1], 'actorProof') && !Object.hasOwn(cloudBodies[2], 'actorProof'));
      assert.deepEqual(Object.keys(cloudBodies[1]).sort(), ['cloudHostId', 'generation', 'model', 'purpose', 'source', 'tenantId']);
      // 証が無い・PC の証（ほかのホスト）のときは Plus が断る（持ち主の分へは寄せない）
      const refused = reason => error => error?.status === 403 && error.message === reason;
      cloudProofs.fn = () => null;
      await assert.rejects(shared.authorization('fixture', signal(), { tenantId: runtime.tenantId, actorUid: 'member-2', actorProofRef: REF }), refused('actor_proof_required'));
      cloudProofs.fn = () => plus.actorProof({ uid: 'member-2', tenantId: runtime.tenantId, hostId });
      await assert.rejects(shared.authorization('fixture', signal(), { tenantId: runtime.tenantId, actorUid: 'member-2', actorProofRef: REF }), refused('actor_proof_invalid'));
      // 既定（actorProof を渡さない）は証なし
      await assert.rejects(cloud.authorization('fixture', signal(), { tenantId: runtime.tenantId, actorUid: 'member-2', actorProofRef: REF }), refused('actor_proof_required'));
    }
    t.ok('クラウドのホストでも、メンバーのターンの券に actorUid とその人の証を載せ、オーナーのターン（空を含む）は今までの欄のまま', true);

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

  // 使った人の証の台帳（core/plus/actor-proofs.mjs）: 札を返し、札の持ち主（ワークスペース・uid）と使った人が合い、期限まで 1 分より長いときだけ証を返す。
  // 取り直した証は新しい札になり、前の札も期限までは使える（先に結び付いたターンはその札のまま）。台帳はメモリだけで、作り直す（再起動）と前の札は引けない
  {
    let nowMs = 1_000_000_000_000;
    const store = createActorProofStore({ now: () => nowMs, max: 2 });
    const sec = ms => Math.floor(ms / 1000);
    const a = store.put({ tenantId: ORG.toUpperCase(), uid: 'm1', token: 'a', exp: sec(nowMs) + 3600 });
    assert.ok(isActorProofRef(a), '札は ap_ と乱数');
    assert.notEqual(a, 'a', '札は証そのものではない');
    assert.equal(store.resolve(a, { tenantId: ORG, uid: 'm1' }), 'a', 'ワークスペースは大文字小文字を区別しない');
    assert.equal(store.resolve(a, { tenantId: ORG, uid: 'm2' }), null, '札の持ち主と違う人には返さない');
    assert.equal(store.resolve(a, { tenantId: OTHER, uid: 'm1' }), null, '別のワークスペースには返さない');
    assert.equal(store.resolve(a, {}), null);
    assert.equal(store.resolve('ap_' + 'B'.repeat(22), { tenantId: ORG, uid: 'm1' }), null, '知らない札は null');
    assert.equal(store.resolve('a', { tenantId: ORG, uid: 'm1' }), null, '札の形でないものは null');
    assert.equal(store.put({ tenantId: ORG, uid: 'm1', token: 'a', exp: sec(nowMs) + 3600 }), a, '同じ証をもう一度受けたら同じ札');
    const b = store.put({ tenantId: ORG, uid: 'm1', token: 'b', exp: sec(nowMs) + 7200 });
    assert.ok(isActorProofRef(b) && b !== a, '取り直した証は新しい札');
    assert.equal(store.resolve(a, { tenantId: ORG, uid: 'm1' }), 'a', '前の札も期限までは引ける');
    assert.equal(store.resolve(b, { tenantId: ORG, uid: 'm1' }), 'b');
    assert.equal(store.put({ tenantId: ORG, uid: 'm1', token: 'near', exp: sec(nowMs) + 30 }), null, '期限まで 1 分を切った証は覚えない');
    for (const bad of [{ tenantId: '', uid: 'x', token: 't', exp: 1e10 }, { tenantId: ORG, uid: 'x', token: 42, exp: 1e10 }, { tenantId: ORG, uid: 'x', token: 't', exp: NaN }, undefined]) {
      assert.equal(store.put(bad), null);
    }
    assert.equal(store.size(), 2);
    nowMs += (3600 - 60) * 1000;
    assert.equal(store.resolve(a, { tenantId: ORG, uid: 'm1' }), null, '期限まで 1 分を切った札は引けない（ターンは止まる）');
    assert.equal(store.resolve(b, { tenantId: ORG, uid: 'm1' }), 'b');
    assert.equal(store.size(), 1, '切れた札は捨てる');
    const c = store.put({ tenantId: ORG, uid: 'm2', token: 'c', exp: sec(nowMs) + 300 });
    const d = store.put({ tenantId: ORG, uid: 'm3', token: 'd', exp: sec(nowMs) + 9000 });
    assert.equal(store.size(), 2);
    assert.equal(store.resolve(c, { tenantId: ORG, uid: 'm2' }), null, '上限を越えたら期限の近いものから捨てる');
    assert.equal(store.resolve(b, { tenantId: ORG, uid: 'm1' }), 'b');
    assert.equal(store.resolve(d, { tenantId: ORG, uid: 'm3' }), 'd');
    store.clear();
    assert.equal(store.resolve(b, { tenantId: ORG, uid: 'm1' }), null);
    // ホストを起こし直した（台帳を作り直した）後は、記録に残った札では引けない
    const before = createActorProofStore({ now: () => nowMs });
    const kept = before.put({ tenantId: ORG, uid: 'm1', token: 'e', exp: sec(nowMs) + 3600 });
    const after = createActorProofStore({ now: () => nowMs });
    assert.equal(after.resolve(kept, { tenantId: ORG, uid: 'm1' }), null);
    t.ok('使った人の証の台帳: 札を返し、札の持ち主と使った人が合い期限まで 1 分より長いときだけ証を返す。取り直すと新しい札、上限・clear・作り直し（再起動）で前の札は引けない', true);
  }
}
