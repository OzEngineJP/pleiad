import assert from 'node:assert/strict';
import { plusSettingsLink, plusSettingsNavigation } from '../../core/plus/settings-link.mjs';
import { plusSettingsDestination, plusSettingsNavigation as browserNavigation } from '../../web/plus-settings-destination.mjs';

export const name = 'plus-settings-link';
export const title = 'デスクトップの Plus 設定から組織・請求・ストレージを開く';

export default async function (t) {
  const team = 'aabbccdd-0000-4000-8000-0123456789ab';
  const personal = 'aabbccdd-0000-4000-8000-0123456789ac';
  const memberOrganization = 'aabbccdd-0000-4000-8000-0123456789ad';
  const guestOrganization = 'aabbccdd-0000-4000-8000-0123456789ae';
  const guestTenant = { id: guestOrganization, kind: 'organization', role: 'guest' };
  const tenants = [
    { id: personal, kind: 'personal', role: 'owner', own: true },
    { id: memberOrganization, kind: 'organization', role: 'member' },
    { id: team, kind: 'organization', role: 'admin', name: 'Production team' },
  ];
  // account は GET /v1/account の答え。Error ならその読み取りが失敗する。既定はストレージが有効な Plus
  const client = (list, modify = () => {}, account = { storageEnabled: true }) => ({
    async request(method, endpoint, options) {
      if (method === 'GET') {
        if (endpoint === '/v1/account') {
          if (account instanceof Error) throw account;
          return account;
        }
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
  const navigation = { organizationName: 'Production team', organizationBilling: true, personalBilling: true, storageEnabled: true };
  assert.deepEqual(await plusSettingsNavigation(client(tenants)), navigation);
  const session = {
    manifest: { api: { settings: 1 } },
    account: { tenants, billingEnabled: true, storageEnabled: true, appApi: { settings: 1 } },
    tenant: tenants[2],
  };
  assert.deepEqual(browserNavigation(session), navigation);
  assert.deepEqual(browserNavigation({ ...session, account: { ...session.account, billingEnabled: false } }), {
    ...navigation, organizationBilling: false, personalBilling: false,
  });

  // 設定の「ストレージ」の行（契約が無いときの固定の Pleiad Plus ページの行）の条件は、Plus の account.storageEnabled が true であること。
  // 権限（owner / admin）では絞らず、ゲスト以外の全員に出す。古い Plus（欄が無い）・false・読めないときは出さない
  const storageRow = async account => (await plusSettingsNavigation(client(tenants, () => {}, account))).storageEnabled;
  assert.equal(await storageRow({ storageEnabled: true }), true);
  for (const [label, account] of [
    ['false', { storageEnabled: false }], ['古い Plus（欄が無い）', {}], ['null', null], ['文字列', { storageEnabled: 'true' }],
    ['数', { storageEnabled: 1 }], ['読み取りの失敗', new Error('offline')],
  ]) assert.equal(await storageRow(account), false, `デスクトップ: ${label}`);
  assert.equal((await plusSettingsNavigation(client([{ id: personal, kind: 'personal', role: 'member', own: true }]))).storageEnabled, true);
  assert.equal((await plusSettingsNavigation(client([{ id: personal, kind: 'personal', own: true }]))).storageEnabled, true);
  assert.equal((await plusSettingsNavigation(client([guestTenant]))).storageEnabled, false);
  assert.equal((await plusSettingsNavigation(client([]))).storageEnabled, false);
  const browserRow = (account, tenant = session.tenant) => browserNavigation({ ...session, tenant, account: { ...session.account, ...account } }).storageEnabled;
  assert.equal(browserRow({}), true);
  for (const [label, account] of [
    ['false', { storageEnabled: false }], ['古い Plus（欄が無い）', { storageEnabled: undefined }], ['文字列', { storageEnabled: 'true' }],
  ]) assert.equal(browserRow(account), false, `ブラウザー: ${label}`);
  const onlyMember = { id: personal, kind: 'personal', role: 'member', own: true };
  assert.equal(browserRow({ tenants: [onlyMember] }, onlyMember), true);
  assert.equal(browserRow({ tenants: [guestTenant] }, guestTenant), false);
  assert.equal(browserRow({ tenants: [] }, null), false);
  t.ok('ストレージの行は account.storageEnabled が true でゲスト以外のワークスペースがあるときだけ（owner / admin に絞らない。古い Plus・false・読めないときは無し）', true);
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
  // 支払い: 請求のページを支払いのタブ（tab=pay）で頼む。tab を知らない Plus は 400 で断るので、付けずに頼み直す
  const asked = [];
  const paying = refuse => ({ request: (method, endpoint, options) => {
    if (method === 'POST') {
      asked.push(new URL(options.body.path, origin).searchParams.get('tab'));
      if (refuse && asked.at(-1)) return Promise.reject(Object.assign(new Error('refused'), { status: refuse }));
    }
    return client(tenants).request(method, endpoint, options);
  } });
  const payment = new URL(await plusSettingsLink(paying(), { section: 'payment', kind: 'organization' }));
  assert.equal(payment.pathname, '/settings/billing');
  assert.equal(payment.searchParams.get('tenant'), team);
  assert.equal(payment.searchParams.get('tab'), 'pay');
  assert.deepEqual(asked.splice(0), ['pay']);
  const paymentOld = new URL(await plusSettingsLink(paying(400), { section: 'payment', kind: 'organization' }));
  assert.equal(paymentOld.pathname, '/settings/billing');
  assert.equal(paymentOld.searchParams.has('tab'), false);
  assert.deepEqual(asked.splice(0), ['pay', null]);
  await assert.rejects(plusSettingsLink(paying(403), { section: 'payment', kind: 'organization' }), /refused/);
  assert.deepEqual(asked, ['pay']);
  const paymentPage = new URL(await plusSettingsDestination({ loadSession: async () => session }, 'payment', { origin, kind: 'organization',
    fetch: async request => {
      const path = new URL(new URL(request, origin).searchParams.get('path'), origin);
      assert.equal(path.searchParams.has('tab'), false);
      return Response.json({ section: 'billing', tenantId: team, returnTo: path.searchParams.get('return') });
    } }));
  assert.equal(paymentPage.pathname, '/settings/billing');
  assert.equal(paymentPage.searchParams.get('tab'), 'pay');
  t.ok('支払いは請求のページを支払いのタブで開き、タブを知らない Plus では請求のページを開く', true);
  // 組織の節（メンバー・ホストと連携・共有ポリシー・管理の行）: 支払いと同じく tab で名指しし、知らない Plus には付けずに頼み直す
  asked.splice(0);
  for (const tab of ['members', 'hosts', 'policy']) {
    const known = new URL(await plusSettingsLink(paying(), { section: 'organization', tenantId: team, tab }));
    assert.equal(known.pathname + known.searchParams.get('tab') + known.searchParams.get('tenant'), '/settings/organization' + tab + team);
    assert.deepEqual(asked.splice(0), [tab]);
    const old = new URL(await plusSettingsLink(paying(400), { section: 'organization', tenantId: team, tab }));
    assert.equal(old.pathname + old.searchParams.has('tab'), '/settings/organizationfalse');
    assert.deepEqual(asked.splice(0), [tab, null]);
    await assert.rejects(plusSettingsLink(paying(403), { section: 'organization', tenantId: team, tab }), /refused/);
    assert.deepEqual(asked.splice(0), [tab]);
  }
  for (const wrong of [{ section: 'organization', tab: 'billing' }, { section: 'organization', tab: '' }, { section: 'billing', tab: 'members' }, { section: 'storage', tab: 'pay' }]) {
    await assert.rejects(plusSettingsLink(paying(), wrong), /Invalid Plus setting tab/);
  }
  assert.deepEqual(asked, []);
  const membersPage = new URL(await plusSettingsDestination({ loadSession: async () => session }, 'organization', { origin, tab: 'members',
    fetch: async request => {
      const path = new URL(new URL(request, origin).searchParams.get('path'), origin);
      assert.equal(path.searchParams.has('tab'), false);
      return Response.json({ section: 'organization', tenantId: team, returnTo: path.searchParams.get('return') });
    } }));
  assert.equal(membersPage.pathname + membersPage.search.includes('tab=members'), '/settings/organizationtrue');
  t.ok('組織の設定は節を名指しで開き、節を知らない Plus では先頭を開く。決まった節の名前だけを受ける', true);
  await assert.rejects(plusSettingsLink(client(tenants.slice(0, 2)), { section: 'organization' }), /unavailable/);
  t.ok('管理できる組織が無いときはリンクを要求しない', true);
  await assert.rejects(plusSettingsLink(client(tenants, url => {
    url.searchParams.set('tenant', personal);
  }), { section: 'organization' }), /Invalid Plus settings link/);
  t.ok('選んだ組織と異なる応答を開かない', true);

  // ストレージ: 請求と違い、画面が今開いているワークスペースのものを開く（種類は問わない）
  const storage = new URL(await plusSettingsLink(client(tenants), { section: 'storage', tenantId: team, theme: 'dark' }));
  t.ok('ストレージは指定したワークスペースの /settings/storage を開く', storage.pathname === '/settings/storage' &&
    storage.searchParams.get('tenant') === team && storage.searchParams.get('theme') === 'dark' &&
    storage.searchParams.get('return') === '/');
  const storagePersonal = new URL(await plusSettingsLink(client(tenants), { section: 'storage', tenantId: personal }));
  t.ok('個人のワークスペースのストレージも開ける', storagePersonal.searchParams.get('tenant') === personal);
  const storageDefault = new URL(await plusSettingsLink(client(tenants), { section: 'storage' }));
  t.ok('ワークスペースを渡さないときは、権限のある最初のもの', storageDefault.searchParams.get('tenant') === personal);
  // owner / admin に絞らない: member の組織も、役割が無い（古い Plus の）ワークスペースも開ける。開けないのはゲスト
  const storageMember = new URL(await plusSettingsLink(client(tenants), { section: 'storage', tenantId: memberOrganization }));
  t.ok('member の組織のストレージも開ける（owner / admin に絞らない）', storageMember.pathname === '/settings/storage' &&
    storageMember.searchParams.get('tenant') === memberOrganization && storageMember.searchParams.get('return') === '/');
  const storageNoRole = new URL(await plusSettingsLink(client([{ id: team, kind: 'organization' }]), { section: 'storage', tenantId: team }));
  assert.equal(storageNoRole.searchParams.get('tenant'), team);
  const withGuest = [...tenants, guestTenant];
  await assert.rejects(plusSettingsLink(client(withGuest), { section: 'storage', tenantId: guestOrganization }), /unavailable/);
  await assert.rejects(plusSettingsLink(client([guestTenant]), { section: 'storage' }), /unavailable/);
  await assert.rejects(plusSettingsLink(client(withGuest), { section: 'organization', tenantId: guestOrganization }), /unavailable/);
  await assert.rejects(plusSettingsLink(client(tenants), { section: 'storage', tenantId: 'not-a-workspace' }), /Invalid workspace/);
  await assert.rejects(plusSettingsLink(client(tenants), { section: 'storage', tenantId: '../settings' }), /Invalid workspace/);
  t.ok('ゲストのワークスペース・形の違うワークスペースのストレージは開かない', true);
  // 組織・請求は今までどおり owner / admin だけ（member の組織は開かない）
  await assert.rejects(plusSettingsLink(client(tenants), { section: 'billing', kind: 'organization', tenantId: memberOrganization }), /unavailable/);

  const storageSession = { ...session, account: { ...session.account, billingEnabled: false }, tenant: tenants[0] };
  const browserStorage = async (options, current = storageSession) => plusSettingsDestination({ loadSession: async () => current }, 'storage', {
    origin, ...options,
    fetch: async request => {
      const path = new URL(request, origin).searchParams.get('path');
      const params = new URL(path, origin).searchParams;
      return Response.json({ section: 'storage', tenantId: params.get('tenant'), returnTo: params.get('return'), theme: 'dark' });
    },
  });
  const inBrowser = new URL(await browserStorage({ tenantId: team, pageId: 'current-page', theme: 'dark' }));
  t.ok('ブラウザーでも請求の契約なしにストレージを開き、渡したワークスペースを選ぶ', inBrowser.pathname === '/settings/storage' &&
    inBrowser.searchParams.get('tenant') === team && inBrowser.searchParams.get('theme') === 'dark' &&
    inBrowser.searchParams.get('return') === '/?workspace=' + personal + '&page=current-page');
  const inBrowserNow = new URL(await browserStorage({}));
  t.ok('ワークスペースを渡さないときは今選んでいるもの', inBrowserNow.searchParams.get('tenant') === personal);
  const inBrowserMember = new URL(await browserStorage({ tenantId: memberOrganization }));
  t.ok('ブラウザーでも member の組織のストレージを開ける（owner / admin に絞らない）',
    inBrowserMember.searchParams.get('tenant') === memberOrganization);
  const withGuestSession = { ...storageSession, account: { ...storageSession.account, tenants: [...tenants, guestTenant] } };
  await assert.rejects(browserStorage({ tenantId: guestOrganization }, withGuestSession), /unavailable/);
  await assert.rejects(browserStorage({ kind: 'organization', tenantId: personal }), /unavailable/);
  await assert.rejects(browserStorage({}, { ...storageSession, account: { ...storageSession.account, appApi: {} } }), /Incompatible/);
  await assert.rejects(plusSettingsDestination({ loadSession: async () => session }, 'other', { origin }), /Invalid Plus setting/);
  t.ok('ブラウザーではゲストのワークスペース・古い契約・未知の設定を開かない', true);
}
