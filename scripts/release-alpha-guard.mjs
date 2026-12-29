// α を出す前の確かめ（docs/desktop-releases.md）。release-bump の α と、公開の CI（evaluation-release の source ジョブ）の両方が使う。
// 依存は node の組み込みだけ（CI の source ジョブは npm ci をしない）。
//   1. データの形式の番号: 出す commit の DATA_SCHEMA・PROTOCOL_VERSION・IPC_RANGE が main より上なら止める。
//      形式を上げる変更は先に main へ入れて β で出す（α の利用者が β へ移っても、データがそのまま読める）
//   2. GitHub の守り: ruleset が alpha-v* のタグ（作成・更新・削除）と integ/* のブランチ（削除・non-fast-forward）を
//      守っていなければ止める（守りが無いと、公開の CI を起こす前にタグや統合ブランチを差し替えられる）
//   3. α の Release の数: 30 件を超えたら注意（古い版は Release の一覧の 1 ページ目＝100 件しか見ない）
//
//   node scripts/release-alpha-guard.mjs --tag alpha-v<版> --sha <commit> --repo <owner/repo> [--base origin/main]
//   GitHub の API は GITHUB_API_URL（既定 https://api.github.com）と GITHUB_TOKEN（あれば）。読むだけの権限で足りる
// 終了コード: 0 通った / 1 止めた / 2 引数が不正
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FORMAT_RULE = '形式を上げる変更は先に main へ入れる';
/** 形式の番号の場所。どれかが main より上の commit は α に出さない */
export const FORMAT_MARKERS = [
  { file: 'core/data-schema.mjs', name: 'DATA_SCHEMA' },
  { file: 'core/protocol.mjs', name: 'PROTOCOL_VERSION' },
  { file: 'core/main-link.mjs', name: 'IPC_RANGE' },
  { file: 'desktop/server-link.cjs', name: 'IPC_RANGE' },
];

/** ファイルの中の `const NAME = 6;` か `const NAME = [1, 2];` を読む。読めなければ null */
export function readMarker(text, name) {
  if (typeof text !== 'string') return null;
  const m = new RegExp(`^(?:export\\s+)?const\\s+${name}\\s*=\\s*(\\d+|\\[\\s*\\d+\\s*,\\s*\\d+\\s*\\])\\s*;`, 'm').exec(text);
  if (!m) return null;
  return m[1].startsWith('[') ? m[1].slice(1, -1).split(',').map((s) => Number(s.trim())) : Number(m[1]);
}

const show = (v) => (v === null ? '読めない' : Array.isArray(v) ? `[${v.join(', ')}]` : String(v));
const above = (head, base) => (Array.isArray(head) ? head.some((x, i) => x > base[i]) : head > base);

/**
 * 出す commit（head）と main（base）の形式の番号を比べる。read(side, file) はファイルの中身（無ければ null）。
 * どちらにも無いファイルは飛ばす。片方にだけ有る・読めないときは止める（確かめられないまま出さない）
 */
export function formatErrors(read) {
  const errors = [];
  for (const { file, name } of FORMAT_MARKERS) {
    const headText = read('head', file), baseText = read('base', file);
    if (headText == null && baseText == null) continue;
    const head = readMarker(headText, name), base = readMarker(baseText, name);
    if (head === null || base === null || Array.isArray(head) !== Array.isArray(base)) {
      errors.push(`${file} の ${name} を比べられない（出す commit: ${show(head)}・main: ${show(base)}）。形式の番号を確かめられないので止める`);
    } else if (above(head, base)) {
      errors.push(`${file} の ${name} が main より上（出す commit ${show(head)}・main ${show(base)}）。${FORMAT_RULE}（main で β として出してから、統合ブランチに取り込む）`);
    }
  }
  return errors;
}

/** ruleset の ref の形に当たるか（fnmatch。* は / をまたがず、** はまたぐ）。~ALL は全部、~DEFAULT_BRANCH は main。[…] は字のまま（当たらない側に倒す） */
export function refPatternMatches(pattern, ref) {
  if (pattern === '~ALL') return true;
  if (pattern === '~DEFAULT_BRANCH') return ref === 'refs/heads/main';
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') { re += '.*'; i++; } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`).test(ref);
}

/** α に要る GitHub の守り（docs/desktop-releases.md）。samples の全部が守られていること */
export const ALPHA_PROTECTION = [
  { target: 'tag', what: 'alpha-v* のタグ', pattern: 'refs/tags/alpha-v*', samples: ['refs/tags/alpha-v0.0.1-alpha.1', 'refs/tags/alpha-v99.99.99-alpha.99'], rules: ['creation', 'update', 'deletion'] },
  { target: 'branch', what: 'integ/* のブランチ', pattern: 'refs/heads/integ/*', samples: ['refs/heads/integ/n1', 'refs/heads/integ/workspace-redesign'], rules: ['deletion', 'non_fast_forward'] },
];

/**
 * ruleset（GitHub の ruleset の詳細の配列）が α の守りを満たすか。足りないものを返す（有効な ruleset だけを数える）。
 * refs.tag・refs.branch（refs/… の完全な名前）を渡すと、これから使うタグ・統合ブランチそのものも守られていることを確かめる
 * （GitHub の * は / をまたがないので、integ/a/b のような名前は integ/* の ruleset に当たらない）
 */
