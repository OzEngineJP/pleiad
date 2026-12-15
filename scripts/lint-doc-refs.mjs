#!/usr/bin/env node
// 文書を指す参照の lint。
//   node scripts/lint-doc-refs.mjs
// コード・試験・設定・文書の中で文書（docs/ の .md と AGENTS.md・README.md・SECURITY.md）を指すときは、ファイル名だけを書く。
// 節の名前・節の番号・見出しの anchor は書かない（見出しを変えると参照が切れ、誰も気づかないため）。落とすもの:
//   section      文書のファイル名に、節の名前・節の番号・anchor が続く書き方（鉤括弧の節名・§の番号・# の anchor）
//   missing      docs/ で始まる .md のパス、と .md の中の相対リンクの行き先が、リポジトリに無い
//   placeholder  docs/ で始まる .md のパスに <…> の穴がある（どのファイルかを指していない）
//   stale-exempt 実在しない docs/ のパスを見本に使う試験の例外（EXEMPT_MISSING）に、もう要らないものが残っている
// ラチェットの基準値は無い。常に 0 件で通す。
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 実在しない docs/ のパスを、見本の文字列として使う試験。存在の確かめだけを外す（節の書き方は外さない）。
export const EXEMPT_MISSING = {
  'tests/unit/decision-ledger.mjs': 'lint-decisions の見本のパス',
  'tests/unit/context-findings.mjs': '指示ファイルの検出の見本のパス',
  'tests/unit/file-actions.mjs': 'ファイル操作の見本のパス',
  'tests/unit/address-input.mjs': 'アドレス入力の見本のパス',
  'tests/unit/release-notes.mjs': 'リリースノートの変更ファイルの見本のパス',
  'tests/unit/react-ui-lint.mjs': '旧い置き場から読み替える見本のパス',
  'tests/unit/plus-entrance.mjs': '同期するファイルの見本のパス',
  'tests/unit/release-version.mjs': 'リリースノートの変更ファイルの見本のパス',
  'tests/browser/work-dialog-links.mjs': 'リンクの見本のパス',
  'tests/browser/work-dialog-list.mjs': '作業場所のファイルの見本のパス',
  'tests/browser/browser-files-load-seed.mjs': '作業場所のファイルの見本のパス',
  'tests/browser/session-context-loading.mjs': '作業場所のファイルの見本のパス',
};

const SELF = 'scripts/lint-doc-refs.mjs';
const TEXT = /\.(mjs|cjs|js|ts|tsx|jsx|css|html|json|ya?ml|md|mdx|sh|ps1|swift|kt|java|gradle|toml|txt)$|^\.githooks\//;
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isDoc = f => /\.md$/.test(f) && (f.startsWith('docs/') || ['AGENTS.md', 'README.md', 'SECURITY.md'].includes(f));
const scanned = f => TEXT.test(f) && !f.startsWith('releases/') && !f.startsWith('web/vendor/') && !/package-lock\.json$/.test(f);

const quote = '「[^」\\n]{1,80}」';
const quotes = quote + '(?:[ \\t]*[・、との]?[ \\t]*' + quote + ')*';
const suffix = '(?:#[^\\s)\\]`\'"、。」）]+|[ \\t]*の?[ \\t]*' + quotes +
  '|[ \\t]*§[ \\t]*\\d+(?:\\.\\d+)*(?:[・、][ \\t]*§?\\d+(?:\\.\\d+)*)*(?:' + quotes + ')?)';

