import { BUNDLE_PATH, BUNDLE_FORMAT, BUNDLE_KEY_HEADER, BUNDLE_MAX_BYTES, encode, decode, sha256 } from './browser-wire.mjs';

const KEY = /^[a-f0-9]{64}$/;

async function bytes(stream) {
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > BUNDLE_MAX_BYTES) throw new Error('static bundle too large');
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

// PLSB format 1, shared with the native clients. Verify the content even when
// reading from Cache Storage, before sending its key as a conditional request.
export async function readBundle(response, encoding = 'identity') {
  if (encoding !== 'identity' && encoding !== 'gzip') throw new Error('invalid bundle encoding');
  let stream = response.body;
  if (encoding === 'gzip') {
    let compressedSize = 0;
    stream = stream.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        compressedSize += chunk.byteLength;
        if (compressedSize > BUNDLE_MAX_BYTES) throw new Error('compressed static bundle too large');
        controller.enqueue(chunk);
      },
    })).pipeThrough(new DecompressionStream('gzip'));
  }
  const raw = await bytes(stream);
  if (raw.length < 8 || decode.decode(raw.subarray(0, 4)) !== 'PLSB') throw new Error('invalid bundle magic');
  const start = 8 + new DataView(raw.buffer).getUint32(4);
  if (start > raw.length) throw new Error('invalid bundle header length');
  const { format, key, files: entries } = JSON.parse(decode.decode(raw.subarray(8, start)));
  if (format !== BUNDLE_FORMAT || !KEY.test(key ?? '') || key !== response.headers.get(BUNDLE_KEY_HEADER) ||
      !Array.isArray(entries)) throw new Error('invalid bundle header');
  const files = new Map();
  const chunks = [];
  let offset = start;
  let size = 0;
  for (const { path, type, size: length } of entries) {
    if (typeof path !== 'string' || !/^\/[A-Za-z0-9._/-]+$/.test(path) || path.includes('..') ||
        files.has(path) || typeof type !== 'string' || /[\r\n]/.test(type) ||
        !Number.isSafeInteger(length) || length < 0 || offset + length > raw.length) {
      throw new Error('invalid bundle file');
    }
    const body = raw.subarray(offset, offset + length);
    const header = encode.encode(`${path}\n${type}\n${length}\n`);
    chunks.push(header, body);
    size += header.length + length;
    files.set(path, { body, type });
    offset += length;
  }
  if (offset !== raw.length || !files.has('/index.html')) throw new Error('incomplete bundle');
  const fingerprint = new Uint8Array(size);
  offset = 0;
  for (const chunk of chunks) {
    fingerprint.set(chunk, offset);
    offset += chunk.length;
  }
  if (await sha256(fingerprint) !== key) throw new Error('bundle key mismatch');
  return { key, files, raw };
}

const cachePrefix = 'pleiad-static-bundle-v1:';
const cacheName = (host, workspace) => cachePrefix + encodeURIComponent(host) + ':' + workspace;

export async function clearBundles(host, workspace) {
  const prefix = cacheName(host, '');
  const names = await caches.keys();
  await Promise.all(names.filter(name => workspace ? name === cacheName(host, workspace) : name.startsWith(prefix))
    .map(name => caches.delete(name)));
}

export async function checkBundle({ host, workspace, previous, fetchBundle, isActive }) {
  // Keep the Cache object acquired before the request. A concurrent deletion
  // detaches this object and an in-flight put cannot recreate its named cache.
  const cache = await globalThis.caches?.open(cacheName(host, workspace)).catch(() => null);
  if (!isActive()) return null;
  let saved = previous;
  if (!saved && cache) {
    try {
      const response = await cache.match(BUNDLE_PATH);
      if (response) saved = await readBundle(response);
    } catch {
      await cache.delete(BUNDLE_PATH).catch(() => {});
    }
  }
  for (let attempt = 0; attempt < 2 && isActive(); attempt++) {
    const response = await fetchBundle(saved?.key ?? '');
    const key = response.headers.get(BUNDLE_KEY_HEADER);
    if (response.status === 304 && saved && saved.key === key) return isActive() ? saved : null;
    if (response.status !== 200 && response.status !== 304) {
      await response.body?.cancel();
      return null;
    }
    try {
      if (response.status !== 200) throw new Error('unmatched bundle version');
      const bundle = await readBundle(response, response.headers.get('content-encoding') ?? 'identity');
      if (!isActive()) return null;
      await cache?.put(BUNDLE_PATH, new Response(bundle.raw, {
        headers: { [BUNDLE_KEY_HEADER]: bundle.key },
      })).catch(() => {});
      return isActive() ? bundle : null;
    } catch {
      await cache?.delete(BUNDLE_PATH).catch(() => {});
      saved = null;
    }
  }
  return null;
}
