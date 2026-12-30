// 版上げを 1 本で行う: 版の書き換え → 原稿 → release:prepare → 原稿の検査 → 速い確認 → commit → タグ（→ --push のとき push）。
//
//   node scripts/release-bump.mjs <version> [--stable] [--notes <file>] [--subject <text>] [--trailer <text>]… [--push] [--dry-run] [--offline] [--skip-checks] [--consume-notes-fragments]
//   npm run release:bump -- <version> …
//
//   <version>         出す版（正式版 0.12.0 は --stable を付ける / α の 0.12.1-alpha.1。先頭の v・alpha-v は付けても付けなくてもよい）。版は人が決める。このスクリプトは決めない
//                     先行版（X.Y.Z-beta.N）は main から Evaluation release をタグなしで手動実行するので、ここでは打てない（docs/desktop-releases.md）
//   --stable         人から正式版の指示があるときに X.Y.Z と一緒に指定する。正式版は --stable が無いと打てない
//   --notes <file>    原稿の JSON を releases/<version>.json に取り込む。無ければ releases/<version>.json を使う。
//                     どちらも無いときは雛形を置いて止める（書いてから、同じコマンドをもう一度）
//   --subject <text>  commit の 1 行目。既定は `<version>: <原稿の見出し>`
//   --trailer <text>  commit の末尾に足す行（`Co-Authored-By: …`）。何回でも
//   --push            release/<version> の先頭から版の commit とタグを一緒に送る。
//                     （既定で push しないのは、タグの push が公開を始める最後の人の判断だから。docs/decisions/release-authorization.md）
//   --dry-run         前提の検査だけ（何も書かない・commit しない・push しない）
//   --offline         origin を見ない（fetch・タグの重複を飛ばす）。一時の clone での練習や試験用
//   --skip-checks     速い確認（tests/run.mjs release-ci-gate）を飛ばす
//   --docs-unchanged <理由>  見える機能が前の版から変わったのに site/docs が変わっていないときの逃げ道。
//                     生成の一覧で足りるなど、ページを変えなくてよい理由を書くと通る（理由は出力に残る）
//
// α（X.Y.Z-alpha.N。docs/desktop-releases.md）: 統合ブランチ（integ/*）の上で版を上げ、タグ alpha-v<version> を作る。
//   X.Y.Z は今までの β・安定版の X.Y.Z より新しくする（PATCH を 1 つ上げる）。--stable は使わない。統合ブランチは origin/main を
//   含み、origin/<ブランチ> より遅れていないこと。--push は `git push --atomic origin <ブランチ> alpha-v<version>` の後に、
//   `gh workflow run evaluation-release.yml --ref main -f tag=alpha-v<version>` で公開を起こす（alpha-v のタグの push では起きない）。
//   main の CI と文書の確かめは飛ばす（公開の CI が全部のテストを回す。α は site に出さない。文書は統合後の β で確かめる）。
//   代わりに scripts/release-alpha-guard.mjs で、形式の番号（DATA_SCHEMA・PROTOCOL_VERSION・IPC_RANGE）が origin/main を超えないこと
//   （超えたら止める。形式を上げる変更は先に main へ入れる）、GitHub の ruleset が alpha-v* のタグと integ/* のブランチを守っていること
//   （gh api で読む。無ければ止める）を確かめ、α の Release が 30 件を超えたら注意を出す。--push は --offline と一緒に使えない
//
// 前提: ブランチが release/<version>（α は integ/*）・作業ツリーが clean（原稿 releases/<version>.json だけ未追跡でよい）・origin より遅れていない・
// 版が今までのどれより新しい・タグ v<version>（α は alpha-v<version>）がローカルにも origin にも無い。1 つでも外れたら何も書かずに止まる。
// 書いた後に失敗したら、版と生成物は元に戻す。CRLF のファイルは CRLF のまま保つ（1 行ずつの書き換えで、改行には触れない）。
// 公開時に全統合試験を実行する（docs/desktop-releases.md）。
// 終了コード: 0 できた / 1 前提か手順が失敗 / 2 引数が不正 / 3 原稿の雛形を置いた（書いてからもう一度）
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareVersions } from './release-info.mjs';
import { BETA_BASE_FILE, betaBaseAfterStable, betaBaseText, readBetaBase, bumpPackageJson, bumpPackageLock, releaseBumpFiles, releaseCommitParent } from './release-files.mjs';
import { formatErrors, protectionErrors, loadRulesets, alphaReleaseCountWarning } from './release-alpha-guard.mjs';
import releaseChannel from '../desktop/release-channel.cjs';
import { listFragmentFiles, readFragments } from './release-notes-fragments.mjs';

