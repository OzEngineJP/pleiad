const tenantId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const navigationId = /^[A-Za-z0-9_-]{43}$/;

export async function plusSettingsLink(client, { section, theme } = {}) {
  if (!['organization', 'billing'].includes(section)) throw new TypeError('Invalid Plus setting');
  const { tenants } = await client.request('GET', '/v1/tenants');
  const target = tenants.find(tenant => typeof tenant.id === 'string' && tenantId.test(tenant.id) &&
    ['owner', 'admin'].includes(tenant.role) && (section === 'billing' || tenant.kind === 'organization'));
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
