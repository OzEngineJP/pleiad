import { ownPersonalTenant, tenantKind } from '../../web/workspace-key.mjs';

const tenantIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const navigationId = /^[A-Za-z0-9_-]{43}$/;
/**
 * Plus が配る設定のページ。storage（保存容量の管理）は請求と違い、組織の種類を問わず、今のワークスペースのものを開く。
 * payment は請求のページの支払いのタブ（tab=pay）。
 */
const sections = ['organization', 'billing', 'payment', 'storage'];
/** 組織の設定のうち、名指しで開ける節（tab=<節>）。Plus の services/api/web/lib/app-navigation.mjs が受ける名前と同じ */
const organizationTabs = ['overview', 'members', 'hosts', 'policy'];

/**
 * 設定を開けるワークスペース。組織・請求は owner / admin だけ（manageable）。ストレージはゲスト以外の全員（notGuest。役割が無い応答も含む）。
 */
async function workspacesOf(client) {
  const { tenants } = await client.request('GET', '/v1/tenants');
  return tenants.filter(tenant => typeof tenant.id === 'string' && tenantIdPattern.test(tenant.id));
}
const manageable = tenants => tenants.filter(tenant => ['owner', 'admin'].includes(tenant.role));
const notGuest = tenants => tenants.filter(tenant => tenant.role !== 'guest');

/**
 * storageEnabled は Plus の GET /v1/account の storageEnabled が true のとき（読めない・無い・古い Plus は false）。
 * Plus が返す欄の名前はブラウザー版の GET /session の account.storageEnabled に合わせている。
 */
async function storageEnabled(client) {
  try {
    const account = await client.request('GET', '/v1/account');
    return account?.storageEnabled === true;
  } catch {
    return false;
  }
}

export async function plusSettingsNavigation(client) {
  const all = await workspacesOf(client);
  const tenants = manageable(all);
  const organization = tenants.find(tenant => tenant.kind === 'organization');
  const storage = notGuest(all).length > 0 && await storageEnabled(client);
  return {
    organizationName: organization?.name ?? '',
    organizationBilling: Boolean(organization),
    personalBilling: Boolean(ownPersonalTenant(tenants)),
    storageEnabled: storage,
  };
}

/**
 * @param {{ section?: string, kind?: 'organization' | 'personal', theme?: string, tenantId?: string, tab?: string }} [options]
 *   tenantId: 開くワークスペース（画面が今開いている所）。省くと、権限のある最初のもの。
 *   tab: 組織の設定（organization）で開く節。省くと先頭の節。
 */
export async function plusSettingsLink(client, { section, kind, theme, tenantId, tab } = {}) {
  if (!sections.includes(section)) throw new TypeError('Invalid Plus setting');
  if (kind !== undefined && !['organization', 'personal'].includes(kind)) throw new TypeError('Invalid workspace kind');
  if (tenantId !== undefined && !(typeof tenantId === 'string' && tenantIdPattern.test(tenantId))) throw new TypeError('Invalid workspace');
  if (tab !== undefined && !(section === 'organization' && organizationTabs.includes(tab))) throw new TypeError('Invalid Plus setting tab');
  const workspaceKind = section === 'organization' ? 'organization' : kind;
  const workspaces = await workspacesOf(client);
  const tenants = section === 'storage' ? notGuest(workspaces) : manageable(workspaces);
  const target = tenants.find(tenant => (!tenantId || tenant.id === tenantId) && (!workspaceKind || tenantKind(tenant) === workspaceKind));
  if (!target) throw new Error('Plus setting unavailable');

  const open = params => navigationTo(client, '/settings/' + (section === 'payment' ? 'billing' : section),
    { tenant: target.id, return: '/', ...(theme === 'light' || theme === 'dark' ? { theme } : {}), ...params });
  const wanted = section === 'payment' ? 'pay' : tab;
  if (!wanted) return open();
  // その tab を知らない Plus は断る（400）ので、付けずに頼み直す
  return open({ tab: wanted }).catch(error => { if (error?.status === 400) return open(); throw error; });
}

/** 行き先（pathname と問い合わせ）を Plus に渡し、券の付いた URL を受け取る。頼んだ行き先と違う答えは断る */
async function navigationTo(client, pathname, params) {
  const query = new URLSearchParams(params);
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
