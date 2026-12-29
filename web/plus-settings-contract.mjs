// Plus が配る画面（ブラウザー版）の設定の契約。固定版の目録（manifest.settings = {contract:1, components, body}）が指す本文モジュールは、
// 組織・請求の mountOrganization / mountBilling に加えて、次の 2 つを公開できる。
//   settingsEntries({ session, tenant, locale, categories, layout })
//     -> Array<{ id, group: 'plus' | 'operator', label, sub?, tenantId?, category?, layout?, sections?, fields? }>
//   mountSettingsEntry(id, root, ctx) -> void | (() => void)
// layout: 2 を渡された Plus は、項目に layout: 2 を付けて返せる。付いた項目は sections の 1 つが 1 ページで、見出し・タブの列（sections[].tabs）・
// 見出しの右の操作は Pleiad が描き、mount は ctx.section・ctx.tab の中身だけを描く。付いていない項目（古い Plus）は、全部の節を重ねた本文のまま。
// Pleiad は項目の並びと名前を Plus から受け取って左の列に出し、本文は Plus のモジュールに描かせる。運営者の画面の中身は Pleiad に持ち込まない。
// ここは「読み込み・検査・対応づけ」だけを持つ（枠への登録は web/ui/entry.tsx の registerPlusSettingsContract）。
// 契約が無い・合わない・読めないときは null を返し、画面は今までどおり（旧画面へ移る設定）に動く。

import { entryRoutePath } from './plus-entrance-return.mjs';
import { isPersonalKind, tenantKind } from './workspace-key.mjs';

const RELEASE = /^[a-f0-9]{64}$/;
const BODY = /^[\w./-]+\.mjs$/;
export const SETTINGS_ENTRY_ID = /^(plus|operator)-[a-z0-9-]+$/;
const GROUPS = ['plus', 'operator'];
const CONTRACT_CATEGORIES = ['account', 'workspace'];
const SECTION_ID = /^[a-z0-9-]+$/;
const WORKSPACE_LEGACY_ID = /^plus-(billing|storage|workspace|organization)(?:-|$)/;
const MAX_ENTRIES = 32;
const MAX_SECTIONS = 16;
const MAX_TABS = 8;
const MAX_FIELDS = 200;

/** Pleiad が分かる、Plus の項目の並べ方の版（1 節 = 1 ページと、節の中のタブ） */
export const SETTINGS_LAYOUT = 2;

/**
 * Plus へ渡す分類。左の列のまとまり（web/frame-settings.mjs）とは別のもので、値は変えない:
 * 今までの Plus は 'workspace' があるかで、分類で並べる項目（plus-account・plus-workspace）を返すかを決めている
 */
export const contractCategories = Object.freeze(['general', 'agents', 'plugins', 'secrets', 'hosts', 'account', 'workspace']);

/** { id, label } の並び。形が合わないものは捨て、重複は先のものを残す。1 つも無ければ undefined */
function validNames(value, max) {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set();
  const names = [];
  for (const item of value) {
    if (names.length >= max) break;
    if (!item || typeof item !== 'object') continue;
    const { id, label } = /** @type {Record<string, unknown>} */ (item);
    if (typeof id !== 'string' || !SECTION_ID.test(id) || seen.has(id)) continue;
    if (typeof label !== 'string' || !label.trim()) continue;
    seen.add(id);
    names.push({ id, label: label.trim(), item });
  }
  return names.length ? names : undefined;
}

/** 項目の中の節と、節の中のタブ */
function validSections(value) {
  return validNames(value, MAX_SECTIONS)?.map(({ id, label, item }) => {
    const tabs = validNames(item.tabs, MAX_TABS)?.map(tab => ({ id: tab.id, label: tab.label }));
    return { id, label, ...(tabs && { tabs }) };
  });
}

