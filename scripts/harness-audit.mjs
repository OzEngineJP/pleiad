// 会社ごとの公式の指針で、指示文と道具の定義の写しを監査するルーティンの補助（Issue #583）。
// 監査そのものは、ルーティンが会社ごとに pleiad_delegate（backend を固定）で任せる。ここは次の 3 つだけを決める。
//   plan   … 既定の振り分けの表から会社を導き、各エージェントの今の版と前回の記録を比べて、今回の対象と依頼文を JSON で出す
//   issue  … 監査の結果と前回の Issue を比べて、新しく出た指摘・消えた指摘を 1 つの Issue の本文にする。出す前に秘密・手元のパスを検査する
//   record … 監査した会社の版と日時を状態ファイル（データ置き場の harness-audit-state.json。リポジトリには書かない）に残す
// 使い方は --help。依頼文・見出しは scripts/harness-audit/ のファイル、会社と指針の対応は scripts/harness-audit/guides.json。
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { agentOf } from '../core/backends/agents.mjs';
import { DEFAULTS, parseCandidate } from '../core/delegation-routing.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HERE, 'harness-audit');
export const STALE_DAYS = 30;
export const STATE_FILE = 'harness-audit-state.json';
export const DATA_MARK = 'harness-audit-data';
const read = (file) => fs.readFileSync(path.join(DIR, file), 'utf8');
export const loadGuides = () => JSON.parse(read('guides.json'));
export const loadText = () => JSON.parse(read('text.ja.json'));
const fill = (text, vars) => text.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ''));

