export const RELAY_PROTOCOL = 'pleiad-browser-v1';
export const LOADER_PATH = '/_pleiad-remote/loader';
export const TAB_PARAM = '__pleiad_remote';
export const BUNDLE_PATH = '/static-bundle';
export const BUNDLE_FORMAT = 1;
export const BUNDLE_KEY_HEADER = 'x-pleiad-bundle-key';
export const BUNDLE_MAX_BYTES = 64 * 1024 * 1024;
/** ホストの画面の枠（shell の iframe と loader の view）に委ねる権限。通話のマイクだけ（カメラ・位置情報などは委ねない） */
export const MICROPHONE_ALLOW = 'microphone';
export const staticAssetPath = path =>
  /^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.(?:m?js|css|json|svg|png|webp|ico|woff2?|bcmap|wasm|ttf|otf)$/.test(path);
export const encode = new TextEncoder();
export const decode = new TextDecoder();
export const b64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
export const unbase64 = value => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));

export async function sha256(data) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function exactOrigin(value) {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost');
  if (url.origin !== value || (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))) {
    throw new TypeError('expected an exact secure origin');
  }
  return value;
}
