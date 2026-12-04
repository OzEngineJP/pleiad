// 版上げを 1 本で行う: 版の書き換え → 原稿 → release:prepare → 原稿の検査 → 速い確認 → commit → タグ（→ --push のとき push）。
//
//   node scripts/release-bump.mjs <version> [--from <branch>] [--stable] [--notes <file>] [--subject <text>] [--trailer <text>]… [--push] [--dry-run] [--offline] [--skip-checks]
//   npm run release:bump -- <version> …
//
//   <version>         出す版（0.12.0-beta.10 / 0.12.0。先頭の v は付けても付けなくてもよい）。版は人が決める。このスクリプトは決めない
//   --from <branch>   統合したブランチ（origin/main を含むもの）を main に早送りしてから版上げする。fetch → そのブランチが origin/main を含み
//                     main の先であることを確かめる → `git merge --ff-only` → 版の commit とタグ。途中で止まったら main は元の位置へ戻す。
//                     dry-run では早送りしない（そのほかの検査は main の今の内容で行う）
//   --stable         人から正式版の指示があるときに X.Y.Z と一緒に指定する。先行版には付けない
//   --notes <file>    原稿の JSON を releases/<version>.json に取り込む。無ければ releases/<version>.json を使う。
//                     どちらも無いときは雛形を置いて止める（書いてから、同じコマンドをもう一度）
//   --subject <text>  commit の 1 行目。既定は `<version>: <原稿の見出し>`
//   --trailer <text>  commit の末尾に足す行（`Co-Authored-By: …`）。何回でも
//   --push            タグまで作ったら `git push --atomic origin main v<version>` で main とタグを一緒に送る。無ければ push せず、
//                     「main が origin/main より進んだまま置かれている」と大きく警告して、次に打つ命令とやめる手順を出す
//                     （既定で push しないのは、タグの push が公開を始める最後の人の判断だから。docs/decisions/release-authorization.md）
//   main の更新: 手元の main を origin に無いコミットへ動かすと .githooks/reference-transaction が断る。このスクリプトは、自分が動かす git
//                     （早送り・commit・失敗時の戻し）にだけ PLEIAD_MAIN_UPDATE=1 を付けて通す。ほかの git・npm の子には付けない
//   --dry-run         前提の検査だけ（何も書かない・commit しない・push しない）
//   --offline         origin を見ない（fetch・タグの重複・main の CI の状態を飛ばす）。一時の clone での練習や試験用
//   --skip-checks     速い確認（tests/run.mjs release-ci-gate）を飛ばす
//   --docs-unchanged <理由>  見える機能が前の版から変わったのに site/docs が変わっていないときの逃げ道。
//                     生成の一覧で足りるなど、ページを変えなくてよい理由を書くと通る（理由は出力に残る）
//
// 前提: ブランチが main・作業ツリーが clean（原稿 releases/<version>.json だけ未追跡でよい）・origin/main より遅れていない・
// 版が今までのどれより新しい・タグ v<version> がローカルにも origin にも無い。1 つでも外れたら何も書かずに止まる。
// 書いた後に失敗したら、版と生成物は元に戻す。CRLF のファイルは CRLF のまま保つ（1 行ずつの書き換えで、改行には触れない）。
// 手元の npm test 全部は走らせない: 赤い commit は CI の結果を読む ci-gate が公開を止める（docs/desktop-releases.md「バージョンと原稿」）。
// 終了コード: 0 できた / 1 前提か手順が失敗 / 2 引数が不正 / 3 原稿の雛形を置いた（書いてからもう一度）
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareVersions } from './release-info.mjs';

export const VERSION_RE = /^\d+\.\d+\.\d+(?:-beta\.\d+)?$/;
export const TEMPLATE_TITLE = '（見出しを書く）';
export const TEMPLATE_ITEM = '（利用者に見える変更を書く）';

