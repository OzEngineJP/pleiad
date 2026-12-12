import { exactOrigin, LOADER_PATH, MICROPHONE_ALLOW } from './browser-wire.mjs';

const APP_ORIGIN = 'https://app.pleiad.dev';
const DEVICE_RELAY = 'wss://relay.pleiad.dev/v1/device';

function checkedHostOrigin(hostId, hostOrigin) {
  if (location.origin !== APP_ORIGIN) return exactOrigin(hostOrigin);
  if (typeof hostId !== 'string' || !/^[a-z2-7]{26}$/.test(hostId)) throw new TypeError('invalid host ID');
  const origin = `https://${hostId}.hosts.pleiad.dev`;
  if (hostOrigin !== origin) throw new TypeError('unexpected host origin');
  return origin;
}

/**
 * Attach one host to a shell-owned iframe. getTickets runs on the shell origin.
 * The host origin only receives stream ports.
 */
export function mountBrowserHost({ iframe, hostOrigin, account, hostId, hostKey, relayUrl, name,
  interactive = true, getTickets, onStatus = () => {}, requests: commandPort, sessionId }) {
  const origin = checkedHostOrigin(hostId, hostOrigin);
  if (location.origin === APP_ORIGIN && relayUrl !== DEVICE_RELAY) throw new TypeError('unexpected relay URL');
  const relay = new URL(relayUrl);
  if (origin === location.origin || relay.username || relay.password || relay.search || relay.hash ||
    (relay.protocol !== 'wss:' && !(relay.protocol === 'ws:' && ['localhost', '127.0.0.1', '[::1]'].includes(relay.hostname)))) {
    throw new TypeError('expected separate host origin and a relay WebSocket URL');
  }
  const worker = new Worker(new URL('./browser-worker.mjs', import.meta.url), { type: 'module' });
  const storageHost = JSON.stringify([account, hostId]);
  const proofs = new Map();
  const readyListeners = new Set();
  let binding, closed = false, status = { type: 'status', state: 'connecting' };
  let workspace;
  let detachFrame;
  let proofId = 0;
  const viewStatus = () => ({ state: status.state, workspace,
    invalidate: status.state === 'stopped' && (status.reason === 'revoked' ? 'host' : workspace && 'workspace') });
  const bindRequests = (port) => {
    const requestsId = crypto.randomUUID();
    worker.postMessage({ type: 'bind', requestsId }, [port]);
    return () => worker.postMessage({ type: 'unbind', requestsId });
  };
  worker.onmessage = async ({ data }) => {
    if (data.type === 'status') {
      status = data;
      if (data.state === 'ready') workspace = data.workspace;
      if (data.state === 'ready' || data.state === 'stopped') {
        for (const listener of readyListeners) listener(data.state);
      }
      // Approval details belong to the shell, which displays the matching code.
      binding?.postMessage({ type: 'status', ...viewStatus() });
      onStatus(data);
    } else if (data.type === 'proof') {
      proofs.get(data.proofId)?.(data);
    } else if (data.type === 'tickets') {
      const { id, devicePub, refresh = false } = data;
      const outstanding = new Set();
      let tickets;
      try {
        tickets = await getTickets({ hostId, devicePub, origin: location.origin, refresh: refresh === true,
          prove(challenge) {
            if (closed) return Promise.reject(new Error('host closed'));
            const request = ++proofId;
            outstanding.add(request);
            return new Promise((resolve, reject) => {
              proofs.set(request, result => result.error ? reject(new Error('invalid ticket challenge')) : resolve(result.proof));
              worker.postMessage({ type: 'proof', id, proofId: request, challenge });
            });
          },
        });
      } catch (error) {
        tickets = { error: 'ticket request failed', retry: error?.retryable === true };
      } finally {
        for (const request of outstanding) {
          proofs.get(request)?.({ error: true });
          proofs.delete(request);
        }
      }
      if (!closed) worker.postMessage({ type: 'tickets', id, tickets });
    }
  };
  worker.onerror = () => {
    status = { type: 'status', state: 'stopped', reason: 'browser communication worker failed' };
    for (const listener of readyListeners) listener(status.state);
    for (const cancel of requests) cancel();
    binding?.postMessage({ type: 'status', ...viewStatus() });
    onStatus(status);
  };
  worker.postMessage({ account, hostId, hostKey, relayUrl: relay.href, name, interactive });
  if (commandPort) bindRequests(commandPort);
  const controls = new MessageChannel();
  worker.postMessage({ type: 'bind' }, [controls.port1]);
  const requests = new Set();
  function attachFrame(frame, sessionId) {
    detachFrame?.(frame);
    // 通話（マイク）を、ホストの画面を出す別オリジンの枠へ委ねる。src を置く前に付ける（置いたあとの変更は読み込み直すまで効かない）。
    // 中の loader の view（web/remote/browser-loader.mjs）にも同じ許可を付ける
    frame.allow = MICROPHONE_ALLOW;
    let unbindRequests;
    const release = () => {
      unbindRequests?.();
      binding?.close();
      binding = undefined;
    };
    const bind = event => {
      if (event.origin !== origin || event.source !== frame.contentWindow || event.data?.type !== 'pleiad:loader') return;
      if (closed || detachFrame !== detach) return;
      release();
      const { port1, port2 } = new MessageChannel();
      const requests = new MessageChannel();
      binding = port1;
      unbindRequests = bindRequests(requests.port1);
      event.source.postMessage({ type: 'pleiad:bind', host: storageHost, ...viewStatus() },
        origin, [port2, requests.port2]);
    };
    window.addEventListener('message', bind);
    // The host Service Worker passes the bootstrap route through to the origin.
    const loader = new URL(LOADER_PATH, origin);
    if (sessionId) loader.searchParams.set('open', sessionId);
    frame.src = loader.href;
    const detach = nextFrame => {
      if (detachFrame !== detach) return;
      window.removeEventListener('message', bind);
      binding?.postMessage({ type: 'status', state: 'stopped' });
      release();
      if (nextFrame !== frame) frame.src = 'about:blank';
      detachFrame = undefined;
    };
    return detachFrame = detach;
  }
  if (iframe) attachFrame(iframe, sessionId);
  return {
    attachFrame,
    bindRequests,
    allowApproval() { worker.postMessage({ type: 'interactive' }); },
    taskLink(input, { signal } = {}) {
      if (closed || signal?.aborted) return Promise.reject(new Error('host request cancelled'));
      return new Promise((resolve, reject) => {
        const { port1, port2 } = new MessageChannel();
        const decoder = new TextDecoder();
        let responseStatus, body = '';
        const finish = (error, result) => {
          clearTimeout(deadline);
          readyListeners.delete(send);
          requests.delete(cancel);
          signal?.removeEventListener('abort', cancel);
          if (error) port1.postMessage({ type: 'cancel' });
          port1.close();
          if (error) reject(error);
          else resolve(result);
        };
        const cancel = () => finish(new Error('host request cancelled'));
        const deadline = setTimeout(cancel, 330_000);
        requests.add(cancel);
        signal?.addEventListener('abort', cancel, { once: true });
        port1.onmessage = ({ data }) => {
          if (data.type === 'response') responseStatus = data.head.status;
          if (data.type === 'data') {
            body += decoder.decode(data.data, { stream: true });
            port1.postMessage({ type: 'credit', index: data.index });
            if (body.length > 4096) cancel();
          }
          if (data.type === 'end') {
            try {
              if (responseStatus !== 200) throw new Error('host denied task link');
              finish(null, JSON.parse(body + decoder.decode()));
            } catch (error) { finish(error); }
          }
          if (data.type === 'reset') finish(new Error('host request disconnected'));
        };
        const send = (state) => {
          readyListeners.delete(send);
          if (state !== 'ready') return cancel();
          controls.port2.postMessage({ type: 'http', head: {
            method: 'POST', path: '/_remote/task-link', taskLink: input,
          } }, [port2]);
        };
        if (status.state === 'ready' || status.state === 'stopped') send(status.state);
        else readyListeners.add(send);
      });
    },
    async close({ invalidate = false } = {}) {
      if (closed) return;
      closed = true;
      detachFrame?.();
      for (const cancel of requests) cancel();
      controls.port2.close();
      worker.terminate();
      for (const finish of proofs.values()) finish({ error: true });
      proofs.clear();
      if (invalidate) return clearBrowserHostCache({ hostOrigin, account, hostId });
    },
  };
}

