import { randomUUID } from 'node:crypto';
import { isModelId, normalizeModels } from '../compat-endpoints.mjs';
import { issueTicket } from './tickets.mjs';
import { ownPersonalTenant } from '../../web/workspace-key.mjs';
import { ACTOR_PROOF_STOP_CODES } from './actor-proofs.mjs';

// AI の料金を払うワークスペースと、使った人を Plus へ送る（料金 v2。billing-workspace-design.md）。
//   billing = { tenantId, actorUid, actorProofRef, purpose, source }
//     tenantId  払うワークスペース（Plus の tenant の id）。無い・null は個人（今までと同じ）
//     actorUid  使った人。持ち主が自分の PC で使ったときは省く（呼んだ人と同じ）。Plus が見せる・人ごとの上限に使うだけで、払う先は決めない。
//               組織のクラウドのホストでも、共有のメンバーが始めたターンなら載せる（cloudTicket）
//     purpose   券の用途（既定 conversation）。x-pleiad-model-purpose にも同じ値を載せる
//     source    conversation | bot | routine | internal（管理者の使用量の内訳）
//   払う先は券だけが決める。Plus は券を、PC の証明（この PC の鍵の持ち主の証）と呼んだ人のサインインから出す。
//   actorUid を載せるときは、ターンに結び付いた証の札（actorProofRef。投稿・送信の時点の証。core/plus/actor-proofs.mjs）から証を引いて付ける。
//   札が無い・切れた・別の人のものなら付けずに送り、Plus は actor_proof_required で断る（持ち主の分へは寄せない）。
const PURPOSE = 'conversation';
const SOURCES = new Set(['conversation', 'bot', 'routine', 'internal']);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const TENANTS_TTL_MS = 5 * 60_000;
const OLD_PLUS_MS = 5 * 60_000;
const PROOF_REFRESH_MS = 5 * 60_000;      // PC の証明は 1 時間。切れる 5 分前に取り直す
const TICKET_REFRESH_MS = 10_000;         // 券は 60 秒。切れる 10 秒前に取り直す
// 券を使い回す期限は、Plus が書いた expiresAt と、受け取ってからこの PC の時計で 50 秒のうち早いほう（PC の時計が遅れていても 60 秒を超えて使わない）
const TICKET_USE_MS = 50_000;
const TICKET_CACHE_MAX = 64;
const HOST_STOP_MS = 60_000;              // この PC が外された・登録が無いと分かった覚え（PC ごと）。登録し直しを拾うため短く持つ
// Plus lists its allowed models at GET /v1/models. This list is only the fallback for a Plus API
// without that route (404/405), so it mirrors the models the Plus API allows.
const BUILT_IN_MODELS = [
  { id: 'qwen/qwen3.8-27b', name: 'Qwen3.8 27B', reasoning_efforts: ['low', 'medium', 'high'] },
  { id: 'deepseek/deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash', reasoning_efforts: ['low', 'medium', 'high'] },
  { id: 'z-ai/glm-5.3-flash', name: 'GLM 5.3 Flash', reasoning_efforts: ['low', 'medium', 'high'] },
];
/** Plus の一覧が読めないときの fallback と同じモデル。管理下のクラウドの自動委譲の既定候補に使う */
export const PLUS_FALLBACK_MODEL_IDS = Object.freeze(BUILT_IN_MODELS.map(row => row.id));

/** 券を取る前に止めた理由（code: workspace_mismatch・plus_update_waiting・workspace_unavailable・pc_identity_missing・pc_removed・pc_not_registered） */
export class PlusModelError extends Error {
  constructor(code, message) { super(message ?? code); this.name = 'PlusModelError'; this.code = code; }
}

/**
 * 古い Plus（新しい券の口が無い）の印。券の口の 404（口が無い）・証明の段の 400（証明の用途 model を知らない）。
 * 証明の段の 404 は「この PC の登録が無い」（host not found）で、古い Plus ではない。券の口の 400 は入力の誤りなので古い Plus とは見ない
 */
const isOldPlus = error => (error?.status === 404 && error.proofStep !== true) || (error?.status === 400 && error.proofStep === true);
/**
 * 403 の理由。本物の Plus は券の口の 403 を code `forbidden`・message に理由（pc_proof・actor_proof_required・pc_not_in_workspace …）で返す。
 * 理由を code に入れて返す口（証明の段の host_removed など）もあるので、どちらの形も同じ理由として読む。403 でなければ null
 */
