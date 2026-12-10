// Pleiad Plus の api を呼ぶ手。ヘッダー・誤りの形・401 の取り直しをここに集める。
// 誤りは {"error":{"code","message"}}（ページ・DB は最上位の {"code"}）を PlusError（status・code・message・retryAfter・resetAt・body）にして投げる。
// 本文が読めないとき・ネットの誤りは PlusError({ code: 'network' })。
// どの要求にも X-Pleiad-Admission: 2 を付ける（受け入れの v2 を知っているクライアントの印。前の版の api は読まない）。
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * 本文を { bytes } に読む。maxBytes を超えるなら、全部読む前に（Content-Length を見て、無ければ読みながら）やめて PlusError('too_large')。
 */
async function readBody(res, maxBytes) {
  const tooLarge = () => new PlusError({ status: res.status, code: 'too_large', message: `response body over ${maxBytes} bytes` });
  if (!Number.isFinite(maxBytes)) return Buffer.from(await res.arrayBuffer());
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) { await res.body?.cancel?.().catch(() => {}); throw tooLarge(); }
  if (!res.body?.getReader) {
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > maxBytes) throw tooLarge();
    return bytes;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) { await reader.cancel().catch(() => {}); throw tooLarge(); }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export class PlusError extends Error {
  constructor({ status, code, message, retryAfter, resetAt, body } = {}) {
    super(message ?? code ?? 'plus error');
    this.name = 'PlusError';
    this.status = status ?? null;
    this.code = code ?? 'unknown';
    this.retryAfter = retryAfter ?? null;
    this.resetAt = resetAt ?? null;
    // 誤りの本文の全体（409 conflict の current など、error のほかの欄を読む口のため）
    this.body = body ?? null;
  }
}

/** 誤りの本文から PlusError を作る。code が無ければ HTTP の状態から決める */
function errorFrom(status, body, headers) {
  const err = body && typeof body === 'object' ? body.error : null;
  const retryAfter = /^[\d.]+$/.test(headers?.get?.('retry-after') ?? '') ? Number(headers.get('retry-after')) : null;
  if (err && typeof err === 'object' && typeof err.code === 'string') {
    return new PlusError({ status, code: err.code, message: typeof err.message === 'string' ? err.message : err.code, retryAfter, resetAt: typeof err.resetAt === 'string' ? err.resetAt : null, body });
  }
  // ページ・DB の api は {"version", "code", "quota"?} と最上位に code を置く（401 のチケット切れも）。code と本文を残す
  if (body && typeof body === 'object' && typeof body.code === 'string') {
    return new PlusError({ status, code: body.code, message: body.code, retryAfter, body });
  }
  return new PlusError({ status, code: status === 401 ? 'unauthenticated' : 'http', message: `HTTP ${status}`, retryAfter, body });
}

/**
 * @param {object} o
 * @param {object} o.config createPlusConfig の結果（apiBase を使う）
 * @param {(opts?: { force?: boolean }) => Promise<string>} o.getIdToken ID トークンを取る（force は 401 の取り直し）
 * @param {string} o.appVersion X-Pleiad-Client: desktop/<版>
 * @param {Function} [o.fetchFn]
 * @param {Function} [o.onAuthFailure] 取り直しても 401 だったとき（セッションを「もう一度ログインしてください」へ）
 * @param {Function} [o.onAccountDisabled] 403 account_disabled のとき（覚えているアカウントを disabled に）
 */
export function createPlusClient({ config, getIdToken, appVersion = '0.0.0', fetchFn = fetch, onAuthFailure = () => {}, onNotPlus = () => {}, onAccountDisabled = () => {} }) {
  async function send(method, path, { body, raw, binary, maxBytes, auth, signal, token, headers: extra, redirect, expectedUid } = {}) {
    const headers = { ...extra, 'x-pleiad-client': `desktop/${appVersion}`, 'x-pleiad-admission': '2' };
    if (auth) headers.authorization = `Bearer ${token ?? await getIdToken({ expectedUid })}`;
    if (raw !== undefined) headers['content-type'] = 'application/octet-stream';
    else if (body !== undefined) headers['content-type'] = 'application/json';
    let res;
    try {
      const payload = raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body);
      res = await fetchFn(`${config.apiBase}${path}`, { method, headers, redirect, body: payload, signal: signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (e) {
      if (e?.name === 'AbortError' && signal?.aborted) throw e;
      throw new PlusError({ code: 'network', message: String(e?.message ?? e).slice(0, 200) });
    }
    // 画像などの本文はそのまま返す（プロフィール画像。core/plus/avatar.mjs）。誤りの応答は JSON として読む
    if (binary && res.ok) {
      let bytes;
      try { bytes = await readBody(res, maxBytes); }
      catch (e) {
        if (e instanceof PlusError) throw e;
        throw new PlusError({ code: 'network', message: String(e?.message ?? e).slice(0, 200) }); }
      return { bytes, contentType: res.headers.get('content-type') ?? '' };
    }
    let json = null;
    try { json = await res.json(); } catch { /* 本文の無い応答 */ }
    if (res.ok) return json;
    throw errorFrom(res.status, json, res.headers);
  }

  /**
   * api を呼ぶ。auth のときは ID トークンを付け、401 unauthenticated は 1 回だけ取り直してやり直す。
   * 2 回目も 401 なら onAuthFailure を呼んでから投げる。403 account_disabled は onAccountDisabled を呼ぶ。
   * headers は足すヘッダー（同期の券 X-Pleiad-Sync-Ticket など。core/plus/sync/ticket.mjs）。
   * raw はそのまま送るバイト列（application/octet-stream）。binary のときは成功の本文を { bytes, contentType } で返す
   * （maxBytes があれば、それを超える本文は全部読む前にやめて PlusError('too_large')）。
   */
  async function request(method, path, { body, raw, binary, maxBytes, auth = true, signal, headers, redirect, expectedUid } = {}) {
    try {
      return await send(method, path, { body, raw, binary, maxBytes, auth, signal, headers, redirect, expectedUid });
    } catch (e) {
      if (!(e instanceof PlusError) || !auth) throw followup(e);
      if (e.status === 401 && e.code === 'unauthenticated') {
        // トークンを取り直して 1 回だけやり直す
        let token;
        try { token = await getIdToken({ force: true, expectedUid }); }
        catch (re) { throw followup(re); }
        try { return await send(method, path, { body, raw, binary, maxBytes, auth, signal, token, headers, redirect }); }
        catch (re) {
          if (re instanceof PlusError && re.status === 401) { try { onAuthFailure(); } catch {} }
          throw followup(re);
        }
      }
      throw followup(e);
    }
  }

  function followup(e) {
    if (e instanceof PlusError && e.status === 403 && e.code === 'not_plus') onNotPlus();
    if (e instanceof PlusError && e.status === 403 && e.code === 'account_disabled') { try { onAccountDisabled(); } catch {} }
    return e;
  }

  return { request, PlusError };
}
