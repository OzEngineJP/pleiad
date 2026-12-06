import { randomUUID } from 'node:crypto';
import { isModelId, normalizeModels } from '../compat-endpoints.mjs';
import { issueTicket } from './tickets.mjs';

// AI の料金を払うワークスペースと、使った人を Plus へ送る（料金 v2。billing-workspace-design.md §4）。
//   billing = { tenantId, actorUid, purpose, source }
//     tenantId  払うワークスペース（Plus の tenant の id）。無い・null は個人（今までと同じ）
//     actorUid  使った人。持ち主が自分の PC で使ったときは省く（呼んだ人と同じ）。Plus が見せる・人ごとの上限に使うだけで、払う先は決めない
//     purpose   券の用途（既定 conversation）。x-pleiad-model-purpose にも同じ値を載せる
//     source    conversation | bot | routine | internal（管理者の使用量の内訳）
//   払う先は券だけが決める。Plus は券を、PC の証明（この PC の鍵の持ち主の証）と呼んだ人のサインインから出す。
const PURPOSE = 'conversation';
const SOURCES = new Set(['conversation', 'bot', 'routine', 'internal']);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const TENANTS_TTL_MS = 5 * 60_000;
const OLD_PLUS_MS = 5 * 60_000;
const PROOF_REFRESH_MS = 5 * 60_000;      // PC の証明は 1 時間。切れる 5 分前に取り直す
const TICKET_REFRESH_MS = 10_000;         // 券は 60 秒。切れる 10 秒前に取り直す
const TICKET_CACHE_MAX = 64;
// Plus lists its allowed models at GET /v1/models. This list is only the fallback for a Plus API
// without that route (404/405), so it mirrors the models the Plus API allows.
const BUILT_IN_MODELS = [
  { id: 'qwen/qwen3.8-27b', name: 'Qwen3.8 27B', reasoning_efforts: ['low', 'medium', 'high'] },
  { id: 'deepseek/deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash', reasoning_efforts: ['low', 'medium', 'high'] },
  { id: 'z-ai/glm-5.3-flash', name: 'GLM 5.3 Flash', reasoning_efforts: ['low', 'medium', 'high'] },
];

/** 券を取る前に止めた理由（code: workspace_mismatch・plus_update_waiting・workspace_unavailable・pc_identity_missing） */
export class PlusModelError extends Error {
  constructor(code, message) { super(message ?? code); this.name = 'PlusModelError'; this.code = code; }
}

/** 古い Plus（新しい券の口が無い）の印。404（口が無い）・証明の段の 400（証明の用途 model を知らない）。券の口の 400 は入力の誤りなので古い Plus とは見ない */
const isOldPlus = error => error?.status === 404 || (error?.status === 400 && error.proofStep === true);

/**
 * @param {object} o
 * @param {string} o.apiBase
 * @param {{ request: Function }} o.client
 * @param {boolean} [o.cloud]
 * @param {object} [o.runtime]
 * @param {() => Promise<{ hostId: string, publicKey: Buffer, privateKey: Buffer } | null>} [o.identity]  この PC の鍵（PC の証明を取る）。無ければ個人は古い口、組織は止める
 * @param {() => number} [o.now]
 */
