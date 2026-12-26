// この PC（ホスト）を、鍵を持っている証明つきで Pleiad Plus に登録する。
//
// いつ: 起動したとき・ログインした直後・アカウントが変わったとき・ホストの鍵（identity）を作った直後。
//   ログインしていて account.status === 'plus' のときだけ行う。
//   ホストの鍵はこのモジュールが store.identity() で取る（登録には鍵が要る。作るのはこの 1 か所だけで、
//   リモートの接続口（connector.mjs）が有効化されたときに作る鍵と同じ仕組み・同じ置き場）。
//
// 手順（api の口の仕様どおり。証明は X25519 + HKDF + HMAC）:
//   1. GET /v1/hosts → 自分の hostId があり publicKey が同じなら、違う欄だけ PATCH して終わる
//   2. 無ければ POST /v1/hosts/challenge { hostId, publicKey } → { challengeId, nonce, serverPublicKey, expiresAt }
//   3. proof = base64url(HMAC-SHA256(HKDF-SHA256(X25519(ホストの秘密鍵, serverPublicKey), "pleiad host proof v1"), nonce ‖ utf8(hostId) ‖ utf8("register")))
//   4. PUT /v1/hosts/{hostId} { challengeId, proof, publicKey, name, platform, appVersion, syncPublicKey }
//   同期の公開鍵（syncPublicKey。core/plus/sync/keys.mjs）は、受け入れの v2 を知らない前の版の api にだけ送る
//   （載せずに登録済みなら 1 の PATCH で足す）。v2 の api では台帳の同期の公開鍵は同期の口（申し込み・始め直し・回復）でだけ変わり、
//   PUT・PATCH に載せると 400 bad_request syncPublicKey になる。api の版は /v1/auth/config の admission（無ければ前の版）で知り、
//   覚えが古くて 400 が返ったら、載せずに 1 回だけやり直す。
//
// その後: ホスト名が変わったら PATCH { name }、via:'plus' の端末の数が変わったら PATCH { deviceCount }。
//
// ホストの鍵はアカウントごと（core/remote/host-accounts.mjs）。鍵を取る前に prepare() でログイン中の人の鍵に切り替え、
// 台帳への要求は始めたときの uid のトークンに限る（client の expectedUid）。持ち主が替わったら reset() で前の人の覚えを捨てる。
//
// 誤り: 409 host_taken → state 'taken'（自動ではやり直さない。人の「つなぎ直す」で鍵を作り直す）、
//   429 host_limit → 'limit'、422 bad_proof → 新しい challenge で 1 回だけやり直し、
//   403 host_removed → 'removed'（error.permanent。外した PC は同じ鍵では戻れない。人の「この PC を登録し直す」で鍵を作り直す）、
//   426 update_required → 'update'（このアプリの版では登録できない。やり直さない）、
//   ネットの誤り・5xx → 'error' で 1 分おきにやり直す。
//
// 登録の外れ: 同期の 403 host・中継の 4401 host・30 分ごとの見直し（recheck）で
//   台帳に自分が無いと分かったら登録し直す（鍵の行が戻る）。GET /v1/hosts の removed に自分が by: 'user' で載っていれば
//   登録し直さず 'removed' で待つ（人の「この PC を登録し直す」= reregister で登録する）。
//   外れていたのを登録し直したときは、状態に notice: 'reregistered' を載せる。
//   v2 の api では外された PC は同じ鍵では戻れない（403 host_removed。誰が外したかに関係なく）。
//   'removed' に error.permanent: true を載せて待ち、やり直しの時計も回さない。戻すには鍵を作り直す
//   （人の「この PC を登録し直す」= remote.plusHostRebind。新しい hostId で登録する）。
//
// 要求の印（X-Pleiad-Admission: 2）は client.mjs がどの要求にも付ける。
//
// 状態は { state, hostId, error, notice? } の形で session.setHost() と onHostState() に渡す
// （state: none / registering / registered / removed / taken / limit / update / error）。
import { cleanLabel } from '../remote/pairing.mjs';
import { proofFor } from './tickets.mjs';
import { sharedWorkspaceIds } from '../remote/shared-host.mjs';

/** v2 の api が、PUT・PATCH に載せた同期の公開鍵を断った（400 bad_request syncPublicKey） */
const refusedSyncKey = e => e?.status === 400 && e?.code === 'bad_request' && /syncPublicKey/.test(String(e?.message ?? ''));

/** 台帳へ送るホスト名。1〜64 字・制御文字は除く（cleanLabel と同じ整え方） */
const hostNameFor = name => cleanLabel(name, 64) || 'host';