export function protectionErrors(rulesets, refs = {}, requirements = ALPHA_PROTECTION) {
  const errors = [];
  for (const need of requirements) {
    const have = new Set();
    const samples = refs[need.target] ? [...need.samples, refs[need.target]] : need.samples;
    for (const rs of rulesets) {
      if (rs?.target !== need.target || rs?.enforcement !== 'active') continue;
      const include = rs.conditions?.ref_name?.include ?? [];
      const exclude = rs.conditions?.ref_name?.exclude ?? [];
      const covers = (ref) => include.some((p) => refPatternMatches(p, ref)) && !exclude.some((p) => refPatternMatches(p, ref));
      if (!samples.every(covers)) continue;
      for (const rule of rs.rules ?? []) have.add(rule?.type);
    }
    const missing = need.rules.filter((r) => !have.has(r));
    if (missing.length) errors.push(`GitHub の守りが無い: ${need.what}（${need.pattern}${refs[need.target] ? `・${refs[need.target]}` : ''}）の ${missing.join('・')}。有効な ruleset（${need.target}）で守ってから出す`);
  }
  return errors;
}

/** ruleset の一覧と詳細を読む。getJson(path) は GitHub の API（repos/...）の JSON を返す（Promise でもよい） */
export async function loadRulesets(getJson, repo) {
  const list = await getJson(`repos/${repo}/rulesets?per_page=100`);
  if (!Array.isArray(list)) throw new Error('ruleset の一覧が配列でない');
  const rulesets = [];
  for (const rs of list) {
    if (rs?.enforcement !== 'active' || !['tag', 'branch'].includes(rs?.target)) continue;
    rulesets.push(await getJson(`repos/${repo}/rulesets/${rs.id}`));
  }
  return rulesets;
}

/** α の Release が多すぎるときの注意。古い版は Release の一覧の 1 ページ目（100 件）しか見ず、そこが α だけになると β の更新の確認が止まる */
export const ALPHA_RELEASE_WARN = 30;
export function alphaReleaseCountWarning(tags) {
  const n = tags.filter((tag) => /^alpha-v/.test(tag)).length;
  return n > ALPHA_RELEASE_WARN ? `α の Release が ${n} 件ある（${ALPHA_RELEASE_WARN} 件を超えた）。古い版は Release の一覧の 1 ページ目（100 件）しか見ないので、古い α の Release を消す（docs/desktop-releases.md）` : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// 公開の CI（evaluation-release の source ジョブ）から

function parseCli(argv) {
  const o = { base: 'origin/main' };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '');
    if (!['tag', 'sha', 'repo', 'base'].includes(key) || argv[i + 1] === undefined) throw new Error(`知らない引数か値が無い: ${argv[i]}`);
    o[key] = argv[++i];
  }
  if (!/^alpha-v\d+\.\d+\.\d+-alpha\.\d+$/.test(o.tag ?? '')) throw new Error('--tag は alpha-vX.Y.Z-alpha.N');
  if (!/^[0-9a-f]{40}$/.test(o.sha ?? '')) throw new Error('--sha は 40 桁の commit');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(o.repo ?? '')) throw new Error('--repo は owner/repo');
  return o;
}

async function cli(argv) {
  let o;
  try { o = parseCli(argv); } catch (e) {
    console.error(`${e.message}\nusage: node scripts/release-alpha-guard.mjs --tag alpha-v<版> --sha <commit> --repo <owner/repo> [--base origin/main]`);
    return 2;
  }
  const git = (args) => spawnSync('git', args, { encoding: 'utf8', windowsHide: true });
  const errors = [];
  const tagged = git(['rev-parse', '--verify', '--quiet', `refs/tags/${o.tag}^{commit}`]);
  if (tagged.status !== 0 || tagged.stdout.trim() !== o.sha) errors.push(`タグ ${o.tag} が ${o.sha} を指していない`);
  const base = git(['rev-parse', '--verify', '--quiet', `${o.base}^{commit}`]);
  if (base.status !== 0) errors.push(`${o.base} が無い（形式の番号を比べられない）`);
  else {
    const refs = { head: o.sha, base: base.stdout.trim() };
    const read = (side, file) => { const r = git(['show', `${refs[side]}:${file}`]); return r.status === 0 ? r.stdout : null; };
    errors.push(...formatErrors(read));
  }
  const api = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'release-alpha-guard' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const getJson = async (p) => {
    const res = await fetch(`${api}/${p}`, { headers, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`GitHub の API が ${res.status} を返した（${p}）`);
    return res.json();
  };
  try { errors.push(...protectionErrors(await loadRulesets(getJson, o.repo), { tag: `refs/tags/${o.tag}` })); }
  catch (e) { errors.push(`GitHub の守りを読めない（${e.message}）。守りを確かめられないので α を出さない`); }
  if (errors.length) {
    console.error(`α を出さない:\n${errors.map((e) => `  - ${e}`).join('\n')}`);
    return 1;
  }
  console.log(`α の確かめは通った: ${o.tag}（${o.sha.slice(0, 12)}）の形式の番号は main を超えず、GitHub の守りがある`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await cli(process.argv.slice(2)));
