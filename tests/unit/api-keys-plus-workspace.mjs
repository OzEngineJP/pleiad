// 組織の作業場所での仮想のキー「Pleiad Plus」（core/api-keys.mjs）。
// judge・computer はモデルの券を取って /v2/proxy へ送り、券が取れないときも個人の /v1/proxy へ落とさない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApiKeys } from '../../core/api-keys.mjs';
import { createSecretStore, plainCipher } from '../../core/secret-store.mjs';

export const name = 'api-keys-plus-workspace';
export const title = '組織の作業場所の Pleiad Plus: judge・computer は券で /v2/proxy、個人は /v1 のまま、失敗は個人へ落とさない';

const API = 'https://plus.test';
const ORG = '4c2d7f94-0f6d-4f52-a193-cb3f31dfd0aa';

function fakeSession() {
  const snap = { signedIn: true, available: true, state: 'on', uid: 'u-1', account: { status: 'plus', usage: { credits: 1 }, limits: { creditsPerMonth: 100 } } };
  return {
    snapshot: () => snap,
    getIdToken: async ({ force } = {}) => `id-token${force ? '-forced' : ''}`,
    status: async () => snap,
  };
}

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-apikeys-workspace-'));
  try {
    const secrets = createSecretStore({ file: path.join(root, 'api-key-secrets.json'), cipher: plainCipher });
    const session = fakeSession();
    const issued = [];
    const invalidated = [];
    let seq = 0;
    const modelLink = {
      cloud: false,
      tenantId: null,
      authorization: async (model, signal, billing) => {
        issued.push({ model, billing });
        return { key: `ticket-${++seq}`, headers: { 'x-pleiad-tenant': billing.tenantId } };
      },
      invalidate: key => invalidated.push(key),
    };
    const apiKeys = createApiKeys({ dataDir: root, secrets,
      plus: { apiBase: () => API, session: () => session, model: () => modelLink } });
    await apiKeys.init();
    await apiKeys.setUse('judge:routing', 'plus');
    await apiKeys.setUse('computer:decider', 'plus');
    await apiKeys.setUse('call:reply', 'plus');

    // 個人の作業場所（billing を付けない・tenantId null）は今までどおり ID トークンで /v1/proxy。券の口は呼ばない
    const personal = await apiKeys.useEndpoint('judge:routing', { tenantId: null, purpose: 'judge', source: 'conversation' });
    t.ok('個人: /v1/proxy/openrouter', personal.baseUrl === `${API}/v1/proxy/openrouter` && !personal.headers);
    t.ok('個人: ID トークンを使い、モデルの券は取らない', (await personal.authorization()) === 'Bearer id-token' && issued.length === 0);

    // 組織: 各用途はそれぞれの purpose で券を取り、/v2/proxy と X-Pleiad-Tenant を返す
    const cases = [
      ['judge:routing', 'judge', 'typesafe/jev-1.13', `${API}/v2/proxy/openrouter`],
      ['call:reply', 'call', 'test/model', `${API}/v2/proxy/openrouter`],
      ['computer:decider', 'computer', 'perplexity/pplx-decider-v1.2', `${API}/v2/proxy/openrouter`],
    ];
    for (const [use, purpose, model, base] of cases) {
      const ep = await apiKeys.useEndpoint(use, { tenantId: ORG, actorUid: 'member-2', purpose, source: 'conversation' });
      t.ok(`${use}: /v2/proxy と払うワークスペースのヘッダー`, ep.baseUrl === base && ep.tenantId === ORG && ep.headers?.()['x-pleiad-tenant'] === ORG);
      t.ok(`${use}: 券を Bearer に使う`, (await ep.authorization({ model })) === `Bearer ticket-${seq}`);
      const row = issued.at(-1);
      t.ok(`${use}: 券にはモデル・用途・ワークスペース・使った人が載る`, row.model === model && row.billing.tenantId === ORG && row.billing.purpose === purpose && row.billing.actorUid === 'member-2');
    }
    t.ok('全用途で個人の ID トークンを使わず券を取った', issued.length === cases.length);

    // ticket_expired の取り直し（force）は、使った券だけを捨てて新しい券を取る
    const judge = await apiKeys.useEndpoint('judge:routing', { tenantId: ORG, purpose: 'judge', source: 'conversation' });
    await judge.authorization({ model: 'typesafe/jev-1.13' });
    const before = issued.length;
    const again = await judge.authorization({ force: true, model: 'typesafe/jev-1.13' });
    t.ok('force: 前の券を無効にして取り直す', invalidated.at(-1) === `ticket-${seq - 1}` && issued.length === before + 1 && again === `Bearer ticket-${seq}`);

    // 払う先を読めないときは個人の口へ落とさず、モデルの券の口にも行かない
    const unavailable = await apiKeys.useEndpoint('judge:routing', { tenantId: ORG, purpose: 'judge', source: 'conversation', unavailable: true });
    let code = null;
    try { await unavailable.authorization({ model: 'test/model' }); } catch (e) { code = e?.code; }
    t.ok('workspace_unavailable: /v1 へ落とさず止まる', code === 'workspace_unavailable' && issued.length === before + 1);

    // 会話の記録が読めず tenantId が null の unavailable でも、全用途で /v1/proxy（ID トークン）へは行かない
    for (const [use, purpose, model] of cases.map(([use, purpose, model]) => [use, purpose, model])) {
      const ep = await apiKeys.useEndpoint(use, { tenantId: null, purpose, source: 'conversation', unavailable: true });
      let nullCode = null;
      try { await ep.authorization({ model }); } catch (e) { nullCode = e?.code; }
      t.ok(`${use}: tenantId が無い unavailable でも個人へ落とさない`, nullCode === 'workspace_unavailable');
    }
    t.ok('unavailable の 2 用途は券も ID トークンも取らない', issued.length === before + 1);

    // 管理下のクラウド: Plus へのサインインも uses の割り当ても無くても、judge はランタイムの券で /v2/proxy へ行く。
    // 券には払う組織と用途が載り、送った側の版は x-pleiad-client に出る
    const cloudDir = path.join(root, 'cloud');
    await fs.mkdir(cloudDir);
    const cloudIssued = [];
    const cloudLink = {
      cloud: true,
      tenantId: ORG,
      authorization: async (model, signal, billing) => {
        cloudIssued.push({ model, billing });
        return { key: 'cloud-ticket', headers: { 'x-pleiad-tenant': billing.tenantId } };
      },
      invalidate: () => {},
    };
    const signedOut = { snapshot: () => ({ signedIn: false }), status: async () => ({ signedIn: false }) };
    const cloudKeys = createApiKeys({ dataDir: cloudDir, secrets,
      plus: { apiBase: () => API, session: () => signedOut, model: () => cloudLink, version: () => '0.49.1-test' } });
    await cloudKeys.init();
    const cloudJudge = await cloudKeys.useEndpoint('judge:routing', { tenantId: ORG, actorUid: 'member-2', purpose: 'judge', source: 'conversation' });
    t.ok('クラウド: 割り当て・サインインが無くても judge の口がある', Boolean(cloudJudge));
    t.ok('クラウド: judge は /v2/proxy で組織の券を取る', cloudJudge.baseUrl === `${API}/v2/proxy/openrouter`
      && (await cloudJudge.authorization({ model: 'perplexity/pplx-decider-v1.2' })) === 'Bearer cloud-ticket'
      && cloudIssued.at(-1)?.billing?.tenantId === ORG && cloudIssued.at(-1)?.billing?.purpose === 'judge');
    t.ok('クラウド: 判定の送り側の版をヘッダーに載せる', cloudJudge.headers?.()['x-pleiad-client'] === 'desktop/0.49.1-test');
    t.ok('クラウド: judge 以外（wait_until の問い）は勝手に送らない', (await cloudKeys.useEndpoint('computer:decider', { tenantId: ORG, purpose: 'computer' })) === null);

    // 券の口を持たない古い構成でも、組織では個人の口へ落とさない
    const oldDir = path.join(root, 'old');
    await fs.mkdir(oldDir);
    const oldKeys = createApiKeys({ dataDir: oldDir, secrets, plus: { apiBase: () => API, session: () => session } });
    await oldKeys.init();
    await oldKeys.setUse('judge:routing', 'plus');
    const old = await oldKeys.useEndpoint('judge:routing', { tenantId: ORG, purpose: 'judge', source: 'conversation' });
    let oldCode = null;
    try { await old.authorization({ model: 'test/model' }); } catch (e) { oldCode = e?.code; }
    t.ok('モデルの券の口が無いときも個人へ落とさない', old.baseUrl === `${API}/v2/proxy/openrouter` && oldCode === 'plus_update_waiting');
  } finally {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
