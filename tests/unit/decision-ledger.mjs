import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPages, legalLimits, legalSpec, pages, rules } from '../../scripts/lint-legal-pages.mjs';

export const name = 'decision-ledger';
export const title = '決定と仕様の台帳を現在のツリーと Git の履歴で検査する';

const root = fileURLToPath(new URL('../../', import.meta.url));
const lint = join(root, 'scripts/lint-decisions.mjs');
const policyFile = 'docs/decision-areas.json';
const limitFile = 'docs/decision-limits.json';
const schemaFile = 'docs/decision-frontmatter.schema.json';
const record = 'docs/decisions/source.md';
const spec = 'docs/specs/host.md';
const legacyDir = ['docs', 'adr'].join('/');
const legacyNumber = 'ADR ' + '0001';
const decision = [
  '---', 'title: 編集元を一つにする', 'area: host', 'paths: [core/main.mjs]',
  'enforced_by: {reason: "別々に管理する必要があるかは運用担当が判断する。"}', '---', '## 決定', '', '編集元を一つにする。',
  '', '## 理由', '', '更新を配布先に届ける。', '', '## 守り方', '',
  '[編集元](../../core/main.mjs) を変更するときは運用担当が確認する。', '',
].join('\n');
const specification = '---\ntitle: ホストの仕様\npaths: [core/]\n---\n## 動作\n\n' +
  'ホストは `core/main.mjs` を起動する。\n';
// 超えたときに示す上げる先: 仕様は 2.5% を足して 100 バイト単位に切り上げ、決定は +2
const raisedSpecBytes = source => Math.ceil(Buffer.byteLength(source) * 41 / 4000) * 100;

