const tenantIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const navigationId = /^[A-Za-z0-9_-]{43}$/;
/** Plus が配る設定のページ。storage（保存容量の管理）は請求と違い、組織の種類を問わず、今のワークスペースのものを開く。 */
const sections = ['organization', 'billing', 'storage'];

async function manageableWorkspaces(client) {
  const { tenants } = await client.request('GET', '/v1/tenants');
  return tenants.filter(tenant => typeof tenant.id === 'string' && tenantIdPattern.test(tenant.id)
    && ['owner', 'admin'].includes(tenant.role));
}

export async function plusSettingsNavigation(client) {
  const tenants = await manageableWorkspaces(client);
  const organization = tenants.find(tenant => tenant.kind === 'organization');
  return {
    organizationName: organization?.name ?? '',
    organizationBilling: Boolean(organization),
    personalBilling: tenants.some(tenant => tenant.kind === 'personal'),
  };
}

/**
 * @param {{ section?: string, kind?: 'organization' | 'personal', theme?: string, tenantId?: string }} [options]
 *   tenantId: 開くワークスペース（画面が今開いている所）。省くと、権限のある最初のもの。
 */
export async function plusSettingsLink(client, { section, kind, theme, tenantId } = {}) {
  if (!sections.includes(section)) throw new TypeError('Invalid Plus setting');
  if (kind !== undefined && !['organization', 'personal'].includes(kind)) throw new TypeError('Invalid workspace kind');
  if (tenantId !== undefined && !(typeof tenantId === 'string' && tenantIdPattern.test(tenantId))) throw new TypeError('Invalid workspace');
  const workspaceKind = section === 'organization' ? 'organization' : kind;
  const tenants = await manageableWorkspaces(client);
  const target = tenants.find(tenant => (!tenantId || tenant.id === tenantId) && (!workspaceKind || tenant.kind === workspaceKind));
  if (!target) throw new Error('Plus setting unavailable');

  const query = new URLSearchParams({ tenant: target.id, return: '/' });
  if (theme === 'light' || theme === 'dark') query.set('theme', theme);
  const pathname = '/settings/' + section;
  const { url } = await client.request('POST', '/v1/app-navigation', { body: { path: pathname + '?' + query } });
  const destination = new URL(url);
  const loopback = destination.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(destination.hostname);
  const tickets = destination.searchParams.getAll('navigation');
  destination.searchParams.delete('navigation');
  destination.searchParams.sort();
  query.sort();
  if ((destination.protocol !== 'https:' && !loopback) || destination.username || destination.password || destination.hash ||
      destination.pathname !== pathname || destination.searchParams.toString() !== query.toString() ||
      tickets.length !== 1 || !navigationId.test(tickets[0])) throw new Error('Invalid Plus settings link');
  return url;
}
