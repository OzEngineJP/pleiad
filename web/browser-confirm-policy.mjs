// Shared by the renderer and snapshot responses. Only exact HTTPS origins enter CSP.
// The server builds the isolated origin's header CSP from these too (core/preview-policy.mjs re-exports them;
// the browser can only load modules under web/, so the functions stay here).
import { parseProfileKey } from './chrome-profile-model.mjs';
import { BROWSER_SITE_LIMIT, browserAccessOf, siteVetoed } from './operation-access.mjs';

export function externalOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.origin : null;
  } catch { return null; }
}

/** 止めた資源の出どころ（件数に数える）。http も含む。許可に加えられるのは https だけ（externalOrigin） */
export function blockedOrigin(value) {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url.origin : null;
  } catch { return null; }
}

export function validBrowserPref(key, value) {
  if (['confirmExternalLoads', 'confirmAgentSites'].includes(key)) return typeof value === 'boolean';
  if (!['externalSitePermissions', 'agentSitePermissions'].includes(key) || !Array.isArray(value) || value.length > BROWSER_SITE_LIMIT) return false;
  return value.every(row => {
    if (!row || !['always', 'ask'].includes(row.mode)) return false;
    let url;
    try { url = new URL(row.origin); } catch { return false; }
    if (!['https:', ...(key === 'agentSitePermissions' ? ['http:'] : [])].includes(url.protocol) || url.origin !== row.origin || url.username || url.password) return false;
    // agentSitePermissions の profile はプロフィールの鍵（'chrome:Profile 1'）。無い行はどのプロフィールにも効く。
    // agent の無い行はどのエージェントにも効く（設定 › ブラウザーの操作の許可したサイトが作る）
    return key !== 'agentSitePermissions' || (row.agent === undefined || typeof row.agent === 'string' && /^[a-z0-9_-]{1,100}$/i.test(row.agent)) && (row.profile === undefined || parseProfileKey(row.profile) !== null);
  });
}

/**
 * ファイルの外部の読み込みの決まり。確認はブラウザーの操作の権限が「常に許可」でなければ掛ける（使用しないも確認する）。
 * 「常に」の行でも、同じサイトに「確認する」の行があれば通さない（厳しい方を採る）
 */
export function previewPolicy(prefs = {}, once = []) {
  const always = (prefs.externalSitePermissions ?? []).filter(row => row.mode === 'always' && !siteVetoed(prefs, row.origin)).map(row => row.origin);
  return { confirm: browserAccessOf(prefs) !== 'always', origins: [...always, ...once] };
}

export function previewCsp({ confirm = false, origins = [] } = {}) {
  const sources = confirm ? [...new Set(origins.map(externalOrigin).filter(Boolean))].join(' ') : 'https:';
  const remote = sources || "'none'";
  return `default-src 'none'; script-src 'unsafe-inline'${sources ? ' ' + sources : ''}; style-src 'unsafe-inline'${sources ? ' ' + sources : ''}; img-src ${sources ? sources + ' ' : ''}data: blob:; font-src ${sources ? sources + ' ' : ''}data: blob:; connect-src ${remote}; frame-src ${remote}; media-src ${sources ? sources + ' ' : ''}data: blob:; worker-src ${sources ? sources + ' ' : ''}blob:; object-src 'none'; base-uri 'none'; form-action 'none'`;
}
