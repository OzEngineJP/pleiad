// デスクトップの手元の窓から、ホストごとの端末内プロキシへ張る口（U-1-0）。
// main（desktop/remote-windows.cjs）が信頼済みの窓にだけ返す URL とトークンで /ws へつなぎ、
// HTTP は GET/HEAD を端末内プロキシから直接の stream で読み、それ以外は main の橋（hostConnections.http）で取る。

import { DISCONNECT_DELAY_MS } from './connection-status.mjs';
import { createLink as createVoiceLink } from './voice/link.mjs';
import { isHostMediaUrl } from './host-media.mjs';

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

/** 端末内プロキシの HTTP を画面から直接読む口。token は開いた窓にだけ渡っている秘密（main が返す接続情報と同じ） */
function directEndpoint(httpUrl) {
  try {
    const base = new URL(httpUrl);
    const token = base.searchParams.get('token') ?? '';
    return token ? { origin: base.origin, token } : null;
  } catch { return null; }
}

function directHttpUrl(endpoint, path) {
  if (!endpoint || !path.startsWith('/')) return null;
  const url = new URL(path, endpoint.origin);
  url.searchParams.set('token', endpoint.token);
  return url.href;
}

/** 通話の声の口（/voice-ws）。画面の /ws と同じプロキシ・同じトークンで張る（本人確認はプロキシの先のホストが同じ札で行う） */
function proxyVoiceUrl(pageUrl, mode) {
  const url = new URL(pageUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/voice-ws';
  url.hash = '';
  const params = new URLSearchParams();
  if (mode) params.set('mode', mode);
  for (const [key, value] of url.searchParams) if (key !== 'mode') params.append(key, value);
  url.search = params.toString();
  return url.href;
}

/** 端末の線（device.mjs / device-link.mjs）の状態を 8 分類（と ready / connecting）へ寄せる */
function mapDeviceState(raw, cloud = false) {
  if (!cloud && (raw === 'blocked' || raw === 'limit')) return 'offline';
  if (!raw) return null;
  if (raw === 'revoked' || raw === 'reapprove' || raw === 'removed') return 'no-access';
  if (raw === 'update') return 'update-required';
  if (raw === 'paused' || raw === 'offline' || raw === 'host-offline') return 'offline';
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
 * @param {(reason: string) => void} [o.onWakeFailure]
 * @param {number} o.protocolVersion
 * @param {typeof WebSocket} [o.WebSocketCtor]
 */
export function createDesktopHostConnection(hostId, {
  bridge, createTransport, message, onWakeFailure, canSend = () => true, protocolVersion,
  WebSocketCtor = globalThis.WebSocket, events = globalThis.window, isCloud = () => false,
}) {
  const stateListeners = new Set();
  let state = 'connecting';
  let ready = null;
  let closed = false;
  let socket = null;
  let proxyUrl = null;
  let endpoint = null;
  let run = 0;
  let retryTimer = null;
  let retryAttempt = 0;
  let terminal = false;
  // no-access になった元の理由（端末の線の revoked / reapprove / removed）。一覧が「もう一度の許可が要ります」を出し分ける
  let reason = null;
  // 起こせなかった時に main が返した理由（クラウドの reason）。次の接続を始めるまで持つ
  let wakeReason = null;

  const emit = () => { for (const listener of [...stateListeners]) listener({ state }); };
  let disconnectTimer = null;
  let deviceReason = null;
  let offlineReason = null;
  const setState = (next, detail = null) => {
    if (closed || (state === next && offlineReason === detail)) return;
    if (next !== 'offline') {
      clearTimeout(disconnectTimer);
      disconnectTimer = null;
      deviceReason = null;
    }
    offlineReason = detail;
    state = next;
    emit();
  };

  // /ws と端末の通知はどちらも先に届き得る。再試行のたびに猶予を延ばさない。
  function disconnected(raw) {
    if (terminal || closed) return;
    if (isCloud()) return setState('offline');
    if (raw) deviceReason = raw;
    // アカウントで止まった時は一時的な切断の猶予を待たず、後から来る /ws の close でも案内を残す。
    if (deviceReason === 'blocked' || deviceReason === 'limit') {
      clearTimeout(disconnectTimer);
      disconnectTimer = null;
      return setState('offline', deviceReason);
    }
    if (state !== 'offline') {
      disconnectTimer = setTimeout(() => {
        disconnectTimer = null;
        setState('offline', deviceReason ?? 'unknown');
      }, DISCONNECT_DELAY_MS);
    }
    setState('offline', disconnectTimer ? 'reconnecting' : deviceReason ?? 'unknown');
  }

  function scheduleRetry(mine) {
    if (closed || terminal || mine !== run) return;
    clearTimeout(retryTimer);
    const base = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * (2 ** retryAttempt));
    retryAttempt += 1;
    const jitter = 0.85 + Math.random() * 0.3;
    retryTimer = setTimeout(() => { if (!closed && mine === run) void start(); }, Math.round(base * jitter));
  }

  async function http(path, { method = 'GET', headers = {}, body = null, signal, streamOnly = false } = {}) {
    // GET/HEAD は端末内プロキシが返す Response をそのまま返す（本体を base64 や 1 つの配列にしない）。
    // 端末内プロキシは token 付きの GET/HEAD にだけ CORS を開ける（core/remote/device-proxy.mjs）
    const direct = directHttpUrl(endpoint, path);
    if (direct && (method === 'GET' || method === 'HEAD') && body == null) {
      try {
        return await fetch(direct, { method, headers, signal, credentials: 'omit', cache: 'no-store' });
      } catch (error) {
        // 直読みできない構成（試験の仮の口・一部の古いプロキシ）だけ、従来の main の橋に退く
        if (streamOnly || signal?.aborted) throw error;
      }
    }
    if (streamOnly) throw new Error('Host stream unavailable');
    const bodyBase64 = typeof body === 'string' ? bytesToBase64(new TextEncoder().encode(body))
      : body instanceof Uint8Array ? bytesToBase64(body) : undefined;
    const started = run;
    const result = await bridge.http(hostId, { path, method, headers, ...(bodyBase64 ? { bodyBase64 } : {}) });
    if (closed || started !== run) throw Object.assign(new Error('Host connection changed'), { disconnected: true });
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
      const text = await reply.text();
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

  // start は open より先にタイマーを外す。自分の open から届く connected は再入させない。
  function resume() {
    if (retryTimer && !closed && !terminal && !isCloud()) void start();
  }
  const unsubscribeResume = bridge.onResume?.(resume);
  events?.addEventListener?.('online', resume);
  const unsubscribeStatus = bridge.onStatus?.(payload => {
    if (closed || payload?.hostId !== hostId) return;
    if (payload?.status?.migrated === true && terminal && reason === 'reapprove') {
      void start({ reset: true });
      return;
    }
    if (payload.status?.state === 'connected') {
      deviceReason = null;
      return resume();
    }
    if (isCloud() && payload.status?.state === 'host-offline') return;
    const mapped = mapDeviceState(payload?.status?.state, isCloud());
    if (!mapped) return;
    if (mapped === 'no-access' || mapped === 'update-required') {
      reason = mapped === 'no-access' ? payload.status.state : null;
      terminal = true;
      clearTimeout(retryTimer);
      ready = null;
      setState(mapped);
      transport.close();
    } else if (mapped === 'offline' && !terminal) {
      if (ready && !isCloud()) {
        ready = null;
        transport.retire();
        scheduleRetry(run);
      }
      if (!ready) disconnected(payload.status.state);
    }
  }) ?? null;

  let wakeNext = false;
  let wakeCause = null;

  async function start({ reset = false, wake = false, cause } = {}) {
    if (closed) return;
    if (reset) {
      terminal = false;
      retryAttempt = 0;
    }
    if (wake) { wakeNext = true; wakeCause = cause ?? null; }
    const mine = ++run;
    clearTimeout(retryTimer);
    retryTimer = null;
    ready = null;
    reason = null;
    wakeReason = null;
    if (!offlineReason) setState('connecting');
    try {
      const opened = await bridge.open(hostId, { wake: wakeNext, ...(wakeNext && wakeCause ? { cause: wakeCause } : {}) });
      wakeNext = false;
      if (closed || terminal || mine !== run) return;
      if (!opened?.ok || !opened.url) {
        const mapped = opened?.reason ? 'cloud-stopped'
          : opened?.code === 'unknown-host' ? 'no-access'
          : opened?.code === 'cloud-stopped' ? 'cloud-stopped'
          : opened?.code === 'update' ? 'update-required' : 'offline';
        if (mapped === 'no-access') reason = 'removed';
        if (wake) wakeReason = opened?.reason ?? null;
        if (mapped === 'no-access' || mapped === 'update-required' || mapped === 'cloud-stopped') terminal = true;
        if (mapped === 'offline') disconnected();
        else setState(mapped);
        if (!terminal) scheduleRetry(mine);
        if (wake && opened?.reason) onWakeFailure?.(opened.reason);
        return false;
      }
      const initial = mapDeviceState(opened.status?.state, isCloud());
      if (initial === 'no-access' || initial === 'update-required') {
        reason = initial === 'no-access' ? opened.status.state : null;
        terminal = true;
        setState(initial);
        return;
      }
      if (initial === 'offline' && !isCloud()) disconnected(opened.status.state);
      socket?.close?.();
      proxyUrl = opened.url;
      endpoint = directEndpoint(opened.url);
      socket = new WebSocketCtor(proxyWsUrl(opened.url));
      transport.attach(socket, {
        open() {},
        close() {
          if (closed || mine !== run) return;
          ready = null;
          if (!terminal) {
            disconnected();
            scheduleRetry(mine);
          }
        },
      });
    } catch {
      // 起こす指定を残すと、次の自動のつなぎ直しが起こす側に回る
      wakeNext = false;
      if (!closed && mine === run) {
        disconnected();
        scheduleRetry(mine);
      }
    }
  }
  void start();

  // ホストが ready で声を名乗る（組織のクラウドの cloudCallVoice、通話の口を持たない旧いクラウドの cloudChatVoice、中継越しの別の PC の voice）ときだけ開く。許すかどうかは先のホストが決める
  function openVoiceSocket(mode) {
    if (closed || !proxyUrl || !ready || (ready.cloudCallVoice !== 1 && ready.cloudChatVoice !== 1 && ready.voice !== 1)) throw new Error('Host voice unavailable');
    return new WebSocketCtor(proxyVoiceUrl(proxyUrl, mode));
  }

  return {
    request: transport.request,
    /** 通話の声（web/voice/link.mjs）の口。通話の controller が手元以外のホストの声に使う */
    createVoiceLink: options => createVoiceLink({ ...options, openChatVoiceSocket: openVoiceSocket }),
    get openChatVoiceSocket() {
      // cloudCallVoice だけの参加者には、AI との通話・音声入力は許されない。
      const frame = ready;
      if (frame?.voice !== 1 && frame?.cloudChatVoice !== 1) return undefined;
      return mode => {
        if (ready !== frame) throw new Error('Host voice unavailable');
        return openVoiceSocket(mode);
      };
    },
    /** command の出来事だけを渡す（ready はこの口の中で処理し、手元の ready の流れへ流さない） */
    subscribe(listener) {
      return transport.subscribe((frame, generation) => {
        if (frame?.kind !== 'ready') listener(frame, generation);
      });
    },
    http,
    /** 画像や保存に <img>/<a> から直接読ませる URL（stream を blob にしない）。原本の口だけ */
    mediaUrl(path) {
      if (!isHostMediaUrl(path)) return null;
      return directHttpUrl(endpoint, path);
    },
    retry: () => start({ reset: true }),
    wake: cause => start({ reset: true, wake: true, cause }),
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(retryTimer);
      clearTimeout(disconnectTimer);
      events?.removeEventListener?.('online', resume);
      unsubscribeResume?.();
      unsubscribeStatus?.();
      run += 1;
      ready = null;
      transport.retire();
      void Promise.resolve(bridge.close?.(hostId)).catch(() => {});
    },
    onState(listener) { stateListeners.add(listener); return () => stateListeners.delete(listener); },
    get state() { return state; },
    /** no-access の元の理由、または offline の表示に使う理由。 */
    get reason() { return state === 'no-access' ? reason : offlineReason; },
    get wakeReason() { return wakeReason; },
    get ready() { return ready; },
    get connected() { return ready !== null && transport.connected; },
    get generation() { return transport.generation; },
  };
}
