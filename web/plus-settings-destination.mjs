/**
 * Select a workspace for a settings entry, preferring the one asked for (the screen's own), then the currently selected one.
 * Organization and billing settings are for owners and admins; storage is for everyone who works in the workspace (anyone but a guest).
 * @param {Awaited<ReturnType<ReturnType<import('./transport.mjs').createPlusBrowserTransport>['loadSession']>>} session
 * @param {'personal' | 'organization'} [kind]
 * @param {string} [tenantId]
 * @param {boolean} [anyMember] true for storage: every role but guest
 */
function settingsWorkspace({ account, tenant }, kind, tenantId, anyMember = false) {
  const allowed = item => (anyMember ? item.role !== 'guest' : ['owner', 'admin'].includes(item.role)) && (!kind || item.kind === kind);
  if (tenantId) return account.tenants.find(item => item.id === tenantId && allowed(item));
  return tenant && allowed(tenant) ? tenant : account.tenants.find(allowed);
}

/** @param {Parameters<typeof settingsWorkspace>[0]} session */
export function plusSettingsNavigation(session) {
  const organization = settingsWorkspace(session, 'organization');
  return {
    organizationName: organization?.name ?? '',
    organizationBilling: Boolean(session.account.billingEnabled && organization),
    personalBilling: Boolean(session.account.billingEnabled && settingsWorkspace(session, 'personal')),
    storageEnabled: session.account.storageEnabled === true && Boolean(settingsWorkspace(session, undefined, undefined, true)),
  };
}

/**
 * Resolve the settings pages served by Plus (organization, billing, storage) and their permitted return URL.
 * Storage is not billing: it needs no billing contract, and it opens the workspace the screen is in (or the one named by tenantId).
 * @param {ReturnType<import('./transport.mjs').createPlusBrowserTransport>} app
 * 'payment' is the billing page opened on its payment tab (tab=pay; a Plus that has no such tab ignores it).
 * tab names the section of the organization settings to open (the entrance drops it when Plus does not know it).
 * @param {'organization' | 'billing' | 'payment' | 'storage'} wanted
 * @param {{ origin: string, kind?: 'personal' | 'organization', tenantId?: string, theme?: string, pageId?: string, viewId?: string, tab?: string, fetch?: typeof fetch }} options
 */
export async function plusSettingsDestination(app, wanted, { origin, kind, tenantId, theme, pageId, viewId, tab, fetch: send = globalThis.fetch.bind(globalThis) }) {
  const section = wanted === 'payment' ? 'billing' : wanted;
  if (section !== 'organization' && section !== 'billing' && section !== 'storage') throw new TypeError('Invalid Plus setting');
  const session = await app.loadSession();
  const { manifest, account, tenant } = session;
  if (manifest.api?.settings !== 1 || account.appApi?.settings !== 1) throw new Error('Incompatible Plus settings contract');
  const target = (section !== 'billing' || account.billingEnabled)
    && (section === 'storage' ? settingsWorkspace(session, kind, tenantId, true)
      : settingsWorkspace(session, section === 'organization' ? 'organization' : kind, section === 'organization' ? undefined : tenantId));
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
  if (wanted === 'payment') destination.searchParams.set('tab', 'pay');
  else if (section === 'organization' && tab) destination.searchParams.set('tab', tab);
  return destination.href;
}
