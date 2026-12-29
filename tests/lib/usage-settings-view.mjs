import { act, createElement } from 'react';
import { createRoot } from './react-views.mjs';
import { flushSync } from 'react-dom';
import { createUsageSource } from '../../web/usage-source.mjs';
import { t } from '../../web/i18n.mjs';
import { loadReactView } from './load-react-view.mjs';
import { makeEnv } from './window-env.mjs';

export async function withUsageSettings({ backend, label, cmd, source = createUsageSource(cmd), ...options }, test) {
  const { UsageSettings } = await loadReactView(new URL('../../web/ui/frame/settings/UsageSettings.tsx', import.meta.url));
  const env = makeEnv();
  const host = env.document.createElement('div');
  env.document.body.append(host);
  const root = createRoot(host);
  const view = createElement(UsageSettings, { source, backends: [{ id: backend, label }], endpoints: async () => [], t, ...options });
  const show = (visible = true) => flushSync(() => root.render(visible ? view : null));
  const tick = async () => {
    const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    try { await act(() => new Promise(resolve => setImmediate(resolve))); }
    finally { globalThis.IS_REACT_ACT_ENVIRONMENT = previous; }
  };
  try {
    show();
    await tick();
    return await test({ ...env, show, tick, cards: host.querySelector('#usageCards'), refresh: host.querySelector('#refreshUsage') });
  } finally {
    root.unmount();
    source.dispose();
    await tick();
    await env.restore();
  }
}
