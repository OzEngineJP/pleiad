/**
 * Select a workspace for a settings entry, preferring the currently selected one.
 * @param {Awaited<ReturnType<ReturnType<import('./transport.mjs').createPlusBrowserTransport>['loadSession']>>} session
 * @param {'personal' | 'organization'} [kind]
 */
function settingsWorkspace({ account, tenant }, kind) {
  const canManage = item => ['owner', 'admin'].includes(item.role) && (!kind || item.kind === kind);
  return tenant && canManage(tenant) ? tenant : account.tenants.find(canManage);
}

/** @param {Parameters<typeof settingsWorkspace>[0]} session */
export function plusSettingsNavigation(session) {
  const organization = settingsWorkspace(session, 'organization');
  return {
    organizationName: organization?.name ?? '',
    organizationBilling: Boolean(session.account.billingEnabled && organization),
    personalBilling: Boolean(session.account.billingEnabled && settingsWorkspace(session, 'personal')),
  };
}

/**
 * Resolve the two settings pages served by Plus and their permitted return URL.
 * @param {ReturnType<import('./transport.mjs').createPlusBrowserTransport>} app
 * @param {'organization' | 'billing'} section
 * @param {{ origin: string, kind?: 'personal' | 'organization', theme?: string, pageId?: string, viewId?: string, fetch?: typeof fetch }} options
 */
export async function plusSettingsDestination(app, section, { origin, kind, theme, pageId, viewId, fetch: send = globalThis.fetch.bind(globalThis) }) {
  if (section !== 'organization' && section !== 'billing') throw new TypeError('Invalid Plus setting');
  const session = await app.loadSession();
  const { manifest, account, tenant } = session;
  if (manifest.api?.settings !== 1 || account.appApi?.settings !== 1) throw new Error('Incompatible Plus settings contract');
  const target = (section === 'organization' || account.billingEnabled)
    && settingsWorkspace(session, section === 'organization' ? 'organization' : kind);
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