const PLATFORM = { win32: 'win32', darwin: 'darwin', linux: 'linux' };

/**
 * @param {object} o
 * @param {object} o.session   createPlusSession（signedIn・account・client・setHost・getIdToken）
 * @param {object} o.store     リモートの置き場（connector.mjs の remote.store。identity() / peekIdentity()）
 * @param {string} [o.appVersion]
 * @param {string} [o.platform]
 * @param {() => string} o.hostName   今のホスト名（cfg.hostName）
 * @param {() => number} o.plusDevices  via:'plus' の端末の数（PATCH deviceCount 用）
 * @param {(state: { state, hostId, error }) => void} [o.onHostState] 状態が変わるたび（session.setHost に加えて呼ぶ）
 * @param {(tenantIds: string[]) => void} [o.onWorkspacesRemoved] 共有していた組織から外されたとき（GET /v1/hosts の workspaces の差分。受け口は core/remote/shared-host.mjs）
 * @param {(tenantIds: string[]) => void} [o.onWorkspacesChanged] 今の共有先の組織の一覧を読むたび（再共有で「外された」印を消すため）
 * @param {() => Promise<string|null>} [o.syncPublicKey] 同期の公開鍵（raw 32 バイトの base64url）。無ければ送らない
 * @param {() => Promise<1|2|null>} [o.apiAdmission] api の受け入れの版（/v1/auth/config の admission。null = 前の版の api）
 * @param {Record<string, boolean> | (() => Record<string, boolean>)} [o.capabilities]  共有ホストの宣言（既定は空＝載せない）。
 *        サーバーは同意した PC・クラウドで shared-host.mjs の SHARED_HOST_CAPABILITIES_ON を返す関数を渡す。関数なら PUT のたびに読む（設定 › 共有 の同意で変わる）
 * @param {() => Promise<unknown>} [o.prepare]  鍵を取る前に呼ぶ（ホストの鍵をログイン中のアカウントのものにする）
 * @param {(uid: string, hosts: object[]) => Promise<void>} [o.restore] 返却した鍵と本人の台帳を照合する
 * @param {(line: string) => void} [o.log]
 * @param {number} [o.retryMs]  ネットの誤り・5xx のやり直しの間隔（既定 1 分）
 * @param {number} [o.recheckMs]  登録が外れていないかの見直しの間隔（既定 30 分。0 で見直さない）
 * @param {{ setTimeout: Function, clearTimeout: Function, setInterval: Function }} [o.timers] 試験の時計用
 */