/** 既定の振り分けの表（レベルごとの候補）に載る backend の id（重複なし、表の順） */
export function tableBackends(tiers = DEFAULTS.tiers) {
  const ids = [];
  for (const list of Object.values(tiers)) {
    for (const candidate of list) {
      const id = parseCandidate(candidate, { allowDefault: true })?.backend;
      if (id && !ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

/** 表の backend を会社へ振り分ける。会社の一覧は表から導く。どの会社にも無い backend は unregistered に出す（飛ばしたことを結果に書くため） */
export function companiesFromTable({ tiers = DEFAULTS.tiers, guides = loadGuides() } = {}) {
  const inTable = tableBackends(tiers);
  const companies = [];
  for (const [id, def] of Object.entries(guides.companies)) {
    if (def.backends.some((b) => inTable.includes(b))) companies.push({ id, ...def });
  }
  const known = new Set(Object.values(guides.companies).flatMap((c) => c.backends));
  return { companies, unregistered: inTable.filter((b) => !known.has(b)) };
}

/** 各エージェントの今の版。取れなければ null（その場合は期限だけで決める） */
export function currentVersion(backend, { root }) {
  try {
    const pkg = agentOf(backend)?.bundledPackage;
    if (pkg) return JSON.parse(fs.readFileSync(path.join(root, 'node_modules', pkg, 'package.json'), 'utf8')).version ?? null;
    return null;
  } catch { return null; }
}

async function cliVersion(backend) {
  const { cliCommand } = await import('../core/cli-installation.mjs');
  const argv = cliCommand(backend);
  if (!argv) return null;
  try {
    const out = execFileSync(argv[0], [...argv.slice(1), '--version'], { encoding: 'utf8', timeout: 15000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.trim().split(/\r?\n/)[0] || null;
  } catch { return null; }
}

export async function detectVersions(backends, { root }) {
  const versions = {};
  for (const b of backends) versions[b] = agentOf(b)?.bundledPackage ? currentVersion(b, { root }) : await cliVersion(b);
  return versions;
}

/** 今回の対象にするか。reason: first（記録なし）／version（版が変わった）／stale（前回から STALE_DAYS 日以上）／fresh（対象外） */
export function dueReason({ versions, previous, now, staleDays = STALE_DAYS }) {
  if (!previous?.at) return 'first';
  for (const [b, v] of Object.entries(versions)) {
    if (v != null && (previous.versions ?? {})[b] !== v) return 'version';
  }
  const age = (now - Date.parse(previous.at)) / 86400000;
  return Number.isFinite(age) && age < staleDays ? 'fresh' : 'stale';
}

const exists = (root, rel) => fs.existsSync(path.join(root, rel));

/** 会社ごとの計画。root は読ませる作業場所（main のチェックアウト。読むだけ） */
export function buildPlan({ root, versions, state = {}, now = Date.now(), tiers = DEFAULTS.tiers, guides = loadGuides(), locale = 'ja' }) {
  const { companies, unregistered } = companiesFromTable({ tiers, guides });
  const template = read(`prompt.${locale}.txt`);
  const entries = companies.map((c) => {
    const vs = Object.fromEntries(c.backends.map((b) => [b, versions[b] ?? null]));
    const reason = dueReason({ versions: vs, previous: state.companies?.[c.id], now });
    const own = c.backends.map((b) => `tests/instruction-snapshots/${locale}/${b}.txt`).filter((f) => exists(root, f));
    const snapshots = own.length ? [...own, `tests/instruction-snapshots/${locale}/shared.txt`, `tests/instruction-snapshots/${locale}/common.txt`].filter((f) => exists(root, f)) : [];
    const code = ['core/pleiad-instructions.mjs', ...c.backends.map((b) => `core/backends/${b}.mjs`), `web/locales/${locale}/agent.json`].filter((f) => exists(root, f));
    const base = { company: c.id, label: c.label, backends: c.backends, runWith: c.runWith, versions: vs, reason };
    if (!c.guides?.length) return { ...base, audit: false, skip: 'no-guide' };
    if (!snapshots.length) return { ...base, audit: false, skip: 'no-snapshot' };
    if (reason === 'fresh') return { ...base, audit: false, skip: 'not-due' };
    const guideLines = c.guides.map((g) => (g.kind === 'skill' ? `- Claude Code の公式の skill: ${g.ref}（起動して手順に従う。skill として起動できない場合は、skill の本文のファイルを読んで同じ観点で監査する。読めなかったら guidesUnread に理由を書く）` : `- ${g.ref}`)).join('\n');
    const prompt = fill(template, { label: c.label, company: c.id, root, guides: guideLines, snapshots: snapshots.map((f) => `- ${f}`).join('\n'), code: code.map((f) => `- ${f}`).join('\n') });
    return { ...base, audit: true, snapshots, code, guides: c.guides, prompt };
  });
  for (const b of unregistered) entries.push({ company: null, label: b, backends: [b], audit: false, skip: 'unregistered' });
  return { checkedAt: new Date(now).toISOString(), root, due: entries.filter((e) => e.audit).length, companies: entries };
}

export function readState(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { version: 1, companies: {} }; }
}

export function recordState(state, { companies, versions, now = Date.now(), guides = loadGuides() }) {
  const next = { version: 1, companies: { ...(state.companies ?? {}) } };
  for (const id of companies) {
    const def = guides.companies[id];
    if (!def) continue;
    next.companies[id] = { at: new Date(now).toISOString(), versions: Object.fromEntries(def.backends.map((b) => [b, versions[b] ?? null])) };
  }
  return next;
}

// ── 結果の突き合わせ ──
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
export const findingKey = (company, f) => `${company}|${norm(f.target)}|${norm(f.title)}`;

/** 前回の Issue の本文に埋めた JSON（company → findings）。無ければ null */
export function extractData(body) {
  const m = new RegExp(`<!--\\s*${DATA_MARK}:(\\{[\\s\\S]*?\\})\\s*-->`).exec(body ?? '');
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

/** results: { company: { status: 'audited'|'skipped', reason?, findings? } }。previousData は前回の Issue の埋め込み（無ければ null） */
export function diffFindings(results, previousData) {
  const out = { fresh: [], gone: [], kept: [], data: { ...(previousData ?? {}) } };
  for (const [company, r] of Object.entries(results)) {
    if (r.status !== 'audited') continue;
    const now = (r.findings ?? []).map((f) => ({ title: String(f.title ?? ''), target: String(f.target ?? ''), severity: String(f.severity ?? ''), reason: String(f.reason ?? ''), proposal: String(f.proposal ?? '') }));
    const before = new Map((previousData?.[company] ?? []).map((f) => [findingKey(company, f), f]));
    const seen = new Set();
    for (const f of now) {
      const key = findingKey(company, f);
      if (seen.has(key)) continue;
      seen.add(key);
      (before.has(key) ? out.kept : out.fresh).push({ company, ...f });
    }
    for (const [key, f] of before) if (!seen.has(key)) out.gone.push({ company, ...f });
    out.data[company] = now;
  }
  return out;
}

/** Issue に出す前の検査。手元のパス・メールアドレス・秘密らしい文字列・利用者が渡した禁止語（deny）が本文に入っていないか */
export function guardProblems(text, deny = []) {
  const rules = [
    ['手元のパス（ドライブ文字・ホームの下）', /\b[A-Za-z]:[\\/](?:Users|dev|Documents|Program)/i],
    ['手元のパス（/Users・/home）', /(?:^|[\s"'`(])\/(?:Users|home)\/[^\s]+/],
    ['メールアドレス', /[\w.+-]+@[\w-]+\.[\w.-]+/],
    ['秘密らしい文字列', /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|ops_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})/],
    ['秘密の鍵の見出し', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ];
  const problems = rules.filter(([, re]) => re.test(text)).map(([name]) => name);
  for (const word of deny) if (word && text.toLowerCase().includes(String(word).toLowerCase())) problems.push('禁止語を含む');
  return problems;
}

const sevOrder = { high: 0, mid: 1, low: 2 };
const bySeverity = (a, b) => (sevOrder[a.severity] ?? 3) - (sevOrder[b.severity] ?? 3);

/** Issue の題と本文を作る。results に無い会社（今回は対象外）は plan の skip を理由に書く */
export function composeIssue({ results, previous, plan = null, trial = false, text = loadText(), date = new Date().toISOString().slice(0, 10) }) {
  const diff = diffFindings(results, previous?.data ?? null);
  const L = [text.intro, ''];
  L.push(previous?.number ? fill(text.previous, { number: previous.number }) : text.firstRun, '');
  L.push(`## ${text.resultsHead}`);
  for (const [company, r] of Object.entries(results)) {
    const label = plan?.companies?.find((c) => c.company === company)?.label ?? company;
    L.push(r.status === 'audited' ? `- ${label}: ${text.audited}（指摘 ${r.findings?.length ?? 0} 件）` : `- ${label}: ${text.skipped} — ${r.reason ?? ''}`);
  }
  for (const c of plan?.companies ?? []) {
    if (c.audit || results[c.company]) continue;
    const reason = c.skip === 'unregistered' ? fill(text.unregistered, { backends: c.backends.join('・') }) : c.skip === 'no-guide' ? text.noGuide : c.skip === 'not-due' ? text.notDue : (c.skip ?? '');
    L.push(`- ${c.label}: ${text.skipped} — ${reason}`);
  }
  const list = (items) => (items.length ? items.sort(bySeverity).map((f) => `- [${f.severity}] ${f.company}: ${f.title}（${f.target}）\n  - 理由: ${f.reason}\n  - 提案: ${f.proposal}`).join('\n') : text.none);
  L.push('', `## ${text.newHead}（${diff.fresh.length}）`, list(diff.fresh), '', `## ${text.goneHead}（${diff.gone.length}）`, list(diff.gone), '', `## ${text.keptHead}`, diff.kept.length ? fill(text.keptCount, { count: diff.kept.length }) : text.none, '');
  L.push(`<!-- ${DATA_MARK}:${JSON.stringify(diff.data).replaceAll('--', '-\\u002d')} -->`);
  return { title: `${trial ? `[${text.trialMark}] ` : ''}${text.issueTitle} ${date}`, body: L.join('\n'), diff };
}

// ── CLI ──
function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; (o[k] ??= []).push(v); } else o._.push(a);
  }
  return o;
}
const one = (o, k, d) => (o[k]?.[0] ?? d);

const HELP = `node scripts/harness-audit.mjs plan   --root <読ませる作業場所> [--state <file>] [--now <ISO>] [--force]
node scripts/harness-audit.mjs issue  --results <file> [--plan <file>] [--previous <file>] [--trial] [--deny <語>]... [--out <file>] [--create]
node scripts/harness-audit.mjs record --root <作業場所> --company <id>... [--state <file>]
状態ファイルの既定: <データ置き場>/${STATE_FILE}`;

export async function main(argv) {
  const o = args(argv);
  const cmd = o._[0];
  const stateFile = async () => one(o, 'state') ?? path.join((await import('../core/paths.cjs')).dataDir(), STATE_FILE);
  if (!cmd || cmd === 'help' || o.help) { console.log(HELP); return 0; }
  if (cmd === 'plan' || cmd === 'record') {
    const root = path.resolve(one(o, 'root', process.cwd()));
    const { companies } = companiesFromTable();
    const versions = await detectVersions([...new Set(companies.flatMap((c) => c.backends))], { root });
    const file = await stateFile();
    if (cmd === 'plan') {
      const state = o.force ? {} : readState(file);
      console.log(JSON.stringify(buildPlan({ root, versions, state, now: one(o, 'now') ? Date.parse(one(o, 'now')) : Date.now() }), null, 2));
      return 0;
    }
    const next = recordState(readState(file), { companies: o.company ?? [], versions });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(next, null, 2));
    console.log(`recorded: ${(o.company ?? []).join(', ')}`);
    return 0;
  }
  if (cmd === 'issue') {
    const results = JSON.parse(fs.readFileSync(one(o, 'results'), 'utf8'));
    const plan = one(o, 'plan') ? JSON.parse(fs.readFileSync(one(o, 'plan'), 'utf8')) : null;
    let previous = one(o, 'previous') ? JSON.parse(fs.readFileSync(one(o, 'previous'), 'utf8')) : null;
    const text = loadText();
    let marker;
    if (o.create) {
      const run = plan?.checkedAt ?? fs.statSync(one(o, 'results')).mtimeMs;
      const key = createHash('sha256').update(JSON.stringify([run, results, Boolean(o.trial)])).digest('hex');
      marker = `<!-- harness-audit-run:${key} -->`;
      const issues = findIssues(text);
      const existing = issues.find(i => i.body.includes(marker));
      if (existing) {
        console.log(`https://github.com/OzEngineJP/pleiad/issues/${existing.number}`);
        return 0;
      }
      previous ??= issues.find(i => i.title.startsWith(text.issueTitle) && extractData(i.body));
    }
    if (previous?.body && !previous.data) previous = { number: previous.number, data: extractData(previous.body) };
    const issue = composeIssue({ results, previous, plan, trial: Boolean(o.trial), text });
    if (marker) issue.body += '\n' + marker;
    const problems = guardProblems(`${issue.title}\n${issue.body}`, o.deny ?? []);
    if (problems.length) { console.error(`Issue を出さない（本文に残っている: ${problems.join('、')}）。結果を直してからやり直す`); return 2; }
    if (one(o, 'out')) fs.writeFileSync(one(o, 'out'), `# ${issue.title}\n\n${issue.body}\n`);
    else if (!o.create) console.log(`# ${issue.title}\n\n${issue.body}`);
    if (o.create) {
      const tmp = path.join(path.dirname(path.resolve(one(o, 'out', 'harness-audit-issue.md'))), `.harness-audit-body-${process.pid}.md`);
      fs.writeFileSync(tmp, issue.body);
      try { console.log(execFileSync('gh', ['issue', 'create', '-R', 'OzEngineJP/pleiad', '--title', issue.title, '--body-file', tmp], { encoding: 'utf8' }).trim()); } finally { fs.rmSync(tmp, { force: true }); }
    }
    return 0;
  }
  console.error(HELP);
  return 1;
}

/** 閉じた監査も検索する。検索失敗を初回扱いにしない。 */
function findIssues(text) {
  const list = JSON.parse(execFileSync('gh', ['issue', 'list', '-R', 'OzEngineJP/pleiad', '--state', 'all', '--search', `${text.issueTitle} in:title`, '--limit', '20', '--json', 'number,title,body'], { encoding: 'utf8' }));
  return list.sort((a, b) => b.number - a.number);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e); process.exitCode = 1; });
}
