// Plus が配る画面（ブラウザー版）の設定の契約。固定版の目録（manifest.settings = {contract:1, components, body}）が指す本文モジュールは、
// 組織・請求の mountOrganization / mountBilling に加えて、次の 2 つを公開できる。
//   settingsEntries({ session, tenant, locale, categories }) -> Array<{ id, group: 'plus' | 'operator', label, sub?, tenantId?, category?, sections? }>
//   mountSettingsEntry(id, root, ctx) -> void | (() => void)
// Pleiad は項目の並びと名前を Plus から受け取って左の列に出し、本文は Plus のモジュールに描かせる。運営者の画面の中身は Pleiad に持ち込まない。
// ここは「読み込み・検査・対応づけ」だけを持つ（枠への登録は web/ui/entry.tsx の registerPlusSettingsContract）。
// 契約が無い・合わない・読めないときは null を返し、画面は今までどおり（旧画面へ移る設定）に動く。

import { entryRoutePath } from './plus-entrance-return.mjs';
import { settingsGroups } from './frame-settings.mjs';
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

/** Pleiad の設定の 7 分類（運営者は権限があるときの追加の分類なので、Plus へ渡す分類には入れない） */
export const contractCategories = settingsGroups.map(([id]) => id).filter(id => id !== 'operator');

/** 項目の分類の中の節。形が合わないものは捨て、重複は先のものを残す */
function validSections(value) {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set();
  const sections = [];
  for (const item of value) {
    if (sections.length >= MAX_SECTIONS) break;
    if (!item || typeof item !== 'object') continue;
    const { id, label } = /** @type {Record<string, unknown>} */ (item);
    if (typeof id !== 'string' || !SECTION_ID.test(id) || seen.has(id)) continue;
    if (typeof label !== 'string' || !label.trim()) continue;
    seen.add(id);
    sections.push({ id, label: label.trim() });
  }
  return sections.length ? sections : undefined;
}

/**
 * Plus の契約の項目を、設定の 7 分類（＋運営者）のどこへ置くか決める。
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
 *   category?: 'account' | 'workspace', sections?: Array<{ id: string, label: string }> }>}
 */