export const VERSION_RE = /^\d+\.\d+\.\d+(?:-(?:beta|alpha)\.\d+)?$/;
export const TEMPLATE_TITLE = '（見出しを書く）';
export const TEMPLATE_ITEM = '（利用者に見える変更を書く）';
/** α を出せるブランチ（統合ブランチ）。公開の CI も同じ形（origin/integ/*）を確かめる */
export const ALPHA_BRANCH_RE = /^integ\//;
/** α の版の X.Y.Z は、今までの β・安定版の X.Y.Z より新しくする（α の利用者が後の β を受け取り、統合後の β がどの α より新しくなるように） */
export function alphaCoreError(version, known) {
  const core = (v) => v.replace(/-.*$/, '');
  const base = known.filter((v) => VERSION_RE.test(v) && releaseChannel.releaseKind(v) !== 'alpha').sort(compareVersions).pop();
  if (!base || compareVersions(core(version), core(base)) > 0) return null;
  const [major, minor, patch] = core(base).split('.').map(Number);
  return `α の版 ${version} の X.Y.Z が今までの β・安定版の最新（${base}）より新しくない。PATCH を上げる（例 ${major}.${minor}.${patch + 1}-alpha.1）`;
}

const USAGE = `usage: node scripts/release-bump.mjs <version> [--stable] [--notes <file>] [--subject <text>] [--trailer <text>]… [--push] [--dry-run] [--offline] [--skip-checks] [--consume-notes-fragments] [--docs-unchanged <理由>]
  --push-existing  作成済みの正式版の commit とタグを送る。版番号と --stable だけを一緒に指定する。
  --stable  人から正式版の指示があるときに X.Y.Z と一緒に指定する。先行版 X.Y.Z-beta.N は main からタグなしで手動実行するので打てない。
  --consume-notes-fragments  releases/unreleased/*.json を版の commit で消す（正式版の版の commit で使う）。
  α         X.Y.Z-alpha.N を統合ブランチ（integ/*）の上で打つ。タグは alpha-v<version>、--push で公開まで起こす（--stable は付けない）。`;

export class UsageError extends Error {}

export function parseArgs(argv) {
  const o = { version: null, stable: false, notes: null, subject: null, trailers: [], push: false, dryRun: false, offline: false, skipChecks: false, consumeNotesFragments: false, docsUnchanged: null, help: false };
  const need = (i, key) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new UsageError(`${key} に値が無い`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--stable': o.stable = true; break;
      case '--notes': o.notes = need(i, a); i++; break;
      case '--subject': o.subject = need(i, a); i++; break;
      case '--trailer': o.trailers.push(need(i, a)); i++; break;
      case '--push-existing': o.pushExisting = true; break;
      case '--push': o.push = true; break;
      case '--dry-run': o.dryRun = true; break;
      case '--offline': o.offline = true; break;
      case '--skip-checks': o.skipChecks = true; break;
      case '--consume-notes-fragments': o.consumeNotesFragments = true; break;
      case '--docs-unchanged': o.docsUnchanged = need(i, a); i++; break;
      case '--help': case '-h': o.help = true; break;
      default:
        if (a.startsWith('-')) throw new UsageError(`知らないオプション: ${a}`);
        if (o.version !== null) throw new UsageError(`版が 2 つ指定されている: ${o.version} と ${a}`);
        o.version = a.replace(/^(?:alpha-)?v/, '');
    }
  }
  if (o.help) return o;
  if (o.version === null) throw new UsageError('版を指定する（例 0.12.0-beta.10）。版は人が決める');
  if (!VERSION_RE.test(o.version)) throw new UsageError(`版の形が違う: ${o.version}（X.Y.Z・X.Y.Z-beta.N・X.Y.Z-alpha.N）`);
  o.kind = releaseChannel.releaseKind(o.version);
  if (o.kind === 'beta') throw new UsageError(`先行版 ${o.version} は main からタグなしで手動実行する（Evaluation release）。手で打たない。正式版は X.Y.Z に --stable を付ける`);
  if (o.kind === 'alpha' && o.stable) throw new UsageError('α には --stable を付けない');
  if (o.kind === 'stable' && !o.stable) throw new UsageError(`正式版 ${o.version} には --stable を付ける（先行版は main からタグなしで手動実行する）`);
  if (o.kind === 'alpha' && o.consumeNotesFragments) throw new UsageError('α に --consume-notes-fragments は使わない');
  if (o.pushExisting && (o.kind !== 'stable' || argv.length !== 3)) throw new UsageError('--push-existing には正式版の版番号と --stable だけを指定する');
  if (o.push && o.dryRun) throw new UsageError('--push と --dry-run は一緒に使えない');
  if (o.push && o.offline) throw new UsageError('--push は --offline と一緒に使えない');
  return o;
}

