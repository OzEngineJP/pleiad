import { BUNDLE_PATH, exactOrigin, LOADER_PATH, staticAssetPath, TAB_PARAM } from './browser-wire.mjs';
import { checkBundle, clearBundles } from './browser-static-bundle.mjs';

const pending = new Map();
const bound = new Map();
const bindings = new Map();
const bootstrap = new Set([
  LOADER_PATH, '/_pleiad-remote/loader.mjs', '/_pleiad-remote/browser-loader.mjs',
  '/_pleiad-remote/browser-service-worker.mjs', '/_pleiad-remote/browser-wire.mjs',
  '/_pleiad-remote/browser-recover.mjs', '/_pleiad-remote/browser-static-bundle.mjs',
]);
const denied = () => new Response('Host view is unavailable', { status: 403 });
// A bound view whose route is not live. 503 tells the page that the host is away, not that its token failed.
const disconnected = () => new Response('Host view is disconnected',
  { status: 503, headers: { 'cache-control': 'no-store', 'retry-after': '1' } });
// The document asks the verified loader to issue a new single-use grant. It grants no access itself.
const recoverDocument = () => new Response('<!doctype html><script type="module" src="/_pleiad-remote/browser-recover.mjs"></script>',
  { headers: { 'content-type': 'text/html', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
const entry = path => path === '/' || path === '/index.html';
const liveRoute = route => bindings.get(route.id) === route && route.ready;
const embeddedView = client => Boolean(client) && new URL(client.url).searchParams.has(TAB_PARAM);

function removeRoute(route) {
  bindings.delete(route.id);
  pending.delete(route.marker);
  route.port.close();
  for (const [id, view] of bound) if (view.route === route) bound.delete(id);
}

// Only for a view whose route this worker no longer holds (it restarted after an update, or the loader
// bound again). The loader binds again when the host is ready. A held route returns with the host.
const lost = route => !route || bindings.get(route.id) !== route;

function requestRecovery(client) {
  if (embeddedView(client)) client.postMessage({ type: 'pleiad:recover' });
}

async function unbound(clientId) {
  const client = clientId ? await self.clients.get(clientId) : null;
  if (!embeddedView(client)) return denied();
  requestRecovery(client);
  return disconnected();
}

// A navigation cannot receive a message yet. Its document asks the loader instead.
const notLive = source => source.mode === 'navigate' ? recoverDocument() : disconnected();

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('message', event => {
  const source = event.source;
  if (!source?.id || new URL(source.url).origin !== location.origin) return;
  const [port, reply] = event.ports;
  const loader = new URL(source.url).pathname === LOADER_PATH;
  if (event.data?.type === 'bind' && loader && port && reply) {
    event.waitUntil((async () => {
      const live = new Set((await self.clients.matchAll({ type: 'window' })).map(client => client.id));
      for (const [id, route] of bindings) {
        if (id === source.id || !live.has(id)) removeRoute(route);
      }
      for (const id of bound.keys()) if (!live.has(id)) bound.delete(id);
      const marker = crypto.randomUUID();
      const { host, workspace, shellOrigin } = event.data;
      const route = { id: source.id, marker, port, host, workspace: shellOrigin && workspace,
        shellOrigin: shellOrigin && exactOrigin(shellOrigin),
        ready: true, expires: Date.now() + 15_000 };
      bindings.set(source.id, route);
      pending.set(marker, route);
      reply.postMessage(marker);
      reply.close();
    })());
  } else if (event.data?.type === 'route-state' && loader) {
    const route = bindings.get(source.id);
    if (route && event.data.workspace === route.workspace) route.ready = event.data.ready;
  } else if (event.data?.type === 'clear-bundles' && loader && port) {
    const { host, workspace } = event.data;
    for (const route of bindings.values()) {
      if (route.host === host && (!workspace || route.workspace === workspace)) {
        const notify = self.clients.get(route.id).then(client => client?.postMessage({ type: 'pleiad:invalidate', workspace: route.workspace }));
        event.waitUntil(notify);
        removeRoute(route);
      }
    }
    const reply = ok => { port.postMessage(ok); port.close(); };
    event.waitUntil(clearBundles(host, workspace).then(() => reply(true), () => reply(false)));
  } else if (event.data?.type === 'ws' && port) {
    const route = bound.get(source.id)?.route;
    if (route && liveRoute(route)) route.port.postMessage(event.data, [port]);
    else {
      if (lost(route)) requestRecovery(source);
      port.postMessage({ type: 'reset', reason: 'host view disconnected' });
      port.close();
    }
  }
});

function request(route, source, path, headers = Object.fromEntries(source.headers)) {
  return new Promise((resolve, reject) => {
    const { port1: port, port2 } = new MessageChannel();
    let controller, ended = false, failed, waiting = false;
    const queue = [];
    const cleanup = () => {
      clearTimeout(deadline);
      source.signal.removeEventListener('abort', cancel);
      port.close();
    };
    const cancel = () => {
      port.postMessage({ type: 'cancel' });
      cleanup();
      const error = new Error('host request cancelled');
      if (controller) controller.error(error);
      else reject(error);
    };
    const deadline = setTimeout(cancel, 30_000);
    const pull = () => {
      if (!waiting || !controller) return;
      if (failed) {
        controller.error(failed);
        cleanup();
      } else if (queue.length) {
        const message = queue.shift();
        controller.enqueue(message.data);
        port.postMessage({ type: 'credit', index: message.index });
      } else if (ended) {
        controller.close();
        cleanup();
      } else return;
      waiting = false;
    };
    if (source.signal.aborted) return cancel();
    source.signal.addEventListener('abort', cancel, { once: true });
    port.onmessage = ({ data }) => {
      if (data.type === 'response') {
        clearTimeout(deadline);
        const { status, headers } = data.head;
        if (status >= 300 && status < 400 && status !== 304) {
          cancel();
          return;
        }
        const body = source.method === 'HEAD' || [204, 205, 304].includes(status) ? null : new ReadableStream({
          start(value) { controller = value; },
          pull() { waiting = true; pull(); },
          cancel() { port.postMessage({ type: 'cancel' }); cleanup(); },
        });
        resolve(new Response(body, { status, headers }));
      } else if (data.type === 'data') queue.push(data);
      else if (data.type === 'end') {
        ended = true;
        if (!controller) cleanup();
      } else if (data.type === 'reset') {
        failed = new Error(data.reason ?? 'host reset ' + data.code);
        if (!controller) { reject(failed); cleanup(); }
        else { controller.error(failed); controller = null; cleanup(); }
      }
      pull();
    };
    route.port.postMessage({ type: 'http', head: {
      method: source.method, path, headers,
    } }, [port2]);
  });
}

async function serve(view, previous, source, url) {
  const { route } = view;
  const navigation = source.mode === 'navigate' && entry(url.pathname);
  if (navigation && route.host && route.workspace && source.method === 'GET' && !source.headers.has('range')) {
    if (!liveRoute(route)) return notLive(source);
    view.checking = checkBundle({
      host: route.host, workspace: route.workspace, previous,
      isActive: () => liveRoute(route),
      fetchBundle: have => request(route, source, BUNDLE_PATH + '?have=' + have,
        typeof DecompressionStream === 'function' ? { 'accept-encoding': 'gzip' } : {}),
    }).catch(() => null);
    view.bundle = await view.checking;
    view.checking = null;
  }
  if (!liveRoute(route)) return notLive(source);
  if (!source.headers.has('range') && (navigation || !url.search && staticAssetPath(url.pathname))) {
    const bundle = view.bundle ?? await view.checking;
    if (!liveRoute(route)) return notLive(source);
    const file = bundle?.files.get(navigation ? '/index.html' : url.pathname);
    if (file) {
      const headers = { 'content-type': file.type, 'content-length': file.body.length,
        'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' };
      if (navigation) headers['content-security-policy'] = `frame-ancestors 'self' ${route.shellOrigin}`;
      return new Response(source.method === 'HEAD' ? null : file.body, { headers });
    }
  }
  return request(route, source, url.pathname + url.search);
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin || bootstrap.has(url.pathname)) return;
  const marker = url.searchParams.get(TAB_PARAM);
  let view = bound.get(event.clientId);
  let previous;
  if (event.request.mode === 'navigate') {
    view ??= bound.get(event.replacesClientId);
    let route = view?.route;
    previous = view?.bundle;
    if (marker && !route && entry(url.pathname)) {
      const grant = pending.get(marker);
      pending.delete(marker);
      if (grant?.expires > Date.now()) route = grant;
    }
    if (route) {
      view = { route };
      if (event.replacesClientId) bound.delete(event.replacesClientId);
      if (event.resultingClientId) bound.set(event.resultingClientId, view);
    }
    // Firefox can omit both old client IDs on iframe reload. Ask the verified
    // loader to issue a new single-use grant. This document grants no access.
    // A route the loader has replaced needs the same new grant.
    if (lost(route) && marker && event.request.destination === 'iframe') {
      event.respondWith(recoverDocument());
      return;
    }
  }
  const route = view?.route;
  if (lost(route)) {
    event.respondWith(event.request.mode === 'navigate' ? denied() : unbound(event.clientId));
    return;
  }
  if (!['GET', 'HEAD'].includes(event.request.method)) {
    event.respondWith(denied());
    return;
  }
  url.searchParams.delete(TAB_PARAM);
  event.respondWith(serve(view, previous, event.request, url)
    .catch(() => new Response('Host connection unavailable', { status: 502 })));
});
