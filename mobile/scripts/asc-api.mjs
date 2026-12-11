// App Store Connect API の鍵・JWT・送信の共通部分（mobile/scripts/asc-build.mjs・asc-review.mjs）。依存なし（Node の組み込みだけ）
import crypto from 'node:crypto';

export const DEFAULT_BASE = 'https://api.appstoreconnect.apple.com';

const b64url = (buf) => Buffer.from(buf).toString('base64url');

/** App Store Connect API の JWT（ES256・20 分まで） */
export function ascToken({ keyId, issuerId, privateKey, now = Math.floor(Date.now() / 1000) }) {
  const header = b64url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }));
  const payload = b64url(JSON.stringify({ iss: issuerId, iat: now, exp: now + 15 * 60, aud: 'appstoreconnect-v1' }));
  const signature = crypto.sign('sha256', Buffer.from(`${header}.${payload}`), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `${header}.${payload}.${b64url(signature)}`;
}

/** 環境変数の API キーを読む。値は返さず、crypto の鍵だけ返す */
export function readAscCredentials(env) {
  const keyId = env.ASC_KEY_ID ?? '';
  const issuerId = env.ASC_ISSUER_ID ?? '';
  const missing = ['ASC_KEY_ID', 'ASC_ISSUER_ID', 'ASC_PRIVATE_KEY_BASE64'].filter((k) => !env[k]);
  if (missing.length) throw new Error(`App Store Connect API key is not configured. Empty: ${missing.map((k) => `secrets.${k}`).join(' ')}`);
  let privateKey;
  try {
    privateKey = crypto.createPrivateKey(Buffer.from(env.ASC_PRIVATE_KEY_BASE64, 'base64').toString('utf8'));
  } catch {
    throw new Error('secrets.ASC_PRIVATE_KEY_BASE64 is not a Base64 of the .p8 private key');
  }
  if (privateKey.asymmetricKeyType !== 'ec') throw new Error('secrets.ASC_PRIVATE_KEY_BASE64 is not an App Store Connect API key (EC P-256)');
  return { keyId, issuerId, privateKey };
}

/** ASC_API_BASE。https か、試験用に loopback の http だけ */
export function validateAscApiBase(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error('ASC_API_BASE is not a URL'); }
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new Error('ASC_API_BASE must be https (or loopback http for tests)');
  return url.origin;
}

/** API へ送る。届かないときは { unreachable }、HTTP の応答は { status, json }。ここでは止めない */
export async function sendAsc(method, base, token, pathAndQuery, body) {
  let res;
  try {
    res = await fetch(`${base}${pathAndQuery}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    return { unreachable: true, error: err };
  }
  let json = null;
  try { json = await res.json(); } catch { /* 応答の無い 204 など */ }
  return { status: res.status, ok: res.ok, json };
}

/** Apple の errors のうち、原因を特定するのに要る部分だけ（秘密は含めない） */
export function ascErrorSummary(json) {
  if (!Array.isArray(json?.errors)) return '';
  return json.errors.map((error) => {
    const code = error?.code ? `code=${error.code}` : error?.status ? `status=${error.status}` : '';
    const detail = error?.detail ?? error?.title ?? '';
    return [code, detail].filter(Boolean).join(': ');
  }).filter(Boolean).join(' | ');
}

export function ascHttpError(pathAndQuery, response) {
  const detail = ascErrorSummary(response.json);
  return `App Store Connect API returned HTTP ${response.status} for ${pathAndQuery.split('?')[0]}${detail ? `: ${detail}` : ''}`;
}

export function ascUnreachableError(error) {
  return `App Store Connect API is unreachable: ${error.cause?.code ?? error.name}`;
}
