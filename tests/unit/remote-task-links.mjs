// タスクから会話を始める口（core/remote/task-links.mjs）の本人確認と券の取り方。
// PC: Plus にログインした利用者と、登録した PC の id。クラウドのホスト: この起動の利用者・ワークスペースと、自分の中継の id。
// 他人・別のホスト・別のワークスペース・設定の欠けたクラウドのホストは、券を頼む前に断る。
import { cloudTaskLinkAccess, createTaskLinkHandler } from '../../core/remote/task-links.mjs';

export const name = 'remote-task-links';
export const title = 'タスクの会話: PC とクラウドのホストの本人確認（他人・別のホスト・別のワークスペースを断る）と券の頼み先';

const UID = 'user-1';
const TENANT = '07e2684e-5f8e-4a90-831a-2f63cc0d9823';
const OTHER_TENANT = '1578ef5a-fc6c-4aee-bc55-c3eeb486f724';
const CLOUD_HOST = '9b1f7a52-3c1d-4a7e-8f0e-2d4b6c8a0e11';
const RELAY_ID = 'relay-host-a';
const TOKEN = 'A'.repeat(43);
const runtime = { uid: UID, tenantId: TENANT, cloudHostId: CLOUD_HOST, generation: 3, token: TOKEN };
const requestId = () => crypto.randomUUID();

function harness({ identity, access, reply = { agent: 'fake', openRef: null, token: 'page-ticket' } }) {
  const calls = [];
  const sessions = {};
  const handler = createTaskLinkHandler({
    identity, access,
    request: async (method, path, options) => { calls.push({ method, path, options }); return reply; },
    create: async (args) => {
      const id = crypto.randomUUID();
      sessions[id] = { taskLink: args.taskLink, creationReady: true };
      return { sessionId: id };
    },
    lookup: async () => null,
    read: async (id) => sessions[id],
    list: async () => sessions,
    save: async (id, status) => { sessions[id].taskLinkStatus = status; },
  });
  return { handler, calls, sessions };
}