export function validSettingsEntries(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const entries = [];
  for (const item of value) {
    if (entries.length >= MAX_ENTRIES) break;
    if (!item || typeof item !== 'object') continue;
    const { id, group, label, sub, tenantId, category, sections } = /** @type {Record<string, unknown>} */ (item);
    if (!isSettingsEntryId(id) || seen.has(id)) continue;
    if (!GROUPS.includes(/** @type {string} */ (group)) || !String(id).startsWith(`${group}-`)) continue;
    if (typeof label !== 'string' || !label.trim()) continue;
    seen.add(id);
    const valid = validSections(sections);
    entries.push({
      id: /** @type {string} */ (id), group: /** @type {'plus' | 'operator'} */ (group), label: label.trim(),
      ...(typeof sub === 'string' && sub.trim() && { sub: sub.trim() }),
      ...(typeof tenantId === 'string' && tenantId && { tenantId }),
      ...(group === 'plus' && typeof category === 'string' && CONTRACT_CATEGORIES.includes(category)
        && { category: /** @type {'account' | 'workspace'} */ (category) }),
      ...(valid && { sections: valid }),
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
      session: account, tenant: tenant ?? null, locale, categories: contractCategories,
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

/**
 * 組織・請求・ストレージの設定を開く要求（Pleiad Plus のページの行・アカウントのメニュー・容量の帯の「ストレージを管理」）に当たる
 * 契約の項目の ID。無ければ null（今までどおり別の画面へ移る）。
 *   古い Plus: 請求（個人）→ plus-billing / 請求（組織）→ plus-organization-billing / 組織 → plus-organization / ストレージ → plus-storage
 *   分類で並べる Plus（plus-workspace）: 請求 → plus-workspace/usage / ストレージ → plus-workspace/storage / 組織 → plus-workspace/overview
 * ストレージの項目は、今開いているワークスペース（個人・組織。項目の tenantId）のもの。ここでは種類を問わず、登録されていれば開く。
 * @param {readonly (string | { id: string, sections?: ReadonlyArray<{ id: string }> })[]} entries 契約の項目またはその ID
 * @param {'organization' | 'billing' | 'storage'} section
 * @param {'personal' | 'organization'} [kind]
 */
export function plusSectionEntryId(entries, section, kind) {
  const workspace = findEntry(entries, 'plus-workspace');
  if (workspace) {
    const leaf = section === 'storage' ? 'storage'
      : section === 'billing' ? (isPersonalKind(kind) || kind === 'organization' ? 'usage' : null)
        : section === 'organization' ? 'overview' : null;
    if (!leaf) return null;
    if (typeof workspace === 'object' && Array.isArray(workspace.sections)
        && !workspace.sections.some(item => item.id === leaf)) return null;
    return `plus-workspace/${leaf}`;
  }
  const id = section === 'organization' ? 'plus-organization'
    : section === 'storage' ? 'plus-storage'
    : section === 'billing' ? (kind === 'organization' ? 'plus-organization-billing' : isPersonalKind(kind) ? 'plus-billing' : null) : null;
  return id && findEntry(entries, id) ? id : null;
}

/**
 * ワークスペースのホストの設定を開く行き先（設定 › ホストと端末 › ワークスペースのホストの「開く」）。
 *   分類で並べる Plus（plus-workspace）: hosts の節（その節が無ければ項目の先頭）
 *   古い Plus（plus-organization）: その項目（今までどおり）
 *   契約が無いとき（デスクトップ版など）: 固定のワークスペースのページ（ホストのグループがある）
 * @param {readonly (string | { id: string, sections?: ReadonlyArray<{ id: string }> })[]} entries 契約の項目またはその ID
 * @returns {string[]} 設定のページと節
 */
export function workspaceHostsEntryPath(entries) {
  const workspace = findEntry(entries, 'plus-workspace');
  if (workspace) {
    const sections = typeof workspace === 'object' ? workspace.sections : undefined;
    return Array.isArray(sections) && !sections.some(item => item.id === 'hosts') ? ['plus-workspace'] : ['plus-workspace', 'hosts'];
  }
  return findEntry(entries, 'plus-organization') ? ['plus-organization'] : ['workspace'];
}

/**
 * 設定 ›「ホストと端末」の「ワークスペースのホスト」の行の行き先。行を出すのは開けるときだけ（available。判定は画面の枠が設定のページを開くときのもの）。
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
 * 起動の URL が /settings/organization・/settings/billing・/settings/storage（?tenant=<id>&return=…&theme=…）のとき、枠の中で開く契約の項目の ID と、
 * 開いたあとに置き換える URL（/ とそのときの hash）。該当しなければ null（URL もそのまま）。
 * 請求は、tenant の種類（個人・組織）で項目が分かれる。tenant が分からなければ見つけられないので null。
 * ストレージは plus-storage または plus-workspace の storage 節が登録されていれば開く（組織と同じく tenant の種類は問わない）。
 * /settings/account は plus-account、/settings/operator/<節> は operator-<節>（アカウントの設定・運営者の画面。account.pleiad.dev/account・/admin の
 * 転送先）。組織の指定は要らない。項目が登録されていない（運営者でない人・古い固定版）ときは null で、いつもの最初の画面になる。
 * @param {readonly (string | { id: string, sections?: ReadonlyArray<{ id: string }> })[]} entries 契約の項目またはその ID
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
  const requested = new URLSearchParams(location.search ?? '').get('tenant')?.toLowerCase();
  const tenant = requested ? tenants.find(item => typeof item?.id === 'string' && item.id.toLowerCase() === requested) : undefined;
  const kind = tenant ? tenantKind(tenant) : undefined;
  const id = plusSectionEntryId(entries, /** @type {'organization' | 'billing' | 'storage'} */ (section), kind);
  return id ? { id, replace: '/' + (location.hash ?? '') } : null;
}