export function makeChecker(tracked) {
  const docs = new Set(tracked.filter(isDoc));
  const bases = [...new Set([...docs].map(f => path.posix.basename(f)))];
  const tracked_ = new Set(tracked);
  const sectionRe = new RegExp('(?<![\\w./~<>-])((?:\\.{1,2}/)*(?:[\\w-]+/)*(?:' + bases.map(esc).join('|') + '))([`)]?)' + suffix, 'g');
  const wrapRe = new RegExp('(?<![\\w./~<>-])(?:\\.{1,2}/)*(?:[\\w-]+/)*(?:' + bases.map(esc).join('|') + ')[`)]?\\r?\\n[ \\t]*(?://|/\\*|\\*|#|<!--|--|>|-)?[ \\t]*の?' + quote, 'g');
  const docPathRe = /(?<![\w./~<>-])((?:\.\.\/)*docs\/(?:[\w.-]+\/)*[\w.-]+\.md)(?![\w])/g;
  const placeholderRe = /(?<![\w./~<>-])(docs\/[^\s'"`()（）、。]*<[^>\s]*>[^\s'"`()（）、。]*\.md)/g;
  const linkRe = /\]\(\s*<?([^)\s>#]+\.md)(?:#[^)\s>]*)?>?\s*\)/g;
  return function check(file, text, { exemptMissing = false } = {}) {
    const problems = [];
    text.split(/\r?\n/).forEach((line, i) => {
      const at = `${file}:${i + 1}`;
      for (const m of line.matchAll(sectionRe)) problems.push({ kind: 'section', at, text: m[0].trim() });
      for (const m of line.matchAll(docPathRe)) {
        const target = m[1].replace(/^(\.\.\/)+/, '');
        if (!docs.has(target) && !exemptMissing) problems.push({ kind: 'missing', at, text: target });
      }
      for (const m of line.matchAll(placeholderRe)) problems.push({ kind: 'placeholder', at, text: m[1] });
      if (/\.md$/.test(file)) {
        for (const m of line.matchAll(linkRe)) {
          if (/^[a-z][a-z0-9+.-]*:/i.test(m[1])) continue;
          const target = path.posix.normalize(m[1].startsWith('/') ? m[1].slice(1) : path.posix.join(path.posix.dirname(file), m[1]));
          if (!tracked_.has(target) && !exemptMissing) problems.push({ kind: 'missing', at, text: m[1] });
        }
      }
    });
    // 行をまたぐ節名（コメントの折り返しで、次の行の頭に鉤括弧の節名が来る）
    for (const m of text.matchAll(wrapRe)) {
      problems.push({ kind: 'section', at: `${file}:${text.slice(0, m.index).split('\n').length}`, text: m[0].replace(/\s+/g, ' ').trim() });
    }
    return problems;
  };
}

function trackedFiles() {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const deleted = new Set(execFileSync('git', ['ls-files', '-z', '--deleted'], { encoding: 'utf8' }).split('\0').filter(Boolean));
  return out.split('\0').filter(f => f && !deleted.has(f));
}

export function lintTree(root = process.cwd(), files = trackedFiles()) {
  const check = makeChecker(files);
  const problems = [];
  const usedExempt = new Set();
  for (const f of files) {
    if (!scanned(f) || f === SELF) continue;
    let text;
    try { text = readFileSync(path.join(root, f), 'utf8'); } catch { continue; }
    const exempt = f in EXEMPT_MISSING;
    const found = check(f, text, { exemptMissing: false });
    for (const p of found) {
      if (exempt && p.kind === 'missing') usedExempt.add(f);
      else problems.push(p);
    }
  }
  for (const f of Object.keys(EXEMPT_MISSING)) {
    if (!usedExempt.has(f)) problems.push({ kind: 'stale-exempt', at: f, text: 'EXEMPT_MISSING に載っているが、実在しない docs/ のパスはもう無い。載せるのをやめる' });
  }
  return problems;
}

// 検査そのものが違反を拾うことの確かめ（見本は連結で作り、このファイル自身が違反にならないようにする）。
export function selftest() {
  const fails = [];
  const check = makeChecker(['docs/specs/host.md', 'docs/specs/web.md', 'AGENTS.md', 'docs/ios.md', 'docs/android-releases.md']);
  const bad = [
    ['section', '// （docs/specs/host' + '.md「中断と再開」）'],
    ['section', '// docs/specs/host' + '.md の「中断と再開」'],
    ['section', '// 見る: docs/specs/web' + '.md §3.2'],
    ['section', '// [設計](docs/specs/web' + '.md#中断と再開)'],
    ['section', '// `docs/specs/web' + '.md`「通知」'],
    ['section', '// web' + '.md「通知」「検索」'],
    ['section', '// 見る（docs/specs/web' + '.md\n// 「通知」）'],
    ['missing', '// docs/specs/' + 'nothing.md'],
    ['placeholder', '// docs/decisions/<日付>' + '-rename.md'],
  ];
  const good = [
    '// docs/specs/host.md',
    '// （docs/specs/web.md）の記述',
    '// 「中断と再開」は host.md が持つ',
    '// https://example.com/docs/specs/host.md#anchor',
    '// ~/other/docs/specs/nothing.md',
    '// AGENTS.md と CLAUDE.md',
  ];
  for (const [kind, line] of bad) {
    if (!check('x.mjs', line).some(p => p.kind === kind)) fails.push(`拾えない（${kind}）: ${line}`);
  }
  for (const line of good) {
    const p = check('x.mjs', line);
    if (p.length) fails.push(`誤って拾う: ${line} → ${p[0].kind}`);
  }
  const link = makeChecker(['docs/a.md', 'docs/b.md']);
  if (link('docs/a.md', '[b](b.md)').length) fails.push('実在する相対リンクを拾う');
  if (!link('docs/a.md', '[c](c.md)').some(p => p.kind === 'missing')) fails.push('無い相対リンクを拾えない');
  if (!link('docs/a.md', '[b](b.md#節)').some(p => p.kind === 'section')) fails.push('リンクの anchor を拾えない');
  return fails;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.chdir(execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim());
  const problems = lintTree();
  for (const p of problems) console.error(`${p.at}: ${p.kind}: ${p.text}`);
  if (problems.length) {
    console.error(`文書への参照の違反 ${problems.length} 件。文書はファイル名だけで指す（節の名前・§・anchor は書かない）。`);
    process.exitCode = 1;
  } else console.log('Doc references: ok.');
}
