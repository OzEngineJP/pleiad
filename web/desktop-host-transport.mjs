// デスクトップの手元の窓から、ホストごとの端末内プロキシへ張る口（U-1-0）。
// main（desktop/remote-windows.cjs）が信頼済みの窓にだけ返す URL とトークンで /ws へつなぎ、
// HTTP は別オリジンになるため CORS を開けず main の橋（hostConnections.http）で取る。

const BULK_PATH = /^\/bulk\/[0-9a-f]{32}$/;
const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 30_000;

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function base64ToBytes(text) {
  const binary = atob(text ?? '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function proxyWsUrl(pageUrl) {
  const url = new URL(pageUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/ws';
  url.hash = '';
  return url.href;
}

/** 端末の線（device.mjs / device-link.mjs）の状態を 8 分類（と ready / connecting）へ寄せる */
function mapDeviceState(raw) {
  if (!raw) return null;
  if (raw === 'revoked' || raw === 'reapprove' || raw === 'removed') return 'no-access';
  if (raw === 'update') return 'update-required';
  if (raw === 'paused' || raw === 'offline') return 'offline';
  if (raw === 'connecting' || raw === 'reconnecting') return 'connecting';
  return null;
}

/**
 * ホスト 1 台への口。createTransport の attach/request/subscribe をそのまま使える形にし、
 * ready の最初の 1 枚で protocolVersion を確かめる。手元以外の口は version/build の違いで画面を読み直さない。
 * @param {string} hostId
 * @param {object} o
 * @param {{open: Function, close?: Function, http: Function, onStatus?: Function}} o.bridge window.plyDesktop.hostConnections
 * @param {Function} o.createTransport web/transport.mjs の createTransport
 * @param {(key: string) => string} o.message
 * @param {(command: string, args: object) => boolean} o.canSend
 * @param {number} o.protocolVersion
 * @param {typeof WebSocket} [o.WebSocketCtor]
 */
export function createDesktopHostConnection(hostId, {
  bridge, createTransport, message, canSend = () => true, protocolVersion,
  WebSocketCtor = globalThis.WebSocket,
}) {
  const stateListeners = new Set();
  let state = 'connecting';
  let ready = null;
  let closed = false;
  let socket = null;
  let run = 0;
  let retryTimer = null;
  let retryAttempt = 0;
  let terminal = false;
  let pageAccess = null;

  const emit = () => { for (const listener of [...stateListeners]) listener({ state }); };
  const setState = next => {
    if (closed || state === next) return;
    state = next;
    emit();
  };

  function scheduleRetry(mine) {
    if (closed || terminal || mine !== run) return;
    clearTimeout(retryTimer);
    const base = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * (2 ** retryAttempt));
    retryAttempt += 1;
    const jitter = 0.85 + Math.random() * 0.3;
    retryTimer = setTimeout(() => { if (!closed && mine === run) void start(); }, Math.round(base * jitter));
  }

  async function http(path, { method = 'GET', headers = {}, body = null } = {}) {
    const bodyBase64 = typeof body === 'string' ? bytesToBase64(new TextEncoder().encode(body))
      : body instanceof Uint8Array ? bytesToBase64(body) : undefined;
    const result = await bridge.http(hostId, { path, method, headers, ...(bodyBase64 ? { bodyBase64 } : {}) });
    if (!result?.ok) throw Object.assign(new Error(result?.message ?? 'Host HTTP request failed'), { code: result?.code });
    const bytes = base64ToBytes(result.bodyBase64);
    return {
      status: result.status,
      headers: result.headers ?? {},
      bytes,
      text: () => new TextDecoder().decode(bytes),
      json: () => JSON.parse(new TextDecoder().decode(bytes)),
    };
  }

  const transport = createTransport({
    message,
    canSend: (command, args) => ready !== null && canSend(command, args),
    fetchBulk: async (path, noteBytes) => {
      if (!BULK_PATH.test(path)) throw new Error('Invalid host bulk reply path');
      const reply = await http(path);
      if (reply.status !== 200) throw new Error(`bulk ${reply.status}`);
      const text = reply.text();
      noteBytes?.(text.length);
      return JSON.parse(text);
    },
  });

  transport.subscribe(frame => {
    if (frame?.kind !== 'ready' || ready) return;
    if (frame.protocolVersion !== protocolVersion) {
      terminal = true;
      setState('update-required');
      transport.close();
      return;
    }
    ready = frame;
    retryAttempt = 0;
    setState('ready');
  });

  const unsubscribeStatus = bridge.onStatus?.(payload => {
    if (closed || payload?.hostId !== hostId) return;
    const mapped = mapDeviceState(payload?.status?.state);
    if (!mapped) return;
    if (mapped === 'no-access' || mapped === 'update-required') {
      terminal = true;
      clearTimeout(retryTimer);
      ready = null;
      setState(mapped);
      transport.close();
    } else if (mapped === 'offline' && !ready) {
      setState('offline');
    }
  }) ?? null;

  let wakeNext = false;

  async function start({ reset = false, wake = false } = {}) {
    if (closed) return;
    if (reset) {
      terminal = false;
      retryAttempt = 0;
    }
    if (wake) wakeNext = true;
    const mine = ++run;
    clearTimeout(retryTimer);
    ready = null;
    setState('connecting');
    try {
      const opened = await bridge.open(hostId, { wake: wakeNext });
      wakeNext = false;
      if (closed || mine !== run) return;
      if (!opened?.ok || !opened.url) {
        const mapped = opened?.code === 'unknown-host' ? 'no-access'
          : opened?.code === 'cloud-stopped' ? 'cloud-stopped'
          : opened?.code === 'update' ? 'update-required' : 'offline';
        if (mapped === 'no-access' || mapped === 'update-required' || mapped === 'cloud-stopped') terminal = true;
        setState(mapped);
        if (!terminal) scheduleRetry(mine);
        return;
      }
      pageAccess = {
        token: opened.token ?? new URL(opened.url).searchParams.get('token') ?? '',
        port: opened.status?.port ?? new URL(opened.url).port,
        isolatedPort: opened.status?.isolatedPort ?? 0,
      };
      const initial = mapDeviceState(opened.status?.state);
      if (initial === 'no-access' || initial === 'update-required') {
        terminal = true;
        setState(initial);
        return;
      }
      socket?.close?.();
      socket = new WebSocketCtor(proxyWsUrl(opened.url));
      transport.attach(socket, {
        open() {},
        close() {
          ready = null;
          if (closed || mine !== run) return;
          if (!terminal) {
            setState('offline');
            scheduleRetry(mine);
          }
        },
      });
    } catch {
      if (!closed && mine === run) {
        setState('offline');
        scheduleRetry(mine);
      }
    }
  }
  void start();

  return {
    request: transport.request,
    /** command の出来事だけを渡す（ready はこの口の中で処理し、手元の ready の流れへ流さない） */
    subscribe(listener) {
      return transport.subscribe((frame, generation) => {
        if (frame?.kind !== 'ready') listener(frame, generation);
      });
    },
    http,
    /** 端末内プロキシ越しにページの iframe が開ける URL（認証はプロキシの token クエリ。ホストには届かない） */
    pageUrl(path, { isolated = false } = {}) {
      if (!pageAccess?.token || typeof path !== 'string' || !path.startsWith('/')) return null;
      const port = isolated ? pageAccess.isolatedPort : pageAccess.port;
      if (!Number.isInteger(Number(port)) || Number(port) <= 0) return null;
      const url = new URL(`http://127.0.0.1:${port}${path}`);
      url.searchParams.set('token', pageAccess.token);
      return url.href;
    },
    retry: () => start({ reset: true }),
    wake: () => start({ reset: true, wake: true }),
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(retryTimer);
      unsubscribeStatus?.();
      run += 1;
      transport.close();
      socket?.close?.();
      void Promise.resolve(bridge.close?.(hostId)).catch(() => {});
    },
    onState(listener) { stateListeners.add(listener); return () => stateListeners.delete(listener); },
    get state() { return state; },
    get ready() { return ready; },
    get connected() { return ready !== null && transport.connected; },
    get generation() { return transport.generation; },
  };
}