export default function (t) {
  const temporary = join(root, 'temporary');
  mkdirSync(temporary, { recursive: true });
  const cwd = mkdtempSync(join(temporary, 'decision-ledger-'));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  function write(file, contents) {
    const path = join(cwd, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
  function commit(message) {
    git('add', '-A');
    git('commit', '-m', message);
    return git('rev-parse', 'HEAD');
  }
  const policy = { areas: { host: ['core/'], repository: ['tests/', 'docs/', 'scripts/'] }, allowedMarkdown: [] };
  const limits = {
    host: { decisions: 0, specBytes: 0 },
    repository: { decisions: 0, specBytes: 0 },
  };
  const writePolicy = () => write(policyFile, JSON.stringify(policy));
  const writeLimits = () => write(limitFile, JSON.stringify(limits));
  const updateLimits = (decisions, specSource) => {
    limits.host = { decisions, specBytes: Buffer.byteLength(specSource) };
    writeLimits();
  };
  function runLint(args, script = lint) {
    return spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
  }
  function expect(label, problem, ...args) {
    const result = runLint(args);
    const diagnostic = result.stderr || result.stdout || String(result.error);
    const expected = Array.isArray(problem) ? problem : [problem];
    t.ok(label, problem ? result.status === 1 && expected.every(text => diagnostic.includes(text)) : result.status === 0, diagnostic);
  }

  try {
    git('init', '-b', 'main');
    git('config', 'user.name', 'Ledger Fixture');
    git('config', 'user.email', 'ledger@localhost');
    git('config', 'core.hooksPath', '.git/no-hooks');
    git('config', 'commit.gpgsign', 'false');
    writePolicy();
    writeLimits();
    copyFileSync(join(root, schemaFile), join(cwd, schemaFile));
    write('core/main.mjs', 'export {};\n');
    write('tests/unit/check.mjs', 'export {};\n');
    write(legacyDir + '/0001-old.md', '# 旧記録\n');
    const base = commit('Before the ledger');
    write(record, decision);
    write(spec, specification);
    updateLimits(1, specification);
    expect('整った決定と分野ごとの仕様を受理する', null);
    write('tests/unit/check.mjs', 'export const note = "' + legacyNumber + '";\n');
    expect('コードに旧番号が入るとファイルと行を出して落ちる', 'tests/unit/check.mjs:1: legacy ADR reference is banned');
    write('tests/unit/check.mjs', 'export {};\n');
    expect('コードに旧番号が無ければ通る', null);
    for (const [label, text, message] of [
      ['前置き無し', decision.replace(/^---\n/, ''), 'expected YAML frontmatter'],
      ['重複した項目', decision.replace('area: host', 'area: host\narea: host'), 'Map keys must be unique'],
      ['廃止した状態項目', decision.replace('area: host', 'area: host\nstatus: active'), 'additional properties'],
      ['空の人手確認理由', decision.replace(/enforced_by:.*/, 'enforced_by: {reason: " "}'), 'frontmatter'],
      ['試験のパスの配列', decision.replace(/enforced_by:.*/, 'enforced_by: [tests/unit/check.mjs]'), 'frontmatter: data/enforced_by must be object'],
      ['人手確認理由以外の項目', decision.replace(/enforced_by:.*/, 'enforced_by: {reason: "目視が要る。", test: tests/unit/check.mjs}'), 'additional properties'],
      ['別分野の範囲', decision.replace('core/main.mjs', 'tests/unit/check.mjs'), 'include a path in area'],
      ['無いコード', decision.replace('core/main.mjs', 'core/missing.mjs'), 'missing or invalid paths'],
      ['空の節', decision.replace('更新を配布先に届ける。', ''), 'non-empty sections'],
      ['余分な節', decision + '\n### 追加\n本文\n', 'non-empty sections'],
      ['引用内の余分な節', decision + '\n> ### 追加\n> 本文\n', 'non-empty sections'],
      ['余分な行', decision + '追加\n'.repeat(35), 'decision exceeds 35 lines'],
      ['末尾の余分な空行', decision + '\n'.repeat(35), 'decision exceeds 35 lines'],
      ['長さ超過', decision + '長'.repeat(600), '1600 UTF-8 bytes'],
      ['リンク先の消失', decision.replace('../../core/main.mjs', '../../core/gone.mjs'), 'missing local link'],
      ['リポジトリ内のパスの消失', decision + '\ncore/gone.mjs を使う。\n', 'missing repository path'],
      ['参照リンク先の消失', decision + '\n[試験]: ../../tests/gone.mjs\n', 'missing local link'],
      ['旧番号への参照', decision + '\n' + legacyNumber + ' を参照。\n', 'legacy ADR references'],
      ['旧文書へのリンク', decision + '\n[以前の経緯](../adr/0001-old.md) を参照。\n', 'legacy ADR references'],
    ]) {
      write(record, text);
      expect(label + 'を拒否する', message);
    }
    write(record, decision);
    expect('人の判断を要する理由を受理する', null);
    write('docs/decisions/another.md', decision);
    expect('同じ分野の件数超過には余裕を足した差し替え行と trailer を出す', [
      'decisions 2 exceeds the limit 1',
      `  "host": { "decisions": 4, "specBytes": ${Buffer.byteLength(specification)} },`,
      '\nDecision: policy/limits edit\nWhy: <reason for this change>',
    ]);
    limits.host = { decisions: 1, specBytes: Buffer.byteLength(specification) + 100 };
    writeLimits();
    expect('超えた項目だけ上げ、余裕のある仕様の上限は下げずに案内する', [
      'decisions 2 exceeds the limit 1',
      `  "host": { "decisions": 4, "specBytes": ${Buffer.byteLength(specification) + 100} },`,
    ]);
    rmSync(join(cwd, 'docs/decisions/another.md'));
    expect('件数も仕様も上限より少なければ通る', null);
    updateLimits(1, specification);
    const addedPaths = Array.from({ length: 5 }, (_, i) => 'docs/decisions/new-' + i + '.md');
    for (const path of addedPaths) write(path, decision);
    expect('余白を残して決定を5件増やせない', 'decisions 6 exceeds the limit 1');
    for (const path of addedPaths) rmSync(join(cwd, path));
    rmSync(join(cwd, record));
    expect('決定を削除しても上限を下げずに通る', null);
    write(record, decision);
    write(spec, specification + '長'.repeat(200));
    expect('仕様が上限を超えたら落ち、余裕を足した上げる先の数を示す', [
      'specBytes ' + (Buffer.byteLength(specification) + 600) + ' exceeds the limit ' + Buffer.byteLength(specification),
      `  "host": { "decisions": 1, "specBytes": ${raisedSpecBytes(specification + '長'.repeat(200))} },`,
      '\nDecision: policy/limits edit\nWhy: <reason for this change>',
    ]);
    write(spec, specification.replace('ホストは ', ''));
    expect('仕様が上限より短くても通る', null);
    rmSync(join(cwd, spec));
    expect('仕様を消しても上限を下げずに通る', null);
    write(spec, specification);
    write('docs/specs/host/extra.md', specification);
    expect('分野名の一ファイル以外に仕様を置くと落ちる', 'one level');
    rmSync(join(cwd, 'docs/specs/host/extra.md'));
    write('docs/notes.MDX', '# Memo\n');
    expect('許可されない Markdown の追加は落ちる', 'Markdown location is not allowed');
    rmSync(join(cwd, 'docs/notes.MDX'));
    write(legacyDir + '/0002-more.md', '# Legacy addition\n');
    expect('旧記録には新規追加できない', 'closed to new files');
    rmSync(join(cwd, legacyDir + '/0002-more.md'));
    write(legacyDir + '/9999-test.txt', 'x\n');
    expect('旧記録の置き場へは拡張子を問わず追加できない', ['closed to new files', 'docs/decisions/', 'docs/specs/']);
    git('add', '-A');
    const staged = spawnSync(process.execPath, [lint, '--staged'], { cwd, encoding: 'utf8' });
    t.ok('ステージした旧記録の置き場への追加（.txt）も落ちる', staged.status === 1 && staged.stderr.includes('closed to new files'), staged.stderr);
    writeFileSync(join(cwd, 'msg.txt'), 'Add a legacy file\n');
    const staging = spawnSync(process.execPath, [lint, '--commit-msg', join(cwd, 'msg.txt')], { cwd, encoding: 'utf8' });
    t.ok('commit-msg の検査も旧記録の置き場への追加（.txt）を落とす', staging.status === 1 && staging.stderr.includes('new legacy ADR: ' + legacyDir + '/9999-test.txt'), staging.stderr);
    rmSync(join(cwd, 'msg.txt'));
    git('rm', '-q', '-f', '--cached', legacyDir + '/9999-test.txt');
    rmSync(join(cwd, legacyDir + '/9999-test.txt'));
    for (const [label, text, hit] of [
      ['小文字の旧番号', 'export const note = "' + legacyNumber.toLowerCase() + '";\n', true],
      ['ハイフンでつないだ旧番号', '// ' + legacyNumber.toLowerCase().replace(' ', '-') + '\n', true],
      ['番号の無い呼び名（大文字）', '// 確かめたことは ' + 'ADR' + ' に書く\n', true],
      ['番号の無い呼び名（小文字・文頭）', 'adr に書く\n', true],
      ['語の中（HEADROOM・quadrant）','// HEADROOM and quadrant and Hadrian\n', false],
      ['語の一部の識別子（adr_count・adrift）','export const adr_count = 1; // adrift\n', false],
    ]) {
      write('tests/unit/check.mjs', text);
      if (hit) expect(label + 'をコードに書くと落ちる', ['tests/unit/check.mjs:1: legacy ADR reference is banned', 'docs/decisions/', 'docs/specs/']);
      else expect(label + 'が当たらず通る', null);
    }
    write('tests/unit/check.mjs', 'export {};\n');
    write('unassigned/nested/file.mjs', 'export {};\n');
    expect('未割り当てのコードフォルダーで落ちる', 'unassigned code folder: unassigned/nested');
    policy.areas.repository.push('core/');
    writePolicy();
    expect('フォルダーの範囲が重複すると落ちる', 'overlapping or repeated area path');
    policy.areas.repository.pop();
    writePolicy();
    rmSync(join(cwd, 'unassigned/nested/file.mjs'));
    rmSync(join(cwd, 'core/main.mjs'));
    expect('追跡済みの参照先を作業場所から削除すると落ちる', 'missing or invalid paths');
    write('core/main.mjs', 'export {};\n');
    const added = commit('Add ledger examples\n\nDecision: source add\nDecision: spec/host add\nDecision: policy/limits edit\nWhy: Record the source and present behavior.');
    expect('実際の Git trailer で追加を受理する', null, '--range', base, added);

    const editedSpec = specification + '\n現在の動きを補足する。\n';
    write(spec, editedSpec);
    updateLimits(1, editedSpec);
    let tip = commit('Edit spec\n\nDecision: spec/host edit\n\nThis is a paragraph, not a trailer block.');
    expect('本文中の文字列は Git trailer の扱いにならない', '\nDecision: spec/host edit\n', '--range', added, tip);
    write(spec, specification);
    updateLimits(1, specification);
    tip = commit('Restore spec\n\nDecision: spec/host edit\nDecision: policy/limits edit\nWhy: Restore the tested wording.');
    expect('最終差分が相殺しても途中のコミットを落とす', '\nDecision: spec/host edit\n', '--range', added, tip);

    const another = 'docs/decisions/another.md';
    write(another, decision);
    updateLimits(2, specification);
    const raised = commit('Raise budget');
    expect('上限の引き上げに trailer を要求する', '\nDecision: policy/limits edit\n', '--range', tip, raised);
    rmSync(join(cwd, another));
    updateLimits(1, specification);
    const lowered = commit('Lower budget\n\nDecision: another remove\nDecision: policy/limits edit');
    expect('上限の引き下げにも理由を要求する', '\nWhy: <reason for this change>', '--range', raised, lowered);

    mkdirSync(join(cwd, 'scripts'));
    copyFileSync(lint, join(cwd, 'scripts/lint-decisions.mjs'));
    copyFileSync(join(root, 'scripts/lint-legal-pages.mjs'), join(cwd, 'scripts/lint-legal-pages.mjs'));
    const hookPath = join(cwd, '.git/hooks/commit-msg');
    copyFileSync(join(root, '.githooks/commit-msg'), hookPath);
    chmodSync(hookPath, 0o755);
    const preCommitPath = join(cwd, '.git/hooks/pre-commit');
    copyFileSync(join(root, '.githooks/pre-commit'), preCommitPath);
    chmodSync(preCommitPath, 0o755);
    write('tests/lint-design.mjs', 'export {};\n');
    git('config', 'core.hooksPath', '.git/hooks');

    write(spec, editedSpec);
    git('add', spec);
    write(spec, specification);
    const invalidIndex = spawnSync('git', ['commit', '-m', 'Staged spec exceeds its limit'], { cwd, encoding: 'utf8' });
    t.ok('フックは作業場所の文書が正しくてもステージ済みの超過を先に拒否し、修正行を示す',
      invalidIndex.status === 1 && git('rev-parse', 'HEAD') === lowered &&
      invalidIndex.stderr.includes(`  "host": { "decisions": 1, "specBytes": ${raisedSpecBytes(editedSpec)} },`) &&
      invalidIndex.stderr.includes('\nDecision: spec/host edit\nDecision: policy/limits edit\nWhy: <reason for this change>'), invalidIndex.stderr);
    git('add', spec);

    write(another, decision);
    updateLimits(2, specification);
    git('add', '-A');
    const refused = spawnSync('git', ['commit', '-m', 'Missing trailers'], { cwd, encoding: 'utf8' });
    t.ok('実際の commit-msg フックで trailer のないコミットを拒否する',
      refused.status === 1 && refused.stderr.includes('\nDecision: another add\n') && git('rev-parse', 'HEAD') === lowered, refused.stderr);
    const placeholder = spawnSync('git', ['commit', '-m', 'Placeholder reason\n\nDecision: another add\nDecision: policy/limits edit\nWhy: <reason for this change>'], { cwd, encoding: 'utf8' });
    t.ok('表示された Why の記入欄を理由のまま使うとフックが拒否する',
      placeholder.status === 1 && placeholder.stderr.includes('\nWhy: <reason for this change>'), placeholder.stderr);
    write(spec, 'invalid unstaged contents\n');
    write(limitFile, 'invalid unstaged limits\n');
    write('docs/unstaged.md', '# Unstaged\n');
    git('commit', '-m', 'Raise budget again\n\nDecision: another add\nDecision: policy/limits edit\nWhy: The new storage invariant requires its own decision.');
    const explained = git('rev-parse', 'HEAD');
    t.ok('実際の pre-commit フックはステージ済みの文書だけを使う', explained !== lowered);
    write(spec, specification);
    writeLimits();
    rmSync(join(cwd, 'docs/unstaged.md'));
    expect('フックと範囲の両方が上限増加を受理する', null, '--range', lowered, explained);

    git('checkout', '-b', 'change');
    rmSync(join(cwd, record));
    updateLimits(1, specification);
    const deleted = commit('Drop a superseded decision\n\nDecision: source remove\nDecision: policy/limits edit\nWhy: The implementation uses a single source by construction.');
    expect('削除と引き下げの理由を受理する', null, '--range', explained, deleted);
    git('checkout', 'main');
    write('core/other.mjs', 'export {};\n');
    const main = commit('Unrelated source update');
    git('merge', '--no-ff', 'change', '-m', 'Merge branch change');
    expect('別の親の決定削除は元コミットだけで検査する', null, '--range', main, 'HEAD');

    const beforeUntraileredMerge = git('rev-parse', 'HEAD');
    git('checkout', '-b', 'merge-side');
    write('core/side.mjs', 'export {};\n');
    commit('Add side source update');
    git('checkout', 'main');
    write('core/main-after-merge.mjs', 'export {};\n');
    commit('Add main source update');
    git('merge', '--no-ff', '--no-commit', 'merge-side');
    const mergedSpecification = specification + '\nマージで現在の動きを補足する。\n';
    write(spec, mergedSpecification);
    updateLimits(1, mergedSpecification);
    git('add', '-A');
    git('commit', '--no-verify', '-m', 'Merge branch merge-side');
    const untraileredMerge = git('rev-parse', 'HEAD');
    const untraileredRange = ['--range', beforeUntraileredMerge, untraileredMerge];
    const untraileredResult = runLint(untraileredRange);
    t.ok('例外一覧に無い trailer の無い merge commit は落ちる',
      untraileredResult.status === 1 &&
      untraileredResult.stderr.includes(untraileredMerge.slice(0, 12) + ': Add the missing Git trailers') &&
      untraileredResult.stderr.includes('Decision: spec/host edit') &&
      untraileredResult.stderr.includes('Decision: policy/limits edit'),
      untraileredResult.stderr || untraileredResult.stdout);

    // 両方の親が同じ仕様を別の所で変え、Git が自分で合わせた merge commit（GitHub の自動マージ）
    limits.host.specBytes = 10000;
    writeLimits();
    const beforeCleanMerge = commit('Leave room for the spec\n\nDecision: policy/limits edit\nWhy: Both branches extend the spec.');
    git('checkout', '-b', 'clean-side');
    write(spec, mergedSpecification + '\n枝で現在の動きを補足する。\n');
    commit('Extend spec on the branch\n\nDecision: spec/host edit\nWhy: The branch adds a behavior.');
    git('checkout', 'main');
    write(spec, mergedSpecification.replace('title: ホストの仕様', 'title: ホストの動きの仕様'));
    commit('Retitle spec on main\n\nDecision: spec/host edit\nWhy: The title names the behavior.');
    const cleanMerge = spawnSync('git', ['merge', '--no-ff', 'clean-side', '-m', 'Merge branch clean-side'], { cwd, encoding: 'utf8' });
    t.ok('Git が自分で合わせただけの merge commit は、フックも trailer を要求しない', cleanMerge.status === 0, cleanMerge.stderr || cleanMerge.stdout);
    expect('Git が自分で合わせただけの merge commit は、範囲の検査も親のコミットの trailer で足りる', null, '--range', beforeCleanMerge, 'HEAD');
    git('commit', '--amend', '--no-verify', '-m', 'Merge branch clean-side\n\nDecision: spec/host edit\nWhy: Both edits are kept.');
    expect('Git が自分で合わせた merge commit に、合わせたファイルの trailer を書いてもよい', null, '--range', beforeCleanMerge, 'HEAD');

    policy.allowedMarkdown.push('docs/notes.md');
    writePolicy();
    write('docs/notes.md', '# New documentation\n');
    git('config', 'core.hooksPath', '.git/no-hooks');
    const expanded = commit('Allow a document\n\nDecision: policy/allowlist expand');
    expect('文書の許可パスを広げる理由を要求する', '\nWhy: <reason for this change>', '--range', expanded + '^', expanded);

    const magicFile = 'docs/magic-number-limits.json';
    const writeMagic = files => write(magicFile, JSON.stringify({ total: 0, files }));
    writeMagic({ 'core/a.mjs': 3 });
    const magicBase = commit('Add the wait baseline\n\nDecision: policy/magic-number-limits raise\nWhy: The new baseline starts at the current counts.');
    expect('待ち時間の基準の新設は理由を受理する', null, '--range', magicBase + '^', magicBase);
    writeMagic({ 'core/a.mjs': 2 });
    const magicLowered = commit('Lower the wait baseline');
    expect('待ち時間の基準を下げるのに理由は要らない', null, '--range', magicBase, magicLowered);
    writeMagic({ 'core/a.mjs': 2, 'core/b.mjs': 1 });
    const magicRaised = commit('Raise the wait baseline');
    expect('待ち時間の基準を上げる理由を要求する', '\nDecision: policy/magic-number-limits raise', '--range', magicLowered, magicRaised);

    const read = file => readFileSync(join(root, file), 'utf8');
    const config = JSON.parse(read(legalLimits));
    t.ok('公開サイトの両言語が上限・表記・構成を守る', !checkPages(config, read).length);
    const ja = '<main><p class="legal-meta">2026 年 10 月 6 日<br>第 2.1 版 2026 年 12 月 12 日</p><h2>運営者と問い合わせ</h2></main>';
    const en = '<main><p class="legal-meta">October 6, 2026<br>Version 2.1 December 12, 2026</p><h2>Operator and contact</h2></main>';
    const original = file => file === pages.ja ? ja : en;
    const check = (japanese, english, before) =>
      checkPages(config, file => file === pages.ja ? japanese : english, before).join('\n');
    const add = (html, text) => html.replace('</main>', '<p>' + text + '</p></main>');
    const safe = add(ja, 'R20 Google Play 開発者サービス <span hidden>R2</span>');
    t.ok('別の単語の一部・非表示の名前は通る', !check(safe, en));
    for (const html of [ja, en]) {
      const large = add(html, 'あ'.repeat(6000));
      t.ok('日英それぞれの本文のバイト数に上限がある', check(html === ja ? large : ja, html === en ? large : en).includes('上限'));
    }
    for (const name of config.forbidden) {
      t.ok('本文で禁止する名前 ' + name, check(ja, add(en, name)).includes('書かない名前 ' + name));
    }
    t.ok('タグをまたぐ単語も検査する', check(add(ja, 'Fire<b>base</b>'), en).includes('Firebase'));
    t.ok('英字の大小を区別しない', check(add(ja, 'kagoya'), en).includes('KAGOYA'));
    t.ok('日本語は語の途中でも検査する', check(add(ja, 'けいはんな地区'), en).includes('けいはんな'));
    const mismatch = [
      ['<h2>', '<h2>Extra</h2><h2>', ' h2 の数'],
      ['Version 2.1', 'Version 2.2', '版'],
      ['October 6,', 'October 7,', '制定日'],
      ['December 12,', 'December 13,', '改定日'],
    ];
    for (const [from, to, label] of mismatch) {
      t.ok('日英の一致を求める ' + label, check(ja, en.replace(from, to)).includes('日英の' + label));
    }
    t.ok('問い合わせの後に節を足せない', check(ja, en.replace('</main>', '<h2>Extra</h2></main>')).includes('最後の h2'));
    t.ok('表示が変わらなければ版はそのまま', !check(ja.replace('</main>', '<!-- edit --></main>'), en, original));
    const previousJa = '<main><p class="legal-meta">制定日は 2026 年 10 月 6 日、前回の改定日は 2026 年 11 月 13 日です。<br>第 2.0 版の改定日・適用日は 2026 年 12 月 11 日です。</p><h2>運営者と問い合わせ</h2></main>';
    const previousEn = '<main><p class="legal-meta">The policy was established on October 6, 2026 and last revised on November 13, 2026.<br>Version 2.0 was revised and takes effect on December 11, 2026.</p><h2>Operator and contact</h2></main>';
    t.ok('前の版の「前回の改定日」を読み飛ばして比較できる', !check(ja, en, file => file === pages.ja ? previousJa : previousEn));
    const changed = add(ja, '追記');
    const nextJa = changed.replace('2.1 版', '2.2 版');
    const nextEn = en.replace('Version 2.1', 'Version 2.2');
    t.ok('同日の再改定は版だけ上げれば通る', !check(nextJa, nextEn, original));
    t.ok('版の各桁を数値で比べて 2.9 から 2.10 に上げられる',
      !check(changed.replace('2.1', '2.10'), en.replace('2.1', '2.10'), file => original(file).replace('2.1', '2.9')));
    t.ok('本文を変えて版を据え置くと落ちる', check(changed, en, original).includes('版を 2.1 より上げて'));
    t.ok('改定日を進めても版を下げると落ちる', check(changed.replace('2.1', '2.0').replace('12 日', '13 日'),
      en.replace('2.1', '2.0').replace('December 12', 'December 13'), original).includes('版を 2.1 より上げて'));
    t.ok('版を上げても改定日を戻すと落ちる', check(nextJa.replace('12 日', '9 日'),
      nextEn.replace('December 12', 'December 9'), original).includes('改定日を前の版より'));

    policy.areas['public-site'] = ['site/'];
    limits['public-site'] = { decisions: 0, specBytes: Buffer.byteLength(read(legalSpec)) };
    writePolicy();
    writeLimits();
    for (const file of [legalSpec, legalLimits]) write(file, read(file));
    for (const file of Object.values(pages)) write(file, original(file));
    const start = commit('Publish the policy');
    const edit = 'Decision: policy/legal-pages edit';
    const message = 'Revise the policy\n\n' + edit + '\nWhy: Clarify the scope.';
    const msg = '.git/COMMIT_EDITMSG';
    write(msg, 'Update the site');
    write(pages.ja, add(ja, '追'));
    git('add', pages.ja);
    expect('origin/main がなければ版と改定日の比較を省く', null, '--staged');
    expect('本文が 1 文字増えれば印と理由を求める', [edit, 'Why:', rules(read(legalSpec))], '--commit-msg', msg);
    write(pages.ja, add(ja, 'KAGOYA'));
    git('add', pages.ja);
    expect('origin/main がなくても本文の禁止語は検査する', '本文に書かない名前 KAGOYA', '--staged');

    write(pages.ja, nextJa);
    write(pages.en, nextEn);
    git('update-ref', 'refs/remotes/origin/main', commit(message));
    git('switch', '-c', 'site-header', start);
    for (const file of Object.values(pages)) write(file, '<header>Pleiad</header>' + original(file));
    git('add', '-A');
    expect('分岐後に main だけで改定しても手元の変更を妨げない', null, '--staged');
    write(msg, 'Update the site header');
    const header = runLint(['--commit-msg', msg]);
    t.ok('ヘッダーだけなら印なしで通り、決まりを表示しない',
      header.status === 0 && !header.stdout && !header.stderr, header.stdout + header.stderr);
    const headerCommit = commit('Update the site header');
    expect('履歴でもヘッダーの変更に印は不要', null, '--range', 'origin/main', headerCommit);

    write(pages.ja, nextJa.replace('12 月 12 日', '12/12'));
    const draft = commit(message);
    expect('最終版の日付の形式が崩れていれば落ちる', '改定日を読み取れません', '--range', headerCommit, draft);

    const revised = nextJa.replace('12 月 12 日', '12 月 13 日');
    write(pages.ja, add(revised, 'KAGOYA'));
    write(pages.en, nextEn.replace('December 12,', 'December 13,'));
    git('add', '-A');
    expect('版と改定日を更新しても禁止した名前があれば落ちる', '本文に書かない名前 KAGOYA', '--staged');
    write(pages.ja, revised);
    git('add', pages.ja);
    write(msg, 'Revise the policy');
    expect('印と理由がなければ決まりの全文を表示する', [edit, 'Why:', rules(read(legalSpec))], '--commit-msg', msg);
    write(msg, 'Revise the policy\n\n' + edit);
    expect('理由だけが欠けても全文を表示する', ['Why:', rules(read(legalSpec))], '--commit-msg', msg);
    const result = spawnSync('git', ['-c', 'core.hooksPath=.git/hooks', 'commit', '-m', message], { cwd, encoding: 'utf8' });
    const output = result.stdout + result.stderr;
    t.ok('印と理由がそろっていてもフックで決まりの全文を表示してコミットできる',
      result.status === 0 && output.includes(rules(read(legalSpec))), output);
    const first = git('rev-parse', 'HEAD');
    expect('途中で崩した日付の形式を次のコミットで直せば通る', null, '--range', headerCommit, first);
    write(pages.ja, add(revised, '補足'));
    git('add', '-A');
    expect('ステージの版は main との分岐点から比べる', null, '--staged');
    const second = commit(message);
    expect('同じ PR の二度目の編集では版を再び上げなくてよい', null, '--range', start, second);
    expect('比較元に対して版が同じなら落ちる', '版を 2.2 より上げて', '--range', first, second);
    config.bytes.ja--;
    write(legalLimits, JSON.stringify(config));
    const lower = commit('Lower the page limit');
    expect('ページの上限を下げる理由は不要', null, '--range', start, lower);
    write(legalLimits, read(legalLimits));
    const relax = 'Decision: policy/legal-limits raise';
    const raise = commit('Raise the page limit');
    expect('ページの上限を上げる印と理由が必要', [relax, 'Why:'], '--range', start, raise);

    const withoutName = JSON.parse(read(legalLimits));
    withoutName.forbidden = withoutName.forbidden.filter(name => name !== 'KAGOYA');
    write(legalLimits, JSON.stringify(withoutName));
    git('add', legalLimits);
    write(msg, 'Remove a name');
    expect('禁止語を外すには印と理由が必要', [relax, 'Why:'], '--commit-msg', msg);
    const removed = commit('Remove a name\n\n' + relax + '\nWhy: The name is now part of the required disclosure.');
    expect('印と理由があれば禁止語を外せる', null, '--range', raise, removed);
    write(legalLimits, read(legalLimits));
    const restored = commit('Add a name');
    expect('禁止語の追加に印と理由は不要', null, '--range', removed, restored);

    const msgFile = '.git/COMMIT_EDITMSG';
    write(msgFile, 'A plain change\n');
    expect('文書を変えない普段のコミットは --commit-msg で通る', null, '--commit-msg', msgFile);
    write(msgFile, 'A plain change\n\nDecision: 何か自由な文\n');
    expect('文書を変えないコミットの自由な Decision は --commit-msg で落ちる',
      'unexpected or duplicate trailer Decision: 何か自由な文', '--commit-msg', msgFile);
    write('docs/decisions/commit-msg.md', decision);
    git('add', 'docs/decisions/commit-msg.md');
    write(msgFile, 'Add a decision\n\nDecision: commit-msg add\nWhy: The hook checks the trailer.\n');
    expect('決まった文書を変えて決まった形の Decision を書けば --commit-msg で通る', null, '--commit-msg', msgFile);
    git('rm', '-q', '-f', '--cached', 'docs/decisions/commit-msg.md');
    rmSync(join(cwd, 'docs/decisions/commit-msg.md'));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
