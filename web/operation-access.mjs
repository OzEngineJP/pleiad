// 操作の権限（設定 › ブラウザーの操作・コンピューターの操作。docs/specs/host.md「コンピューターとブラウザーの操作」）。画面とサーバーで同じ決まりを使う。
// どの値も、前からある設定（確認のスイッチ 2 つ・サイトの許可の 2 つの一覧・computerUse の 2 つのスイッチ）から作る。
// 新しく保存するのは「使用しない」（browserAccess: 'off'）と、使ってよい Chrome のプロフィール（chromeProfiles）だけ。
// 前の版は確認のスイッチを読むので、権限とサイトは前の版で緩まない（off は前の版で「確認する」になる）。
// chromeProfiles は前の版が読まないので、前の版ではどのプロフィールも使える。
import { parseProfileKey, profileKey, validProfileRef } from './chrome-profile-model.mjs';

/** 緩い順。後ろほど厳しい */
export const ACCESS_LEVELS = ['always', 'ask', 'off'];
const rank = access => ACCESS_LEVELS.indexOf(access);
/** before から after へ、関所を緩める向きか */
export const loosensAccess = (before, after) => rank(after) >= 0 && rank(before) >= 0 && rank(after) < rank(before);

// ---- ブラウザーの操作

/**
 * 効いているブラウザーの操作の権限。'off' は保存した印だけで決まる。そうでなければ、確認のスイッチのどちらかがオンなら 'ask'、
 * どちらもオフなら 'always'（前の版の 2 つのスイッチを 1 つにまとめた。厳しい方を採る）
 */
export function browserAccessOf(prefs) {
  if (prefs?.browserAccess === 'off') return 'off';
  return prefs?.confirmAgentSites === true || prefs?.confirmExternalLoads === true ? 'ask' : 'always';
}

/**
 * 権限を保存する値（書く順に並べる。途中で止まっても、前と後のどちらかより緩くならない順）。
 * 'off' と 'ask' は確認のスイッチを両方オンにしてから印を書く／外す。'always' は印を外してからスイッチを切る
 */
export function browserAccessWrites(access) {
  if (access === 'off') return [['confirmAgentSites', true], ['confirmExternalLoads', true], ['browserAccess', 'off']];
  if (access === 'ask') return [['confirmAgentSites', true], ['confirmExternalLoads', true], ['browserAccess', null]];
  if (access === 'always') return [['browserAccess', null], ['confirmAgentSites', false], ['confirmExternalLoads', false]];
  return null;
}

/** 許可したサイトの一覧（2 つの一覧それぞれ）に持てる行の上限 */
export const BROWSER_SITE_LIMIT = 500;
const SITE_MODES = ['always', 'ask'];
const AGENT_LIST = 'agentSitePermissions';
const EXTERNAL_LIST = 'externalSitePermissions';
const rowsOf = (prefs, key) => (Array.isArray(prefs?.[key]) ? prefs[key] : []).filter(row => row && typeof row.origin === 'string');

/** そのサイトに「確認する」の行が 1 つでもあるか（あれば、同じサイトの「常に」の行は効かない） */
export function siteVetoed(prefs, origin) {
  return [...rowsOf(prefs, AGENT_LIST), ...rowsOf(prefs, EXTERNAL_LIST)].some(row => row.origin === origin && row.mode === 'ask');
}

/**
 * 許可したサイトの一覧（[{ origin, mode }]）。エージェントのサイトの許可と、ファイルの外部の読み込みの許可を origin ごとに 1 行にまとめる。
 * 同じサイトがどこかで「確認する」なら 'ask'（厳しい方）。並びは最初に出た順
 */
export function browserSitesOf(prefs) {
  const sites = new Map();
  for (const row of [...rowsOf(prefs, AGENT_LIST), ...rowsOf(prefs, EXTERNAL_LIST)]) {
    if (!SITE_MODES.includes(row.mode)) continue;
    sites.set(row.origin, sites.get(row.origin) === 'ask' || row.mode === 'ask' ? 'ask' : 'always');
  }
  return [...sites].map(([origin, mode]) => ({ origin, mode }));
}

