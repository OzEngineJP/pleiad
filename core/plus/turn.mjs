// チャンネルの通話（第 2 段 C3）の TURN の鍵。ホストが Plus から取り、合図（call.join・call.state の返り）で参加者に配る
// （docs/specs/host.md「チャンネルの通話」）。画面・スマホは Plus を直に呼ばない。
// 取り方はホストの種類で 2 つ（turnRequester で選ぶ）:
//   - PC: オーナーのサインインと PC の証明（モデルの券と同じ証明）で POST /v1/workspace-turn-credentials { tenantId, pcProof }
//   - 組織のクラウドのホスト: ホストの起動時の資格情報で POST /v1/cloud-runtime/turn-credentials { tenantId, cloudHostId, generation }
// 返りは { iceServers, expiresAt }（coturn の use-auth-secret。期限は 1 時間）。鍵はワークスペースごとに覚え、切れる 10 分前に取り直す。
// 取れない（Plus を使っていない・サインインしていない・TURN が閉じている・ネットの失敗）ときは null で、通話は直につなぐだけで続ける。
// 取れなかったワークスペースは 1 分は聞き直さない。鍵の中身は記録にもログにも出さない（ログは理由のコードだけ）

/** 切れるこの時間前から取り直す */
export const TURN_REFRESH_MS = 10 * 60_000;
/** 切れるまでこの時間を切った鍵は配らない（受け取った端末が使う前に切れる） */
export const TURN_USE_MS = 60_000;
/** 取れなかったワークスペースを聞き直さない時間 */
export const TURN_RETRY_MS = 60_000;
/** call.join が鍵を待つ長さ（席は 5 秒。待ちきれなければ鍵なしで入り、次の call.state で配る） */
export const TURN_WAIT_MS = 3_000;
const REQUEST_MS = 10_000;
const SERVERS_MAX = 4;
const URLS_MAX = 8;
const FIELD_MAX = 512;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ICE_URL = /^(?:turns?|stun):[!-~]{1,500}$/;

/** 本物の Plus は 403 を code forbidden・message に理由で返す（core/plus/model-connection.mjs の reasonOf と同じ読み方） */
const reasonOf = (error) => {
  if (error?.status !== 403) return null;
  if (error.code === 'forbidden') return typeof error.message === 'string' ? error.message : 'forbidden';
  return typeof error.code === 'string' ? error.code : null;
};

/**
 * 鍵の取り手を選ぶ（分岐はここだけ）。クラウドのホストの身元（PLEIAD_CLOUD_*）があればホストの資格情報で、無ければ PC の証明で取る。
 * @param {object} o
 * @param {{ tenantId?: string, cloudHostId?: string, generation?: number, token?: string }} o.runtime core/server.mjs の cloudRuntime
 * @param {(method: string, path: string, opts?: object) => Promise<any>} o.request Plus の API を呼ぶ（plusSession.client.request）
 * @param {(o: { signal?: AbortSignal, force?: boolean }) => Promise<string>} o.pcProof この PC の証明（model-connection の pcProof）
 * @param {() => Promise<string|null>} o.personalTenant サインインした人の個人のワークスペース
 * @param {() => boolean} [o.ready] PC が Plus にサインインしていて Plus の人か（違えば Plus を呼ばない）
 * @returns {(workspaceId: string|null, signal: AbortSignal) => Promise<any>} Plus の返り。取れないときは投げる
 */
export function turnRequester({ runtime, request, pcProof, personalTenant, ready }) {
  if (runtime?.token || runtime?.tenantId) {
    return async (workspaceId, signal) => {
      const { tenantId, cloudHostId, generation, token } = runtime;
      // クラウドのホストが鍵を取れるのは自分の組織だけ（個人のチャンネルも、その組織の鍵で通す）
      if (workspaceId && String(workspaceId).toLowerCase() !== String(tenantId).toLowerCase()) throw codeError('workspace_mismatch');
      if (!UUID.test(tenantId ?? '') || !UUID.test(cloudHostId ?? '') || !Number.isSafeInteger(generation) || generation < 1
        || typeof token !== 'string' || !token) throw codeError('cloud_runtime_missing');
      return request('POST', '/v1/cloud-runtime/turn-credentials', {
        auth: false, redirect: 'error', signal, headers: { authorization: 'Bearer ' + token },
        body: { tenantId, cloudHostId, generation },
      });
    };
  }
  return async (workspaceId, signal) => {
    // Plus にサインインしていない・Plus でない PC は聞かない（直につなぐだけ）
    if (ready && !ready()) throw codeError('not_signed_in');
    const tenantId = workspaceId ?? await personalTenant();
    if (!UUID.test(tenantId ?? '')) throw codeError('workspace_unavailable');
    for (let attempt = 0; ; attempt++) {
      const proof = await pcProof({ signal, force: attempt > 0 });
      try {
        return await request('POST', '/v1/workspace-turn-credentials', { redirect: 'error', signal, body: { tenantId, pcProof: proof } });
      } catch (error) {
        // 証明が切れた（PC の時計が遅れている）: 取り直して 1 回だけやり直す
        if (attempt === 0 && reasonOf(error) === 'pc_proof') continue;
        throw error;
      }
    }
  };
}