export function createPlusHost({ session, store, appVersion = '', platform = process.platform,
  hostName, plusDevices, onHostState = () => {}, onWorkspacesRemoved = () => {}, onWorkspacesChanged = () => {}, log = () => {}, retryMs = 60_000, recheckMs = 30 * 60_000,
  syncPublicKey = async () => null, apiAdmission = async () => null, capabilities = {}, prepare = async () => {}, restore,
  timers = { setTimeout, clearTimeout, setInterval } } = {}) {
  let host = { state: 'none', hostId: null, error: null };
  let chain = Promise.resolve();
  let activeRegistration = null;
  let retryTimer = null;
  let registered = null;      // { hostId, publicKey, name, platform, deviceCount } — 最後に台帳へ送った/返ってきた値
  let badProofRetried = false;
  let tombstoned = null;      // 403 host_removed で断られた hostId（同じ鍵では戻れない。条件の見直しのたびに PUT を繰り返さない）
  let rechecking = null;
  let reading = null;
  let recheckTimer = null;
  let v2Seen = false;         // api が同期の公開鍵を断った（v2 の api）。覚えの admission が古くても送らない
  let sharedSeen = null;      // 前に見た、共有している組織の tenantId（初回は null。差分から「外された」を知る）
  let owner = 0;              // reset() のたびに進む。前の持ち主で始めた登録の結果は使わない

  /** 共有先の組織の一覧を覚え、前に在って今無いものを onWorkspacesRemoved に渡す（初回の覚えは渡さない） */
  function noteWorkspaces(now) {
    const before = sharedSeen;
    sharedSeen = now;
    onWorkspacesChanged([...now]);
    if (!before) return;
    const gone = [...before].filter(id => !now.has(id));
    if (gone.length) onWorkspacesRemoved(gone);
  }

  function setHost(next) {
    host = next;
    session.setHost(next);
    onHostState(next);
    if (next.state === 'registered' && !recheckTimer && recheckMs > 0) {
      recheckTimer = timers.setInterval(() => { void recheck(); }, recheckMs);
      recheckTimer?.unref?.();
    }
  }

  const eligible = () => {
    const s = session.snapshot?.() ?? {};
    return s.signedIn === true && s.account?.status === 'plus';
  };

  /** 外された PC（v2 の api では同じ鍵で戻れない） */
  function removedForGood(hostId) {
    log('plus host: removed (permanent)');
    registered = null;
    setHost({ state: 'removed', hostId, error: { code: 'host_removed', permanent: true } });
  }

  /** 始めたときのアカウントのトークンでだけ送る（途中で別の人がログインしたら、前の人の鍵を次の人の台帳に載せない） */
  const request = (method, path, uid, body) => session.client.request(method, path,
    { ...(body === undefined ? {} : { body }), ...(uid ? { expectedUid: uid } : {}) });
  const signedInUid = () => session.snapshot?.()?.uid || undefined;

  /** PUT・PATCH を送る。同期の公開鍵を v2 の api に断られたら、載せずに 1 回だけやり直す */
  async function sendHost(method, path, uid, body) {
    try { return await request(method, path, uid, body); }
    catch (e) {
      if (!refusedSyncKey(e) || body.syncPublicKey === undefined) throw e;
      v2Seen = true;
      const { syncPublicKey: _drop, ...rest } = body;
      if (method === 'PATCH' && !Object.keys(rest).length) return null;
      return await request(method, path, uid, rest);
    }
  }

  /** force: 利用者が外した PC でも登録し直す（人の「この PC を登録し直す」） */
  async function registerOnce({ force = false, knownList } = {}) {
    const mineOwner = owner, uid = signedInUid();
    const stale = () => owner !== mineOwner;
    const identity = await store.identity();   // 登録には鍵が要る。無ければここで作る（store が直列化する）
    const { hostId } = identity;
    const publicKey = identity.publicKey.toString('base64url');
    const body = { name: hostNameFor(hostName()), platform: PLATFORM[platform] ?? 'linux', appVersion };
    const admission = v2Seen ? 2 : await apiAdmission().catch(() => null);
    const legacyApi = admission == null;
    // 同期の公開鍵を載せるのは前の版の api にだけ
    const syncPub = legacyApi ? await syncPublicKey() : null;

    if (stale()) return;
    setHost({ state: 'registering', hostId, error: null });
    // 1. すでに載っているか
    const list = knownList ?? await request('GET', '/v1/hosts', uid);
    if (stale()) return;
    const mine = Array.isArray(list?.hosts) ? list.hosts.find(h => h?.hostId === hostId) : null;
    if (mine && mine.publicKey === publicKey) {
      noteWorkspaces(sharedWorkspaceIds(mine));
      registered = { hostId, publicKey, name: mine.name, platform: mine.platform, deviceCount: mine.deviceCount ?? null };
      const patch = {};
      if (mine.name !== body.name) patch.name = body.name;
      if (mine.platform !== body.platform) patch.platform = body.platform;
      if (syncPub && mine.syncPublicKey !== syncPub) patch.syncPublicKey = syncPub;
      if (Object.keys(patch).length) {
        await sendHost('PATCH', `/v1/hosts/${hostId}`, uid, patch);
        if (stale()) return;
        const { syncPublicKey: _sent, ...kept } = patch;
        registered = { ...registered, ...kept };
      }
      setHost({ state: 'registered', hostId, error: null });
      return;
    }
    // 利用者がこの PC を外した: 人が登録し直すまで待つ（運営が外した・記録が無いときは登録し直す）
    const removed = !mine && Array.isArray(list?.removed) ? list.removed.find(r => r?.hostId === hostId) : null;
    // v2 の api: 誰が外しても戻れない（PUT は 403 host_removed）
    if (removed && !legacyApi) return removedForGood(hostId);
    if (removed?.by === 'user' && !force) {
      log('plus host: removed by user');
      registered = null;
      setHost({ state: 'removed', hostId, error: { code: 'host_removed' } });
      return;
    }
    if (!mine && tombstoned === hostId && !force) return removedForGood(hostId);
    const wasLost = !mine && (Boolean(removed) || registered?.hostId === hostId);   // つなぎ直し（hostId が替わる）は外れではない
    const capsNow = typeof capabilities === 'function' ? capabilities() : capabilities;
    // 2-4. challenge → proof → PUT
    const challenge = await request('POST', '/v1/hosts/challenge', uid, { hostId, publicKey });
    const put = {
      challengeId: challenge.challengeId,
      proof: proofFor({ privateKey: identity.privateKey, hostId, nonce: challenge.nonce, serverPublicKey: challenge.serverPublicKey, purpose: 'register' }),
      publicKey,
      ...body,
      // 共有ホストの宣言。同意した PC・クラウドは PUT のたびに送る（載せなければ「何もできない」扱い）。同意が無ければ載せない
      ...(capsNow && Object.keys(capsNow).length ? { capabilities: capsNow } : {}),
      ...(syncPub ? { syncPublicKey: syncPub } : {}),
    };
    const out = await sendHost('PUT', `/v1/hosts/${hostId}`, uid, put);
    if (stale()) return;
    registered = { hostId, publicKey, name: body.name, platform: body.platform, deviceCount: out?.host?.deviceCount ?? null };
    badProofRetried = false;
    if (wasLost) log('plus host: registered again');
    setHost({ state: 'registered', hostId, error: null, ...(wasLost ? { notice: 'reregistered' } : {}) });
  }

  async function run({ force = false } = {}) {
    retryTimer && timers.clearTimeout(retryTimer);
    retryTimer = null;
    if (!eligible()) return;
    let knownList;
    try {
      await prepare();
      const uid = signedInUid(), before = owner;
      if (uid && restore && store.hasReleasedKey()) {
        try { knownList = await request('GET', '/v1/hosts', uid); }
        catch (e) {
          if (before !== owner || uid !== signedInUid()) return;
          throw e;
        }
        if (before !== owner || uid !== signedInUid()) return;
        if (Array.isArray(knownList?.hosts)) await restore(uid, knownList.hosts);
        if (uid !== signedInUid() || store.account() !== uid) return;
      }
    } catch (e) { fail(e, host.hostId); return; }
    const mineOwner = owner;
    try {
      await registerOnce({ force, knownList });
    } catch (e) {
      // 持ち主が替わった後の失敗は、前の人の登録の結果なので捨てる
      if (owner !== mineOwner) return;
      const code = e?.code;
      const hostId = host.hostId ?? (await store.peekIdentity().catch(() => null))?.hostId ?? null;
      if (e?.status === 409 && code === 'host_taken') {
        log('plus host: host_taken');
        setHost({ state: 'taken', hostId, error: { code: 'host_taken' } });
        return;
      }
      if (e?.status === 403 && code === 'host_removed') {
        tombstoned = hostId;
        removedForGood(hostId);
        return;
      }
      if (e?.status === 429 && code === 'host_limit') {
        log('plus host: host_limit');
        setHost({ state: 'limit', hostId, error: { code: 'host_limit' } });
        return;
      }
      if (e?.status === 426) {
        log('plus host: update required');
        setHost({ state: 'update', hostId, error: { code: 'update_required' } });
        return;
      }
      if (e?.status === 422 && code === 'bad_proof' && !badProofRetried) {
        badProofRetried = true;
        try { await registerOnce({ force }); }
        catch (e2) { fail(e2, hostId); }
        return;
      }
      fail(e, hostId);
    }
  }

  function fail(e, hostId) {
    // ネットの誤り・5xx・残った 422 は error。1 分おきにやり直す
    const reason = e?.code === 'SECRET_UNDECRYPTABLE' ? 'could not decrypt host credentials'
      : e?.code === 'SECRET_LOCKED' ? 'secret storage unavailable'
      : e?.code === 'SECRET_FILE_BROKEN' ? 'invalid secret file' : 'registration failed';
    log(`plus host: ${e?.code ?? 'error'} (${e?.status ?? '-'}) ${reason}`);
    setHost({ state: 'error', hostId, error: { code: e?.code ?? 'error' } });
    retryTimer = timers.setTimeout(() => { retryTimer = null; void maybeRegister(); }, retryMs);
    retryTimer?.unref?.();
  }

  /** 条件を満たすときだけ登録を直列に行う。条件が変わったときに呼ぶ。 */
  function maybeRegister() {
    if (activeRegistration) return activeRegistration;
    chain = chain.catch(() => {}).then(() => (eligible() ? run() : undefined));
    const current = chain.finally(() => {
      if (activeRegistration === current) activeRegistration = null;
    });
    activeRegistration = current;
    return current;
  }

  /** 人の「この PC を登録し直す」: 利用者が外した PC でも登録する */
  function reregister() {
    chain = chain.catch(() => {}).then(() => (eligible() ? run({ force: true }) : undefined));
    return chain;
  }

  /**
   * 登録が外れていないか確かめ直す（同期の 403 host・中継の 4401 host・30 分ごと）。
   * 台帳に自分が無ければ maybeRegister（利用者が外したなら removed で止まる）。同時に 1 本だけ
   */
  function recheck() {
    if (rechecking) return rechecking;
    rechecking = (async () => {
      if (!eligible() || host.state !== 'registered' || !host.hostId) return;
      const mineOwner = owner;
      const list = await request('GET', '/v1/hosts', signedInUid());
      if (owner !== mineOwner) return;
      const mine = Array.isArray(list?.hosts) ? list.hosts.find(h => h?.hostId === host.hostId) : null;
      if (mine) { noteWorkspaces(sharedWorkspaceIds(mine)); return; }
      noteWorkspaces(new Set());   // 台帳から外れた = 共有していた先もすべて外れた
      log('plus host: registration lost');
      await maybeRegister();
    })().catch(e => log(`plus host: recheck failed (${e?.code ?? 'error'})`)).finally(() => { rechecking = null; });
    return rechecking;
  }

  /**
   * 共有先の一覧を確かめ直す（メンバーの実行を始める前の確かめ。再起動のあとは「外された」の記憶が無いので、
   * 共有中と確かめられたものだけを通す）。登録済みなら recheck と同じ。起動直後など登録前は、登録を変えずに一覧だけ読む。
   * 読めなかった・台帳に無いときは何も覚えない（呼び出し側は共有中と確かめられなかったものとして扱う）
   */
  function confirmWorkspaces() {
    if (host.state === 'registered') return recheck();
    if (reading) return reading;
    reading = (async () => {
      // 起動やサインインの直後は、ログイン済みでも契約（account）をまだ読めていない。読み終えるのを待ってから決める
      // （待たずに戻ると、直後の 1 通目が「共有先と確かめられない」で断られる）
      const first = session.snapshot?.() ?? {};
      if (first.signedIn === true && !first.account && typeof session.status === 'function') await session.status({ refresh: true }).catch(() => {});
      if (!eligible()) return;
      await prepare();
      const mineOwner = owner;
      const hostId = host.hostId ?? (await store.peekIdentity().catch(() => null))?.hostId ?? null;
      if (!hostId) return;
      const list = await request('GET', '/v1/hosts', signedInUid());
      if (owner !== mineOwner) return;
      const mine = Array.isArray(list?.hosts) ? list.hosts.find(h => h?.hostId === hostId) : null;
      if (mine) noteWorkspaces(sharedWorkspaceIds(mine));
    })().catch(e => log(`plus host: workspaces read failed (${e?.code ?? 'error'})`)).finally(() => { reading = null; });
    return reading;
  }

  /** PATCH { name }（ホスト名が変わったとき。未登録なら次の登録で送る） */
  async function syncName() {
    const next = hostNameFor(hostName());
    if (host.state === 'registered' && registered && registered.name !== next) {
      await session.client.request('PATCH', `/v1/hosts/${registered.hostId}`, { body: { name: next } });
      registered.name = next;
    }
  }

  /** PATCH { deviceCount }（via:'plus' の端末の数が変わったとき。0〜64） */
  async function syncDeviceCount() {
    const next = Math.max(0, Math.min(64, plusDevices()));
    if (host.state === 'registered' && registered && registered.deviceCount !== next) {
      await session.client.request('PATCH', `/v1/hosts/${registered.hostId}`, { body: { deviceCount: next } });
      registered.deviceCount = next;
    }
  }

  /** ホストの鍵の持ち主が替わった: 前の人の登録の覚えと共有先を捨てる。走っている登録の結果は使わない */
  function reset() {
    owner++;
    if (retryTimer) timers.clearTimeout(retryTimer);
    retryTimer = null;
    activeRegistration = null;
    rechecking = null;
    reading = null;
    registered = null;
    tombstoned = null;
    badProofRetried = false;
    noteWorkspaces(new Set());   // 前の人の共有先は、次の人の共有ではない
    sharedSeen = null;
    setHost({ state: 'none', hostId: null, error: null });
  }

  return {
    maybeRegister,
    reset,
    recheck,
    confirmWorkspaces,
    reregister,
    /** ホスト名・端末数の変更の通知（失敗は記録だけ。次の登録で帳尻が合う） */
    syncName: () => syncName().catch(e => log(`plus host: name patch failed (${e?.code ?? e})`)),
    syncDeviceCount: () => syncDeviceCount().catch(e => log(`plus host: deviceCount patch failed (${e?.code ?? e})`)),
    /** 今の状態（{ state, hostId, error }） */
    host: () => host,
  };
}