// ---------------------------------------------------------------------------------------------------------------------
// 版の書き換え（行の中だけを置き換える。改行・字下げには触れない）

// 版の行の書き換え（bumpPackageJson・bumpPackageLock）は release-files.mjs。先行版のビルドの印付け（release-version.mjs）と共用する
export { bumpPackageJson, bumpPackageLock };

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

export async function main(argv, { root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), out = (s) => console.log(s), err = (s) => console.error(s), today = localDate() } = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    err(`${e.message}\n${USAGE}`);
    return 2;
  }
  if (o.help) { out(USAGE); return 0; }
  const { version } = o;
  const alpha = o.kind === 'alpha';
  const tag = releaseChannel.releaseTag(version);
  const notesRel = `releases/${version}.json`;
  const notesPath = path.join(root, notesRel);

  const run = (cmd, args, { allowFail = false, inherit = false } = {}) => {
    const r = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' && cmd === 'npm' });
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
  const fragmentFiles = o.consumeNotesFragments ? listFragmentFiles(root) : [];
  if (o.consumeNotesFragments) {
    const r = readFragments(root);
    errors.push(...r.errors);
    if (fragmentFiles.length) info.push(`リリースノート断片: ${fragmentFiles.length} 件を版の commit で消す`);
  }
  const baseFiles = !alpha && fs.existsSync(path.join(root, BETA_BASE_FILE)) ? [BETA_BASE_FILE] : [];
  const releaseFiles = [...releaseBumpFiles(version), ...baseFiles, ...fragmentFiles];
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).out;
  if (alpha) {
    if (!ALPHA_BRANCH_RE.test(branch)) errors.push(`α は統合ブランチ（integ/*）の上で版を上げる（今は ${branch}）。main・β の流れには α を入れない`);
  } else if (branch !== `release/${version}`) errors.push(`正式版 ${version} は release/${version} の上で版を上げる（今は ${branch}）`);
  const status = git(['status', '--porcelain', '--untracked-files=all']).raw.split(/\r?\n/).filter(Boolean);
  const dirty = status.filter((l) => l !== `?? ${notesRel}`);
  if (dirty.length) errors.push(`作業ツリーが clean でない（原稿 ${notesRel} だけ未追跡でよい）:\n    ${dirty.join('\n    ')}`);

  const retry = `node scripts/release-bump.mjs ${version}${o.stable ? ' --stable' : ''} --push-existing`;
  const atOrigin = ref => {
    const remote = git(['ls-remote', '--exit-code', 'origin', 'refs/heads/' + branch], { allowFail: true });
    return remote.ok && remote.out.split(/\s/)[0] === git(['rev-parse', ref]).out;
  };
  const send = () => {
    if (!atOrigin('HEAD^')) { err('版上げの親が origin/' + branch + ' の先頭と一致しない'); return 1; }
    out(`git push --atomic origin ${branch} ${tag}`);
    const r = git(['push', '--atomic', 'origin', branch, tag], { allowFail: true, inherit: true });
    if (!r.ok) { err(`push に失敗した。commit とタグはローカルに残っている。直してから ${retry}`); return 1; }
    out('送った。Evaluation release が全統合試験に合格してから公開する。見る: gh run list -w evaluation-release.yml -L 3');
    return 0;
  };
  if (o.pushExisting) {
    const head = git(['rev-parse', 'HEAD']).out;
    const tagged = git(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], { allowFail: true });
    const release = releaseCommitParent(head, root);
    if (errors.length || status.length || tagged.out !== head || !release?.files.includes('package.json')
      || JSON.parse(git(['show', 'HEAD:package.json']).out).version !== version) {
      err('作業ツリーが clean で、指定した正式版ブランチの先頭がタグと同じ版上げの commit のときだけ送れる');
      return 1;
    }
    return send();
  }

  const pkgRaw = fs.readFileSync(path.join(root, 'package.json'), 'utf8');
  const current = JSON.parse(pkgRaw).version;
  const eol = pkgRaw.includes('\r\n') ? '\r\n' : '\n';
  const known = [current];
  for (const f of fs.readdirSync(path.join(root, 'releases')).filter((f) => f.endsWith('.json') && f !== `${version}.json`)) known.push(f.slice(0, -'.json'.length));
  const newest = known.filter((v) => VERSION_RE.test(v)).sort(compareVersions).pop();
  if (compareVersions(version, newest) <= 0) errors.push(`版 ${version} が今までの最新（${newest}）より新しくない`);
  if (alpha) { const e = alphaCoreError(version, known); if (e) errors.push(e); }

  if (git(['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { allowFail: true }).ok) errors.push(`タグ ${tag} がローカルにもう有る`);
  if (!o.offline) {
    const remote = git(['ls-remote', '--tags', 'origin', `refs/tags/${tag}`], { allowFail: true });
    if (!remote.ok) errors.push(`origin のタグを読めない（${remote.err}）。つながらないなら --offline`);
    else if (remote.out) errors.push(`タグ ${tag} が origin にもう有る`);
    const fetch = git(['fetch', 'origin', 'main'], { allowFail: true });
    if (!fetch.ok) errors.push(`git fetch origin main に失敗した（${fetch.err}）`);
    else if (alpha) {
      // α: 統合ブランチは origin/main を含み（main の直しと版の番号を見落とさない）、origin/<ブランチ> より遅れていない。
      // 公開時は統合ブランチ上のタグの commit を検査する。
      if (!git(['merge-base', '--is-ancestor', 'refs/remotes/origin/main', 'HEAD'], { allowFail: true }).ok) errors.push(`${branch} が origin/main を含んでいない。origin/main を ${branch} に取り込んで検証し直してから（main の直しが α に抜け、main の最新の β も版の番号から見落とす）`);
      const f = git(['fetch', 'origin', branch], { allowFail: true });
      if (!f.ok) errors.push(`origin に ${branch} が無いか読めない（${f.err}）。統合ブランチを origin に置いてから α を出す`);
      else {
        const behind = Number(git(['rev-list', '--count', `HEAD..refs/remotes/origin/${branch}`]).out);
        const ahead = Number(git(['rev-list', '--count', `refs/remotes/origin/${branch}..HEAD`]).out);
        if (behind > 0) errors.push(`${branch} が origin/${branch} より ${behind} commit 遅れている。git pull --ff-only してから`);
        else if (ahead > 0) info.push(`${branch} は origin/${branch} より ${ahead} commit 進んでいる（push するとこれも一緒に送られる）`);
      }
      // 形式の番号（DATA_SCHEMA・PROTOCOL_VERSION・IPC_RANGE）が main より上なら止める。公開の CI の source ジョブも同じものを確かめる
      const formatErr = formatErrors((side, file) => {
        const r = git(['show', `${side === 'head' ? 'HEAD' : 'refs/remotes/origin/main'}:${file}`], { allowFail: true });
        return r.ok ? r.raw : null;
      });
      if (formatErr.length) errors.push(...formatErr);
      else info.push('形式の番号（DATA_SCHEMA・PROTOCOL_VERSION・IPC_RANGE）は origin/main を超えていない');
      // GitHub の守り（alpha-v* のタグ・integ/* のブランチの ruleset）と、α の Release の数
      const origin = git(['remote', 'get-url', 'origin'], { allowFail: true });
      const repo = origin.ok ? githubRepoOf(origin.out) : null;
      if (repo) {
        const getJson = (p) => {
          const r = run('gh', ['api', p], { allowFail: true });
          if (!r.ok) throw new Error(r.err || `gh api ${p} が失敗した`);
          return JSON.parse(r.out);
        };
        try {
          const missing = protectionErrors(await loadRulesets(getJson, repo), { tag: `refs/tags/${tag}`, branch: `refs/heads/${branch}` });
          if (missing.length) errors.push(...missing);
          else info.push('GitHub の守り: alpha-v* のタグと integ/* のブランチを ruleset が守っている');
        } catch (e) { errors.push(`GitHub の守りを読めない（${e.message}）。守りを確かめられないので α を出さない`); }
        const releases = run('gh', ['api', '--paginate', `repos/${repo}/releases?per_page=100`, '--jq', '.[].tag_name'], { allowFail: true });
        if (!releases.ok) warnings.push(`α の Release の数を読めなかった（${releases.err}）`);
        else { const w = alphaReleaseCountWarning(releases.out.split(/\r?\n/).filter(Boolean)); if (w) warnings.push(w); }
      } else info.push('origin が GitHub でないので、GitHub の守りの確かめは飛ばす（公開も起こさない）');
      info.push('α の公開時はタグの commit で全統合試験を実行する');
    } else if (!atOrigin('HEAD')) errors.push(`origin/${branch} の先頭と一致しない。最新の版でやり直す`);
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
  // α は飛ばす（site に出さない。文書は統合後の β で確かめる）。β・安定版は前の β・安定版のタグと比べる（α のタグは統合ブランチの物なので使わない）
  let docsFeatures = null;
  if (alpha) info.push('文書の確かめ: α は飛ばす（site に出さない。統合後の β で確かめる）');
  else {
    try { docsFeatures = await import('../site/tools/docs-features.mjs'); } catch { /* 無ければ飛ばす */ }
    if (!docsFeatures) warnings.push('文書の確かめ: site/tools/docs-features.mjs を読めないので飛ばした');
  }
  const prevRelease = known.filter((v) => VERSION_RE.test(v) && releaseChannel.releaseKind(v) !== 'alpha').sort(compareVersions).pop();
  const prevTag = prevRelease ? releaseChannel.releaseTag(prevRelease) : null;
  if (docsFeatures && prevTag && git(['rev-parse', '-q', '--verify', `refs/tags/${prevTag}`], { allowFail: true }).ok) {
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
  } else if (docsFeatures) warnings.push(`文書の確かめ: 前の版のタグ ${prevTag ?? '（β・安定版の原稿が無い）'} が無いので飛ばした`);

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
  const tracked = ['package.json', 'package-lock.json', 'web/release-info.json', 'web/release-info-full.json', ...baseFiles, ...fragmentFiles];
  const rollback = () => {
    git(['checkout', '--', ...tracked], { allowFail: true });
    if (importNotes) fs.rmSync(notesPath, { force: true });
    err('版と生成物を元に戻した。');
  };
  try {
    if (importNotes) fs.writeFileSync(notesPath, notesText);
    for (const rel of fragmentFiles) fs.rmSync(path.join(root, ...rel.split('/')), { force: true });
    fs.writeFileSync(path.join(root, 'package.json'), bumpPackageJson(pkgRaw, current, version));
    const lockPath = path.join(root, 'package-lock.json');
    fs.writeFileSync(lockPath, bumpPackageLock(fs.readFileSync(lockPath, 'utf8'), current, version));
    for (const [f, get] of [['package.json', (j) => j.version], ['package-lock.json', (j) => j.version], ['package-lock.json（packages[""]）', (j) => j.packages[''].version]]) {
      const j = JSON.parse(fs.readFileSync(path.join(root, f.startsWith('package-lock') ? 'package-lock.json' : f), 'utf8'));
      if (get(j) !== version) throw new Error(`${f} の version が ${version} にならなかった`);
    }
    out(`版: ${current} → ${version}（package.json 1 か所・package-lock.json 2 か所）`);

    if (baseFiles.length) fs.writeFileSync(path.join(root, BETA_BASE_FILE), betaBaseText(betaBaseAfterStable(version, readBetaBase(root))));
    out('npm run release:prepare');
    run('npm', ['run', 'release:prepare'], { inherit: true });
    out('node scripts/release-info.mjs --require-new-notes');
    run(process.execPath, ['scripts/release-info.mjs', '--require-new-notes'], { inherit: true });
    if (!o.skipChecks && fs.existsSync(path.join(root, 'tests/run.mjs'))) {
      out('node tests/run.mjs release-ci-gate（速い確認。手元の npm test 全部は走らせない。公開時に全統合試験を実行する）');
      run(process.execPath, ['tests/run.mjs', 'release-ci-gate'], { inherit: true });
    }
    const changed = git(['status', '--porcelain', '--untracked-files=all']).raw.split(/\r?\n/).filter(Boolean).map((l) => l.slice(3));
    const stray = changed.filter((f) => !releaseFiles.includes(f));
    if (stray.length) throw new Error(`想定外のファイルが変わっている: ${stray.join(', ')}`);
  } catch (e) {
    err(`失敗: ${e.message}`);
    rollback();
    return 1;
  }

  // ---- commit とタグ ----
  const subject = o.subject ?? `${version}: ${o.title}`;
  const message = [subject, ...(o.trailers.length ? ['', ...o.trailers] : [])].join('\n') + '\n';
  const msgFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'release-bump-')), 'message.txt');
  fs.writeFileSync(msgFile, message);
  try {
    git(['add', '--', ...releaseFiles]);
    git(['commit', '-F', msgFile]);
  } catch (e) {
    err(`commit に失敗した: ${e.message}\n版と生成物は作業ツリーに残してある（直してから git commit。やり直すなら git checkout -- ${tracked.join(' ')}）`);
    return 1;
  } finally { fs.rmSync(path.dirname(msgFile), { recursive: true, force: true }); }
  git(['tag', tag]);
  const sha = git(['rev-parse', '--short=8', 'HEAD']).out;
  out(`できた: commit ${sha} とタグ ${tag}`);

  if (alpha) return pushAlpha({ o, git, run, out, err, branch, tag });
  if (o.push) return send();
  out(`まだ push していない。${branch} とタグを確認してから送る: ${retry}`);
  return 0;
}