/** 一覧の 1 行の origin（http・https の origin そのもの。利用者名・パスワード付きは断る）。形が違えば null */
function siteOrigin(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.origin === value ? url.origin : null;
  } catch { return null; }
}

/**
 * 許可したサイトの一覧（[{ origin, mode }]）を、2 つの一覧へ書き戻す値にする。形が違えば { error }。
 * 変えなかったサイトの行（エージェント・プロフィールごとの行）はそのまま残す。
 * - 消したサイト: そのサイトの行を両方の一覧から全部消す
 * - 「確認する」に変えたサイト: そのサイトの行を全部「確認する」にする
 * - 「常に許可」に変えたサイト・新しく足したサイト: そのサイトの行をその値にし、どのエージェント・どのプロフィールにも効く行
 *   （エージェントの一覧）と、https ならファイルの外部の読み込みの行を足す
 * 足した後の一覧が上限（BROWSER_SITE_LIMIT）を超えれば断る（古い行を押し出さない）
 */
export function browserSitesWrites(prefs, sites) {
  if (!Array.isArray(sites) || sites.length > BROWSER_SITE_LIMIT) return { error: `browserSites: up to ${BROWSER_SITE_LIMIT} sites` };
  const wanted = new Map();
  for (const row of sites) {
    const origin = siteOrigin(row?.origin);
    if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).some(k => k !== 'origin' && k !== 'mode') || !origin || !SITE_MODES.includes(row.mode)) {
      return { error: `browserSites: ${JSON.stringify(row)?.slice(0, 80)}` };
    }
    if (wanted.has(origin)) return { error: `browserSites: ${origin} twice` };
    wanted.set(origin, row.mode);
  }
  const before = new Map(browserSitesOf(prefs).map(site => [site.origin, site.mode]));
  const next = {
    [AGENT_LIST]: rowsOf(prefs, AGENT_LIST).filter(row => wanted.has(row.origin) || !before.has(row.origin)).map(row => ({ ...row })),
    [EXTERNAL_LIST]: rowsOf(prefs, EXTERNAL_LIST).filter(row => wanted.has(row.origin) || !before.has(row.origin)).map(row => ({ ...row })),
  };
  for (const [origin, mode] of wanted) {
    if (before.get(origin) === mode) continue;
    for (const key of [AGENT_LIST, EXTERNAL_LIST]) for (const row of next[key]) if (row.origin === origin) row.mode = mode;
    if (!next[AGENT_LIST].some(row => row.origin === origin && row.agent === undefined && row.profile === undefined)) next[AGENT_LIST].push({ origin, mode });
    if (origin.startsWith('https:') && !next[EXTERNAL_LIST].some(row => row.origin === origin)) next[EXTERNAL_LIST].push({ origin, mode });
  }
  if (next[AGENT_LIST].length > BROWSER_SITE_LIMIT || next[EXTERNAL_LIST].length > BROWSER_SITE_LIMIT) return { error: `browserSites: up to ${BROWSER_SITE_LIMIT} rows in each list` };
  return next;
}

/**
 * browserSitesWrites の 2 つの一覧を書く順（[[キー, 値]]）。2 つの一覧は別々に書くので、途中で止まっても前と後のどちらより緩くならないよう、
 * 先に変えるサイト（消す・権限を変える）の今の行を両方の一覧で「確認する」にしてから、仕上がりの一覧を書く
 * （「確認する」の行は同じサイトのほかの一覧の「常に」の行も止める。siteVetoed）。変わらない書き込みは省く
 */
export function browserSitesSteps(prefs, lists) {
  const wanted = new Map(browserSitesOf(lists).map(site => [site.origin, site.mode]));
  const touched = new Set(browserSitesOf(prefs).filter(site => wanted.get(site.origin) !== site.mode).map(site => site.origin));
  const steps = [];
  const current = { [AGENT_LIST]: rowsOf(prefs, AGENT_LIST), [EXTERNAL_LIST]: rowsOf(prefs, EXTERNAL_LIST) };
  const put = (key, rows) => { if (JSON.stringify(rows) !== JSON.stringify(current[key])) { steps.push([key, rows]); current[key] = rows; } };
  for (const key of [AGENT_LIST, EXTERNAL_LIST]) put(key, current[key].map(row => (touched.has(row.origin) ? { ...row, mode: 'ask' } : row)));
  for (const key of [AGENT_LIST, EXTERNAL_LIST]) put(key, lists[key]);
  return steps;
}