// Pleiad Plus calls this for the affected host origin even when no host view
// is mounted. The loader is the bridge into that origin's Cache Storage.
export function clearBrowserHostCache({ hostOrigin, account, hostId, workspace }) {
  const origin = checkedHostOrigin(hostId, hostOrigin);
  if (origin === location.origin) throw new TypeError('expected separate host origin');
  const host = JSON.stringify([account, hostId]);
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.hidden = true;
    function finish(error, cleared) {
      clearTimeout(timer);
      window.removeEventListener('message', bind);
      frame.remove();
      if (error) reject(error);
      else resolve(cleared);
    }
    const timer = setTimeout(() => finish(new Error('host cache removal timed out')), 10_000);
    function bind(event) {
      if (event.origin !== origin || event.source !== frame.contentWindow) return;
      if (event.data?.type === 'pleiad:loader') {
        if (!event.data.canClearBundles) finish(null, false);
        else event.source.postMessage({ type: 'pleiad:clear-bundles', host, workspace }, origin);
      }
      if (event.data?.type === 'pleiad:bundles-cleared') finish(event.data.ok ? null : new Error('host cache removal failed'), true);
    }
    window.addEventListener('message', bind);
    frame.src = new URL(LOADER_PATH, origin).href;
    document.body.append(frame);
  });
}