const USAGE = `usage: node scripts/release-bump.mjs <version> [--from <branch>] [--stable] [--notes <file>] [--subject <text>] [--trailer <text>]… [--push] [--dry-run] [--offline] [--skip-checks] [--docs-unchanged <理由>]
  --stable  人から正式版の指示があるときに X.Y.Z と一緒に指定する。先行版 X.Y.Z-beta.N には付けない。
  --from    統合したブランチ（origin/main を含む）を main に早送りしてから版上げする。`;

export class UsageError extends Error {}

export function parseArgs(argv) {
  const o = { version: null, from: null, stable: false, notes: null, subject: null, trailers: [], push: false, dryRun: false, offline: false, skipChecks: false, docsUnchanged: null, help: false };
  const need = (i, key) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new UsageError(`${key} に値が無い`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--from': o.from = need(i, a); i++; break;
      case '--stable': o.stable = true; break;
      case '--notes': o.notes = need(i, a); i++; break;
      case '--subject': o.subject = need(i, a); i++; break;
      case '--trailer': o.trailers.push(need(i, a)); i++; break;
      case '--push': o.push = true; break;
      case '--dry-run': o.dryRun = true; break;
      case '--offline': o.offline = true; break;
      case '--skip-checks': o.skipChecks = true; break;
      case '--docs-unchanged': o.docsUnchanged = need(i, a); i++; break;
      case '--help': case '-h': o.help = true; break;
      default:
        if (a.startsWith('-')) throw new UsageError(`知らないオプション: ${a}`);
        if (o.version !== null) throw new UsageError(`版が 2 つ指定されている: ${o.version} と ${a}`);
        o.version = a.replace(/^v/, '');
    }
  }
  if (o.help) return o;
  if (o.version === null) throw new UsageError('版を指定する（例 0.12.0-beta.10）。版は人が決める');
  if (!VERSION_RE.test(o.version)) throw new UsageError(`版の形が違う: ${o.version}（X.Y.Z か X.Y.Z-beta.N）`);
  const isBeta = o.version.includes('-beta.');
  if (isBeta && o.stable) throw new UsageError('先行版には --stable を付けない');
  if (!isBeta && !o.stable) throw new UsageError(`指示が無ければ先行版 ${o.version}-beta.1 で出す。正式版にするなら --stable を付ける。`);
  if (o.push && o.dryRun) throw new UsageError('--push と --dry-run は一緒に使えない');
  if (o.from === 'main') throw new UsageError('--from に main は指定できない（main の先にあるブランチを指定する）');
  return o;
}

// ---------------------------------------------------------------------------------------------------------------------
// 版の書き換え（行の中だけを置き換える。改行・字下げには触れない）

