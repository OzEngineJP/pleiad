import { exactOrigin, MICROPHONE_ALLOW, TAB_PARAM } from './browser-wire.mjs';

const STATUS_MESSAGES = {
  waiting: 'Check the confirmation code on the host.',
  stopped: 'The host connection ended. Check the shell for details.',
  connecting: 'Connecting to the host…',
};

/** Run on the host origin in the iframe document provided by the shell. */
export function startHostLoader({ shellOrigin, view, status, entry = '/', messages = {},
  serviceWorker = new URL('./browser-service-worker.mjs', import.meta.url) }) {
  const origin = exactOrigin(shellOrigin);
  if (window.parent === window || origin === location.origin) throw new Error('host loader requires a separate shell');
  // shell の枠から委ねられたマイクを、ホストの画面（view）へ渡す（通話。view.src を置く前に付ける）
  view.allow = MICROPHONE_ALLOW;
  const target = new URL(entry, location.origin);
  if (target.origin !== location.origin || !['/', '/index.html'].includes(target.pathname)) throw new TypeError('invalid host entry');
  // lost: the worker no longer holds the view's route (it was updated, or the view asked to recover).
  // Bind again when the host is ready, even if that happened while the host was reconnecting.
  let requests, updates, active, state, binding, host, workspace, lost = false;
  // Firefox can leave this loader without a controller. The registration's active worker holds the route.
  let worker;
  const current = () => navigator.serviceWorker.controller ?? worker;

  function show(value, nextWorkspace) {
    const previous = workspace;
    if (nextWorkspace !== undefined) workspace = nextWorkspace;
    state = value;
    view.hidden = value === 'stopped';
    if (status) {
      status.hidden = value === 'ready';
      const key = value === 'waiting' || value === 'stopped' ? value : 'connecting';
      status.textContent = messages[key] ?? STATUS_MESSAGES[key];
    }
    current()?.postMessage({ type: 'route-state', workspace: previous, ready: value === 'ready' && previous === workspace });
    if (previous && workspace !== previous) {
      active?.close();
      active = null;
      void clear(host, previous).catch(console.error);
    }
    if (value === 'ready' && (!active || lost)) void open();
  }

  async function clear(cacheHost, cacheWorkspace) {
    if (!cacheHost) return;
    const sw = await activeWorker();
    await new Promise((resolve, reject) => {
      const { port1, port2 } = new MessageChannel();
      const timer = setTimeout(() => { port1.close(); reject(new Error('host cache removal timed out')); }, 4_000);
      port1.onmessage = ({ data }) => {
        clearTimeout(timer);
        port1.close();
        if (data) resolve();
        else reject(new Error('host cache removal failed'));
      };
      sw.postMessage({ type: 'clear-bundles', host: cacheHost, workspace: cacheWorkspace }, [port2]);
    });
  }

  async function activeWorker() {
    const previous = await navigator.serviceWorker.getRegistration();
    const registered = await navigator.serviceWorker.register(serviceWorker, { type: 'module', scope: '/', updateViaCache: 'none' });
    // After unregister(), an open tab can keep the retiring worker active while its replacement installs.
    if (!previous && registered.active && !registered.installing) await registered.update();
    const next = registered.installing ?? registered.waiting;
    if (!previous && next && registered.active) {
      await new Promise(resolve => {
        const changed = () => {
          if (next.state !== 'activated' && next.state !== 'redundant') return;
          next.removeEventListener('statechange', changed);
          resolve();
        };
        next.addEventListener('statechange', changed);
        changed();
      });
    }
    // A remounted loader can register its route with an already active worker.
    // The worker controls the nested view when that view navigates into scope.
    const registration = await navigator.serviceWorker.ready;
    worker = registration.active;
    return worker;
  }

  async function open() {
    if (binding || state !== 'ready') return;
    binding = true;
    const openingWorkspace = workspace;
    try {
      const sw = await activeWorker();
      const streams = new MessageChannel();
      const reply = new MessageChannel();
      const marker = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { reply.port1.close(); streams.port1.close(); reject(new Error('host view registration timed out')); }, 10_000);
        reply.port1.onmessage = ({ data }) => {
          clearTimeout(timer);
          reply.port1.close();
          resolve(data);
        };
        streams.port1.onmessage = ({ data, ports }) => requests.postMessage(data, ports);
        sw.postMessage({ type: 'bind', host, workspace: openingWorkspace, shellOrigin: origin }, [streams.port2, reply.port2]);
      });
      if (state !== 'ready' || openingWorkspace !== workspace) {
        streams.port1.close();
        return;
      }
      active?.close();
      active = streams.port1;
      lost = false;
      target.searchParams.set(TAB_PARAM, marker);
      view.src = target.href;
    } catch (error) {
      console.error('Could not open the host view:', error?.message);
      show('stopped');
    } finally {
      binding = false;
      if (openingWorkspace !== workspace && state === 'ready') void open();
    }
  }

  window.addEventListener('message', event => {
    if (event.origin === origin && event.source === window.parent && event.data?.type === 'pleiad:bind' && event.ports.length === 2) {
      updates?.close();
      requests?.close();
      [updates, requests] = event.ports;
      host = event.data.host;
      const update = data => {
        show(data.state, data.workspace);
        if (data.invalidate) void clear(host, data.invalidate === 'workspace' ? data.workspace : undefined).catch(console.error);
      };
      updates.onmessage = ({ data }) => { if (data.type === 'status') update(data); };
      update(event.data);
    } else if (event.origin === origin && event.source === window.parent && event.data?.type === 'pleiad:clear-bundles') {
      const reply = ok => window.parent.postMessage({ type: 'pleiad:bundles-cleared', ok }, origin);
      void clear(event.data.host, event.data.workspace).then(() => reply(true), () => reply(false));
    } else if (event.origin === location.origin && event.source === view.contentWindow && event.data?.type === 'pleiad:recover') {
      lost = true;
      void open();
    }
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!active) return;
    lost = true;
    void open();
  });
  navigator.serviceWorker.addEventListener('message', ({ data, source }) => {
    if (source && source === current() && data?.type === 'pleiad:invalidate' && data.workspace === workspace) {
      active?.close();
      active = null;
      show('stopped');
    }
  });
  window.parent.postMessage({ type: 'pleiad:loader', canClearBundles: true }, origin);
}