/** 許可したサイトの一覧の変更が関所を緩めるか: 「常に許可」でなかったサイトが「常に許可」になる */
export function sitesLoosen(before, after) {
  const had = new Map((Array.isArray(before) ? before : []).map(site => [site?.origin, site?.mode]));
  return (Array.isArray(after) ? after : []).some(site => site?.mode === 'always' && had.get(site.origin) !== 'always');
}

// ---- Chrome のプロフィール

/** 使ってよいプロフィールの一覧に持てる数の上限 */
export const CHROME_PROFILE_LIMIT = 100;

/**
 * 使ってよいプロフィールの一覧（[{ browser, dir }]。null は全部）の検査。空・重複・上限超え・形違いは断る。
 * 新しい会話のプロフィール（newProfile）を決めてあれば、それを含まなければ断る。良ければ null、違えば理由の文
 */
export function chromeProfilesError(value, newProfile = null) {
  if (value === null) return null;
  if (!Array.isArray(value) || !value.length) return 'chromeProfiles: at least one profile (null for all)';
  if (value.length > CHROME_PROFILE_LIMIT) return `chromeProfiles: up to ${CHROME_PROFILE_LIMIT} profiles`;
  const keys = new Set();
  for (const row of value) {
    if (!validProfileRef(row)) return `chromeProfiles: ${JSON.stringify(row)?.slice(0, 80)}`;
    if (keys.has(profileKey(row))) return `chromeProfiles: ${profileKey(row)} twice`;
    keys.add(profileKey(row));
  }
  if (validProfileRef(newProfile) && !keys.has(profileKey(newProfile))) return `chromeProfiles: must include the profile for new conversations (${profileKey(newProfile)})`;
  return null;
}

/** 使ってよいプロフィールの鍵（'chrome:Profile 1'）の集合。全部なら null（形が壊れていても全部ではなく、読めた分だけ） */
export function allowedProfileKeys(prefs) {
  const list = prefs?.chromeProfiles;
  if (list === null || list === undefined) return null;
  return new Set((Array.isArray(list) ? list : []).filter(validProfileRef).map(profileKey));
}

/** そのプロフィール（{ browser, dir }（name などほかの項目は見ない）か 'chrome:Profile 1'）を使ってよいか */
export function profileAllowed(allowed, profile) {
  if (allowed === null) return true;
  const ref = typeof profile === 'string' ? parseProfileKey(profile) : profile && typeof profile === 'object' ? { browser: profile.browser, dir: profile.dir } : null;
  return validProfileRef(ref) && allowed.has(profileKey(ref));
}

/** 使ってよいプロフィールの一覧の変更が関所を緩めるか: 全部に戻す・プロフィールを足す */
export function profilesLoosen(before, after) {
  if (after === null || after === undefined) return before !== null && before !== undefined;
  if (before === null || before === undefined) return false;
  const had = new Set((Array.isArray(before) ? before : []).filter(validProfileRef).map(profileKey));
  return (Array.isArray(after) ? after : []).some(row => validProfileRef(row) && !had.has(profileKey(row)));
}

// ---- コンピューターの操作

/** computerUse（computerUsePrefs の形）の権限。使わない ↔ enabled: false、確認する ↔ 全アプリの許可がオフ、常に許可 ↔ 全アプリの許可がオン */
export const computerAccessOf = cu => (cu?.enabled === false ? 'off' : cu?.allowAllApps === true ? 'always' : 'ask');

/** 権限 → computerUse の 2 つのスイッチ。知らない値は null。使わないときは全アプリの許可も切る（前の版で入れ直しても「確認する」から始まる） */
export function computerAccessFlags(access) {
  if (access === 'off') return { enabled: false, allowAllApps: false };
  if (access === 'ask') return { enabled: true, allowAllApps: false };
  if (access === 'always') return { enabled: true, allowAllApps: true };
  return null;
}