/** 検索に載せる欄の名前。返した節・タブに無い場所を指すものは捨てる */
function validFields(value, sections) {
  if (!Array.isArray(value) || !sections) return undefined;
  const fields = [];
  for (const item of value) {
    if (fields.length >= MAX_FIELDS) break;
    if (!item || typeof item !== 'object') continue;
    const { label, section, tab, words } = /** @type {Record<string, unknown>} */ (item);
    if (typeof label !== 'string' || !label.trim()) continue;
    const place = sections.find(entry => entry.id === section);
    if (!place || (tab !== undefined && !place.tabs?.some(entry => entry.id === tab))) continue;
    fields.push({ label: label.trim(), section: place.id, ...(typeof tab === 'string' && { tab }),
      ...(typeof words === 'string' && words.trim() && { words: words.trim() }) });
  }
  return fields.length ? fields : undefined;
}

/**
 * Plus の契約の項目を、左の列のどのまとまり（アカウント・ワークスペース・運営者）へ置くか決める。
 * 1. 運営者（group: 'operator'）は運営者。
 * 2. 新しい Plus が付けた category（'account' | 'workspace'）があればそれを使う。
 * 3. 分類を持たない古い Plus（group: 'plus'）は、アカウントをアカウントに置き、使用量・ストレージ・ワークスペース・組織はワークスペースへ置く。
 * @param {{ id?: unknown, group?: unknown, category?: unknown } | null | undefined} entry
 * @returns {'account' | 'workspace' | 'operator'}
 */
export function plusEntryCategory(entry) {
  if (!entry || typeof entry !== 'object') return 'account';
  if (entry.group === 'operator') return 'operator';
  if (entry.category === 'account' || entry.category === 'workspace') return entry.category;
  if (typeof entry.id === 'string' && WORKSPACE_LEGACY_ID.test(entry.id)) return 'workspace';
  return 'account';
}

/** この ID は Plus の契約の項目か（Pleiad 自身の設定の ID は plus・general… で、この形にならない） */
export const isSettingsEntryId = id => typeof id === 'string' && SETTINGS_ENTRY_ID.test(id);

/**
 * 本文モジュールの URL。同じオリジンの /_app/releases/<64 桁の 16 進>/ の下だけを許し、それ以外は null。
 * @param {{ release?: unknown, settings?: { contract?: unknown, body?: unknown } | null }} manifest
 * @param {string} origin
 * @returns {string | null}
 */