export function createPlusModelConnection({ apiBase, client, cloud = false, runtime = {}, identity = async () => null, now = Date.now }) {
  let tenants = null;                       // { at, rows: [{ id, kind }] }
  let oldPlusUntil = 0;
  let proof = null;                         // { value, expiresAt, hostId }
  let proofInflight = null;
  const tickets = new Map();                // `${tenantId}\n${actor}\n${purpose}\n${model}` → { ticket, expiresAt }

  async function tenantRows(options, { fresh = false } = {}) {
    if (!fresh && tenants && now() - tenants.at < TENANTS_TTL_MS) return tenants.rows;
    const reply = await client.request('GET', '/v1/tenants', options);
    tenants = { at: now(), rows: (reply?.tenants ?? []).map(row => ({ id: row?.id, kind: row?.kind })) };
    return tenants.rows;
  }

  async function getProof(options, { force = false } = {}) {
    const id = await identity();
    if (!id) throw new PlusModelError('pc_identity_missing', 'This PC has no key yet');
    if (!force && proof && proof.hostId === id.hostId && proof.expiresAt - now() > PROOF_REFRESH_MS) return proof;
    proofInflight ??= (async () => {
      const request = (method, path, body) => client.request(method, path, { ...options, body });
      const reply = await issueTicket({ request, purpose: 'model', keyPair: id, hostId: id.hostId })
        .catch(error => { if (error && typeof error === 'object') error.proofStep = true; throw error; });
      const expiresAt = Date.parse(reply?.expiresAt);
      if (typeof reply?.pcProof !== 'string' || !/^[!-~]{1,4096}$/.test(reply.pcProof) || !Number.isFinite(expiresAt)) {
        throw new Error('Invalid Plus PC proof');
      }
      proof = { value: reply.pcProof, expiresAt, hostId: id.hostId };
      return proof;
    })().finally(() => { proofInflight = null; });
    return proofInflight;
  }

  const validTicket = reply => typeof reply?.ticket === 'string' && /^[!-~]{1,8192}$/.test(reply.ticket) &&
    Number.isFinite(Date.parse(reply.expiresAt)) && Date.parse(reply.expiresAt) > now();

  // 今までの口（個人だけ）。切り替え前の Plus・古い Plus はここで今までと同じに付く。
  async function personalTicket(tenantId, model, options) {
    const reply = await client.request('POST', '/v1/model-tickets', { ...options, body: { tenantId, model, purpose: PURPOSE } });
    if (!validTicket(reply)) throw new Error('Invalid Plus model ticket');
    return { key: reply.ticket, headers: { 'x-pleiad-tenant': tenantId, 'x-pleiad-model-purpose': PURPOSE, 'x-request-id': randomUUID() } };
  }

  async function cloudTicket(model, billing, options) {
    const { tenantId } = runtime;
    if (billing.tenantId && billing.tenantId !== tenantId) {
      throw new PlusModelError('workspace_mismatch', 'The cloud host belongs to another workspace than this conversation');
    }
    if (!UUID.test(tenantId ?? '')) throw new Error('Missing Plus model workspace');
    const { cloudHostId, generation, token } = runtime;
    if (!UUID.test(cloudHostId ?? '') || !Number.isSafeInteger(generation) || generation < 1 ||
        !/^[A-Za-z0-9_-]{43}$/.test(token ?? '')) throw new Error('Missing Plus cloud runtime configuration');
    const reply = await client.request('POST', '/v1/cloud-runtime/model-tickets', {
      ...options, auth: false, headers: { authorization: 'Bearer ' + token },
      body: { tenantId, model, purpose: PURPOSE, cloudHostId, generation },
    });
    if (!validTicket(reply)) throw new Error('Invalid Plus model ticket');
    return { key: reply.ticket, headers: { 'x-pleiad-tenant': tenantId, 'x-pleiad-model-purpose': PURPOSE, 'x-request-id': randomUUID() } };
  }

  return {
    url: new URL(apiBase + '/v1/chat/completions'),
    async models(signal) {
      let rows;
      try {
        const response = await client.request('GET', '/v1/models', {
          auth: false, signal: AbortSignal.any([AbortSignal.timeout(3_000), ...(signal ? [signal] : [])]),
          redirect: 'error',
        });
        rows = response?.data;
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        if (error.status !== 404 && error.status !== 405) throw error;
        rows = BUILT_IN_MODELS;
      }
      const { ids, info } = normalizeModels(rows);
      return Object.fromEntries(ids.map(id => {
        const advertised = rows.find(row => row?.id === id);
        const efforts = Array.isArray(advertised?.reasoning_efforts)
          ? ['minimal', 'low', 'medium', 'high'].filter(value => advertised.reasoning_efforts.includes(value))
          : [];
        return [id, { ...info[id], label: info[id]?.name ?? id, efforts }];
      }));
    },
    /** 古い Plus と覚えている間か（試験・表示用） */
    oldPlus: () => now() < oldPlusUntil,
    /** 覚えを捨てる（アカウントが変わったとき） */
    forget() { tenants = null; oldPlusUntil = 0; proof = null; tickets.clear(); },
    /**
     * モデルの券を取る。billing は上のとおり。省く・tenantId が無いときは今までどおり個人の券。
     * @returns {Promise<{ key: string, headers: Record<string, string> }>}
     */
    async authorization(model, signal, billing = {}) {
      if (!isModelId(model)) throw new Error('Invalid Plus model');
      signal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
      const options = { signal, redirect: 'error' };
      billing ??= {};
      if (cloud) return cloudTicket(model, billing, options);

      const wanted = billing.tenantId ?? null;
      if (wanted !== null && !UUID.test(wanted)) throw new PlusModelError('workspace_unavailable', 'Invalid workspace');
      let rows = await tenantRows(options);
      let personal = rows.find(row => row?.kind === 'personal')?.id;
      if (!UUID.test(personal ?? '')) throw new Error('Missing Plus model workspace');
      const tenantId = wanted ?? personal;
      const isPersonal = tenantId === personal;
      // 一覧に無い所（抜けた・外された組織）は、覚えを読み直してから確かめる。それでも無ければ止める（別の所へは付けない）
      if (!isPersonal && !rows.some(row => row?.id === tenantId)) {
        rows = await tenantRows(options, { fresh: true });
        if (!rows.some(row => row?.id === tenantId)) throw new PlusModelError('workspace_unavailable', 'This workspace is not available to you');
      }
      const purpose = billing.purpose ?? PURPOSE;
      const source = SOURCES.has(billing.source) ? billing.source : 'conversation';
      const actorUid = typeof billing.actorUid === 'string' && billing.actorUid ? billing.actorUid : null;

      const useOldDoor = async () => {
        if (!isPersonal) throw new PlusModelError('plus_update_waiting', 'Waiting for the Plus update to use this workspace');
        // 今までと同じ口。使った人が別の人のとき（共有 PC）は、個人の口では払う先が曖昧なので送らない
        if (actorUid) throw new PlusModelError('plus_update_waiting', 'Waiting for the Plus update to use this PC for someone else');
        return personalTicket(tenantId, model, options);
      };
      if (now() < oldPlusUntil) return useOldDoor();

      const cacheKey = `${tenantId}\n${actorUid ?? ''}\n${purpose}\n${model}`;
      const held = tickets.get(cacheKey);
      if (held && held.expiresAt - now() > TICKET_REFRESH_MS) {
        return { key: held.ticket, headers: headers(tenantId, purpose) };
      }

      let reply;
      try {
        for (let attempt = 0; ; attempt++) {
          const pc = await getProof(options, { force: attempt > 0 });
          try {
            reply = await client.request('POST', '/v1/workspace-model-tickets', {
              ...options,
              body: { tenantId, model, purpose, source, pcProof: pc.value, ...(actorUid ? { actorUid } : {}) },
            });
            break;
          } catch (error) {
            // 証明が切れた・外れた: 取り直して 1 回だけやり直す
            if (attempt === 0 && error?.status === 403 && error.code === 'pc_proof') { proof = null; continue; }
            throw error;
          }
        }
      } catch (error) {
        if (error instanceof PlusModelError && error.code === 'pc_identity_missing' && isPersonal && !actorUid) return personalTicket(tenantId, model, options);
        if (isOldPlus(error)) {
          oldPlusUntil = now() + OLD_PLUS_MS;
          return useOldDoor();
        }
        throw error;
      }
      if (!validTicket(reply)) throw new Error('Invalid Plus model ticket');
      if (tickets.size >= TICKET_CACHE_MAX) {
        for (const [key, row] of tickets) if (row.expiresAt <= now()) tickets.delete(key);
        if (tickets.size >= TICKET_CACHE_MAX) tickets.delete(tickets.keys().next().value);
      }
      tickets.set(cacheKey, { ticket: reply.ticket, expiresAt: Date.parse(reply.expiresAt) });
      return { key: reply.ticket, headers: headers(tenantId, purpose) };
    },
  };
}

function headers(tenantId, purpose) {
  return { 'x-pleiad-tenant': tenantId, 'x-pleiad-model-purpose': purpose, 'x-request-id': randomUUID() };
}