const TOP_VERSION = /^(  "version": ")([^"\r\n]*)(")/m;
const LOCK_ROOT_VERSION = /("packages": \{\r?\n    "": \{\r?\n(?:      [^\r\n]*\r?\n)*?      "version": ")([^"\r\n]*)(")/;

function replaceOnce(raw, re, from, to, what) {
  const m = re.exec(raw);
  if (!m) throw new Error(`${what}: version の行が見つからない`);
  if (m[2] !== from) throw new Error(`${what}: version が ${from} でない（${m[2]}）`);
  return raw.slice(0, m.index) + m[1] + to + m[3] + raw.slice(m.index + m[0].length);
}

/** package.json の version（1 か所）を from から to に */
export const bumpPackageJson = (raw, from, to) => replaceOnce(raw, TOP_VERSION, from, to, 'package.json');
/** package-lock.json の version（先頭と packages[""] の 2 か所）を from から to に */
export const bumpPackageLock = (raw, from, to) => replaceOnce(replaceOnce(raw, TOP_VERSION, from, to, 'package-lock.json（先頭）'), LOCK_ROOT_VERSION, from, to, 'package-lock.json（packages[""]）');

// ---------------------------------------------------------------------------------------------------------------------
// 原稿

export const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function notesTemplate(version, date, eol = '\n') {
  return JSON.stringify({ version, date, title: TEMPLATE_TITLE, sections: [{ title: '変わったこと', items: [TEMPLATE_ITEM] }] }, null, 2).replace(/\n/g, eol) + eol;
}

/** 原稿の中身の検査。{ errors, warnings, notes } */
export function checkNotes(text, version, today) {
  const errors = [];
  const warnings = [];
  let notes = null;
  try { notes = JSON.parse(text); } catch (e) { return { errors: [`原稿が JSON として読めない: ${e.message}`], warnings, notes }; }
  if (notes.version !== version) errors.push(`原稿の version が ${version} でない（${notes.version}）`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(notes.date ?? '')) errors.push(`原稿の date が YYYY-MM-DD でない（${notes.date}）`);
  else if (notes.date !== today) warnings.push(`原稿の date が今日（${today}）でない: ${notes.date}`);
  if (!notes.title || notes.title === TEMPLATE_TITLE) errors.push('原稿の title（見出し）が空か雛形のまま');
  if (!Array.isArray(notes.sections) || !notes.sections.length) errors.push('原稿の sections が空');
  else {
    for (const s of notes.sections) {
      if (!s?.title || !Array.isArray(s.items) || !s.items.every((i) => typeof i === 'string' && i)) errors.push(`原稿の節が不正: ${JSON.stringify(s?.title)}`);
      else if (s.items.includes(TEMPLATE_ITEM) || !s.items.length) errors.push(`原稿の節「${s.title}」が空か雛形のまま`);
    }
  }
  return { errors, warnings, notes };
}

// ---------------------------------------------------------------------------------------------------------------------

const EXPECTED_FILES = (version) => ['package.json', 'package-lock.json', `releases/${version}.json`, 'web/release-info.json'];

/**
 * 版上げの本体。--from で main を動かしたあと、0 以外で終わる（前提の失敗・雛形を置いて止まる・書いた後の失敗・例外）ときは、
 * main を動かす前の位置へ戻す（確認前の変更を push しないまま main に置かない）。
 */
export async function main(argv, opts = {}) {
  const state = { restore: null };
  let code;
  try { code = await bump(argv, opts, state); } catch (e) { state.restore?.(); throw e; }
  if (code !== 0) state.restore?.();
  return code;
}

async function bump(argv, { root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), out = (s) => console.log(s), err = (s) => console.error(s), today = localDate() } = {}, state = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    err(`${e.message}\n${USAGE}`);
    return 2;
  }
  if (o.help) { out(USAGE); return 0; }
  const { version } = o;
  const tag = `v${version}`;
  const notesRel = `releases/${version}.json`;
  const notesPath = path.join(root, notesRel);

  const run = (cmd, args, { allowFail = false, inherit = false } = {}) => {
    // この git だけが main を origin に無い位置へ動かしてよい（.githooks/reference-transaction）。npm など git 以外の子には渡さない
    const env = cmd === 'git' ? { ...process.env, PLEIAD_MAIN_UPDATE: '1' } : process.env;
    const r = spawnSync(cmd, args, { cwd: root, env, encoding: 'utf8', stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' && cmd === 'npm' });
    if (r.error) { if (allowFail) return { ok: false, out: '', err: String(r.error.message) }; throw r.error; }
    const raw = String(r.stdout ?? '');
    const res = { ok: r.status === 0, raw, out: raw.trim(), err: String(r.stderr ?? '').trim() };
    if (!res.ok && !allowFail) throw new Error(`${cmd} ${args.join(' ')} が失敗した（exit ${r.status}）${res.err ? `\n${res.err}` : ''}`);
    return res;
  };
  const git = (args, opts) => run('git', args, opts);

  // ---- 前提 ----
  const errors = [];
  const warnings = [];
  const info = [];
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).out;
  if (branch !== 'main') errors.push(`ブランチが main でない（${branch}）。main の上で版を上げる`);
  const status = git(['status', '--porcelain', '--untracked-files=all']).raw.split(/\r?\n/).filter(Boolean);
  const dirty = status.filter((l) => l !== `?? ${notesRel}`);
  if (dirty.length) errors.push(`作業ツリーが clean でない（原稿 ${notesRel} だけ未追跡でよい）:\n    ${dirty.join('\n    ')}`);

  // --from: 統合したブランチを main に早送りする（以降の検査は、早送りした後の main の内容に対して行う）。
  // origin/main を含み、main の先にあるときだけ。dry-run では動かさない。動かしたあとに止まったら main を元の位置へ戻す（wrapper の main）
  let fromOk = false;
  if (o.from) {
    const fromErrors = [];
    if (!o.offline) {
      const f = git(['fetch', 'origin', 'main'], { allowFail: true });
      if (!f.ok) fromErrors.push(`git fetch origin main に失敗した（${f.err}）`);
    }
    const tip = git(['rev-parse', '-q', '--verify', `${o.from}^{commit}`], { allowFail: true });
    if (!tip.ok) fromErrors.push(`--from のブランチ ${o.from} が見つからない`);
    else {
      const isAncestor = (a, b) => git(['merge-base', '--is-ancestor', a, b], { allowFail: true }).ok;
      const mainTip = git(['rev-parse', 'HEAD']).out;
      const hasOrigin = git(['rev-parse', '-q', '--verify', 'refs/remotes/origin/main'], { allowFail: true }).ok;
      if (hasOrigin && !isAncestor('refs/remotes/origin/main', tip.out)) fromErrors.push(`${o.from} が origin/main を含んでいない。origin/main を ${o.from} に取り込んで検証し直してから（main に早送りすると、GitHub の変更が抜ける）`);
      if (!isAncestor(mainTip, tip.out) && !isAncestor(tip.out, mainTip)) fromErrors.push(`${o.from} が main の先にない（main と枝分かれしている）。${o.from} に main を取り込んで検証し直してから`);
      if (!fromErrors.length) {
        fromOk = true;
        const count = Number(git(['rev-list', '--count', `${mainTip}..${tip.out}`]).out);
        if (isAncestor(tip.out, mainTip)) info.push(`--from: ${o.from} は main に入っている（早送りは要らない）`);
        else if (o.dryRun) info.push(`--from: ${o.from}（main の先 ${count} commit）を main に早送りする（dry-run なので動かさない。以降の検査は main の今の内容）`);
        else if (branch === 'main' && !dirty.length) {
          git(['merge', '--ff-only', tip.out]);
          state.restore = () => {
            git(['checkout', '--', '.'], { allowFail: true });
            const r = git(['reset', '--hard', mainTip], { allowFail: true });
            err(r.ok ? `main を ${mainTip.slice(0, 8)} へ戻した（--from で早送りした ${count} commit は ${o.from} に残っている）。` : `main を戻せなかった: ${r.err}。git reset --hard ${mainTip}`);
          };
          info.push(`--from: ${o.from}（${count} commit）を main に早送りした`);
        }
      }
    }
    errors.push(...fromErrors);
  }

  const pkgRaw = fs.readFileSync(path.join(root, 'package.json'), 'utf8');
  const current = JSON.parse(pkgRaw).version;
  const eol = pkgRaw.includes('\r\n') ? '\r\n' : '\n';
  const known = [current];
  for (const f of fs.readdirSync(path.join(root, 'releases')).filter((f) => f.endsWith('.json') && f !== `${version}.json`)) known.push(f.slice(0, -'.json'.length));
  const newest = known.filter((v) => VERSION_RE.test(v)).sort(compareVersions).pop();
  if (compareVersions(version, newest) <= 0) errors.push(`版 ${version} が今までの最新（${newest}）より新しくない`);

  if (git(['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { allowFail: true }).ok) errors.push(`タグ ${tag} がローカルにもう有る`);
  if (!o.offline) {
    const remote = git(['ls-remote', '--tags', 'origin', `refs/tags/${tag}`], { allowFail: true });
    if (!remote.ok) errors.push(`origin のタグを読めない（${remote.err}）。つながらないなら --offline`);
    else if (remote.out) errors.push(`タグ ${tag} が origin にもう有る`);
    const fetch = git(['fetch', 'origin', 'main'], { allowFail: true });
    if (!fetch.ok) errors.push(`git fetch origin main に失敗した（${fetch.err}）`);
    else {
      const behind = Number(git(['rev-list', '--count', 'HEAD..origin/main']).out);
      const ahead = Number(git(['rev-list', '--count', 'origin/main..HEAD']).out);
      if (behind > 0 && !fromOk) errors.push(`main が origin/main より ${behind} commit 遅れている。git pull --ff-only してから`);
      else if (ahead > 0) info.push(`main は origin/main より ${ahead} commit 進んでいる（push するとこれも一緒に送られる）`);
      const ci = run('gh', ['run', 'list', '--workflow', 'test.yml', '--branch', 'main', '--limit', '1', '--json', 'status,conclusion,headSha,url'], { allowFail: true });
      if (ci.ok) {
        try {
          const [r] = JSON.parse(ci.out);
          if (r) {
            const state = r.status === 'completed' ? r.conclusion : r.status;
            (state === 'success' ? info : warnings).push(`origin/main の最新の CI（${String(r.headSha).slice(0, 8)}）: ${state}${state === 'success' ? '' : '（赤い commit の上に版を上げることになる。ci-gate は赤い commit を公開しない）'} ${r.url}`);
          }
        } catch { /* gh の出力が読めなければ知らせない */ }
      }
    }
  }

  // 原稿
  let notesText = null;
  let importNotes = false;
  if (o.notes) {
    if (!fs.existsSync(o.notes)) errors.push(`--notes のファイルが無い: ${o.notes}`);
    else {
      notesText = fs.readFileSync(o.notes, 'utf8');
      importNotes = true;
      if (fs.existsSync(notesPath) && fs.readFileSync(notesPath, 'utf8').replace(/\r\n/g, '\n') !== notesText.replace(/\r\n/g, '\n')) errors.push(`${notesRel} がもう有り、--notes と中身が違う（どちらを使うか決めて、片方を消す）`);
    }
  } else if (fs.existsSync(notesPath)) notesText = fs.readFileSync(notesPath, 'utf8');
  if (notesText !== null) {
    const c = checkNotes(notesText, version, today);
    errors.push(...c.errors);
    warnings.push(...c.warnings);
    o.title = c.notes?.title;
  }

  // 文書の確かめ（#149 公開リファレンス）: 見える機能（エージェント・操作・設定・能力の印）が前の版から変わったのに
  // site/docs が変わっていなければ止める。生成の一覧で足りるなど、変えなくてよい理由は --docs-unchanged に書く
  // （site/tools/docs-features.mjs は遅れて読む。文書の道具を持たない写し（試験の一時リポジトリなど）では飛ばす）
  let docsFeatures = null;
  try { docsFeatures = await import('../site/tools/docs-features.mjs'); } catch { /* 無ければ飛ばす */ }
  if (!docsFeatures) warnings.push('文書の確かめ: site/tools/docs-features.mjs を読めないので飛ばした');
  const prevTag = `v${newest}`;
  if (docsFeatures && git(['rev-parse', '-q', '--verify', `refs/tags/${prevTag}`], { allowFail: true }).ok) {
    const readNow = (rel) => { const p = path.join(root, ...rel.split('/')); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''; };
    const readPrev = (rel) => git(['show', `${prevTag}:${rel}`], { allowFail: true }).out ?? '';
    // エージェントの一覧は agents.mjs を import して取る（タグ側の写しは worktree 内の一時ファイルへ書いて読み、終わったら消す）
    let nowAgents = null, prevAgents = null;
    try {
      nowAgents = await docsFeatures.loadAgentsFromPath(path.join(root, 'core', 'backends', 'agents.mjs'));
      prevAgents = await docsFeatures.loadAgentsFromSource(readPrev('core/backends/agents.mjs'), path.join(root, 'site', 'docs', '.tmp'));
    } catch (e) {
      warnings.push(`文書の確かめ: agents.mjs を読めなかった（${String(e?.message ?? e)}）。機能一覧の比較を飛ばす`);
    }
    if (nowAgents && prevAgents) {
      const rels = [...new Set([...docsFeatures.sourceFiles(prevAgents), ...docsFeatures.sourceFiles(nowAgents)])];
      const prevFiles = {}, nowFiles = {};
      for (const rel of rels) { prevFiles[rel] = readPrev(rel); nowFiles[rel] = readNow(rel); }
      let changed = null;
      try {
        // 能力の印は agent-marks.mjs から import して取る（無い古い版はバックエンドのファイルから読む）
        const tmp = path.join(root, 'site', 'docs', '.tmp');
        const nowMarks = await docsFeatures.loadMarks(readNow, tmp);
        const prevMarks = await docsFeatures.loadMarks(readPrev, tmp);
        changed = docsFeatures.digest(docsFeatures.inventory(nowFiles, nowAgents, nowMarks)).body !== docsFeatures.digest(docsFeatures.inventory(prevFiles, prevAgents, prevMarks)).body;
      }
      catch (e) { warnings.push(`文書の確かめ: 機能一覧を作れなかった（${String(e?.message ?? e)}）。人が確かめて進める`); }
      if (changed === true) {
        const docsChanged = git(['diff', '--name-only', prevTag, 'HEAD', '--', 'site/docs/'], { allowFail: true }).out.length > 0;
        if (docsChanged) info.push('文書の確かめ: 見える機能が変わっている（site/docs も変わっている）');
        else if (o.docsUnchanged) warnings.push(`文書の確かめ: 見える機能が変わっているが site/docs は変わっていない（理由で通した: ${o.docsUnchanged}）`);
        else errors.push(`利用者に見える機能が前の版（${prevTag}）から変わっているのに site/docs が変わっていない。文書を見直すか、生成の一覧で足りるなら --docs-unchanged "理由" を付ける（機能とページの対応表は site/docs/docs-coverage.json、試験は docs-coverage）`);
      } else if (changed === false) info.push(`文書の確かめ: 見える機能は ${prevTag} から変わっていない`);
    }
  } else if (docsFeatures) warnings.push(`文書の確かめ: 前の版のタグ ${prevTag} が無いので飛ばした`);

  for (const line of info) out(`  ${line}`);
  for (const line of warnings) out(`  注意: ${line}`);
  if (errors.length) {
    err(`止めた（何も書いていない）:\n${errors.map((e) => `  - ${e}`).join('\n')}`);
    return 1;
  }
  if (notesText === null) {
    if (o.dryRun) { out(`  ${notesRel} が無い。dry-run でなければ雛形を置いて止まる`); return 0; }
    fs.writeFileSync(notesPath, notesTemplate(version, today, eol));
    out(`${notesRel} に雛形を置いた。見出し（title）と本文（items）を書いてから、同じコマンドをもう一度打つ。`);
    return 3;
  }
  if (o.dryRun) {
    out(`dry-run: 前提は全部通った。実行すると package.json・package-lock.json を ${current} → ${version} にし、${notesRel}${importNotes ? ' を取り込み' : ' を使い'}、release:prepare・原稿の検査${o.skipChecks ? '' : '・速い確認'}の後に commit とタグ ${tag} を作る${o.push ? '（push まで）' : '（push はしない）'}。`);
    return 0;
  }

  // ---- 書く ----
  const tracked = ['package.json', 'package-lock.json', 'web/release-info.json'];
  const rollback = () => {
    git(['checkout', '--', ...tracked], { allowFail: true });
    if (importNotes) fs.rmSync(notesPath, { force: true });
    err('版と生成物を元に戻した。');
  };
  try {
    if (importNotes) fs.writeFileSync(notesPath, notesText);
    fs.writeFileSync(path.join(root, 'package.json'), bumpPackageJson(pkgRaw, current, version));
    const lockPath = path.join(root, 'package-lock.json');
    fs.writeFileSync(lockPath, bumpPackageLock(fs.readFileSync(lockPath, 'utf8'), current, version));
    for (const [f, get] of [['package.json', (j) => j.version], ['package-lock.json', (j) => j.version], ['package-lock.json（packages[""]）', (j) => j.packages[''].version]]) {
      const j = JSON.parse(fs.readFileSync(path.join(root, f.startsWith('package-lock') ? 'package-lock.json' : f), 'utf8'));
      if (get(j) !== version) throw new Error(`${f} の version が ${version} にならなかった`);
    }
    out(`版: ${current} → ${version}（package.json 1 か所・package-lock.json 2 か所）`);

    out('npm run release:prepare');
    run('npm', ['run', 'release:prepare'], { inherit: true });
    out('node scripts/release-info.mjs --require-new-notes');
    run(process.execPath, ['scripts/release-info.mjs', '--require-new-notes'], { inherit: true });
    if (!o.skipChecks && fs.existsSync(path.join(root, 'tests/run.mjs'))) {
      out('node tests/run.mjs release-ci-gate（速い確認。手元の npm test 全部は走らせない。CI の結果を ci-gate が読む）');
      run(process.execPath, ['tests/run.mjs', 'release-ci-gate'], { inherit: true });
    }
    const changed = git(['status', '--porcelain', '--untracked-files=all']).raw.split(/\r?\n/).filter(Boolean).map((l) => l.slice(3));
    const stray = changed.filter((f) => !EXPECTED_FILES(version).includes(f));
    if (stray.length) throw new Error(`想定外のファイルが変わっている: ${stray.join(', ')}`);
  } catch (e) {
    err(`失敗: ${e.message}`);
    rollback();
    return 1;
  }

  // ---- commit とタグ ----
  // ここから先は commit・タグ・push。失敗しても main は戻さない（版の書き換えを作業ツリーに残す・できた commit を捨てない）
  state.restore = null;
  const subject = o.subject ?? `${version}: ${o.title}`;
  const message = [subject, ...(o.trailers.length ? ['', ...o.trailers] : [])].join('\n') + '\n';
  const msgFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'release-bump-')), 'message.txt');
  fs.writeFileSync(msgFile, message);
  try {
    git(['add', '--', ...EXPECTED_FILES(version)]);
    git(['commit', '-F', msgFile]);
  } catch (e) {
    err(`commit に失敗した: ${e.message}\n版と生成物は作業ツリーに残してある（直してから git commit。やり直すなら git checkout -- ${tracked.join(' ')}）${o.from ? `\nmain は --from で ${o.from} まで早送り済み（やめるなら git reset --hard origin/main）` : ''}`);
    return 1;
  } finally { fs.rmSync(path.dirname(msgFile), { recursive: true, force: true }); }
  git(['tag', tag]);
  const sha = git(['rev-parse', '--short=8', 'HEAD']).out;
  out(`できた: commit ${sha} とタグ ${tag}`);

  const pushCmd = `git push --atomic origin main ${tag}`;
  if (o.push) {
    out(pushCmd);
    const r = git(['push', '--atomic', 'origin', 'main', tag], { allowFail: true, inherit: true });
    if (!r.ok) { err(`push に失敗した。commit とタグはローカルに残っている。直してから ${pushCmd}`); return 1; }
    out(`送った。Evaluation release が同じ commit の CI の結果を待って公開する。見る: gh run list -w evaluation-release.yml -L 3`);
  } else {
    // push しないで終わると、main に origin に無い commit（版の commit・--from で入れた commit）が残る。別の会話が main から worktree を切ると
    // 確認前の変更が混ざるので、置きっぱなしにしないよう大きく知らせる
    const hasOrigin = git(['rev-parse', '-q', '--verify', 'refs/remotes/origin/main'], { allowFail: true }).ok;
    const ahead = hasOrigin ? git(['rev-list', '--count', 'refs/remotes/origin/main..HEAD']).out : '?';
    out([
      '',
      '!!!! まだ push していない !!!!',
      `main は origin/main より ${ahead} commit 進んでいる（版の commit とタグ ${tag}${o.from ? `、--from で入れた ${o.from} の commit` : ''} が手元にだけ有る）。`,
      'このまま置かない。別の会話が main から worktree を切ると、push していない変更が混ざる。',
      `  送る:   ${pushCmd}`,
      `  やめる: git tag -d ${tag} && git reset --hard origin/main`,
      '（main とタグが一緒に通るか一緒に落ちる。送ると Evaluation release が起動し、CI の結果を待って公開する）',
    ].join('\n'));
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