export function settingsBodyUrl(manifest, origin) {
  const release = manifest?.release;
  const body = manifest?.settings?.body;
  if (typeof release !== 'string' || !RELEASE.test(release)) return null;
  if (typeof body !== 'string' || !BODY.test(body) || body.startsWith('/')) return null;
  if (body.split('/').some(part => part === '' || part === '.' || part === '..')) return null;
  try {
    const base = `/_app/releases/${release}/`;
    const url = new URL(base + body, origin);
    return url.origin === new URL(origin).origin && url.pathname === base + body && !url.search && !url.hash ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Plus が返した項目を検査する。形が合わないもの・ID が形式に合わないもの・グループと ID の頭が食い違うもの・重複（先のものを残す）は捨てる。
 * @param {unknown} value
 * @returns {Array<{ id: string, group: 'plus' | 'operator', label: string, sub?: string, tenantId?: string,
 *   category?: 'account' | 'workspace', layout?: 2, sections?: Array<{ id: string, label: string, tabs?: Array<{ id: string, label: string }> }>,
 *   fields?: Array<{ label: string, section: string, tab?: string, words?: string }> }>}
 */
export function validSettingsEntries(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const entries = [];
  for (const item of value) {
    if (entries.length >= MAX_ENTRIES) break;
    if (!item || typeof item !== 'object') continue;
    const { id, group, label, sub, tenantId, category, layout, sections, fields } = /** @type {Record<string, unknown>} */ (item);
    if (!isSettingsEntryId(id) || seen.has(id)) continue;
    if (!GROUPS.includes(/** @type {string} */ (group)) || !String(id).startsWith(`${group}-`)) continue;
    if (typeof label !== 'string' || !label.trim()) continue;
    seen.add(id);
    const valid = validSections(sections);
    // 1 節 = 1 ページの出し方は、節があるときだけ。タブと検索の欄も、この出し方の項目だけが持つ
    const paged = layout === SETTINGS_LAYOUT && Boolean(valid);
    const found = paged ? validFields(fields, valid) : undefined;
    entries.push({
      id: /** @type {string} */ (id), group: /** @type {'plus' | 'operator'} */ (group), label: label.trim(),
      ...(typeof sub === 'string' && sub.trim() && { sub: sub.trim() }),
      ...(typeof tenantId === 'string' && tenantId && { tenantId }),
      ...(group === 'plus' && typeof category === 'string' && CONTRACT_CATEGORIES.includes(category)
        && { category: /** @type {'account' | 'workspace'} */ (category) }),
      ...(paged && { layout: /** @type {2} */ (SETTINGS_LAYOUT) }),
      ...(valid && { sections: paged ? valid : valid.map(({ id, label }) => ({ id, label })) }),
      ...(found && { fields: found }),
    });
  }
  return entries;
}

/**
 * 設定の契約を読み込む。項目が 1 つも無ければ（契約が無いのと同じ）null。読み込み・呼び出しに失敗しても画面は壊さず、console に出して null。
 * @param {{ manifest: any, account: any, tenant?: any }} session  loadSession() の結果
 * @param {{ origin: string, locale?: string, importModule?: (url: string) => Promise<any> }} options
 *   importModule は試験で差し替える（既定は動的 import）。
 * @returns {Promise<null | { release: string, entries: ReturnType<typeof validSettingsEntries>,
 *   mount: (id: string, root: HTMLElement, ctx: object) => void | (() => void) }>}
 */
export async function loadPlusSettingsContract(session, { origin, locale = 'ja', importModule = url => import(/* @vite-ignore */ url) }) {
  const { manifest, account, tenant } = session ?? {};
  if (manifest?.settings?.contract !== 1 || manifest.api?.settings !== 1 || account?.appApi?.settings !== 1) return null;
  const url = settingsBodyUrl(manifest, origin);
  if (!url) return null;
  try {
    const module = await importModule(url);
    // 組織・請求の mount だけを持つ固定版（この契約の前のもの）は、今までどおり
    if (typeof module?.settingsEntries !== 'function' || typeof module.mountSettingsEntry !== 'function') return null;
    const entries = validSettingsEntries(await module.settingsEntries({
      session: account, tenant: tenant ?? null, locale, categories: [...contractCategories], layout: SETTINGS_LAYOUT,
    }));
    if (!entries.length) return null;
    return { release: manifest.release, entries, mount: (id, root, ctx) => module.mountSettingsEntry(id, root, ctx) };
  } catch (error) {
    console.error('Plus settings contract unavailable', error);
    return null;
  }
}

/**
 * ctx.openExternal が受け取る URL の検査。http(s) だけを通し、ユーザー名・パスワード付き・それ以外の形（javascript: など）は null。
 * 相対の URL は base（今のページ）から解く。
 * @param {unknown} url
 * @param {string} base
 * @returns {string | null}
 */
export function externalUrl(url, base) {
  if (typeof url !== 'string' || !url.trim()) return null;
  try {
    const parsed = new URL(url.trim(), base);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : null;
  } catch {
    return null;
  }
}

/** 契約の項目または ID の配列から、指定の ID の項目を探す */
function findEntry(entries, id) {
  for (const item of entries) {
    if (typeof item === 'string' ? item === id : item?.id === id) return item;
  }
  return null;
}

/** 項目の節（ID だけの配列で渡されたときは分からないので undefined） */
const sectionsOf = entry => typeof entry === 'object' && Array.isArray(entry?.sections) ? entry.sections : undefined;

/**
 * 今の Plus の節の道筋を、1 節 = 1 ページの Plus（layout: 2）の節・タブへ読み替える（逆の向きは無い）。
 * 開いたままの住所・古い案内が、使用量・ストレージ・管理の節を指していても、同じ中身を開く。
 * @param {readonly string[]} path 項目の後ろの道筋（[節, タブ, …]）
 * @param {{ layout?: number, sections?: ReadonlyArray<{ id: string }> } | null | undefined} entry
 * @returns {string[]}
 */
export function currentSectionPath(path, entry) {
  const [section, ...rest] = path;
  if (entry?.layout !== SETTINGS_LAYOUT || !section || entry.sections?.some(item => item.id === section)) return [...path];
  const has = id => entry.sections?.some(item => item.id === id);
  if ((section === 'usage' || section === 'storage') && has('billing')) return ['billing', section, ...rest];
  return section === 'admin' && has('overview') ? ['overview'] : [...path];
}

/**
 * 組織・請求・ストレージの設定を開く要求（Pleiad Plus のページの行・アカウントのメニュー・容量の帯の「ストレージを管理」・支払いの案内）に当たる
 * 契約の項目の ID と節・タブ（/ でつなぐ）。無ければ null（今までどおり別の画面へ移る）。
 *   古い Plus: 請求（個人）→ plus-billing / 請求（組織）→ plus-organization-billing / 組織 → plus-organization / ストレージ → plus-storage
 *   分類で並べる Plus（plus-workspace）: 請求 → plus-workspace/usage / ストレージ → plus-workspace/storage / 組織 → plus-workspace/overview
 *   1 節 = 1 ページの Plus（layout: 2）: 請求 → plus-workspace/billing/usage / 支払い → …/pay / ストレージ → …/storage / 組織 → plus-workspace/overview
 * 支払い（payment）は、分かれていない Plus では請求と同じ所を開く。
 * 組織で節（tab）を名指しされたら、plus-workspace のその節を開く。無い・開けない節なら、名指しが無いときと同じ所。
 * ストレージの項目は、今開いているワークスペース（個人・組織。項目の tenantId）のもの。ここでは種類を問わず、登録されていれば開く。
 * @param {readonly (string | { id: string, layout?: number, sections?: ReadonlyArray<{ id: string, tabs?: ReadonlyArray<{ id: string }> }> })[]} entries 契約の項目またはその ID
 * @param {'organization' | 'billing' | 'payment' | 'storage'} section
 * @param {'personal' | 'organization'} [kind]
 * @param {string | null} [tab] 組織の設定で開く節
 */
export function plusSectionEntryId(entries, section, kind, tab) {
  const money = section === 'billing' || section === 'payment';
  const known = isPersonalKind(kind) || kind === 'organization';
  const workspace = findEntry(entries, 'plus-workspace');
  if (workspace) {
    if (money && !known) return null;
    const sections = sectionsOf(workspace);
    if (section === 'organization' && tab && sections?.some(item => item.id === tab)) return 'plus-workspace/' + tab;
    if (sections && /** @type {{ layout?: number }} */ (workspace).layout === SETTINGS_LAYOUT) {
      const page = sections.find(item => item.id === (section === 'organization' ? 'overview' : 'billing'));
      if (!page) return null;
      if (section === 'organization') return 'plus-workspace/overview';
      const wanted = section === 'storage' ? 'storage' : section === 'payment' ? 'pay' : 'usage';
      const tab = page.tabs?.find(item => item.id === wanted) ?? (section === 'storage' ? undefined : page.tabs?.[0]);
      // ストレージが見られない人には開かない（今と同じ）。使用量・支払いは、片方しか見られないときも見られる方を開く
      if (!tab) return section === 'storage' || page.tabs?.length ? null : 'plus-workspace/billing';
      return `plus-workspace/billing/${tab.id}`;
    }
    const leaf = section === 'storage' ? 'storage' : money ? 'usage' : section === 'organization' ? 'overview' : null;
    if (!leaf || (sections && !sections.some(item => item.id === leaf))) return null;
    return `plus-workspace/${leaf}`;
  }
  const id = section === 'organization' ? 'plus-organization'
    : section === 'storage' ? 'plus-storage'
    : money && known ? (kind === 'organization' ? 'plus-organization-billing' : 'plus-billing') : null;
  return id && findEntry(entries, id) ? id : null;
}

/**
 * ワークスペースのホストの設定を開く行き先（設定 › リモート接続 › ワークスペースのホストの「開く」）。
 *   分類で並べる Plus（plus-workspace）: hosts の節（その節が無ければ項目の先頭）
 *   古い Plus（plus-organization）: その項目（今までどおり）
 *   契約が無いとき（デスクトップ版など）: 固定のワークスペースのページ（ホストのグループがある）
 * @param {readonly (string | { id: string, layout?: number, sections?: ReadonlyArray<{ id: string, tabs?: ReadonlyArray<{ id: string }> }> })[]} entries 契約の項目またはその ID
 * @returns {string[]} 設定のページと節
 */
export function workspaceHostsEntryPath(entries) {
  const workspace = findEntry(entries, 'plus-workspace');
  if (workspace) {
    const sections = sectionsOf(workspace);
    return sections && !sections.some(item => item.id === 'hosts') ? ['plus-workspace'] : ['plus-workspace', 'hosts'];
  }
  return findEntry(entries, 'plus-organization') ? ['plus-organization'] : ['workspace'];
}

/**
 * 設定 › リモート接続の「ワークスペースのホスト」の行の行き先。行を出すのは開けるときだけ（available。判定は画面の枠が設定のページを開くときのもの）。
 * @param {{ settingsContractEntries?: () => any[], canOpenSettings: (id: string) => boolean, subscribe: (listener: () => void) => () => void }} frame
 * @param {(page: string, path: string[]) => unknown} openSettings
 */
export function workspaceHostsLink(frame, openSettings) {
  const path = () => workspaceHostsEntryPath(frame.settingsContractEntries?.() ?? []);
  return {
    available: () => frame.canOpenSettings(path()[0]),
    subscribe: (/** @type {() => void} */ listener) => frame.subscribe(listener),
    open: () => { const [page, ...rest] = path(); openSettings(page, rest); },
  };
}

/**
 * 起動の URL が /settings/organization・/settings/billing・/settings/storage（?tenant=<id>&return=…&theme=…）のとき、枠の中で開く契約の項目の ID
 * （節・タブを / でつなぐ）と、開いたあとに置き換える URL（/ とそのときの hash）。該当しなければ null（URL もそのまま）。
 * /settings/billing に tab=pay が付いていれば（Stripe から戻る URL など）、支払いのタブを開く。
 * /settings/organization に tab=<節> が付いていれば（デスクトップ版の「Pleiad Plus で管理」など）、その節を開く。
 * 請求は、tenant の種類（個人・組織）で項目が分かれる。tenant が分からなければ見つけられないので null。
 * ストレージは plus-storage または plus-workspace のストレージが登録されていれば開く（組織と同じく tenant の種類は問わない）。
 * /settings/account は plus-account、/settings/operator/<節> は operator-<節>（アカウントの設定・運営者の画面。account.pleiad.dev/account・/admin の
 * 転送先）。組織の指定は要らない。項目が登録されていない（運営者でない人・古い固定版）ときは null で、いつもの最初の画面になる。
 * @param {readonly (string | { id: string, layout?: number, sections?: ReadonlyArray<{ id: string, tabs?: ReadonlyArray<{ id: string }> }> })[]} entries 契約の項目またはその ID
 * @param {{ pathname: string, search?: string, hash?: string }} location
 * @param {ReadonlyArray<{ id: string, kind?: string }>} tenants
 * @returns {{ id: string, replace: string } | null}
 */
export function startupSettingsEntry(entries, location, tenants) {
  if (entryRoutePath.test(location.pathname)) {
    // 問い合わせは theme だけを受ける（Plus の入口と同じ）。それ以外が付いていれば、Plus はこの URL を出さないので、ここでも開かない
    const query = new URLSearchParams(location.search ?? '');
    if ([...query.keys()].some(key => key !== 'theme')) return null;
    const section = entryRoutePath.exec(location.pathname)?.[1];
    const id = section ? 'operator-' + section : 'plus-account';
    return findEntry(entries, id) ? { id, replace: '/' + (location.hash ?? '') } : null;
  }
  const section = /^\/settings\/(organization|billing|storage)\/?$/.exec(location.pathname)?.[1];
  if (!section) return null;
  const query = new URLSearchParams(location.search ?? '');
  const requested = query.get('tenant')?.toLowerCase();
  const tenant = requested ? tenants.find(item => typeof item?.id === 'string' && item.id.toLowerCase() === requested) : undefined;
  const kind = tenant ? tenantKind(tenant) : undefined;
  const wanted = section === 'billing' && query.get('tab') === 'pay' ? 'payment' : section;
  const id = plusSectionEntryId(entries, /** @type {'organization' | 'billing' | 'payment' | 'storage'} */ (wanted), kind, query.get('tab'));
  return id ? { id, replace: '/' + (location.hash ?? '') } : null;
}
