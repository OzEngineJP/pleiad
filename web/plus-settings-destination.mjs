/**
 * Resolve the two settings pages served by Plus and their permitted return URL.
 * @param {ReturnType<import('./transport.mjs').createPlusBrowserTransport>} app
 * @param {'organization' | 'billing'} section
 * @param {{ origin: string, theme?: string, pageId?: string, viewId?: string, fetch?: typeof fetch }} options
 */
export async function plusSettingsDestination(app, section, { origin, theme, pageId, viewId, fetch: send = globalThis.fetch.bind(globalThis) }) {
  if (section !== 'organization' && section !== 'billing') throw new TypeError('Invalid Plus setting');
  const { manifest, account, tenant } = await app.loadSession();
  if (manifest.api?.settings !== 1 || account.appApi?.settings !== 1) throw new Error('Incompatible Plus settings contract');
  const canManage = item => ['owner', 'admin'].includes(item.role)
    && (section === 'organization' ? item.kind === 'organization' : account.billingEnabled);
  const target = tenant && canManage(tenant) ? tenant : account.tenants.find(canManage);
  if (!target) throw Object.assign(new Error('Plus setting unavailable'), { code: 'FORBIDDEN' });

  const from = new URL('/', origin);
  if (tenant) from.searchParams.set('workspace', tenant.id);
  if (pageId) from.searchParams.set('page', pageId);
  if (viewId) from.searchParams.set('view', viewId);
  const destination = new URL('/settings/' + section, origin);
  destination.searchParams.set('tenant', target.id);
  destination.searchParams.set('return', from.pathname + from.search);
  if (theme === 'light' || theme === 'dark') destination.searchParams.set('theme', theme);

  const query = new URLSearchParams({ path: destination.pathname + destination.search });
  const response = await send('/session/navigation?' + query, {
    credentials: 'same-origin', cache: 'no-store', redirect: 'error',
  });
  if (!response.ok) throw Object.assign(new Error('Plus settings navigation failed'), { status: response.status });
  const navigation = await response.json();
  const returnTo = typeof navigation.returnTo === 'string' && navigation.returnTo.startsWith('/')
    && new URL(navigation.returnTo, origin);
  if (navigation.section !== section || navigation.tenantId !== target.id ||
      !returnTo || returnTo.origin !== origin || returnTo.pathname !== '/' || returnTo.hash) {
    throw new Error('Invalid Plus settings navigation');
  }
  destination.searchParams.set('return', returnTo.pathname + returnTo.search);
  if (navigation.theme === 'light' || navigation.theme === 'dark') destination.searchParams.set('theme', navigation.theme);
  else destination.searchParams.delete('theme');
  return destination.href;
}
