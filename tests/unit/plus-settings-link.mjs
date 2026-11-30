import assert from 'node:assert/strict';
import { plusSettingsLink, plusSettingsNavigation } from '../../core/plus/settings-link.mjs';
import { plusSettingsDestination, plusSettingsNavigation as browserNavigation } from '../../web/plus-settings-destination.mjs';

export const name = 'plus-settings-link';
export const title = 'デスクトップの Plus 設定から組織と請求を開く';

export default async function (t) {
  const team = 'aabbccdd-0000-4000-8000-0123456789ab';
  const personal = 'aabbccdd-0000-4000-8000-0123456789ac';
  const tenants = [
    { id: personal, kind: 'personal', role: 'owner' },
    { id: 'aabbccdd-0000-4000-8000-0123456789ad', kind: 'organization', role: 'member' },
    { id: team, kind: 'organization', role: 'admin', name: 'Production team' },
  ];
  const client = (list, modify = () => {}) => ({
    async request(method, endpoint, options) {
      if (method === 'GET') {
        assert.equal(endpoint, '/v1/tenants');
        return { tenants: list };
      }
      assert.equal(method, 'POST');
      assert.equal(endpoint, '/v1/app-navigation');
      const url = new URL(options.body.path, 'https://app.pleiad.dev');
      url.searchParams.sort();
      url.searchParams.set('navigation', 'A'.repeat(43));
      modify(url);
      return { url: url.href };
    },
  });
  const org = new URL(await plusSettingsLink(client(tenants), { section: 'organization', theme: 'dark' }));
  t.ok('管理できる組織とテーマを渡す', org.pathname === '/settings/organization' &&
    org.searchParams.get('tenant') === team && org.searchParams.get('theme') === 'dark');
  const billing = new URL(await plusSettingsLink(client(tenants), { section: 'billing', theme: 'system' }));
  const organizationBilling = new URL(await plusSettingsLink(client(tenants), { section: 'billing', kind: 'organization' }));
  assert.equal(organizationBilling.searchParams.get('tenant'), team);
  await assert.rejects(plusSettingsLink(client(tenants.slice(0, 2)), {
    section: 'billing', kind: 'organization',
  }), /unavailable/);
  const navigation = { organizationName: 'Production team', organizationBilling: true, personalBilling: true };
  assert.deepEqual(await plusSettingsNavigation(client(tenants)), navigation);
  const session = {
    manifest: { api: { settings: 1 } },
    account: { tenants, billingEnabled: true, appApi: { settings: 1 } },
    tenant: tenants[2],
  };
  assert.deepEqual(browserNavigation(session), navigation);
  assert.deepEqual(browserNavigation({ ...session, account: { ...session.account, billingEnabled: false } }), {
    ...navigation, organizationBilling: false, personalBilling: false,
  });
  const origin = 'https://app.pleiad.dev';
  for (const [kind, id] of [['personal', personal], ['organization', team]]) {
    const url = await plusSettingsDestination({ loadSession: async () => session }, 'billing', {
      origin, kind, pageId: 'current-page', viewId: 'current-view', theme: 'dark',
      fetch: async request => {
        const path = new URL(request, origin).searchParams.get('path');
        const params = new URL(path, origin).searchParams;
        assert.equal(params.get('tenant'), id);
        assert.equal(params.get('return'), '/?workspace=' + team + '&page=current-page&view=current-view');
        return Response.json({ section: 'billing', tenantId: id, returnTo: params.get('return'), theme: 'dark' });
      },
    });
    assert.equal(new URL(url).searchParams.get('tenant'), id);
    assert.equal(new URL(url).searchParams.get('theme'), 'dark');
  }
  t.ok('個人と組織の請求を分け、ブラウザーの戻り先を保つ', true);
  t.ok('請求では個人のワークスペースを選べる', billing.pathname === '/settings/billing' &&
    billing.searchParams.get('tenant') === personal && !billing.searchParams.has('theme'));
  t.ok('ブラウザーへの復帰先はアプリの入口', billing.searchParams.get('return') === '/');
  await assert.rejects(plusSettingsLink(client(tenants.slice(0, 2)), { section: 'organization' }), /unavailable/);
  t.ok('管理できる組織が無いときはリンクを要求しない', true);
  await assert.rejects(plusSettingsLink(client(tenants, url => {
    url.searchParams.set('tenant', personal);
  }), { section: 'organization' }), /Invalid Plus settings link/);
  t.ok('選んだ組織と異なる応答を開かない', true);
}