const reasonOf = error => {
  if (error?.status !== 403) return null;
  if (error.code === 'forbidden') return typeof error.message === 'string' && /^[a-z][a-z0-9_]{1,63}$/.test(error.message) ? error.message : 'forbidden';
  return typeof error.code === 'string' ? error.code : null;
};
/** 証明の段で、この PC が使えないと Plus が返した（外された 403 host_removed・登録が無い 404）。覚えは PC ごと */
const hostStopCode = error => error?.proofStep === true && error.hostId
  ? (reasonOf(error) === 'host_removed' ? 'pc_removed' : error.status === 404 ? 'pc_not_registered' : null) : null;

/**
 * @param {object} o
 * @param {string} o.apiBase
 * @param {{ request: Function }} o.client
 * @param {boolean} [o.cloud]
 * @param {object} [o.runtime]
 * @param {() => Promise<{ hostId: string, publicKey: Buffer, privateKey: Buffer } | null>} [o.identity]  この PC の鍵（PC の証明を取る）。無ければ個人は古い口、組織は止める
 * @param {(ref: string, who: { tenantId: string, uid: string }) => string | null} [o.actorProof]  札から使った人の証（無ければ null）
 * @param {() => number} [o.now]
 * @param {(line: string) => void} [o.log]  止めた理由の記録（コードだけ。会話の名前も中身も ID も載せない）
 */
