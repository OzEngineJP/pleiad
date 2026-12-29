// Pleiad Plus のセッション。ログイン（外のブラウザー + ループバック + PKCE）・保管・更新・ログアウト・状態。
//
// 保管するのは更新トークンだけ（<data>/plus-secrets.json の鍵 `plus:session`、ほかの秘密と同じ secretCipher）。
// ID トークンと期限はメモリにだけ置く。
// ログインの基盤の値（projectId・apiKey）はアプリに焼き込まず、/v1/auth/config（core/plus/config.mjs）から読む。
// ID トークン・更新トークン・code・codeVerifier・state の値はログにも誤りの文にも書かない。
import http from 'node:http';
import crypto from 'node:crypto';
import { t } from '../i18n.mjs';
import { oauthSuccessHtml, oauthErrorHtml } from '../auth/oauth-page.mjs';
import { PlusError, createPlusClient } from './client.mjs';
import { validDisplayName } from '../../web/plus-profile.mjs';

export { PlusError };

// ID トークンの更新が失敗して眠っている間に要求が来たら、眠りを切り上げる。直前の失敗からはこれだけ空ける（連打しない）
const REFRESH_WAKE_GAP_MS = 2_000;
const STORE_KEY = 'plus:session';
/** 期限が切れたログインの { uid }。もう一度ログインするかログアウトするまで、誰のデータを開いているかをこれで覚える */
const EXPIRED_KEY = 'plus:expired';
/** 更新の拒否のうち、同じ人がログインし直せば続けられる物 */
const EXPIRED_GRANTS = ['TOKEN_EXPIRED', 'INVALID_REFRESH_TOKEN'];
const GRANT_ERRORS = ['TOKEN_EXPIRED', 'USER_DISABLED', 'USER_NOT_FOUND', 'INVALID_REFRESH_TOKEN'];
const b64url = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function listen(port, host) {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once('error', reject);
    server.listen(port, host, () => { server.off('error', reject); resolve(server); });
  });
}
const closeServer = server => { try { server.closeAllConnections?.(); } catch {} try { server.close(); } catch {} };
const page = (res, status, html) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(html); };

/** GET /v1/account のうち使う欄だけ（ほかは読まない）。free のとき plan・limits・usage・sync は null */
function pickAccount(body) {
  if (!body || typeof body !== 'object' || typeof body.uid !== 'string') return null;
  const pick = (v, keys) => (v && typeof v === 'object' ? Object.fromEntries(keys.map(k => [k, v[k]])) : null);
  const displayName = validDisplayName(body.displayName);
  return {
    uid: body.uid,
    email: typeof body.email === 'string' ? body.email : null,
    // 人に見せる名前（本人が決めた名前。初期値は Google のアカウント名）。無い・不正なら欄ごと持たない（画面は personName でメールの @ より前に戻す）
    ...(displayName && { displayName }),
    // デスクトップから名前を変えられる api か（PATCH /v1/account/profile）。古い api は返さず、名前を変える入口を出さない
    ...(body.displayNameEditable === true && { displayNameEditable: true }),
    provider: typeof body.provider === 'string' ? body.provider : null,
    status: ['plus', 'free', 'disabled'].includes(body.status) ? body.status : 'free',
    plan: pick(body.plan, ['id', 'name']),
    ...(body.personalAccess ? { personalAccess: pick(body.personalAccess, ['mode', 'reason', 'endedAt', 'readOnlyUntil']) } : {}),
    limits: pick(body.limits, ['hosts', 'devicesPerHost', 'creditsPerMonth', 'syncBytes']),
    usage: pick(body.usage, ['credits', 'periodStart', 'resetAt']),
    ...(body.billing ? { billing: pick(body.billing, ['state', 'source', 'renewsAt', 'endsAt', 'graceEndsAt', 'manage', 'contracts', 'canPurchase']) } : {}),
    sync: pick(body.sync, ['enabled']),
    // プロフィール画像の版（無ければ null）と、Google の写真を写せるか。古い api は avatarVersion を返さず、欄ごと持たない（画像の入口を出さない）
    ...(Object.hasOwn(body, 'avatarVersion') && {
      avatarVersion: Number.isSafeInteger(body.avatarVersion) && body.avatarVersion > 0 ? body.avatarVersion : null,
      googlePhoto: body.googlePhoto === true,
    }),
  };
}

