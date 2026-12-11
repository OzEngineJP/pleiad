// チャンネルの通話の TURN の鍵（core/plus/turn.mjs・core/ops/call.mjs）。偽の Plus（tests/lib/fake-plus.mjs の installFakePlusTurn）で、
//   取れるとき（PC の証明・個人と組織・クラウドのホスト）・期限（切れる 10 分前に取り直す・切れかけは配らない）・
//   失敗（TURN が閉じている・組織の外・証明が切れた・サインインしていない）と、合図（call.join・call.state）で画面に届く形を見る
import { createTurnCredentials, turnRequester, parseTurnReply, TURN_REFRESH_MS, TURN_USE_MS, TURN_RETRY_MS } from '../../core/plus/turn.mjs';
import { createPlusModelConnection } from '../../core/plus/model-connection.mjs';
import { createPlusClient } from '../../core/plus/client.mjs';
import { registry } from '../../core/ops/index.mjs';
import { createCallRooms } from '../../core/call/room.mjs';
import { startFakePlus, installFakePlusTurn } from '../lib/fake-plus.mjs';
import { generateKeyPair, hostIdFor } from '../../core/remote/noise.mjs';

export const name = 'plus-turn';
export const title = '通話の TURN の鍵: ホストが Plus から取り（PC の証明・クラウドの資格情報）、切れる 10 分前に取り直し、取れなければ直につなぐだけ。合図で画面に届く';

const UID = 'fixture-user';
const PERSONAL = '11111111-1111-4111-8111-111111111111';
const ORG = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';
const HUMAN = { by: 'human', via: 'ui', local: true };
const HOUR = 3_600_000;
const b64url = (buf) => Buffer.from(buf).toString('base64url');

