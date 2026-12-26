// 判定・操作の判断の料金の払い先が読めないとき（core/plus/turn-billing.mjs の unavailable）。
// 偽の Plus の中継に 1 回も届かず止まることを、本物の呼び出し元（judgeDifficulty・askDecider）で確かめる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApiKeys } from '../../core/api-keys.mjs';
import { createSecretStore, plainCipher } from '../../core/secret-store.mjs';
import { conversationBilling } from '../../core/plus/turn-billing.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { memoryPlaces } from '../lib/places.mjs';
import { judgeDifficulty } from '../../core/delegation-judges.mjs';
import { DEFAULT_JUDGE } from '../../core/delegation-routing.mjs';
import { askDecider } from '../../core/computer-use/decider.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';

export const name = 'plus-billing-unavailable';
export const title = '払い先が読めないときの判定・操作の判断は中継に届かず止まる';

const ORG = '4c2d7f94-0f6d-4f52-a193-cb3f31dfd0aa';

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
  try {
    const secrets = createSecretStore({ file: path.join(root, 'api-key-secrets.json'), cipher: plainCipher });
    const apiKeys = createApiKeys({ dataDir: root, secrets, plus: { apiBase: () => plus.url, session: () => session, model: () => modelLink } });
    await apiKeys.init();
    for (const use of ['judge:routing', 'computer:decider']) await apiKeys.setUse(use, 'plus');

    const proxied = () => plus.state.calls.filter((c) => /^\/v[12]\/proxy\//.test(c.path)).length;
    // 2 つの用途を本物の呼び出し元で 1 回ずつ走らせる。どれも失敗してよい（見るのは中継に届いたか）
    const callAll = async (billingOf) => {
      const judged = await judgeDifficulty({ kind: 'review', task: 'x', judge: DEFAULT_JUDGE,
        endpointOf: async () => apiKeys.useEndpoint('judge:routing', await billingOf('judge')) });
      const route = await apiKeys.useRoute('computer:decider', await billingOf('computer'));
      const decided = await askDecider({ endpoint: route.endpoint, jpeg: Buffer.from('jpeg'), until: 'done' });
      return { judged, decided };
    };
    const stops = async (label, billingOf) => {
      const before = { proxy: proxied(), idTokens, tickets: tickets.length };
      const r = await callAll(billingOf);
      t.ok(`${label}: 判定・操作の判断のどれも中継に 1 回も届かない`, proxied() === before.proxy, `${proxied() - before.proxy} 回届いた`);
      t.ok(`${label}: 個人の ID トークンも券も取らない`, idTokens === before.idTokens && tickets.length === before.tickets);
      t.ok(`${label}: 2 つとも失敗として止まる`, r.judged.judge === 'none' && r.decided.ok === false);
    };

    // 対照: 記録があって個人の会話は、2 つとも個人の中継に届く
    const personal = (purpose) => conversationBilling(async () => ({ found: true, workspaceId: null }), 's1', { purpose });
    await callAll(personal);
    t.ok('対照（個人の会話）: 2 つとも /v1/proxy に届く', plus.state.calls.filter((c) => c.path.startsWith('/v1/proxy/')).length === 2,
      plus.state.calls.map((c) => c.path).join(' '));

    // (a) 会話の記録が読めない
    await stops('lookup が throw', (purpose) => conversationBilling(async () => { throw new Error('read failed'); }, 's1', { purpose }));
    await stops('lookup が found:false', (purpose) => conversationBilling(async () => ({ found: false, workspaceId: null }), 's1', { purpose }));

    // DM の持ち主は、正本の置き場で決まる。bot の一覧が読めなくても個人と取り違えない
    let botsDown = false;
    const bot = { id: 'bot_0000000000000001', name: 'helper', workspaceId: ORG };
    const channels = createChannelService({ places: memoryPlaces(), ownerUid: () => 'u_owner', dir: path.join(root, 'channels'), listBots: async () => { if (botsDown) throw new Error('read failed'); return [bot]; } });
    const dm = await channels.createDm({ bot });
    t.ok('DM: bot の持ち主のワークスペース', (await channels.workspaceOf(dm.id)) === ORG);
    botsDown = true;
    t.ok('DM: bot の一覧が読めなくても変わらない', (await channels.workspaceOf(dm.id)) === ORG);
  } finally {
    await plus.close();
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
