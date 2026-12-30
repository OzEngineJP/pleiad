// Plus のブラウザー版の入口（web/plus-entrance.mjs）が、ログインのあとに戻る先（returnTo）と、招待のリンクの組織を決める。
// 規則は Plus の services/api/web/lib/app-navigation.mjs の appReturn・settingsTarget と同じ（Plus がこの形だけを受け付ける）。
// 旧画面の /legacy は、Plus が固定版を全員に配ったあとは / へ 303 で戻るので、戻り先には使わない。
const tenantIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const settingsPath = /^\/settings\/(organization|billing|storage)\/?$/;
/**
 * Plus の固定版だけが返す、設定の中の入口（アカウントと運営者の画面。account.pleiad.dev/account・/admin の転送先）。
 * 組織・請求と違って組織の指定が要らず、問い合わせは theme だけ。Plus の app-navigation.mjs の entryPath と同じ形。
 * 運営者の節の名前はここに持たない。Plus の契約（settingsEntries）が返す項目の ID（operator-<節>）の後ろが節で、ここは形（[a-z0-9-]+）だけを見る。
 * どの節が実在するかは、契約に登録された項目で決まる（startupSettingsEntry）。登録が無い節は、URL が通っても何も開かず、いつもの最初の画面になる。
 */
export const entryRoutePath = /^\/settings\/(?:account|operator\/([a-z0-9-]+))\/?$/;
const navigationId = /^[A-Za-z0-9_-]{43}$/;
const locator = /^[\w./:-]{1,256}$/;

/**
 * Plus が受け付ける戻り先（`/`・`/settings/organization|billing|storage`・`/settings/account`・`/settings/operator/<節>`、決まった問い合わせだけ）なら、
 * そのパスと問い合わせ。違えば null。
 * @param {unknown} value
 * @param {{ settings?: boolean }} [options]
 * @returns {string | null}
 */
export function appReturn(value, { settings = true } = {}) {
  if (typeof value !== 'string' || value.length > 2048 || !value.startsWith('/') || value.startsWith('//') ||
      /[\\\u0000-\u001f]/.test(value)) return null;
  const url = new URL(value, 'https://app.invalid');
  if (url.origin !== 'https://app.invalid' || url.hash ||
      (url.pathname !== '/' && (!settings || !(settingsPath.test(url.pathname) || entryRoutePath.test(url.pathname))))) return null;
  const query = url.searchParams;
  const isEntry = entryRoutePath.test(url.pathname);
  const isSettings = settingsPath.test(url.pathname);
  const permitted = isEntry ? ['theme'] : isSettings ? ['tenant', 'theme', 'return', 'navigation', 'tab'] : ['tenant', 'workspace', 'page', 'view'];
  for (const [key, item] of query) {
    if (!permitted.includes(key) || query.getAll(key).length !== 1) return null;
    if (['tenant', 'workspace'].includes(key) && !tenantIdPattern.test(item)) return null;
    if (key === 'theme' && !['light', 'dark'].includes(item)) return null;
    if (key === 'tab' && !/^[a-z]{1,16}$/.test(item)) return null;
    if (key === 'navigation' && !navigationId.test(item)) return null;
    if (['page', 'view'].includes(key) && !locator.test(item)) return null;
    if (key === 'return' && !appReturn(item, { settings: false })) return null;
  }
  if (isSettings && !query.has('tenant')) return null;
  return url.pathname + url.search;
}

/** 設定の URL（/settings/organization|billing|storage?tenant=…）なら、その組織と項目。 */
export function settingsTarget(url) {
  const match = settingsPath.exec(url.pathname);
  const tenantId = url.searchParams.get('tenant');
  if (!match || !tenantIdPattern.test(tenantId ?? '')) return null;
  return { section: match[1], tenantId: tenantId.toLowerCase() };
}

function withoutTab(path) {
  const url = new URL(path, 'https://app.invalid');
  url.searchParams.delete('tab');
  return url.pathname + url.search;
}

/**
 * 入口に着いた URL から、ログインのあとの戻り先と、招待のリンクの組織を決める。
 * 戻り先は、設定・設定の入口（アカウント・運営者）・ワークスペース・ページの指定があるときだけその URL、無ければ / 。
 * 招待のリンク（?tenant=<組織>）は、設定の URL・設定の入口とページの指定があるときは使わない。
 * tab（設定の中のタブ。開くのは枠）を知らない Plus は、付いた URL を断る。plainPath・plainReturnTo は、断られたときに使う、tab を外したもの。
 * 設定の入口（entryRoute）は、組織・請求のように権限を Plus に問い合わせる相手がいない（settingsRoute は false）。
 * 運営者でない人は、枠が項目を持たないので開かれず、いつもの最初の画面になる。
 * @param {{ pathname: string, search: string }} location
 */
export function entryContext(location) {
  const query = new URLSearchParams(location.search);
  const settingsRoute = settingsPath.test(location.pathname);
  const entryRoute = entryRoutePath.test(location.pathname);
  const entryPath = location.pathname + location.search;
  const plainPath = settingsRoute && query.has('tab') ? withoutTab(entryPath) : entryPath;
  const permitted = settingsRoute || entryRoute || query.has('workspace') || query.has('page');
  const plainReturnTo = permitted ? appReturn(plainPath) ?? '/' : '/';
  const returnTo = permitted ? appReturn(entryPath) ?? plainReturnTo : '/';
  const tenant = settingsRoute || entryRoute || query.has('page') ? null : query.get('tenant');
  const joinTenant = tenant && tenantIdPattern.test(tenant) ? tenant.toLowerCase() : null;
  return { settingsRoute, entryRoute, entryPath, plainPath, returnTo, plainReturnTo, joinTenant, settingsTenant: settingsTarget(new URL(entryPath, 'https://app.invalid'))?.tenantId ?? null };
}