export default async function (t) {
  const plus = await startFakePlus();
  try {
    plus.state.accounts[UID] = { uid: UID, status: 'plus', plan: 'plus', limits: { hosts: 3, devicesPerHost: 5 }, usage: null, sync: null };
    plus.state.modelTickets = true;
    const runtime = { tenantId: PERSONAL, cloudHostId: '22222222-2222-4222-8222-222222222222', generation: 2, token: 'r'.repeat(43) };
    const desktopToken = plus.issueIdToken(UID);
    const pc = generateKeyPair();
    const hostId = hostIdFor(pc.publicKey);
    plus.state.hosts[hostId] = { hostId, publicKey: b64url(pc.publicKey), name: 'desk', platform: 'win32', online: true, lastSeenAt: null,
      syncPublicKey: null, createdAt: new Date().toISOString(), deviceCount: 0, uid: UID };
    const turn = installFakePlusTurn(plus, { runtime, desktopToken, turn: { tenants: [ORG] } });
    const client = createPlusClient({ config: { apiBase: plus.url }, getIdToken: async () => desktopToken });
    const request = (...args) => client.request(...args);
    const conn = createPlusModelConnection({ apiBase: plus.url, client, log: () => {},
      identity: async () => ({ hostId, publicKey: pc.publicKey, privateKey: pc.privateKey }) });

    const clock = { off: 0 };
    const now = () => Date.now() + clock.off;
    const logs = [];
    let ready = true;
    const pcRequester = turnRequester({ runtime: {}, request, pcProof: (o) => conn.pcProof(o), personalTenant: async () => PERSONAL, ready: () => ready });
    const make = (req = pcRequester) => createTurnCredentials({ request: req, now, log: (line) => logs.push(line) });
    const issued = () => turn.issued.length;

    // ---- 取れる（PC）
    let creds = make();
    const mine = await creds.get(null);
    const server = mine?.iceServers?.[0];
    const sent = turn.issued.at(-1);
    t.ok('取れる: 個人のチャンネルは個人のワークスペースの鍵を、PC の証明を付けて取る',
      sent?.path === '/v1/workspace-turn-credentials' && sent.body.tenantId === PERSONAL && typeof sent.body.pcProof === 'string'
      && Object.keys(sent.body).sort().join() === 'pcProof,tenantId');
    t.ok('取れる: TURN の URL・期限付きの username・credential と期限を返す',
      server?.urls.some((u) => u.startsWith('turn:')) && server.username.endsWith(`:${PERSONAL}:${hostId}`) && typeof server.credential === 'string' && server.credential.length > 0
      && Date.parse(mine.expiresAt) > Date.now() + HOUR - 60_000);
    const org = await creds.get(ORG);
    t.ok('取れる: 組織のチャンネルは組織の鍵（ワークスペースごとに覚える）', org?.iceServers[0].username.includes(`:${ORG}:`) && turn.issued.at(-1).body.tenantId === ORG);
    const before = issued();
    const again = await creds.get(null);
    const peeked = creds.peek(null);
    t.ok('覚え: 新しいうちは Plus を呼ばずに同じ鍵', issued() === before && again.expiresAt === mine.expiresAt && peeked?.iceServers[0].credential === server.credential);

    // ---- 期限: 切れる 10 分前を切ったら取り直す。取り直しの間は今の鍵を配る
    turn.ttlMs = 3 * HOUR;
    clock.off = HOUR - TURN_REFRESH_MS + 60_000;
    const stale = creds.peek(null);
    const renewed = await creds.get(null);
    t.ok('期限: 切れる 10 分前を切ると裏で取り直し、その間も今の鍵を配る（取り直しは 1 回だけ）',
      stale?.expiresAt === mine.expiresAt && renewed && renewed.expiresAt !== mine.expiresAt && issued() === before + 1);
    t.ok('期限: 取り直した鍵を次から配る', creds.peek(null)?.expiresAt === renewed.expiresAt);

    // 切れかけの鍵は配らない（Plus が閉じて取り直せないまま切れかけた）
    clock.off = 0;
    turn.ttlMs = HOUR;
    creds = make();
    const short = await creds.get(null);
    turn.down = true;
    clock.off = HOUR - TURN_USE_MS + 1_000;
    const nearly = creds.peek(null);
    const gone = await creds.get(null);
    t.ok('期限: 取り直せないまま切れる 1 分前を切った鍵は配らない（null。直につなぐだけ）', short && nearly === null && gone === null);

    // ---- 失敗: TURN が閉じている（503）。1 分は聞き直さない
    clock.off = 0;
    logs.length = 0;
    creds = make();
    const down0 = issued();
    const none = await creds.get(null);
    const noneAgain = await creds.get(null);
    t.ok('失敗: TURN が閉じている（503）なら null で、1 分は聞き直さない', none === null && noneAgain === null && issued() === down0 + 1);
    t.ok('失敗: 記録は理由のコードと状態だけ（鍵・ワークスペースの id・証明を書かない）',
      logs.length === 1 && logs[0].includes('turn_unavailable 503') && !logs.some((l) => l.includes(PERSONAL) || l.includes(hostId) || l.includes('pcProof')));
    turn.down = false;
    clock.off = TURN_RETRY_MS + 1_000;
    const back = await creds.get(null);
    t.ok('失敗: 1 分たてば聞き直し、取れれば配る', back?.iceServers.length === 1 && issued() === down0 + 2);

    // 組織の外（PC がそのワークスペースに入っていない）
    clock.off = 0;
    logs.length = 0;
    const outside = await creds.get(OTHER);
    t.ok('失敗: PC が入っていないワークスペースは pc_not_in_workspace で null', outside === null && logs.some((l) => l.includes('pc_not_in_workspace 403')));

    // 証明が切れていた（PC の時計の遅れ）: 証明を取り直して 1 回だけやり直す
    const oldProof = turn.issued.at(-1).body.pcProof;
    turn.expiredProofs = new Set([oldProof]);
    creds = make();
    const p0 = issued();
    const retried = await creds.get(ORG);
    const proofs = turn.issued.slice(p0).map((row) => row.body.pcProof);
    t.ok('失敗: 証明が切れていた（pc_proof）ら証明を取り直して 1 回だけやり直す', retried && proofs.length === 2 && proofs[0] === oldProof && proofs[1] !== oldProof);
    turn.expiredProofs = null;

    // サインインしていない・Plus でない PC は Plus を呼ばず、記録もしない
    ready = false;
    logs.length = 0;
    creds = make();
    const r0 = issued();
    const signedOut = await creds.get(null);
    t.ok('失敗: Plus にサインインしていない PC は Plus を呼ばず null（直につなぐだけ。記録もしない）', signedOut === null && issued() === r0 && logs.length === 0);
    ready = true;

    // forget（サインイン・サインアウト）で覚えを捨てる
    creds = make();
    await creds.get(null);
    const f0 = issued();
    creds.forget();
    const afterForget = creds.peek(null);
    t.ok('forget: 覚えた鍵を捨てる（次の peek は null を返し、裏で取り直す）', afterForget === null);
    await creds.get(null);
    t.ok('forget: 取り直しは 1 回', issued() === f0 + 1);

    // ---- クラウドのホスト: ホストの資格情報で、自分の組織の鍵だけ
    const cloudReq = turnRequester({ runtime, request, pcProof: async () => { throw new Error('unused'); }, personalTenant: async () => null });
    creds = make(cloudReq);
    const cloud = await creds.get(null);
    const cloudSent = turn.issued.at(-1);
    t.ok('クラウド: ホストの資格情報（Bearer）で /v1/cloud-runtime/turn-credentials から取る',
      cloud?.iceServers[0].username.endsWith(`:${PERSONAL}:${runtime.cloudHostId}`) && cloudSent.path === '/v1/cloud-runtime/turn-credentials'
      && cloudSent.authorization === 'Bearer ' + runtime.token && cloudSent.body.generation === 2);
    logs.length = 0;
    const cloudOther = await creds.get(OTHER);
    t.ok('クラウド: ほかのワークスペースの鍵は取らない（workspace_mismatch）', cloudOther === null && logs.some((l) => l.includes('workspace_mismatch')));

    // ---- 返りの形
    const future = new Date(Date.now() + HOUR).toISOString();
    const ok = (servers, expiresAt = future) => parseTurnReply({ iceServers: servers, expiresAt }, Date.now()) !== null;
    t.ok('形: Plus の返りを確かめる（http の URL・鍵の無い turn・切れた期限・5 つ以上のサーバーは捨てる）',
      ok([{ urls: ['turn:a:3478'], username: 'u', credential: 'c' }]) && ok([{ urls: 'stun:a:3478' }])
      && !ok([{ urls: ['http://a'] }]) && !ok([{ urls: ['turn:a'], username: 'u' }])
      && !ok([{ urls: ['turn:a'], username: 'u', credential: 'c' }], new Date(Date.now() - 1).toISOString())
      && !ok(Array.from({ length: 5 }, () => ({ urls: ['stun:a'] }))) && !ok([]));

    // ---- 合図: call.join・call.state の返りで画面（人・/ws）にだけ鍵のまま届く（human-only・humanSecretOutput）
    const sentTo = [];
    const rooms = createCallRooms({ send: (connId, event) => sentTo.push({ connId, event }), setTimer: () => 0, clearTimer: () => {} });
    const CHANNELS = {
      c_me: { id: 'c_me', kind: 'channel', name: 'me', createdAt: 0 },
      c_org: { id: 'c_org', kind: 'channel', name: 'org', workspaceId: ORG, createdAt: 0 },
    };
    const channels = { get: async ({ channelId }) => CHANNELS[channelId] };
    creds = make();
    const deps = (connId, turnOf = creds) => ({ locale: 'ja', channels, ownerUid: () => UID, actorUid: null,
      call: { rooms, connectionId: connId, hostInstance: 'host-1', ...(turnOf ? { turn: turnOf } : {}) } });
    const joined = await registry.invoke(HUMAN, 'call.join', { channelId: 'c_org' }, deps('A'));
    const ice = joined.result?.ice;
    t.ok('合図: call.join の返りの ice に、そのチャンネルのワークスペースの鍵（username・credential。画面には伏せ字にしない）',
      joined.ok && ice?.servers[0].username.includes(`:${ORG}:`) && typeof ice.servers[0].credential === 'string' && ice.servers[0].credential.length > 8
      && !/\*/.test(ice.servers[0].credential) && ice.servers[0].urls.length === 3 && typeof ice.expiresAt === 'string');
    t.ok('合図: 鍵を返す call.join・call.state は human-only・humanSecretOutput（policy の HUMAN_ONLY の「秘密の値」）',
      ['call.join', 'call.state'].every((id) => { const op = registry.get(id); return op?.risk === 'human-only' && op.humanSecretOutput === true && op.surfaces.mcp === false && op.surfaces.cli === false; }));
    // MCP・CLI（agent）からは、在ることも見えない（NOT_FOUND）。画面以外の人の口（via が ui でない）には鍵を伏せて返す
    const agentCalls = await Promise.all(['mcp', 'cli', 'mcp-stdio'].flatMap((via) => ['call.join', 'call.state'].map((id) =>
      registry.invoke({ by: 'agent', via, sessionId: null }, id, { channelId: 'c_org' }, deps('A')))));
    const listed = ['mcp', 'cli'].flatMap((via) => registry.list({ by: 'agent', via }).map((op) => op.id));
    t.ok('合図: MCP・CLI からは call.join・call.state を呼べず、一覧にも出ない（鍵は AI に届かない）',
      agentCalls.every((r) => !r.ok && r.code === 'NOT_FOUND') && !listed.includes('call.join') && !listed.includes('call.state'));
    const notUi = await registry.invoke({ by: 'human' }, 'call.state', { channelId: 'c_org', iceExpiresAt: null }, deps('A'));
    t.ok('合図: 画面（via: ui）でない人の口には、鍵（credential）を伏せて返す', notUi.ok && notUi.result.ice?.servers[0].credential !== ice.servers[0].credential);
    const same = await registry.invoke(HUMAN, 'call.state', { channelId: 'c_org', iceExpiresAt: ice.expiresAt }, deps('A'));
    const fresh = await registry.invoke(HUMAN, 'call.state', { channelId: 'c_org', iceExpiresAt: null }, deps('A'));
    t.ok('合図: call.state は持っている鍵と同じなら ice を載せず、違えば載せる', same.ok && !('ice' in same.result) && fresh.ok && fresh.result.ice?.expiresAt === ice.expiresAt);
    turn.ttlMs = 3 * HOUR;
    clock.off = HOUR - TURN_REFRESH_MS + 60_000;
    await registry.invoke(HUMAN, 'call.state', { channelId: 'c_org', iceExpiresAt: ice.expiresAt }, deps('A'));
    await creds.get(ORG);
    const swapped = await registry.invoke(HUMAN, 'call.state', { channelId: 'c_org', iceExpiresAt: ice.expiresAt }, deps('A'));
    t.ok('合図: 取り直した後の call.state で新しい鍵を配る', swapped.ok && swapped.result.ice && swapped.result.ice.expiresAt !== ice.expiresAt);
    clock.off = 0;
    turn.ttlMs = HOUR;

    turn.down = true;
    const downCreds = make();
    const plain = await registry.invoke(HUMAN, 'call.join', { channelId: 'c_me' }, deps('B', downCreds));
    const noTurn = await registry.invoke(HUMAN, 'call.join', { channelId: 'c_me' }, deps('C', null));
    t.ok('合図: 鍵が取れない・配る口が無いホストでも入れる（ice は null。直につなぐだけ）', plain.ok && plain.result.ice === null && noTurn.ok && noTurn.result.ice === null);
    turn.down = false;
    // 満員（CALL_FULL）で断る人には、鍵を取りに行かない
    let gets = 0;
    const counting = { get: async () => { gets++; return null; }, peek: () => null };
    for (const id of ['D', 'E', 'F', 'G']) await registry.invoke(HUMAN, 'call.join', { channelId: 'c_me' }, deps(id, counting));
    const seated = gets;
    const full = await registry.invoke(HUMAN, 'call.join', { channelId: 'c_me' }, deps('H', counting));
    t.ok('合図: 満員（CALL_FULL）で断る人には鍵を取らない', seated === 4 && !full.ok && full.code === 'CALL_FULL' && gets === seated);
    rooms.close();
  } finally {
    await plus.close();
  }
}