export default async function (t) {
  // ---- クラウドのホスト
  let relayHostId = RELAY_ID;
  const cloud = () => harness({ access: cloudTaskLinkAccess(runtime, () => relayHostId) });
  const own = { uid: UID, tenantId: TENANT, hostId: RELAY_ID };

  {
    const { handler, calls, sessions } = cloud();
    const id = requestId();
    const result = await handler.handle(own, { action: 'start', requestId: id });
    t.ok('クラウド: この起動の利用者・ワークスペースと自分の中継の id なら会話を始める', typeof result?.sessionId === 'string', JSON.stringify(result));
    const ticket = calls[0];
    t.ok('クラウド: 券はランナーの資格情報で、クラウドの口に頼む（Plus のログインを使わない）',
      ticket?.method === 'POST' && ticket.path === '/v1/cloud-runtime/task-link-tickets' &&
      ticket.options.auth === false && ticket.options.redirect === 'error' &&
      ticket.options.headers.authorization === 'Bearer ' + TOKEN, JSON.stringify(ticket));
    t.ok('クラウド: 券の頼みにワークスペース・依頼・中継の id・ホスト・起動の世代を載せる',
      JSON.stringify(ticket?.options.body) === JSON.stringify({ tenantId: TENANT, requestId: id, hostId: RELAY_ID, cloudHostId: CLOUD_HOST, generation: 3 }));
    const state = calls.find(call => call.path.endsWith('/state'));
    t.ok('クラウド: 状態の報告は券だけで送る（PC と同じ口）',
      state?.path.startsWith('/v1/task-links/' + TENANT + '/') && state.options.auth === false &&
      state.options.headers['x-pleiad-task-link-ticket'] === 'page-ticket' && !state.options.headers.authorization, JSON.stringify(state));
    const [openRef] = Object.keys(sessions);
    const opened = await handler.handle(own, { action: 'open', openRef });
    t.ok('クラウド: 自分が始めた会話を開ける', opened?.sessionId === openRef);
  }

  const refusals = [
    ['他人の id', { ...own, uid: 'user-2' }],
    ['別のホストの中継の id', { ...own, hostId: 'relay-host-b' }],
    ['別のワークスペース', { ...own, tenantId: OTHER_TENANT }],
    ['中継の id が無い', { uid: UID, tenantId: TENANT }],
  ];
  for (const [label, scope] of refusals) {
    const { handler, calls } = cloud();
    const result = await handler.handle(scope, { action: 'start', requestId: requestId() });
    t.ok(`クラウド: ${label}なら券を頼む前に断る`, result === null && calls.length === 0, JSON.stringify({ result, calls }));
  }

  relayHostId = null;
  {
    const { handler, calls } = cloud();
    const result = await handler.handle(own, { action: 'start', requestId: requestId() });
    t.ok('クラウド: 中継につながっていない（自分の id が無い）なら断る', result === null && calls.length === 0);
  }
  relayHostId = RELAY_ID;

  const broken = [
    ['利用者が無い', { ...runtime, uid: '' }],
    ['ワークスペースが UUID でない', { ...runtime, tenantId: 'personal' }],
    ['ホストが無い', { ...runtime, cloudHostId: undefined }],
    ['起動の世代が数でない', { ...runtime, generation: Number(undefined) }],
    ['資格情報が無い', { ...runtime, token: undefined }],
  ];
  for (const [label, config] of broken) {
    const { handler, calls } = harness({ access: cloudTaskLinkAccess(config, () => RELAY_ID) });
    const result = await handler.handle(own, { action: 'start', requestId: requestId() });
    t.ok(`クラウド: 起動の設定で${label}ときは全部断る`, result === null && calls.length === 0);
  }

  {
    // 自分が始めた会話でも、別のホストの id で開こうとしたら断る
    const { handler, calls, sessions } = cloud();
    await handler.handle(own, { action: 'start', requestId: requestId() });
    const [openRef] = Object.keys(sessions);
    const before = calls.length;
    const result = await handler.handle({ ...own, hostId: 'relay-host-b' }, { action: 'open', openRef });
    t.ok('クラウド: 別のホストの id では自分の会話も開けない', result === null && calls.length === before);
  }

  {
    // 起動の後に保存された会話の状態の報告も、同じ確かめ方で止める
    const { handler, calls, sessions } = cloud();
    const id = crypto.randomUUID();
    sessions[id] = { creationReady: true, taskLink: { requestId: requestId(), tenantId: TENANT, uid: 'user-2', hostId: RELAY_ID } };
    await handler.publish(id);
    t.ok('クラウド: 他人の会話の状態は報告しない', calls.length === 0 && sessions[id].taskLinkStatus?.state === 'not_started');
  }

  // ---- PC（今までと同じ）
  {
    const signedIn = { uid: UID, hostId: 'pc-host' };
    const identity = ({ uid, hostId }) => signedIn.uid === uid && signedIn.hostId === hostId;
    const { handler, calls } = harness({ identity });
    const result = await handler.handle({ uid: UID, tenantId: TENANT, hostId: 'pc-host' }, { action: 'start', requestId: requestId() });
    const ticket = calls[0];
    t.ok('PC: ログインした利用者と PC の id なら、Plus のログインで券を頼む',
      typeof result?.sessionId === 'string' && ticket.path.startsWith('/v1/task-links/' + TENANT + '/') &&
      ticket.path.endsWith('/ticket') && ticket.options.auth === undefined && !ticket.options.headers, JSON.stringify(ticket));
    for (const [label, scope] of [['他人の id', { uid: 'user-2', tenantId: TENANT, hostId: 'pc-host' }],
      ['別のホストの id', { uid: UID, tenantId: TENANT, hostId: 'pc-other' }]]) {
      const { handler: pc, calls: pcCalls } = harness({ identity });
      t.ok(`PC: ${label}なら断る`, await pc.handle(scope, { action: 'start', requestId: requestId() }) === null && pcCalls.length === 0);
    }
  }
}