/** origin の GitHub のリポジトリ（owner/repo）。GitHub でなければ null（一時の bare リポジトリの試験では公開を起こさない） */
export function githubRepoOf(url) {
  const m = /github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(String(url ?? '').trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/**
 * α の push と公開の起動。alpha-v のタグの push では Evaluation release が起きない（push の起動は v[0-9]* のタグだけ）ので、
 * 統合ブランチとタグを一緒に送ったあと、main のワークフローを tag を渡して起こす（docs/desktop-releases.md）
 */
function pushAlpha({ o, git, run, out, err, branch, tag }) {
  const pushCmd = `git push --atomic origin ${branch} ${tag}`;
  const origin = git(['remote', 'get-url', 'origin'], { allowFail: true });
  const repo = origin.ok ? githubRepoOf(origin.out) : null;
  const dispatchArgs = ['workflow', 'run', 'evaluation-release.yml', '--ref', 'main', '-f', `tag=${tag}`, ...(repo ? ['--repo', repo] : [])];
  const dispatchCmd = `gh ${dispatchArgs.join(' ')}`;
  if (!o.push) {
    out([
      '',
      '!!!! まだ push していない !!!!',
      `${branch} に版の commit とタグ ${tag} が手元にだけ有る。`,
      `  送る:   ${pushCmd}`,
      `  公開:   ${dispatchCmd}（送った後。alpha-v のタグの push だけでは公開は起きない）`,
      `  やめる: git tag -d ${tag} && git reset --hard origin/${branch}`,
    ].join('\n'));
    return 0;
  }
  out(pushCmd);
  const r = git(['push', '--atomic', 'origin', branch, tag], { allowFail: true, inherit: true });
  if (!r.ok) { err(`push に失敗した。commit とタグはローカルに残っている。直してから ${pushCmd}`); return 1; }
  if (!repo) { err(`送った。origin が GitHub でないので公開は起こしていない。起こすなら: ${dispatchCmd}`); return 1; }
  out(dispatchCmd);
  const d = run('gh', dispatchArgs, { allowFail: true, inherit: true });
  if (!d.ok) { err(`送ったが、公開を起こせなかった（${d.err || 'gh が失敗した'}）。直してから ${dispatchCmd}`); return 1; }
  out(`送って公開を起こした。Evaluation release が ${tag} の全部のテストを回してから α として公開する。見る: gh run list -w evaluation-release.yml -L 3`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
