import assert from 'node:assert/strict';
import {
  contractCategories, currentSectionPath, externalUrl, isSettingsEntryId, loadPlusSettingsContract, plusEntryCategory,
  plusSectionEntryId, settingsBodyUrl, startupSettingsEntry, validSettingsEntries,
  workspaceHostsEntryPath,
} from '../../web/plus-settings-contract.mjs';

export const name = 'plus-settings-contract';
export const title = 'Plus が配る画面の設定の契約: 項目の読み込み・検査・組織と請求の対応・起動の URL の解釈';

export default async function (t) {
  const origin = 'https://app.pleiad.dev';
  const release = 'a1'.repeat(32);
  const settings = { contract: 1, components: 'plus-settings/components.mjs', body: 'plus-settings/app-settings.mjs' };
  const session = (overrides = {}) => ({
    manifest: { release, api: { settings: 1 }, settings, ...overrides.manifest },
    account: { email: 'person@example.com', appApi: { settings: 1 }, tenants: [], ...overrides.account },
    tenant: overrides.tenant ?? null,
  });
  const quiet = async run => {
    const original = console.error;
    const logged = [];
    console.error = (...args) => logged.push(args.map(String).join(' '));
    try { return { value: await run(), logged }; } finally { console.error = original; }
  };
  const entry = (id, extra = {}) => ({ id, group: id.split('-')[0], label: id, ...extra });
  const module = (entries, mount = () => {}) => ({ settingsEntries: () => entries, mountSettingsEntry: mount });
  const load = (sessionValue, imported, options = {}) => {
    const urls = [];
    const promise = loadPlusSettingsContract(sessionValue, {
      origin, ...options, importModule: async url => { urls.push(url); return typeof imported === 'function' ? imported(url) : imported; },
    });
    return promise.then(value => ({ value, urls }));
  };

  // 契約が無い・合わない: 読み込みもしない（今までどおり）
  for (const [label, value] of [
    ['manifest.settings が無い', session({ manifest: { settings: undefined } })],
    ['contract の版が違う', session({ manifest: { settings: { ...settings, contract: 2 } } })],
    ['本文の指定が無い', session({ manifest: { settings: { contract: 1, components: 'c.mjs' } } })],
    ['manifest.api.settings が違う', session({ manifest: { api: { settings: 2 } } })],
    ['account.appApi.settings が違う', session({ account: { appApi: { settings: 0 } } })],
    ['session が無い', null],
  ]) {
    const result = await load(value, module([entry('plus-account')]));
    assert.equal(result.value, null, label);
    assert.deepEqual(result.urls, [], label);
  }
  t.ok('契約が無い・版や互換が合わないときは、本文を読み込まず null（今までどおり）', true);

  // 本文の URL: 同じオリジンの /_app/releases/<64 桁>/ の下だけ
  assert.equal(settingsBodyUrl({ release, settings }, origin), `${origin}/_app/releases/${release}/plus-settings/app-settings.mjs`);
  for (const body of ['../app-settings.mjs', 'a/../b.mjs', '/etc/x.mjs', '//evil.example/x.mjs', 'https://evil.example/x.mjs',
    'a.js', 'a b.mjs', 'a//b.mjs', './a.mjs', 'a.mjs?x=1', 'a.mjs#x', 'a\\b.mjs', '%2e%2e/a.mjs', '']) {
    assert.equal(settingsBodyUrl({ release, settings: { contract: 1, body } }, origin), null, `body: ${body}`);
  }
  for (const bad of ['', 'abc', 'A1'.repeat(32), 'a1'.repeat(31), 'a1'.repeat(33), '../x', `${'a1'.repeat(32)}/..`]) {
    assert.equal(settingsBodyUrl({ release: bad, settings }, origin), null, `release: ${bad}`);
  }
  assert.equal(settingsBodyUrl({ release: 7, settings }, origin), null);
  assert.equal(settingsBodyUrl({ release, settings }, 'not an origin'), null);
  t.ok('本文の URL は、同じオリジンの /_app/releases/<64 桁>/ の下の .mjs だけ（.. ・絶対 URL・別のオリジンは null）', true);
  const rejected = await load(session({ manifest: { settings: { ...settings, body: '../x.mjs' } } }), module([entry('plus-account')]));
  assert.equal(rejected.value, null);
  assert.deepEqual(rejected.urls, []);
  t.ok('本文の指定が不正なら、import を呼ばない', true);

  // 項目の検査: ID の形・グループと ID の頭・重複・ラベル
  assert.ok(['plus-account', 'plus-organization-billing', 'operator-tenant-billing', 'operator-audit'].every(isSettingsEntryId));
  assert.ok(['plus', 'operator', 'operator-', 'plus_account', 'Plus-account', 'other-x', 'plus-Account', 'plus account', '', 1, null, undefined]
    .every(id => !isSettingsEntryId(id)));
  const checked = validSettingsEntries([
    entry('plus-account', { label: ' アカウント ', sub: ' me ' }),
    entry('plus-account', { label: '重複' }),
    entry('plus-organization', { tenantId: 'tenant-1', sub: '  ' }),
    { id: 'operator-usage', group: 'plus', label: 'グループが食い違う' },
    { id: 'plus-billing', group: 'operator', label: 'グループが食い違う' },
    { id: 'billing', group: 'plus', label: '形が違う' },
    { id: 'plus-ok', group: 'admin', label: 'グループが違う' },
    { id: 'plus-empty', group: 'plus', label: '  ' },
    { id: 'plus-number', group: 'plus', label: 5 },
    null, 'text', 7,
    entry('operator-accounts'),
  ]);
  assert.deepEqual(checked, [
    { id: 'plus-account', group: 'plus', label: 'アカウント', sub: 'me' },
    { id: 'plus-organization', group: 'plus', label: 'plus-organization', tenantId: 'tenant-1' },
    { id: 'operator-accounts', group: 'operator', label: 'operator-accounts' },
  ]);
  assert.deepEqual(validSettingsEntries(undefined), []);
  assert.deepEqual(validSettingsEntries({ id: 'plus-account' }), []);
  assert.equal(validSettingsEntries(Array.from({ length: 100 }, (_, index) => entry(`plus-item-${index}`))).length, 32);
  t.ok('ID の形・グループと ID の頭・ラベル・重複（先のものを残す）を検査し、不正な項目だけ捨てる', true);

  // 正常: 項目と mount
  const mounted = [];
  const calls = [];
  const fake = {
    settingsEntries(args) {
      calls.push(args);
      return [
        entry('plus-account', { label: 'アカウント' }),
        entry('plus-billing', { label: '請求', sub: '個人' }),
        entry('plus-organization', { label: '組織', tenantId: 'tenant-org' }),
        entry('operator-accounts', { label: 'アカウント管理' }),
      ];
    },
    mountSettingsEntry(id, root, ctx) { mounted.push({ id, root, ctx }); return () => mounted.push({ id, disposed: true }); },
  };
  const workspace = { id: 'tenant-org', kind: 'organization' };
  const sessionValue = session({ tenant: workspace });
  const normal = await load(sessionValue, fake, { locale: 'en' });
  assert.deepEqual(normal.urls, [`${origin}/_app/releases/${release}/plus-settings/app-settings.mjs`]);
  assert.equal(normal.value.release, release);
  assert.deepEqual(normal.value.entries.map(item => item.id), ['plus-account', 'plus-billing', 'plus-organization', 'operator-accounts']);
  assert.deepEqual(normal.value.entries.map(item => item.group), ['plus', 'plus', 'plus', 'operator']);
  assert.deepEqual(calls, [{ session: sessionValue.account, tenant: workspace, locale: 'en', categories: contractCategories, layout: 2 }]);
  assert.deepEqual(contractCategories, ['general', 'agents', 'plugins', 'secrets', 'hosts', 'account', 'workspace']);
  const root = { nodeName: 'DIV' };
  const context = { signal: new AbortController().signal, close() {} };
  const dispose = normal.value.mount('plus-billing', root, context);
  assert.equal(mounted[0].id, 'plus-billing');
  assert.equal(mounted[0].root, root);
  assert.equal(mounted[0].ctx, context);
  dispose();
  assert.deepEqual(mounted[1], { id: 'plus-billing', disposed: true });
  t.ok('項目（並びと名前は Plus のもの）を読み、session・tenant・locale を渡し、mount は ctx をそのまま本文へ渡して後始末を返す', true);
  calls.length = 0;
  const noTenant = await load(session(), fake);
  assert.equal(noTenant.value.entries.length, 4);
  assert.deepEqual(calls, [{ session: session().account, tenant: null, locale: 'ja', categories: contractCategories, layout: 2 }]);
  t.ok('ワークスペースが無いとき tenant は null、locale の既定は ja', true);

  // 読み込めない・形が合わない
  const failed = await quiet(() => load(session(), () => { throw new Error('network down'); }));
  assert.equal(failed.value.value, null);
  assert.ok(failed.logged.some(line => line.includes('network down') || line.includes('Plus settings contract unavailable')));
  const rejectedImport = await quiet(() => load(session(), () => Promise.reject(new Error('404'))));
  assert.equal(rejectedImport.value.value, null);
  assert.equal(rejectedImport.logged.length, 1);
  const broken = await quiet(() => load(session(), { settingsEntries: () => { throw new Error('boom'); }, mountSettingsEntry() {} }));
  assert.equal(broken.value.value, null);
  assert.equal(broken.logged.length, 1);
  t.ok('import の失敗・settingsEntries の例外は console に出して null（契約が無いのと同じ。画面は壊さない）', true);
  const old = await load(session(), { mountOrganization() {}, mountBilling() {} });
  assert.equal(old.value, null);
  const half = await load(session(), { settingsEntries: () => [entry('plus-account')] });
  assert.equal(half.value, null);
  const notFunction = await load(session(), { settingsEntries: () => [entry('plus-account')], mountSettingsEntry: 'x' });
  assert.equal(notFunction.value, null);
  t.ok('組織・請求の mount だけの固定版（新しい 2 つの口が無い）は、今までどおり', true);
  const empty = await load(session(), module([]));
  assert.equal(empty.value, null);
  const allInvalid = await load(session(), module([{ id: 'x', group: 'plus', label: 'x' }, entry('plus-account', { label: '' })]));
  assert.equal(allInvalid.value, null);
  const notArray = await load(session(), module('plus-account'));
  assert.equal(notArray.value, null);
  t.ok('項目が 1 つも残らないときは null（契約が無いのと同じ）', true);
  const invalid = await load(session(), module([entry('plus-account'), entry('plus-account'), { id: '../x', group: 'plus', label: 'x' }, entry('operator-audit')]));
  assert.deepEqual(invalid.value.entries.map(item => item.id), ['plus-account', 'operator-audit']);
  t.ok('不正な ID と重複だけを捨て、残りは使う', true);
  const asynchronous = await load(session(), { settingsEntries: async () => [entry('plus-account')], mountSettingsEntry() {} });
  assert.deepEqual(asynchronous.value.entries.map(item => item.id), ['plus-account']);
  t.ok('settingsEntries は Promise を返してもよい', true);

  // 組織・請求を開く要求の対応
  const ids = ['plus-account', 'plus-billing', 'plus-organization', 'plus-organization-billing'];
  assert.equal(plusSectionEntryId(ids, 'billing', 'personal'), 'plus-billing');
  assert.equal(plusSectionEntryId(ids, 'billing', 'organization'), 'plus-organization-billing');
  assert.equal(plusSectionEntryId(ids, 'organization', 'organization'), 'plus-organization');
  assert.equal(plusSectionEntryId(ids, 'organization'), 'plus-organization');
  assert.equal(plusSectionEntryId(ids, 'organization', 'personal'), 'plus-organization');
  t.ok('請求（個人）→ plus-billing・請求（組織）→ plus-organization-billing・組織 → plus-organization', true);
  assert.equal(plusSectionEntryId(ids, 'billing'), null);
  assert.equal(plusSectionEntryId(['plus-account', 'plus-organization'], 'billing', 'personal'), null);
  assert.equal(plusSectionEntryId(['plus-account', 'plus-billing'], 'billing', 'organization'), null);
  assert.equal(plusSectionEntryId([], 'organization', 'organization'), null);
  assert.equal(plusSectionEntryId(ids, 'operator'), null);
  assert.equal(plusSectionEntryId(ids, undefined), null);
  t.ok('該当する項目が無い・種類が分からない請求は null（今までどおり別の画面へ移る）', true);
  // ストレージは Plus の項目 plus-storage（Pleiad は行を持たない）。種類（個人・組織）は問わず、登録されていれば開く
  const storageIds = [...ids, 'plus-storage'];
  assert.equal(plusSectionEntryId(storageIds, 'storage'), 'plus-storage');
  assert.equal(plusSectionEntryId(storageIds, 'storage', 'personal'), 'plus-storage');
  assert.equal(plusSectionEntryId(storageIds, 'storage', 'organization'), 'plus-storage');
  assert.equal(plusSectionEntryId(ids, 'storage'), null);
  assert.equal(plusSectionEntryId([], 'storage'), null);
  assert.equal(plusSectionEntryId(['plus-storage-extra', 'operator-storage'], 'storage'), null);
  t.ok('ストレージ → plus-storage（種類は問わない）。項目が登録されていない（古い Plus・ストレージが無効）なら null で、今までどおり別の画面へ移る', true);

  // 起動の URL の解釈
  const tenants = [{ id: 'tenant-personal', kind: 'personal', own: true }, { id: 'tenant-org', kind: 'organization' }];
  const at = (pathname, search = '', hash = '', list = tenants, entries = ids) => startupSettingsEntry(entries, { pathname, search, hash }, list);
  assert.deepEqual(at('/settings/organization', '?tenant=tenant-org&return=%2F&theme=dark'), { id: 'plus-organization', replace: '/' });
  assert.deepEqual(at('/settings/billing', '?tenant=tenant-personal&return=%2F'), { id: 'plus-billing', replace: '/' });
  assert.deepEqual(at('/settings/billing', '?tenant=tenant-org'), { id: 'plus-organization-billing', replace: '/' });
  assert.deepEqual(at('/settings/billing/', '?tenant=TENANT-ORG'), { id: 'plus-organization-billing', replace: '/' });
  assert.deepEqual(at('/settings/organization', '?tenant=tenant-org', '#pleiad/pages/p1'), { id: 'plus-organization', replace: '/#pleiad/pages/p1' });
  assert.deepEqual(at('/settings/organization'), { id: 'plus-organization', replace: '/' });
  t.ok('/settings/organization|billing は対応する項目を開き、URL は / と今の hash に置き換える', true);
  for (const [label, result] of [
    ['請求で tenant が分からない', at('/settings/billing', '?tenant=unknown')],
    ['請求で tenant が無い', at('/settings/billing')],
    ['項目が無い', at('/settings/billing', '?tenant=tenant-personal', '', tenants, ['plus-account'])],
    ['別の設定のパス', at('/settings/operator', '?tenant=tenant-org')],
    ['奥のパス', at('/settings/organization/members', '?tenant=tenant-org')],
    ['別の前置き', at('/app/settings/organization', '?tenant=tenant-org')],
    ['ルート', at('/', '?tenant=tenant-org')],
    ['空', at('')],
  ]) assert.equal(result, null, label);
  assert.equal(startupSettingsEntry(ids, { pathname: '/settings/organization' }, []).id, 'plus-organization');
  t.ok('該当しない URL・項目が無い・請求の種類が分からない場合は null（URL もそのまま）', true);

  // /settings/storage?tenant=<id>: 組織と同じ作りで plus-storage を枠の中で開き、URL を / に置き換える
  const withStorage = (pathname, search = '', hash = '', list = tenants) => at(pathname, search, hash, list, storageIds);
  assert.deepEqual(withStorage('/settings/storage', '?tenant=tenant-personal&return=%2F&theme=dark'), { id: 'plus-storage', replace: '/' });
  assert.deepEqual(withStorage('/settings/storage', '?tenant=tenant-org'), { id: 'plus-storage', replace: '/' });
  assert.deepEqual(withStorage('/settings/storage/', '?tenant=TENANT-PERSONAL'), { id: 'plus-storage', replace: '/' });
  assert.deepEqual(withStorage('/settings/storage', '?tenant=tenant-personal', '#pleiad/pages/p1'), { id: 'plus-storage', replace: '/#pleiad/pages/p1' });
  assert.deepEqual(withStorage('/settings/storage'), { id: 'plus-storage', replace: '/' });
  assert.deepEqual(withStorage('/settings/storage', '?tenant=unknown'), { id: 'plus-storage', replace: '/' });
  assert.deepEqual(startupSettingsEntry(storageIds, { pathname: '/settings/storage' }, []), { id: 'plus-storage', replace: '/' });
  for (const [label, result] of [
    ['plus-storage が登録されていない（古い Plus・ストレージが無効）', at('/settings/storage', '?tenant=tenant-personal')],
    ['奥のパス', withStorage('/settings/storage/files', '?tenant=tenant-personal')],
    ['別の前置き', withStorage('/app/settings/storage', '?tenant=tenant-personal')],
    ['別の設定のパス', withStorage('/settings/storages', '?tenant=tenant-personal')],
  ]) assert.equal(result, null, label);
  // 組織・請求の起動は今までどおり（項目の登録に plus-storage があっても変わらない）
  assert.deepEqual(withStorage('/settings/organization', '?tenant=tenant-org'), { id: 'plus-organization', replace: '/' });
  assert.deepEqual(withStorage('/settings/billing', '?tenant=tenant-personal'), { id: 'plus-billing', replace: '/' });
  t.ok('/settings/storage は plus-storage を開き、URL は / と今の hash に置き換える。項目が無い・奥のパスは null（いつもの最初の画面）', true);

  // アカウント・運営者の入口（account.pleiad.dev の /account・/admin の転送先）。組織の指定は要らない
  // 運営者の節は Pleiad に決め打ちしない。契約の項目の ID（operator-<節>）が登録されている節だけ開く。名前は試験用の例で、実在の節とは関係しない
  const sections = ['alpha', 'beta-two', 'gamma3'];
  const operatorIds = [...ids, ...sections.map(section => `operator-${section}`)];
  assert.deepEqual(at('/settings/account', '', '', [], operatorIds), { id: 'plus-account', replace: '/' });
  assert.deepEqual(at('/settings/account/', '?theme=dark', '#pleiad/pages/p1', tenants), { id: 'plus-account', replace: '/#pleiad/pages/p1' });
  for (const section of sections) {
    assert.deepEqual(at(`/settings/operator/${section}`, '?theme=light', '', [], operatorIds), { id: `operator-${section}`, replace: '/' }, section);
  }
  assert.deepEqual(at('/settings/operator/gamma3/', '', '#pleiad/chats/c1', tenants, operatorIds), { id: 'operator-gamma3', replace: '/#pleiad/chats/c1' });
  t.ok('/settings/account は plus-account、/settings/operator/<節> は契約に登録された operator-<節> を開く（節の名前は Pleiad に持たない。組織は要らない。theme だけ受ける）', true);
  for (const [label, result] of [
    ['運営者の項目が無い（運営者でない人・古い固定版）', at('/settings/operator/alpha', '', '', tenants, ids)],
    ['アカウントの項目が無い', at('/settings/account', '', '', tenants, ['plus-billing'])],
    ['契約に登録されていない節（形は合う）', at('/settings/operator/secrets', '', '', tenants, operatorIds)],
    ['別の節の項目だけ登録されている', at('/settings/operator/alpha', '', '', tenants, [...ids, 'operator-beta-two'])],
    ['形が合わない節（大文字）', at('/settings/operator/Alpha', '', '', tenants, operatorIds)],
    ['節が無い', at('/settings/operator', '', '', tenants, operatorIds)],
    ['奥のパス', at('/settings/account/delete', '', '', tenants, operatorIds)],
    ['運営者の節の奥のパス', at('/settings/operator/alpha/x', '', '', tenants, operatorIds)],
    ['別の前置き', at('/app/settings/account', '', '', tenants, operatorIds)],
    ['theme 以外の問い合わせ', at('/settings/account', '?tenant=tenant-org', '', tenants, operatorIds)],
    ['theme と別の問い合わせ', at('/settings/operator/alpha', '?theme=dark&return=%2F', '', tenants, operatorIds)],
  ]) assert.equal(result, null, label);
  t.ok('項目が登録されていない節・形が合わない節・奥のパス・theme 以外の問い合わせは null（URL もそのまま。運営者でない人はいつもの最初の画面）', true);

  // 7 分類への対応: category・sections の検査、分類の振り分け、新しいバンドルと古いバンドルの両立（contract: 1）
  const categorized = validSettingsEntries([
    {
      id: 'plus-account', group: 'plus', label: 'アカウント', sub: 'person@example.com', category: 'account',
      sections: [{ id: 'profile', label: ' プロフィール ' }, { id: 'identity', label: '連携' }, { id: 'profile', label: '重複' },
        { id: 'Bad!', label: '不正' }, { id: 'empty', label: '  ' }, null],
    },
    {
      id: 'plus-workspace', group: 'plus', label: 'ワークスペース', sub: 'Acme', tenantId: 'tenant-org', category: 'workspace',
      sections: [{ id: 'overview', label: '基本情報' }, { id: 'members', label: 'メンバー' }, { id: 'usage', label: '使用量' }, { id: 'storage', label: 'ストレージ' }],
    },
    { id: 'plus-unknown-cat', group: 'plus', label: '未知の分類', category: 'general', sections: 'invalid' },
    { id: 'operator-accounts', group: 'operator', label: 'アカウント管理', category: 'account' },
  ]);
  assert.deepEqual(categorized, [
    {
      id: 'plus-account', group: 'plus', label: 'アカウント', sub: 'person@example.com', category: 'account',
      sections: [{ id: 'profile', label: 'プロフィール' }, { id: 'identity', label: '連携' }],
    },
    {
      id: 'plus-workspace', group: 'plus', label: 'ワークスペース', sub: 'Acme', tenantId: 'tenant-org', category: 'workspace',
      sections: [{ id: 'overview', label: '基本情報' }, { id: 'members', label: 'メンバー' }, { id: 'usage', label: '使用量' }, { id: 'storage', label: 'ストレージ' }],
    },
    { id: 'plus-unknown-cat', group: 'plus', label: '未知の分類' },
    { id: 'operator-accounts', group: 'operator', label: 'アカウント管理' },
  ]);
  assert.equal(validSettingsEntries([{
    id: 'plus-workspace', group: 'plus', label: 'W',
    sections: Array.from({ length: 30 }, (_, index) => ({ id: `sec-${index}`, label: `S${index}` })),
  }])[0].sections.length, 16);
  t.ok('category（account/workspace、group: plus のみ）と sections（{id,label}・重複と不正を除外・最大 16）を検査して残す', true);

  // layout: 2（1 節 = 1 ページ）: 節のタブと、検索に載せる欄は、この出し方の項目だけが持つ
  const pagedSections = [
    { id: 'overview', label: '概要' },
    { id: 'billing', label: '料金', tabs: [{ id: 'usage', label: ' 使用量 ' }, { id: 'pay', label: '支払い' }, { id: 'pay', label: '重複' }, { id: 'Bad!', label: '不正' }, { id: 'storage', label: 'ストレージ' }] },
    { id: 'members', label: 'メンバー', tabs: 'invalid' },
  ];
  const fields = [
    { label: ' 名前 ', section: 'overview' }, { label: '請求先のメール', section: 'billing', tab: 'pay', words: ' 領収書 ' },
    { label: '無い節', section: 'none' }, { label: '無いタブ', section: 'billing', tab: 'none' }, { label: 'タブの無い節のタブ', section: 'overview', tab: 'pay' },
    { label: ' ', section: 'overview' }, null, { section: 'overview' },
  ];
  const [paged] = validSettingsEntries([{ id: 'plus-workspace', group: 'plus', label: 'W', category: 'workspace', layout: 2, sections: pagedSections, fields }]);
  assert.deepEqual(paged, {
    id: 'plus-workspace', group: 'plus', label: 'W', category: 'workspace', layout: 2,
    sections: [{ id: 'overview', label: '概要' },
      { id: 'billing', label: '料金', tabs: [{ id: 'usage', label: '使用量' }, { id: 'pay', label: '支払い' }, { id: 'storage', label: 'ストレージ' }] },
      { id: 'members', label: 'メンバー' }],
    fields: [{ label: '名前', section: 'overview' }, { label: '請求先のメール', section: 'billing', tab: 'pay', words: '領収書' }],
  });
  assert.deepEqual(validSettingsEntries([
    { id: 'plus-workspace', group: 'plus', label: 'W', sections: pagedSections, fields },
    { id: 'plus-account', group: 'plus', label: 'A', layout: 3, sections: [{ id: 'profile', label: 'P' }] },
    { id: 'plus-other', group: 'plus', label: 'O', layout: 2, fields },
  ]), [
    { id: 'plus-workspace', group: 'plus', label: 'W', sections: [{ id: 'overview', label: '概要' }, { id: 'billing', label: '料金' }, { id: 'members', label: 'メンバー' }] },
    { id: 'plus-account', group: 'plus', label: 'A', sections: [{ id: 'profile', label: 'P' }] },
    { id: 'plus-other', group: 'plus', label: 'O' },
  ]);
  t.ok('layout: 2 の項目は節のタブ・検索の欄を検査して残し、無い場所を指す欄は捨てる。layout の無い・知らない版の項目は今までの形のまま', true);

  assert.deepEqual(currentSectionPath(['usage'], paged), ['billing', 'usage']);
  assert.deepEqual(currentSectionPath(['storage', 'files'], paged), ['billing', 'storage', 'files']);
  assert.deepEqual(currentSectionPath(['admin'], paged), ['overview']);
  for (const path of [[], ['overview'], ['billing', 'pay'], ['none']]) assert.deepEqual(currentSectionPath(path, paged), path);
  assert.deepEqual(currentSectionPath(['usage'], { sections: [{ id: 'billing' }] }), ['usage']);
  t.ok('前の節の道筋（使用量・ストレージ・管理）は layout: 2 のときだけ今の節・タブへ読み替える', true);

  const openPaged = (section, kind = 'organization', entry = paged) => plusSectionEntryId([entry], section, kind);
  const tabsOnly = (...names) => ({ ...paged, sections: [{ id: 'billing', label: '料金', ...(names.length && { tabs: names.map(id => ({ id, label: id })) }) }] });
  assert.equal(openPaged('organization'), 'plus-workspace/overview');
  assert.equal(openPaged('billing'), 'plus-workspace/billing/usage');
  assert.equal(openPaged('payment'), 'plus-workspace/billing/pay');
  assert.equal(openPaged('storage'), 'plus-workspace/billing/storage');
  assert.equal(openPaged('payment', 'personal', tabsOnly('usage')), 'plus-workspace/billing/usage');
  assert.equal(openPaged('billing', 'personal', tabsOnly()), 'plus-workspace/billing');
  assert.equal(openPaged('storage', 'personal', tabsOnly('usage')), null);
  assert.equal(openPaged('storage', 'personal', tabsOnly()), null);
  assert.equal(openPaged('payment', null), null);
  assert.equal(openPaged('billing', 'personal', { ...paged, sections: [{ id: 'overview', label: '概要' }] }), null);
  t.ok('layout: 2 では、請求は使用量・支払いは支払い・ストレージはストレージのタブを開く。見られないストレージは開かない', true);
  assert.equal(plusSectionEntryId(['plus-billing'], 'payment', 'personal'), 'plus-billing');
  assert.equal(plusSectionEntryId(['plus-organization-billing'], 'payment', 'organization'), 'plus-organization-billing');
  assert.equal(plusSectionEntryId([{ id: 'plus-workspace', sections: [{ id: 'usage' }] }], 'payment', 'personal'), 'plus-workspace/usage');
  t.ok('支払いは、分かれていない Plus では請求と同じ所を開く', true);
  const pagedAt = search => startupSettingsEntry([paged], { pathname: '/settings/billing', search }, tenants)?.id;
  assert.equal(pagedAt('?tenant=tenant-org&tab=pay'), 'plus-workspace/billing/pay');
  assert.equal(pagedAt('?tenant=tenant-org&tab=other'), 'plus-workspace/billing/usage');
  assert.equal(pagedAt('?tenant=tenant-org'), 'plus-workspace/billing/usage');
  assert.equal(at('/settings/billing', '?tenant=tenant-org&tab=pay').id, 'plus-organization-billing');
  t.ok('/settings/billing の tab=pay は支払いのタブを開き、知らない tab は使用量を開く', true);
  const organizationAt = (search, item = paged) => startupSettingsEntry([item], { pathname: '/settings/organization', search }, tenants)?.id;
  assert.equal(organizationAt('?tenant=tenant-org&tab=members'), 'plus-workspace/members');
  assert.equal(organizationAt('?tenant=tenant-org&tab=policy'), 'plus-workspace/overview');
  assert.equal(organizationAt('?tenant=tenant-org'), 'plus-workspace/overview');
  assert.equal(organizationAt('?tenant=tenant-org&tab=hosts', { id: 'plus-workspace', sections: [{ id: 'overview' }, { id: 'hosts' }] }), 'plus-workspace/hosts');
  assert.equal(at('/settings/organization', '?tenant=tenant-org&tab=members').id, 'plus-organization');
  assert.equal(plusSectionEntryId([paged], 'organization', 'organization', 'members'), 'plus-workspace/members');
  assert.equal(plusSectionEntryId([paged], 'billing', 'organization', 'members'), 'plus-workspace/billing/usage');
  t.ok('/settings/organization の tab はその節を開き、無い・開けない節は先頭を開く', true);

  // group: 'plus' の振り分け: 新しいバンドルは category、古いバンドルは ID からアカウント／ワークスペースへ振り分ける
  assert.equal(plusEntryCategory({ id: 'plus-account', group: 'plus', category: 'account' }), 'account');
  assert.equal(plusEntryCategory({ id: 'plus-workspace', group: 'plus', category: 'workspace' }), 'workspace');
  assert.equal(plusEntryCategory({ id: 'plus-account', group: 'plus' }), 'account');
  for (const wsId of ['plus-billing', 'plus-storage', 'plus-organization', 'plus-organization-billing', 'plus-organization-acme', 'plus-workspace']) {
    assert.equal(plusEntryCategory({ id: wsId, group: 'plus' }), 'workspace', wsId);
  }
  assert.equal(plusEntryCategory({ id: 'plus-other', group: 'plus' }), 'account');
  assert.equal(plusEntryCategory({ id: 'operator-audit', group: 'operator' }), 'operator');
  t.ok('group: plus の項目は category を優先し、分類を持たない古いバンドルは plus-account をアカウント、使用量・ストレージ・組織をワークスペースへ振り分ける', true);

  // 新しいバンドル（plus-workspace + sections）の入口対応と起動 URL
  const modernEntries = [
    { id: 'plus-account', group: 'plus', category: 'account', label: 'アカウント', sections: [{ id: 'profile', label: 'プロフィール' }] },
    {
      id: 'plus-workspace', group: 'plus', category: 'workspace', label: 'ワークスペース', tenantId: 'tenant-org',
      sections: [{ id: 'overview', label: '基本情報' }, { id: 'usage', label: '使用量' }, { id: 'storage', label: 'ストレージ' }],
    },
  ];
  assert.equal(plusSectionEntryId(modernEntries, 'organization', 'organization'), 'plus-workspace/overview');
  assert.equal(plusSectionEntryId(modernEntries, 'billing', 'personal'), 'plus-workspace/usage');
  assert.equal(plusSectionEntryId(modernEntries, 'billing', 'organization'), 'plus-workspace/usage');
  assert.equal(plusSectionEntryId(modernEntries, 'billing'), null);
  assert.equal(plusSectionEntryId(modernEntries, 'storage'), 'plus-workspace/storage');
  assert.equal(plusSectionEntryId(['plus-account', 'plus-workspace'], 'storage'), 'plus-workspace/storage');
  // ゲスト・課金無効・ストレージ無効などでその節が無いときは null
  const guestEntries = [{ id: 'plus-workspace', group: 'plus', category: 'workspace', label: 'ワークスペース', sections: [{ id: 'overview', label: '基本情報' }] }];
  assert.equal(plusSectionEntryId(guestEntries, 'organization', 'organization'), 'plus-workspace/overview');
  assert.equal(plusSectionEntryId(guestEntries, 'billing', 'organization'), null);
  assert.equal(plusSectionEntryId(guestEntries, 'storage', 'organization'), null);
  assert.deepEqual(startupSettingsEntry(modernEntries, { pathname: '/settings/billing', search: '?tenant=tenant-personal', hash: '' }, tenants),
    { id: 'plus-workspace/usage', replace: '/' });
  assert.deepEqual(startupSettingsEntry(modernEntries, { pathname: '/settings/billing', search: '?tenant=tenant-org', hash: '' }, tenants),
    { id: 'plus-workspace/usage', replace: '/' });
  assert.deepEqual(startupSettingsEntry(modernEntries, { pathname: '/settings/storage', search: '?tenant=tenant-org', hash: '#pleiad/pages/p1' }, tenants),
    { id: 'plus-workspace/storage', replace: '/#pleiad/pages/p1' });
  assert.deepEqual(startupSettingsEntry(modernEntries, { pathname: '/settings/organization', search: '?tenant=tenant-org', hash: '' }, tenants),
    { id: 'plus-workspace/overview', replace: '/' });
  assert.equal(startupSettingsEntry(guestEntries, { pathname: '/settings/storage', search: '?tenant=tenant-org', hash: '' }, tenants), null);
  t.ok('新しいバンドル（plus-workspace + sections）でも組織・請求・ストレージの入口と起動 URL が該当する節へ開き、無い節は null', true);

  // ワークスペースのホストの「開く」の行き先
  assert.deepEqual(workspaceHostsEntryPath([]), ['workspace']);
  assert.deepEqual(workspaceHostsEntryPath(['plus-account', 'plus-organization']), ['plus-organization']);
  assert.deepEqual(workspaceHostsEntryPath(modernEntries), ['plus-workspace']);
  assert.deepEqual(workspaceHostsEntryPath(guestEntries), ['plus-workspace']);
  assert.deepEqual(workspaceHostsEntryPath([{ id: 'plus-workspace', group: 'plus', sections: [{ id: 'overview' }, { id: 'hosts' }] }]), ['plus-workspace', 'hosts']);
  assert.deepEqual(workspaceHostsEntryPath([entry('plus-workspace')]), ['plus-workspace', 'hosts']);
  t.ok('ワークスペースのホストは、新しい Plus は hosts の節、古い Plus は plus-organization、契約が無ければ workspace のページ', true);

  // 古いバンドルとの互換: categories を無視して分類なしの項目を返すモジュールでも contract: 1 のまま開く
  const legacyBundle = {
    settingsEntries({ session: acc, tenant: cur, locale: loc }) {
      assert.ok(acc && loc === 'ja');
      return [
        { id: 'plus-account', group: 'plus', label: 'アカウント', sub: acc.email },
        { id: 'plus-billing', group: 'plus', label: '使用状況と請求', tenantId: 'tenant-personal' },
        { id: 'plus-storage', group: 'plus', label: 'ストレージ', tenantId: cur?.id ?? 'tenant-personal' },
        { id: 'plus-organization', group: 'plus', label: '組織', sub: 'Acme', tenantId: 'tenant-org' },
        { id: 'plus-organization-billing', group: 'plus', label: '組織の使用状況と請求', sub: 'Acme', tenantId: 'tenant-org' },
      ];
    },
    mountSettingsEntry() { return () => {}; },
  };
  const legacyLoaded = await load(session({ tenant: workspace }), legacyBundle);
  assert.equal(legacyLoaded.value.entries.length, 5);
  assert.deepEqual(legacyLoaded.value.entries.map(item => [item.id, plusEntryCategory(item)]), [
    ['plus-account', 'account'],
    ['plus-billing', 'workspace'],
    ['plus-storage', 'workspace'],
    ['plus-organization', 'workspace'],
    ['plus-organization-billing', 'workspace'],
  ]);
  assert.equal(plusSectionEntryId(legacyLoaded.value.entries, 'billing', 'personal'), 'plus-billing');
  assert.equal(plusSectionEntryId(legacyLoaded.value.entries, 'billing', 'organization'), 'plus-organization-billing');
  assert.equal(plusSectionEntryId(legacyLoaded.value.entries, 'storage'), 'plus-storage');
  assert.equal(plusSectionEntryId(legacyLoaded.value.entries, 'organization', 'organization'), 'plus-organization');
  t.ok('分類を持たない古い形のバンドルも contract: 1 のまま読み込み、アカウントとワークスペースに振り分けて開ける', true);

  // ctx.openExternal の URL の検査
  assert.equal(externalUrl('https://billing.example.com/portal?x=1', origin), 'https://billing.example.com/portal?x=1');
  assert.equal(externalUrl('http://localhost:8080/a', origin), 'http://localhost:8080/a');
  assert.equal(externalUrl('/account', origin), `${origin}/account`);
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'mailto:a@b.c', 'https://user:pw@example.com/',
    'https://user@example.com/', '', '   ', 'http://', null, undefined, 5, {}]) {
    assert.equal(externalUrl(bad, origin), null, `url: ${String(bad)}`);
  }
  t.ok('openExternal は http(s) だけを通す（javascript:・data:・資格情報付き・空は拒む）', true);
}