/**
 * @param {object} o
 * @param {object} o.config   createPlusConfig の結果
 * @param {object} o.secrets  createSecretStore の結果（<data>/plus-secrets.json）
 * @param {(url: string) => void} [o.openExternal] ログインのページを既定のブラウザーで開く
 * @param {() => string} [o.lang] 今の画面の言語（ja|en）
 * @param {Function} [o.fetchFn]
 * @param {Function} [o.now]
 * @param {{ setTimeout: Function, clearTimeout: Function }} [o.timers] 試験の時計用
 * @param {number} [o.loginTtlMs] ループバックの受け口を閉じるまで（既定 10 分）
 * @param {number} [o.refreshRetryMs] 更新の取り直しの間隔（既定 1 分）
 * @param {number} [o.refreshRetries] 更新の取り直しの回数（既定 5）
 * @param {number} [o.accountIntervalMs] ログイン中の account の読み直し（既定 15 分）
 * @param {number} [o.accountThrottleMs] 画面の refresh の間隔（既定 30 秒）
 */
export function createPlusSession({ config, secrets, openExternal = () => {}, lang = () => 'en', fetchFn = fetch,
  now = Date.now, timers = { setTimeout, clearTimeout },
  loginTtlMs = 10 * 60_000, refreshRetryMs = 60_000, refreshRetries = 5, accountIntervalMs = 15 * 60_000, accountThrottleMs = 30_000,
  appVersion = '0.0.0', log = console.error } = {}) {
  let wakeRefresh = null;       // 更新の失敗の後で眠っている間だけ、起こす手

  /** 更新の失敗の後の眠り。ふだんは refreshRetryMs、要求が来たら失敗から REFRESH_WAKE_GAP_MS で起きる。眠った長さを返す */
  function pauseRefresh() {
    return new Promise(resolve => {
      const since = now();
      let timer = null, woken = false;
      const done = () => { wakeRefresh = null; resolve(woken ? Math.min(refreshRetryMs, now() - since) : refreshRetryMs); };
      const arm = ms => { timer = timers.setTimeout(done, ms); timer?.unref?.(); };
      arm(refreshRetryMs);
      wakeRefresh = () => {
        wakeRefresh = null;
        woken = true;
        timers.clearTimeout(timer);
        const gap = Math.min(refreshRetryMs, REFRESH_WAKE_GAP_MS) - (now() - since);
        if (gap > 0) arm(gap); else done();
      };
    });
  }

  let generation = 0;
  let stored = null;            // { refreshToken, uid, email, tokenProjectId, apiKey, savedAt }
  let idToken = null, idTokenExpiresAt = 0;
  let account = null;           // 最後に読めた account
  let reachable = true;
  let read = false;             // 保管してあるログインを読み終えたか。読めなかった時は error に残る
  let expired = null;           // { uid }。期限が切れて、まだログインし直していない人
  let error = null;             // { code: 'relogin' | 'locked' | 'undecryptable' | 'save_failed' } | null
  let host = null;              // B4 が埋める（この PC の登録の結果）
  let loginPhase = 'idle';      // 'idle' | 'waiting' | 'finishing' | 'failed'
  let loginAbandoned = false;   // failed のうち、人が自分でやめたもの
  let flow = null;              // 進行中のログイン { server, state, verifier, redirectUri, timer }
  let refreshing = null;        // single-flight
  let cachedCfg = null;         // 最後に読めた /v1/auth/config
  let accountTimer = null, accountLastAt = 0, accountPolling = null;
  let accountReadAt = 0;        // GET /v1/account を最後に読めた時刻（読めなかった・403 のときは進めない）
  const listeners = new Set();

  const client = createPlusClient({
    config, appVersion, fetchFn,
    async getIdToken({ force, expectedUid } = {}) {
      const token = await getIdToken({ force });
      if (expectedUid !== undefined) {
        // A scoped operation may span several requests or wait for approval.
        // Check the token that will actually be sent, including after a refresh.
        let claims;
        try { claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')); } catch {}
        if (claims?.sub !== expectedUid || stored?.uid !== expectedUid) {
          throw new PlusError({ status: 403, code: 'forbidden', message: 'Pleiad Plus account changed' });
        }
      }
      return token;
    },
    onAuthFailure: () => void clearSession({ code: 'relogin' }),
    onNotPlus: () => { void fetchAccount(); },
    onAccountDisabled: () => { if (signedIn()) { account = { uid: stored.uid, ...account, status: 'disabled' }; emit('account'); } },
  });

  const signedIn = () => Boolean(stored?.refreshToken);

  const known = () => read && !['locked', 'undecryptable'].includes(error?.code);
  function statusShape() {
    const d = config.derive(cachedCfg);
    return {
      available: d.available,
      state: d.state,
      loginKnown: known(),
      needsUpdate: d.needsUpdate,
      signedIn: signedIn(),
      login: { phase: loginPhase, ...(loginPhase === 'failed' && loginAbandoned && { abandoned: true }) },
      account,
      accountReadAt: accountReadAt || null,
      uid: stored?.uid ?? null,
      // ログインのときに覚えたメール。account を読めるまでの間も、設定のアカウントの行に出す
      email: stored?.email ?? null,
      reachable,
      error,
      urls: { account: cachedCfg?.urls?.account ?? null, profile: cachedCfg?.urls?.profile ?? null },
      ...(cachedCfg?.billing ? { billingConfig: cachedCfg.billing } : {}),
      host,
      checkedAt: new Date(now()).toISOString(),
    };
  }

  function emit(type) {
    const status = statusShape();
    for (const fn of [...listeners]) { try { fn({ type, status }); } catch {} }
  }

  /** 保管とメモリを消す（relogin・更新の拒否・ログアウト）。知らせは signedOut */
  async function clearSession(err) {
    generation++;
    if (err?.code === 'relogin') expired = stored?.uid ? { uid: stored.uid } : expired;
    else {
      expired = null;
      if (error?.code === 'relogin') error = null;
    }
    stored = null; idToken = null; idTokenExpiresAt = 0; account = null; accountReadAt = 0;
    stopAccountPoll();
    if (err) error = err;
    await (expired ? secrets.set(EXPIRED_KEY, expired) : secrets.delete(EXPIRED_KEY)).catch(() => {});
    await secrets.delete(STORE_KEY).catch(() => {});
    emit('signedOut');
  }

  /** 保管が読めない（SECRET_LOCKED・SECRET_FILE_BROKEN）。消さずに locked */
  function lockSession() {
    generation++;
    stored = null; idToken = null; idTokenExpiresAt = 0; account = null; accountReadAt = 0;
    error = { code: 'locked' };
  }

  function checkSession(expected) {
    if (generation !== expected) throw new PlusError({ status: 401, code: 'unauthenticated', message: t('plus.signedOut') });
  }

  async function saveStored(session, value) {
    checkSession(session);
    await secrets.set(STORE_KEY, value);
    checkSession(session);
    stored = value;
    if (expired) {
      expired = null;
      await secrets.delete(EXPIRED_KEY).catch(() => {});
    }
  }

  // ---- /v1/auth/config と tokenProjectId の照合 -----------------------------------------------------------

  async function loadConfig({ fresh = false } = {}) {
    const next = await config.get({ fresh });
    const before = cachedCfg;
    cachedCfg = next;
    // 保管した tokenProjectId が /v1/auth/config の projectId と違う → 保管を消して relogin
    if (stored && cachedCfg?.token?.projectId && stored.tokenProjectId !== cachedCfg.token.projectId) {
      await clearSession({ code: 'relogin' });
    }
    // state だけでなく minClient・URL の変化も、裏の読み直しの後に画面と判定へ伝える
    if (listeners.size && JSON.stringify(cachedCfg ?? null) !== JSON.stringify(before ?? null)) emit('config');
    return cachedCfg;
  }
  config.onChange?.(() => { loadConfig().catch(() => {}); });

  // ---- ID トークンの取り直し -------------------------------------------------

  async function refreshOnce(session) {
    const cfg = cachedCfg ?? await loadConfig();
    checkSession(session);
    const refreshUrl = cfg?.urls?.refresh;
    const apiKey = stored?.apiKey || cfg?.token?.apiKey;
    if (!refreshUrl || !apiKey || !stored?.refreshToken) throw new PlusError({ code: 'network', message: t('plus.unreachable') });
    let res;
    try {
      res = await fetchFn(`${refreshUrl}?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: stored.refreshToken }).toString(),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      throw new PlusError({ code: 'network', message: String(e?.message ?? e).slice(0, 200) });
    }
    const body = await res.json().catch(() => null);
    checkSession(session);
    if (res.status === 400) {
      const message = String(body?.error?.message ?? '');
      if (GRANT_ERRORS.some(code => message.startsWith(code))) {
        await clearSession(EXPIRED_GRANTS.some(code => message.startsWith(code)) ? { code: 'relogin' } : undefined);
        throw new PlusError({ status: 400, code: 'unauthenticated', message: t('plus.signedOut') });
      }
      throw new PlusError({ status: 400, code: 'bad_request', message: 'refresh rejected' });
    }
    if (!res.ok) throw new PlusError({ status: res.status, code: 'network', message: `HTTP ${res.status}` });
    if (typeof body?.id_token !== 'string' || !body.id_token) throw new PlusError({ code: 'network', message: 'bad refresh response' });
    // refresh_token が替わったら保管し直す
    if (typeof body.refresh_token === 'string' && body.refresh_token !== stored.refreshToken) {
      await saveStored(session, { ...stored, refreshToken: body.refresh_token, savedAt: new Date(now()).toISOString() });
      checkSession(session);
    }
    idToken = body.id_token;
    idTokenExpiresAt = now() + (Number(body.expires_in) || 3600) * 1000;
    if (!reachable) { reachable = true; emit('account'); }
    return idToken;
  }

  async function doRefresh() {
    const session = generation;
    // 諦めるまでに眠る長さの合計。要求で早く起きた分は回数でなく長さで引く（要求が続いても早く諦めない）
    let rest = (refreshRetries - 1) * refreshRetryMs;
    for (;;) {
      try { return await refreshOnce(session); }
      catch (e) {
        if (!(e instanceof PlusError) || e.code !== 'network') throw e;
        if (reachable) { reachable = false; emit('account'); }
        if (rest <= 0) throw e;
        rest -= await pauseRefresh();
      }
    }
  }

  /** 使ってよい ID トークン。期限の 5 分前を過ぎていたら取り直す（single-flight）。force は 401 の取り直し */
  async function getIdToken({ force = false } = {}) {
    if (!signedIn()) throw new PlusError({ status: 401, code: 'unauthenticated', message: t('plus.notSignedIn') });
    if (!force && idToken && now() < idTokenExpiresAt - 5 * 60_000) return idToken;
    refreshing ??= doRefresh().finally(() => { refreshing = null; });
    wakeRefresh?.();   // 前の失敗の後で眠っていれば、この要求のためにすぐやり直す
    return refreshing;
  }

  // ---- account --------------------------------------------------------------------------------------------

  async function fetchAccount() {
    if (!signedIn()) return;
    accountPolling ??= (async () => {
      try {
        const uid = stored.uid;
        const next = pickAccount(await client.request('GET', '/v1/account'));
        if (next && stored?.uid === uid && next.uid === uid) {
          account = next;
          accountReadAt = now();
          if (!reachable) reachable = true;
          emit('account');
        }
      } catch (e) {
        if (e instanceof PlusError && (e.code === 'unauthenticated' || !signedIn())) { /* セッション切れは別の経路で知らせる */ }
        if (reachable) { reachable = false; emit('account'); }
      } finally { accountPolling = null; accountLastAt = now(); }
    })();
    return accountPolling;
  }

  function startAccountPoll() {
    stopAccountPoll();
    accountTimer = timers.setTimeout(() => { accountTimer = null; void fetchAccount().then(() => { if (signedIn()) startAccountPoll(); }); }, accountIntervalMs);
    accountTimer?.unref?.();
  }
  function stopAccountPoll() { if (accountTimer !== null) { timers.clearTimeout(accountTimer); accountTimer = null; } }

  // ---- ログイン（ループバック + PKCE） -----------------------------------------------------------------------

  function failLogin(message, cause) {
    if (!flow) return;
    // 戻って来なかった（ブラウザーを閉じた）・ログインの画面で取り消した。失敗の理由を出さない画面が見分ける
    loginAbandoned = message === 'timeout' || message === 'authorization denied';
    // 外部から届いたエラー文や URL のパラメーターは記録しない。
    const code = ['SECRET_LOCKED', 'SECRET_FILE_BROKEN', 'SECRET_UNDECRYPTABLE', 'EACCES', 'EPERM', 'ENOSPC', 'EIO', 'EROFS'].includes(cause?.code)
      ? cause.code : error?.code === 'save_failed' ? 'save_failed' : 'login_failed';
    log(`plus login: ${code} (${message})`);
    const f = flow;
    flow = null;
    timers.clearTimeout(f.timer);
    closeServer(f.server);
    loginPhase = 'failed';
    emit('login');
  }

  async function finishLogin(f, code, res) {
    const session = generation;
    // 5. コードをトークンに替える
    let body = null;
    try {
      const r = await fetchFn(`${config.apiBase}/v1/auth/token`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, codeVerifier: f.verifier, redirectUri: f.redirectUri }),
        signal: AbortSignal.timeout(10_000),
      });
      body = await r.json().catch(() => null);
      if (!r.ok) throw new PlusError({ status: r.status, code: body?.error?.code ?? 'http', message: 'token exchange failed' });
    } catch (e) {
      page(res, 400, oauthErrorHtml(t('plus.signInFailed')));
      if (flow === f) failLogin('token exchange failed');
      return;
    }
    if (flow !== f) return;
    if (typeof body?.idToken !== 'string' || typeof body?.refreshToken !== 'string') {
      page(res, 400, oauthErrorHtml(t('plus.signInFailed')));
      failLogin('bad token response');
      return;
    }
    try {
      await saveStored(session, {
        refreshToken: body.refreshToken, uid: body.uid ?? null, email: body.email ?? null,
        tokenProjectId: body.tokenProjectId ?? null, apiKey: body.apiKey ?? null, savedAt: new Date(now()).toISOString(),
      });
      checkSession(session);
    } catch (e) {
      if (flow !== f) return;
      error = { code: 'save_failed' };
      page(res, 500, oauthErrorHtml(t('plus.saveFailed')));
      return failLogin('could not save login', e);
    }
    generation++;
    idToken = body.idToken;
    idTokenExpiresAt = Number(body.expiresAt) || now() + 3600_000;
    page(res, 200, oauthSuccessHtml(t('plus.signedIn')));
    timers.clearTimeout(f.timer);
    closeServer(f.server);
    flow = null;
    loginPhase = 'idle';
    error = null;
    // トークンの交換でサーバーに届いた。前に届かなかった印を残すと、account を読むまでの間もプランが「読み込めませんでした」になる
    reachable = true;
    emit('login');
    emit('signedIn');
    startAccountPoll();
    void fetchAccount();
  }

  function handleCallback(f, req, res) {
    let url;
    try { url = new URL(req.url ?? '/', f.redirectUri); } catch { return page(res, 400, oauthErrorHtml(t('plus.signInFailed'))); }
    if (url.pathname !== '/callback') return page(res, 404, oauthErrorHtml('Not found.'));
    if (flow !== f || loginPhase !== 'waiting') return page(res, 409, oauthErrorHtml(t('plus.signInFailed')));
    // state を定数時間で照合（長さが違えば不一致）
    const got = Buffer.from(String(url.searchParams.get('state') ?? ''));
    const want = Buffer.from(f.state);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
      page(res, 400, oauthErrorHtml(t('plus.signInFailed')));
      return failLogin('state mismatch');
    }
    const errParam = url.searchParams.get('error');
    if (errParam) {
      page(res, 400, oauthErrorHtml(t('plus.signInFailed')));
      return failLogin(errParam === 'access_denied' ? 'authorization denied' : 'authorization failed');
    }
    const code = url.searchParams.get('code');
    if (!code) {
      page(res, 400, oauthErrorHtml(t('plus.signInFailed')));
      return failLogin('no code');
    }
    timers.clearTimeout(f.timer);
    loginPhase = 'finishing';
    emit('login');
    void finishLogin(f, code, res);
  }

  /**
   * ログインを始める。`{ started: true }` を返し、完了・失敗は status() の login.phase と onChange で分かる。
   * 途中でもう一度呼ばれたら前の試みを捨てて（受け口も閉じて）新しく始める。
   * maintenance のときは PlusError({ code: 'maintenance' }）、needsUpdate のときは PlusError({ code: 'update' }）。
   */
  async function login() {
    const cfg = await loadConfig({ fresh: true });
    const d = config.derive(cfg);
    if (!d.available) throw new PlusError({ code: 'off', message: t('plus.unavailable') });
    if (cfg?.state === 'maintenance') throw new PlusError({ code: 'maintenance', message: t('plus.maintenance') });
    if (d.needsUpdate) throw new PlusError({ code: 'update', message: t('plus.needsUpdate') });
    if (typeof cfg?.urls?.login !== 'string' || !cfg.urls.login) throw new PlusError({ code: 'network', message: t('plus.unreachable') });

    // 前の試みを捨てる
    cancelLogin();

    const verifier = b64url(crypto.randomBytes(32));
    const state = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    let host = '127.0.0.1';
    let server = await listen(0, '127.0.0.1').catch(() => null);
    if (!server) { host = 'localhost'; server = await listen(0, 'localhost'); }
    const port = server.address().port;
    const f = { server, state, verifier, redirectUri: `http://${host}:${port}/callback`, timer: null };
    server.on('request', (req, res) => handleCallback(f, req, res));
    f.timer = timers.setTimeout(() => failLogin('timeout'), loginTtlMs);
    f.timer?.unref?.();
    flow = f;
    if (error?.code === 'save_failed') error = null;
    loginPhase = 'waiting';
    emit('login');
    const url = `${cfg.urls.login}?client=desktop&redirect_uri=${encodeURIComponent(f.redirectUri)}&state=${encodeURIComponent(state)}&code_challenge=${challenge}&code_challenge_method=S256&lang=${encodeURIComponent(lang())}`;
    try { openExternal(url); } catch {}
    return { started: true };
  }

  /** 進行中のログインをやめる。状態は idle に戻す */
  function cancelLogin() {
    if (!flow) { if (loginPhase !== 'idle') { loginPhase = 'idle'; emit('login'); } return statusShape(); }
    const f = flow;
    flow = null;
    timers.clearTimeout(f.timer);
    closeServer(f.server);
    loginPhase = 'idle';
    emit('login');
    return statusShape();
  }

  /** 保管してあるログインと、期限が切れた人を読む。読めなければ投げる */
  async function readSaved() {
    stored = (await secrets.get(STORE_KEY)) ?? null;
    expired = stored ? null : (await secrets.get(EXPIRED_KEY)) ?? null;
    error = expired ? { code: 'relogin' } : null;
  }

  // ---- 外に出す口 -------------------------------------------------------------------------------------------

  return {
    client,
    /** 起動時に 1 回。保管を読み、config を読み、tokenProjectId を照合し、ログイン中なら account を読む */
    async init() {
      try { await readSaved(); }
      catch (e) {
        if (e?.code === 'SECRET_LOCKED' || e?.code === 'SECRET_FILE_BROKEN') lockSession();
        else if (e?.code === 'SECRET_UNDECRYPTABLE') {
          lockSession();
          error = { code: 'undecryptable' };
          log('plus: SECRET_UNDECRYPTABLE (could not decrypt saved login)');
        } else throw e;
      }
      read = true;
      await loadConfig();
      emit('config');
      if (signedIn()) { startAccountPoll(); void fetchAccount(); }
      return statusShape();
    },
    /** 保管を読めずに locked にしたなら、読み直す（暗号化の口が答えを返せるようになったとき）。読めなければ locked のまま */
    async retryLocked() {
      if (error?.code !== 'locked') return statusShape();
      try { await readSaved(); }
      catch { return statusShape(); }
      await loadConfig().catch(() => {});
      emit('config');
      if (signedIn()) { startAccountPoll(); void fetchAccount(); }
      return statusShape();
    },
    async billingRefresh({ reconcile = false } = {}) {
      if (reconcile && signedIn()) await client.request('POST', '/v1/billing/refresh', { body: {} });
      await accountPolling;
      await loadConfig();
      await fetchAccount();
      return statusShape();
    },
    login,
    cancelLogin,
    /**
     * パスワードによる認証。資格情報はログにも誤りの文にも出さない。
     */
    async loginWithPassword({ email, password } = {}) {
      const session = generation;
      if (!email || !password) throw new PlusError({ code: 'bad_request', message: 'email and password are required' });
      const cfg = await loadConfig({ fresh: true });
      const apiKey = cfg?.token?.apiKey;
      const refreshUrl = cfg?.urls?.refresh;
      if (!apiKey || !refreshUrl) throw new PlusError({ code: 'network', message: t('plus.unreachable') });
      const url = refreshUrl.replace('securetoken.googleapis.com', 'identitytoolkit.googleapis.com').replace(/\/v1\/token$/, '/v1/accounts:signInWithPassword');
      let res;
      try {
        res = await fetchFn(`${url}?key=${encodeURIComponent(apiKey)}`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email, password, returnSecureToken: true }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (e) {
        throw new PlusError({ code: 'network', message: String(e?.message ?? e).slice(0, 200) });
      }
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        // 誤りの種別（INVALID_LOGIN_CREDENTIALS など）だけ残す。入力した値は残さない
        const kind = String(body?.error?.message ?? `HTTP ${res.status}`).split(/[ :]/)[0].slice(0, 60);
        throw new PlusError({ status: res.status, code: res.status === 400 ? 'unauthenticated' : 'network', message: `sign-in rejected: ${kind}` });
      }
      if (typeof body?.idToken !== 'string' || typeof body?.refreshToken !== 'string') {
        throw new PlusError({ code: 'network', message: 'bad sign-in response' });
      }
      await saveStored(session, {
        refreshToken: body.refreshToken, uid: body.localId ?? null, email: body.email ?? email,
        tokenProjectId: cfg.token.projectId || null, apiKey, savedAt: new Date(now()).toISOString(),
      });
      checkSession(session);
      generation++;
      idToken = body.idToken;
      idTokenExpiresAt = now() + (Number(body.expiresIn) || 3600) * 1000;
      error = null;
      reachable = true;
      emit('signedIn');
      startAccountPoll();
      void fetchAccount();
      return statusShape();
    },
    /** ログアウト。api には何も送らず、ID トークンを捨てて保管を消す */
    async logout() {
      cancelLogin();
      await clearSession();
      return statusShape();
    },
    getIdToken,
    /** 保管してあるログインが分かっているか。読む前と、鍵を読めない間は偽（ログアウト中とは限らない） */
    known,
    /** ログイン中の人。期限が切れただけの人も、ログアウトするまでは同じ人として返す。誰もいない・known が偽の間は null */
    owner: () => (stored?.uid ? { uid: stored.uid, expired: false } : expired ? { uid: expired.uid, expired: true } : null),
    /**
     * 今の状態。{ refresh: true } で account を読み直す（30 秒に 1 回まで）。
     * まだ 1 度も読めていない（account が null）ときは、間引かずに読み、読み終えてから返す（設定 › Pleiad Plus のプランの「再試行」）。
     * 秘密（トークン・apiKey・codeVerifier）は絶対に入れない。
     */
    async status({ refresh = false } = {}) {
      await loadConfig();
      if (refresh && signedIn() && account === null) await fetchAccount();
      else if (refresh && signedIn() && now() - accountLastAt >= accountThrottleMs) void fetchAccount();
      return statusShape();
    },
    /** derive の外側の入力（入口の印）が変わったときに、今の状態を取り直して知らせる */
    refresh() { emit('config'); return statusShape(); },
    /** 変わるたびに知らせる。fn({ type: 'config'|'signedIn'|'signedOut'|'account'|'login', status }) */
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** プロフィール画像を変えた・消したあと（core/plus/avatar.mjs）。account を読み直さずに版だけ変えて知らせる */
    noteAvatar(uid, avatarVersion) {
      if (!account || account.uid !== uid || stored?.uid !== uid || !Object.hasOwn(account, 'avatarVersion')) return;
      account = { ...account, avatarVersion };
      emit('account');
    },
    /**
     * 表示名を変えた・初期値に戻したあと（core/plus/profile.mjs）。account を読み直さずに名前だけ変えて知らせる。
     * Plus が返す名前は決めた名前か、無ければメールの @ より前（どちらも無効なら欄ごと消し、画面は personName で決める）
     */
    noteProfile(uid, displayName) {
      if (!account || account.uid !== uid || stored?.uid !== uid) return;
      const { displayName: _before, ...rest } = account;
      const name = validDisplayName(displayName);
      account = { ...rest, ...(name && { displayName: name }) };
      emit('account');
    },
    /** B4 が呼ぶ。status.host を差し替えて知らせる */
    setHost(next) { host = next ?? null; emit('account'); },
    /** 試験と B4 用: 状態の写し（読み取りだけ） */
    snapshot: statusShape,
  };
}