const codeError = (code) => Object.assign(new Error(code), { code });

/**
 * Plus の返りを確かめて、配る形にする。おかしければ null
 * @returns {{ iceServers: { urls: string[], username?: string, credential?: string }[], expiresAt: string, until: number } | null}
 */
export function parseTurnReply(reply, now) {
  const until = Date.parse(reply?.expiresAt);
  if (!Number.isFinite(until) || until <= now) return null;
  const list = reply?.iceServers;
  if (!Array.isArray(list) || list.length < 1 || list.length > SERVERS_MAX) return null;
  const iceServers = [];
  for (const row of list) {
    const urls = [].concat(row?.urls ?? []);
    if (urls.length < 1 || urls.length > URLS_MAX || !urls.every((u) => typeof u === 'string' && ICE_URL.test(u))) return null;
    const server = { urls };
    for (const k of ['username', 'credential']) {
      if (row[k] === undefined) continue;
      if (typeof row[k] !== 'string' || !row[k] || row[k].length > FIELD_MAX) return null;
      server[k] = row[k];
    }
    // TURN は鍵が無いと使えない
    if (urls.some((u) => /^turns?:/.test(u)) && !(server.username && server.credential)) return null;
    iceServers.push(server);
  }
  return { iceServers, expiresAt: new Date(until).toISOString(), until };
}

/**
 * @param {object} o
 * @param {(workspaceId: string|null, signal: AbortSignal) => Promise<any>} o.request 鍵を取る（turnRequester）。取れないときは投げる
 * @param {() => number} [o.now]
 * @param {(line: string) => void} [o.log] 取れなかった理由（コードだけ。鍵もワークスペースの id も載せない）
 */
export function createTurnCredentials({ request, now = Date.now, log = (line) => console.error(line) }) {
  const held = new Map();      // ワークスペース（小文字。個人は ''）→ parseTurnReply の値
  const pending = new Map();   // ワークスペース → 取っている途中
  const failed = new Map();    // ワークスペース → 聞き直す時刻
  let epoch = 0;               // forget() のたびに進める。前の世代の取りは覚えに入れない（別のアカウントの鍵を配らない）

  const keyOf = (ws) => (typeof ws === 'string' ? ws.toLowerCase() : '');
  const out = (row) => ({ iceServers: row.iceServers.map((s) => ({ ...s, urls: [...s.urls] })), expiresAt: row.expiresAt });
  const usable = (row) => Boolean(row) && row.until - now() > TURN_USE_MS;
  const fresh = (row) => Boolean(row) && row.until - now() > TURN_REFRESH_MS;

  function refresh(ws) {
    const key = keyOf(ws);
    if (pending.has(key)) return pending.get(key);
    if ((failed.get(key) ?? 0) > now()) return Promise.resolve(null);
    const gen = epoch;
    const run = (async () => {
      try {
        const row = parseTurnReply(await request(ws || null, AbortSignal.timeout(REQUEST_MS)), now());
        if (!row) throw codeError('invalid_reply');
        if (gen === epoch) { held.set(key, row); failed.delete(key); }
        return row;
      } catch (error) {
        if (gen === epoch) failed.set(key, now() + TURN_RETRY_MS);
        const why = reasonOf(error) ?? (typeof error?.code === 'string' ? error.code : 'error');
        // Plus にサインインしていない PC はいつもこれなので書かない（直につなぐだけの、ふつうの状態）
        if (error?.status === 401 || why === 'unauthenticated' || why === 'not_signed_in') return null;
        try { log(`  plus: turn credentials unavailable (${/^[a-z][a-z0-9_]{0,63}$/.test(why) ? why : 'error'}${error?.status ? ' ' + error.status : ''})`); } catch { /* 記録の失敗で止めない */ }
        return null;
      } finally {
        if (pending.get(key) === run) pending.delete(key);
      }
    })();
    pending.set(key, run);
    return run;
  }

  return {
    /**
     * 今ある鍵を返す（待たない。call.state の 2 秒ごとに呼ぶ）。無い・切れそうなら裏で取り直す
     * @param {string|null} ws チャンネルのワークスペース（個人は null）
     */
    peek(ws) {
      const row = held.get(keyOf(ws));
      if (!fresh(row)) void refresh(ws);
      return usable(row) ? out(row) : null;
    },
    /**
     * 鍵を返す。無ければ取り、waitMs までだけ待つ（call.join）。取れなければ null
     * @param {string|null} ws
     */
    async get(ws, { waitMs = TURN_WAIT_MS } = {}) {
      const row = held.get(keyOf(ws));
      if (fresh(row)) return out(row);
      let timer;
      const late = new Promise((resolve) => { timer = setTimeout(resolve, waitMs, null); timer.unref?.(); });   // wait: 鍵を待つ上限
      const got = await Promise.race([refresh(ws), late]);
      clearTimeout(timer);
      if (got) return out(got);
      const still = held.get(keyOf(ws));
      return usable(still) ? out(still) : null;
    },
    /** 覚えを捨てる（サインイン・サインアウト） */
    forget() { epoch++; held.clear(); pending.clear(); failed.clear(); },
  };
}