export function createPlusModelConnection({ apiBase, client, cloud = false, runtime = {}, identity = async () => null, actorProof = () => null,
  now = Date.now, log = line => console.error(line) }) {
  let tenants = null;                       // { at, rows: [{ id, kind }] }
  let oldPlusUntil = 0;
  let proof = null;                         // { value, expiresAt, hostId }
  let proofInflight = null;
  let epoch = 0;                            // forget() のたびに進める。前の世代の要求の結果は覚えに入れない（アカウントが変わった後に古い覚えが戻らない）
  const hostStops = new Map();              // hostId → { until, code }（pc_removed・pc_not_registered）
  const tickets = new Map();                // `${tenantId}\n${actor}\n${purpose}\n${source}\n${model}` → { ticket, until }

  // 止めた理由を記録して返す（止める投げ方は呼び側）
  const stopped = (code, status) => { try { log(`  plus: model call stopped (${code}${status ? ` ${status}` : ''})`); } catch {} };
  const stop = (code, message) => { stopped(code); return new PlusModelError(code, message); };
  /** ターンに結び付いた札の証（使った人のものだけ。無ければ null） */
  const proofOf = (tenantId, actorUid, ref) => {
    if (!actorUid || typeof ref !== 'string' || !ref) return null;
    let token = null;
    try { token = actorProof(ref, { tenantId, uid: actorUid }); } catch { token = null; }
    return typeof token === 'string' && token ? token : null;
  };
  /** 使った人の欄（actorUid と、あればその人の証）。持ち主のターン（actorUid なし）は空 */
  const actorFields = (actorUid, token) => (actorUid ? { actorUid, ...(token ? { actorProof: token } : {}) } : {});

  async function tenantRows(options, { fresh = false } = {}) {
    if (!fresh && tenants && now() - tenants.at < TENANTS_TTL_MS) return tenants.rows;
    const gen = epoch;
    const reply = await client.request('GET', '/v1/tenants', options);
    const rows = (reply?.tenants ?? []).map(row => ({ id: row?.id, own: row?.own === true }));
    if (gen === epoch) tenants = { at: now(), rows };
    return rows;
  }

  async function getProof(options, { force = false } = {}) {
    const id = await identity();
    if (!id) throw new PlusModelError('pc_identity_missing', 'This PC has no key yet');
    if (!force && proof && proof.hostId === id.hostId && proof.expiresAt - now() > PROOF_REFRESH_MS) return proof;
    // この PC が外された・登録が無いと分かっている間は、Plus に聞き直さない（PC ごとの覚え）
    const memo = hostStops.get(id.hostId);
    if (memo && memo.until > now()) throw new PlusModelError(memo.code, 'This PC cannot use this workspace now');
    const gen = epoch;
    if (proofInflight) return proofInflight;
    const run = (async () => {
      const request = (method, path, body) => client.request(method, path, { ...options, body });
      const reply = await issueTicket({ request, purpose: 'model', keyPair: id, hostId: id.hostId })
        .catch(error => { if (error && typeof error === 'object') { error.proofStep = true; error.hostId = id.hostId; } throw error; });
      const expiresAt = Date.parse(reply?.expiresAt);
      if (typeof reply?.pcProof !== 'string' || !/^[!-~]{1,4096}$/.test(reply.pcProof) || !Number.isFinite(expiresAt)) {
        throw new Error('Invalid Plus PC proof');
      }
      const value = { value: reply.pcProof, expiresAt, hostId: id.hostId };
      if (gen === epoch) proof = value;
      return value;
    })();
    proofInflight = run;
    const clear = () => { if (proofInflight === run) proofInflight = null; };
    run.then(clear, clear);
    return run;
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
      throw stop('workspace_mismatch', 'The cloud host belongs to another workspace than this conversation');
    }
    if (!UUID.test(tenantId ?? '')) throw new Error('Missing Plus model workspace');
    const { cloudHostId, generation, token } = runtime;
    if (!UUID.test(cloudHostId ?? '') || !Number.isSafeInteger(generation) || generation < 1 ||
        !/^[A-Za-z0-9_-]{43}$/.test(token ?? '')) throw new Error('Missing Plus cloud runtime configuration');
    const purpose = billing.purpose ?? PURPOSE;
    const source = SOURCES.has(billing.source) ? billing.source : 'conversation';
    // 共有のメンバーが始めたターンは、使った人（actorUid）を載せる。オーナー・ボット・ルーティンのターンは今までどおり省く。
    // その人の証（actorProof）も付ける。証が無い・合わないと Plus は actor_proof_required・actor_proof_invalid（403）で断る
    const actorUid = typeof billing.actorUid === 'string' && billing.actorUid ? billing.actorUid : null;
    const actorToken = proofOf(tenantId, actorUid, billing.actorProofRef);
    const reply = await client.request('POST', '/v1/cloud-runtime/model-tickets', {
      ...options, auth: false, headers: { authorization: 'Bearer ' + token },
      body: { tenantId, model, purpose, source, cloudHostId, generation, ...actorFields(actorUid, actorToken) },
    }).catch(error => {
      const reason = reasonOf(error);
      if (ACTOR_PROOF_STOP_CODES.has(reason)) throw Object.assign(new PlusModelError(reason, error.message), { status: error.status });
      throw error;
    });
    if (!validTicket(reply)) throw new Error('Invalid Plus model ticket');
    return { key: reply.ticket, headers: { 'x-pleiad-tenant': tenantId, 'x-pleiad-model-purpose': purpose, 'x-request-id': randomUUID() } };
  }

  return {
    cloud,
    tenantId: cloud ? runtime.tenantId ?? null : null,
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
    /**
     * この PC の証明（券と同じ覚えを使う）。通話の TURN の鍵（core/plus/turn.mjs）が使う。force は Plus が pc_proof で断った後の取り直し
     * @returns {Promise<string>}
     */
    async pcProof({ signal, force = false } = {}) {
      if (force) proof = null;
      return (await getProof({ signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(10_000)]), redirect: 'error' })).value;
    },
    /** 古い Plus と覚えている間か（試験・表示用） */
    oldPlus: () => now() < oldPlusUntil,
    /** 覚えを捨てる（アカウントが変わったとき） */
    forget() { epoch++; tenants = null; oldPlusUntil = 0; proof = null; proofInflight = null; hostStops.clear(); tickets.clear(); },
    /** Plus のチャットが券を断った（401）。その券は使い回さない（PC の時計がずれていても、次の呼びで取り直す） */
    invalidate(key) { for (const [cacheKey, row] of tickets) if (row.ticket === key) tickets.delete(cacheKey); },
    /**
     * モデルの券を取る。billing は上のとおり。省く・tenantId が無いときは今までどおり個人の券。
     * billing.unavailable（払う先を読めなかった）は券を取る前に止める。個人へ寄せない。
     * @returns {Promise<{ key: string, headers: Record<string, string> }>}
     */
    async authorization(model, signal, billing = {}) {
      if (!isModelId(model)) throw new Error('Invalid Plus model');
      signal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
      const options = { signal, redirect: 'error' };
      billing ??= {};
      if (billing.unavailable === true) throw stop('workspace_unavailable', 'The workspace of this conversation could not be read');
      if (cloud) return cloudTicket(model, billing, options);

      const wanted = billing.tenantId ?? null;
      if (wanted !== null && !UUID.test(wanted)) throw stop('workspace_unavailable', 'Invalid workspace');
      let rows = await tenantRows(options);
      const personal = ownPersonalTenant(rows)?.id;
      if (wanted === null && !UUID.test(personal ?? '')) throw new Error('Missing Plus model workspace');
      const tenantId = wanted ?? personal;
      const isPersonal = tenantId === personal;
      // 一覧に無い所（抜けた・外された組織）は、覚えを読み直してから確かめる。それでも無ければ止める（別の所へは付けない）
      if (!isPersonal && !rows.some(row => row?.id === tenantId)) {
        rows = await tenantRows(options, { fresh: true });
        if (!rows.some(row => row?.id === tenantId)) throw stop('workspace_unavailable', 'This workspace is not available to you');
      }
      const purpose = billing.purpose ?? PURPOSE;
      const source = SOURCES.has(billing.source) ? billing.source : 'conversation';
      const actorUid = typeof billing.actorUid === 'string' && billing.actorUid ? billing.actorUid : null;
      const actorToken = proofOf(tenantId, actorUid, billing.actorProofRef);

      const useOldDoor = async () => {
        if (!isPersonal) throw stop('plus_update_waiting', 'Waiting for the Plus update to use this workspace');
        // 今までと同じ口。使った人が別の人のとき（共有 PC）は、個人の口では払う先が曖昧なので送らない
        if (actorUid) throw stop('plus_update_waiting', 'Waiting for the Plus update to use this PC for someone else');
        return personalTicket(tenantId, model, options);
      };
      if (now() < oldPlusUntil) return useOldDoor();

      // 証の有無も鍵に入れる（証の切れた続きが、前に証付きで取った券を使い回さない）
      const cacheKey = `${tenantId}\n${actorUid ?? ''}\n${actorToken ? 'p' : ''}\n${purpose}\n${source}\n${model}`;
      const held = tickets.get(cacheKey);
      if (held && held.until - now() > TICKET_REFRESH_MS) {
        return { key: held.ticket, headers: headers(tenantId, purpose) };
      }

      const gen = epoch;
      let reply;
      try {
        for (let attempt = 0; ; attempt++) {
          const pc = await getProof(options, { force: attempt > 0 });
          try {
            reply = await client.request('POST', '/v1/workspace-model-tickets', {
              ...options,
              body: { tenantId, model, purpose, source, pcProof: pc.value, ...actorFields(actorUid, actorToken) },
            });
            break;
          } catch (error) {
            // 証明が切れた・外れた: 取り直して 1 回だけやり直す
            if (attempt === 0 && reasonOf(error) === 'pc_proof') { proof = null; continue; }
            throw error;
          }
        }
      } catch (error) {
        if (error instanceof PlusModelError && error.code === 'pc_identity_missing' && isPersonal && !actorUid) return personalTicket(tenantId, model, options);
        // この PC が外された（403 host_removed）・登録が無い（証明の段の 404）: 今の PC だけの話。古い Plus とは覚えない（oldPlusUntil は触らない）。
        // 個人で使った人が無い呼びだけ今までの口（持ち主の個人から払う。R6）。組織・別の人の呼びは個人へ回さず止める（R9）
        const hostCode = error instanceof PlusModelError && (error.code === 'pc_removed' || error.code === 'pc_not_registered') ? error.code : hostStopCode(error);
        if (hostCode) {
          if (!(error instanceof PlusModelError) && gen === epoch) hostStops.set(error.hostId, { until: now() + HOST_STOP_MS, code: hostCode });
          if (isPersonal && !actorUid) return personalTicket(tenantId, model, options);
          throw stop(hostCode, 'This PC cannot use this workspace now');
        }
        if (isOldPlus(error)) {
          if (gen === epoch) oldPlusUntil = now() + OLD_PLUS_MS;
          return useOldDoor();
        }
        if (!(error instanceof PlusModelError)) {
          // 券の口の 403: 理由（pc_proof・actor_proof_required・actor_proof_invalid・pc_not_in_workspace …）を code にして投げ、ログにも理由を残す（本物は code が forbidden）
          const reason = reasonOf(error);
          if (reason && reason !== 'forbidden') {
            stopped(reason, error.status);
            throw Object.assign(new PlusModelError(reason, error.message), { status: error.status });
          }
          stopped(String(error?.code ?? 'error'), error?.status);
        }
        throw error;
      }
      if (!validTicket(reply)) throw new Error('Invalid Plus model ticket');
      // 使い回す期限: Plus の expiresAt と、受け取ってから 50 秒（この PC の時計）の早いほう
      const until = Math.min(Date.parse(reply.expiresAt), now() + TICKET_USE_MS);
      if (gen === epoch) {
        if (tickets.size >= TICKET_CACHE_MAX) {
          for (const [key, row] of tickets) if (row.until <= now()) tickets.delete(key);
          if (tickets.size >= TICKET_CACHE_MAX) tickets.delete(tickets.keys().next().value);
        }
        tickets.set(cacheKey, { ticket: reply.ticket, until });
      }
      return { key: reply.ticket, headers: headers(tenantId, purpose) };
    },
  };
}

function headers(tenantId, purpose) {
  return { 'x-pleiad-tenant': tenantId, 'x-pleiad-model-purpose': purpose, 'x-request-id': randomUUID() };
}
