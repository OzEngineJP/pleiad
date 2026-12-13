import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { checkPages, comparePage, legalLimits, legalSpec, pages, rules } from './lint-legal-pages.mjs';

const AREAS = 'docs/decision-areas.json';
const MAGIC = 'docs/magic-number-limits.json';
const SCHEMA = 'docs/decision-frontmatter.schema.json';
const DECISIONS = 'docs/decisions/';
const SPECS = 'docs/specs/';
const REPOSITORY_SPEC = SPECS + 'repository.md';
const LEGACY = ['docs', 'adr'].join('/') + '/';
const SLUG = '[a-z][a-z0-9]*(?:-[a-z0-9]+)*';
const slug = new RegExp('^' + SLUG + '$');
const markdown = /\.mdx?$/i;
const SELF_EXEMPT = ['scripts/lint-decisions.mjs', 'tests/unit/decision-ledger.mjs'];
const decisionHeadings = ['決定', '理由', '守り方'];
const MAX_DECISION_LINES = 35;
const MAX_DECISION_BYTES = 1600;
const magicTrailer = 'Decision: policy/magic-number-limits raise';
const legalTrailer = 'Decision: policy/legal-pages edit';
const legalFiles = Object.values(pages);
const whyTemplate = 'Why: <reason for this change>';

function git(args, input) {
  return execFileSync('git', args, {
    input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function nulList(output) {
  return output.split('\0').filter(Boolean);
}

function repoPath(value) {
  return typeof value === 'string' && Boolean(value) && !/^[./]*\/|[\\:*?[\]\x00-\x1f]/.test(value) &&
    value.split('/').slice(0, value.endsWith('/') ? -1 : undefined).every(part => part && part !== '.' && part !== '..');
}

function owns(root, file) {
  return root.endsWith('/') ? file.startsWith(root) : file === root;
}

function managedPath(file) {
  for (const [prefix, kind] of [[DECISIONS, 'Decision'], [SPECS, 'Spec']]) {
    if (!file.startsWith(prefix)) continue;
    const id = new RegExp('^(' + SLUG + ')\\.md$').exec(file.slice(prefix.length))?.[1];
    return { kind, id };
  }
  return null;
}

function readJson(read, file) {
  try {
    return JSON.parse(read(file));
  } catch (error) {
    throw new Error(file + ': ' + error.message);
  }
}

function readPolicy(read) {
  const policy = readJson(read, AREAS);
  const object = z => z && typeof z === 'object' && !Array.isArray(z);
  if (!object(policy?.areas) || !Array.isArray(policy.allowedMarkdown) || Object.keys(policy).length !== 2) {
    throw new Error('invalid area list');
  }
  const entries = Object.entries(policy.areas);
  if (!entries.length) throw new Error('expected at least one area');
  const roots = [];
  for (const [area, paths] of entries) {
    if (!slug.test(area) || !Array.isArray(paths) || !paths.length || !paths.every(repoPath)) {
      throw new Error('invalid area paths for ' + area);
    }
    for (const path of paths) {
      if (roots.some(([root]) => owns(root, path) || owns(path, root) ||
          path.replace(/\/$/, '') === root.replace(/\/$/, ''))) {
        throw new Error('overlapping or repeated area path ' + path);
      }
      roots.push([path, area]);
    }
  }
  const allowed = new Set(policy.allowedMarkdown);
  if (allowed.size !== policy.allowedMarkdown.length || [...allowed].some(file =>
    !repoPath(file) || !markdown.test(file) || managedPath(file) || file.startsWith(LEGACY))) {
    throw new Error('Markdown allowlist must contain unique paths outside the ledgers');
  }
  return { roots, allowed };
}

function frontmatter(text, parseDocument) {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!match) throw new Error('expected YAML frontmatter enclosed by ---');
  const doc = parseDocument(match[1], { schema: 'core', uniqueKeys: true });
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem) throw new Error(problem.message.split('\n')[0]);
  return [doc.toJS({ maxAliasCount: 0 }), match[2].trim()];
}

function decisionBody(body) {
  const headings = [...body.matchAll(/^ *(?:(?:>|[-+*]|\d+[.)]) +)*#+[ \t]+.*$/gm)];
  if (headings.length !== decisionHeadings.length) return false;
  return headings.every((match, i) =>
    match[0] === '## ' + decisionHeadings[i] &&
    (i !== 0 || match.index === 0) &&
    body.slice(match.index + match[0].length, headings[i + 1]?.index).trim());
}

function checkReferences(body, file, exists, roots, fail) {
  // The ledger uses simple Markdown. Use a link (angle brackets for paths with
  // spaces) or a literal repository path for anything that should be checked.
  if (/\bADR[ \t–-]*[0-9]{4}\b/i.test(body)) fail('legacy ADR references belong in Git history');
  const check = (target, missing) => {
    if (target.startsWith(LEGACY)) fail('legacy ADR references belong in Git history');
    else if (!repoPath(target) || !exists(target)) fail(missing);
  };
  const destinations = /!?\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))|^[ \t]{0,3}\[[^\]\n]+\]:\s*(?:<([^>\n]+)>|(\S+))/gm;
  const prose = body.replace(destinations, (_, inlineAngle, inline, referenceAngle, reference) => {
    const destination = inlineAngle ?? inline ?? referenceAngle ?? reference;
    if (/^(?:https?:\/\/|mailto:|#)/i.test(destination)) return '';
    try {
      const decoded = decodeURIComponent(destination.split(/[?#]/, 1)[0]);
      const target = decoded.startsWith('/') ? decoded.slice(1) : posix.join(posix.dirname(file), decoded);
      check(target, 'missing local link ' + destination);
    } catch {
      fail('invalid local link ' + destination);
    }
    return '';
  }).replace(/https?:\/\/[^\s)>]+/g, '');
  if (/<\/?[a-z][\w:-]*(?:\s|\/?>)|<!--/i.test(prose)) fail('use plain Markdown without raw HTML');
  const topFolders = new Set(roots.filter(([root]) => root.includes('/')).map(([root]) => root.split('/')[0]));
  for (const match of prose.matchAll(/(?:^|[ \t「（('"\x60])((?:\.{1,2}\/)?[.\w-]+(?:\/[.\w-]+)*\/?)(?=$|[ \t\n、。）」),:\x60])/gm)) {
    const candidate = match[1];
    const relative = /^\.{1,2}\//.test(candidate);
    const hasExtension = /\.(?:mdx?|[cm]?[jt]sx?|json|ya?ml|css|html|sh|kt|swift|py|toml|png|svg)$/i.test(candidate);
    const top = candidate.split('/')[0];
    const looksLikePath = relative || (candidate.includes('/') && (topFolders.has(top) || hasExtension)) ||
      (hasExtension && match[0].startsWith('\x60'));
    if (!looksLikePath) continue;
    const target = relative ? posix.join(posix.dirname(file), candidate) : candidate;
    check(target, 'missing repository path ' + candidate);
  }
}

function scanLegacyReferences(staged) {
  const legacy = LEGACY.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The retired term itself, in any case, at word boundaries (HEADROOM and the like do not match).
  const pattern = '\\badr\\b|' + legacy;
  const excluded = [
    ...SELF_EXEMPT,
    'node_modules/**', '**/node_modules/**',
    'vendor/**', '**/vendor/**', 'vendored/**', '**/vendored/**',
    'third-party/**', '**/third-party/**',
    'package-lock.json', '**/package-lock.json', 'npm-shrinkwrap.json', '**/npm-shrinkwrap.json',
    'yarn.lock', '**/yarn.lock', 'pnpm-lock.yaml', '**/pnpm-lock.yaml', '*.lock', '**/*.lock',
  ].map(path => ':(exclude)' + path);
  const args = ['grep', '-z', '-n', '-I', '-i', '-E', ...(staged ? ['--cached'] : []), '-e', pattern, '--', '.', ...excluded];
  const result = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1) throw new Error(result.stderr.trim() || 'git grep failed');
  const parts = result.stdout.split('\0');
  const rows = [];
  for (let i = 0; i + 2 < parts.length; i += 3) {
    rows.push({ file: parts[i], line: parts[i + 1], text: parts[i + 2].replace(/\r?\n$/, '') });
  }
  return rows;
}

async function checkTree(files, legacyFiles, readFile) {
  const [{ default: Ajv }, { parseDocument }] = await Promise.all([import('ajv'), import('yaml')]);
  const errors = [];
  const folders = new Set();
  for (const file of files) {
    for (let dir = posix.dirname(file); dir !== '.'; dir = posix.dirname(dir)) folders.add(dir);
  }
  const exists = value => (value.endsWith('/') ? folders.has(value.slice(0, -1)) : files.has(value) || folders.has(value));
  const read = file => {
    if (!files.has(file)) throw new Error('not in the repository tree');
    return readFile(file).replace(/\r\n/g, '\n');
  };
  const { roots, allowed } = readPolicy(read);
  const knownAreas = new Set(roots.map(([, area]) => area));
  const ajv = new Ajv({ allErrors: true });
  ajv.addSchema(readJson(read, SCHEMA), SCHEMA);
  const validators = {
    Decision: ajv.compile({ $ref: SCHEMA + '#/definitions/decision' }),
    Spec: ajv.compile({ $ref: SCHEMA + '#/definitions/spec' }),
  };
  const uncovered = new Set();
  for (const file of files) {
    const fail = message => errors.push(file + ': ' + message);
    const entry = managedPath(file);
    if (!roots.some(([root]) => owns(root, file))) uncovered.add(posix.dirname(file));
    if (!entry) {
      if (file.startsWith(LEGACY) && !legacyFiles.has(file)) fail('the retired legacy ADR folder is closed to new files; write decisions in ' + DECISIONS + ' and current behavior in ' + SPECS);
      else if (markdown.test(file) && !allowed.has(file) && !legacyFiles.has(file)) fail('Markdown location is not allowed');
      continue;
    }
    const { kind, id } = entry;
    if (!id) {
      fail('expected one level and a lower-case slug ending in .md');
      continue;
    }
    try {
      const source = read(file);
      const [meta, body] = frontmatter(source, parseDocument);
      const validate = validators[kind];
      if (!validate(meta)) {
        fail('frontmatter: ' + ajv.errorsText(validate.errors, { separator: '; ' }));
        continue;
      }
      const area = kind === 'Decision' ? meta.area : id;
      if (!knownAreas.has(area)) {
        fail('unknown area ' + area);
        continue;
      }
      const bytes = Buffer.byteLength(source);
      if (kind === 'Decision') {
        if (!decisionBody(body)) fail('expected only the non-empty sections 決定, 理由, 守り方, in order');
        if (bytes > MAX_DECISION_BYTES || source.replace(/\n$/, '').split('\n').length > MAX_DECISION_LINES) {
          fail('decision exceeds 35 lines or 1600 UTF-8 bytes');
        }
      } else if (!body.startsWith('## ') || !body.split('\n').some(line => line.trim() && !line.trimStart().startsWith('#'))) {
        fail('spec must begin with a heading and describe current behavior');
      }
      if (/^ *(?:~~~|\x60{3}|[-=]{3,} *$)/m.test(body)) {
        fail('use plain Markdown without fenced code or setext headings');
      }
      for (const path of meta.paths) {
        if (!repoPath(path) || !exists(path) || path.startsWith(LEGACY)) fail('missing or invalid paths entry ' + path);
      }
      if (!meta.paths.some(path => roots.some(([root, owner]) =>
        owner === area && (owns(root, path) || (folders.has(path) && owns(root, path + '/')))))) {
        fail('paths must include a path in area ' + area);
      }
      checkReferences(body, file, exists, roots, fail);
    } catch (error) {
      fail(error.message);
    }
  }
  for (const folder of [...uncovered].sort()) errors.push('unassigned code folder: ' + folder);
  return { errors, uncovered: uncovered.size, areas: knownAreas };
}

function changes(parent, commit) {
  const options = ['--no-renames', '--name-status', '-z'];
  const output = !commit ? git(['diff', '--cached', ...options, ...(parent ? [parent] : []), '--'])
    : parent ? git(['diff', ...options, parent, commit, '--'])
    : git(['diff-tree', '--root', '--no-commit-id', '-r', ...options, commit]);
  const parts = nulList(output);
  const result = new Map();
  for (let i = 0; i < parts.length; i += 2) result.set(parts[i + 1], parts[i]);
  return result;
}

function readAt(ref) {
  return file => git(['show', (ref ?? '') + ':' + file]);
}

function decisionIntent(spec) {
  const section = spec.replace(/\r\n/g, '\n').split(/^## 決定台帳と分野の仕様 *$/m)[1]?.split(/^## /m)[0].trim();
  if (!section) throw new Error(REPOSITORY_SPEC + ': 「決定台帳と分野の仕様」の節がありません');
  const items = section.split('\n').map(line => /^- +(.+\S)\s*$/.exec(line)?.[1]).filter(Boolean);
  if (items.length === 0) throw new Error(REPOSITORY_SPEC + ': 「決定台帳と分野の仕様」に意図の箇条書きがありません');
  return items;
}

function decisionIntentText(read) {
  return '仕様・決定の変更の意図:\n' + decisionIntent(read(REPOSITORY_SPEC)).map(item => '- ' + item).join('\n');
}

function decisionCounts(ref, changed, touched, parseDocument) {
  const counts = new Map();
  const files = nulList(git(ref ? ['ls-tree', '-rz', '--name-only', ref, '--', DECISIONS]
    : ['ls-files', '-z', '--cached', '--', DECISIONS])).filter(file => managedPath(file)?.id);
  if (!files.length) return counts;
  // Read all decisions in one Git process. Batch headers give byte lengths, not character counts.
  const input = files.map(file => ref + ':' + file + '\n').join('');
  const data = execFileSync('git', ['cat-file', '--batch'], { input });
  let offset = 0;
  for (const file of files) {
    const start = data.indexOf(10, offset) + 1;
    const size = Number(data.toString('ascii', offset, start).split(' ')[2]);
    const [meta] = frontmatter(data.toString('utf8', start, start + size).replace(/\r\n/g, '\n'), parseDocument);
    offset = start + size + 1;
    counts.set(meta.area, (counts.get(meta.area) ?? 0) + 1);
    if (changed.has(file)) touched.add(meta.area);
  }
  return counts;
}

function sizeLine(label, before, after, unit) {
  const number = value => value.toLocaleString('en-US');
  const sign = after >= before ? '+' : '';
  return label + ' ' + number(before) + ' → ' + number(after) + ' ' + unit + '（' + sign + number(after - before) + '）';
}

async function ledgerSizeLines(delta) {
  const lines = [];
  const decisions = new Set();
  for (const [file, status] of delta) {
    const entry = managedPath(file);
    if (!entry?.id) continue;
    if (entry.kind === 'Decision') {
      decisions.add(file);
      continue;
    }
    const before = status === 'A' ? 0 : Buffer.byteLength(readAt('HEAD')(file));
    const after = status === 'D' ? 0 : Buffer.byteLength(readAt(null)(file));
    lines.push(sizeLine(entry.id + ' の仕様', before, after, 'バイト'));
  }
  if (decisions.size) {
    const { parseDocument } = await import('yaml');
    const touched = new Set();
    const before = decisionCounts('HEAD', decisions, touched, parseDocument);
    const after = decisionCounts('', decisions, touched, parseDocument);
    for (const area of touched) {
      lines.push(sizeLine(area + ' の決定', before.get(area) ?? 0, after.get(area) ?? 0, '件'));
    }
  }
  return lines;
}

function expectedTrailers(delta, parent, commit, fail) {
  const expected = new Set();
  for (const [file, status] of delta) {
    const entry = managedPath(file);
    if (file.startsWith(LEGACY) && status === 'A') fail('new legacy ADR: ' + file);
    if (entry?.id) {
      const id = entry.kind === 'Spec' ? 'spec/' + entry.id : entry.id;
      const action = status === 'A' ? 'add' : status === 'D' ? 'remove' : 'edit';
      expected.add('Decision: ' + id + ' ' + action);
    } else if (entry) {
      fail('invalid ledger path: ' + file);
    }
  }
  for (const [lang, file] of Object.entries(pages)) {
    if (!delta.has(file)) continue;
    if (delta.get(file) !== 'M' || comparePage(lang, readAt(commit), readAt(parent)).changed) {
      expected.add(legalTrailer);
      break;
    }
  }
  for (const [path, field, trailer] of [
    [MAGIC, 'files', magicTrailer],
    [legalLimits, 'bytes', 'Decision: policy/legal-limits raise'],
  ]) {
    if (!delta.has(path) || delta.get(path) === 'D') continue;
    const values = source => { try { return JSON.parse(source) ?? {}; } catch { return {}; } };
    const before = parent && delta.get(path) !== 'A' ? values(readAt(parent)(path)) : {};
    const after = values(readAt(commit)(path));
    const raised = Object.entries(after[field] ?? {}).some(([key, count]) => !(count <= (before[field]?.[key] ?? 0)));
    const removed = path === legalLimits && before.forbidden?.some(name => !after.forbidden?.includes(name));
    if (raised || removed) expected.add(trailer);
  }
  if (delta.has(AREAS) && delta.get(AREAS) !== 'D') {
    const before = parent && delta.get(AREAS) !== 'A' ? readJson(file => git(['show', parent + ':' + file]), AREAS) : null;
    const after = readJson(file => git(['show', (commit ?? '') + ':' + file]), AREAS);
    if (after.allowedMarkdown.some(file => !before?.allowedMarkdown.includes(file))) expected.add('Decision: policy/allowlist expand');
  }
  return expected;
}

function checkTrailers(delta, parent, commit, message, fail, combined = new Map()) {
  const expected = expectedTrailers(delta, parent, commit, fail);
  const allowed = new Set([...expected, ...expectedTrailers(combined, parent, commit, () => {})]);
  // Older commits and automatic merges carried a trailer for the retired limits file.
  const oldLimits = 'docs/decision-limits.json';
  if (commit && (delta.has(oldLimits) || combined.has(oldLimits))) allowed.add('Decision: policy/limits edit');
  const trailers = parsedTrailers(message);
  const tracked = trailers.filter(line => decisionTrailer.test(line));
  const missing = [...expected].filter(line => !tracked.includes(line));
  if (expected.size && !trailers.some(line => /^Why: \S/.test(line) && line !== whyTemplate)) missing.push(whyTemplate);
  if (missing.length) fail('Add the missing Git trailers at the end of the commit message (write your reason in Why):\n' + missing.join('\n'));
  if (expected.has(legalTrailer) && (!commit || missing.length)) {
    const guidance = rules(readAt(commit)(legalSpec));
    if (missing.length) fail(guidance);
    else console.log(guidance);
  }
  for (const [i, line] of tracked.entries()) {
    if (!allowed.has(line) || tracked.indexOf(line) !== i) fail('unexpected or duplicate trailer ' + line);
  }
  return { missing: missing.length > 0, ledger: [...delta.keys()].some(file => managedPath(file)) };
}

const decisionTrailer = /^Decision:/i;

function parsedTrailers(message) {
  return git(['interpret-trailers', '--parse'], message).trim().split('\n');
}

// The tree Git itself makes when merging two parents (conflicted files keep their
// markers, so a hand-resolved file never matches it).
function autoMergeTree(first, other) {
  const result = spawnSync('git', ['merge-tree', '--write-tree', first, other], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1) throw new Error(result.stderr.trim() || 'git merge-tree failed');
  return result.stdout.split('\n', 1)[0];
}

function newChanges(first, otherParents, commit) {
  const delta = changes(first, commit);
  const otherChanges = otherParents.map(parent => changes(parent, commit));
  // Changes brought intact from another parent are checked where they originated.
  // So are files that both parents edited and Git combined on its own: every line
  // comes from a commit that carried its own trailers. Only what the merge itself
  // wrote (a conflict resolution or an extra edit) needs trailers on the merge.
  // Their trailers stay allowed on the merge (earlier merges had to carry them).
  const auto = otherParents.length === 1 ? changes(autoMergeTree(first ?? 'HEAD', otherParents[0]), commit) : null;
  const combined = new Map();
  for (const [file, status] of delta) {
    if (otherChanges.some(diff => !diff.has(file))) delta.delete(file);
    else if (auto && !auto.has(file)) {
      delta.delete(file);
      combined.set(file, status);
    }
  }
  return { delta, combined };
}

function stagedChanges() {
  const mergeHead = git(['rev-parse', '--git-path', 'MERGE_HEAD']).trim();
  const parents = existsSync(mergeHead) ? readFileSync(mergeHead, 'utf8').trim().split(/\s+/) : [];
  return newChanges(null, parents).delta;
}

function checkHistory(base, head) {
  const errors = [];
  let ledgerMissing = false;
  const resolve = ref => git(['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).trim();
  const commits = git(['rev-list', '--reverse', '--topo-order', '--parents', resolve(base) + '..' + resolve(head)]).trim();
  for (const line of commits ? commits.split('\n') : []) {
    const [commit, first, ...otherParents] = line.split(' ');
    const fail = message => errors.push(commit.slice(0, 12) + ': ' + message);
    const message = git(['show', '-s', '--format=%B', commit]);
    const { delta, combined } = newChanges(first, otherParents, commit);
    const result = checkTrailers(delta, first, commit, message, fail, combined);
    ledgerMissing ||= result.missing && result.ledger;
  }
  return { errors, ledgerMissing };
}

async function main(args) {
  if (args.length === 2 && args[0] === '--commit-msg') {
    const message = readFileSync(args[1], 'utf8');
    const delta = stagedChanges();
    const policies = [AREAS, MAGIC, legalLimits, ...legalFiles];
    const touchesDocuments = [...delta.keys()].some(file => managedPath(file) || policies.includes(file) || file.startsWith(LEGACY));
    // A Decision trailer in the message is checked even when no document changed,
    // so a free-form line fails here as it would in CI instead of passing locally.
    if (!touchesDocuments && !parsedTrailers(message).some(line => decisionTrailer.test(line))) return 0;
    const errors = [];
    const trailerCheck = checkTrailers(delta, 'HEAD', null, message, error => errors.push(error));
    for (const error of errors) console.error(error);
    if (errors.length) {
      if (trailerCheck.missing && trailerCheck.ledger) console.error(decisionIntentText(readAt(null)));
      return 1;
    }
    if (trailerCheck.ledger) {
      console.log(decisionIntentText(readAt(null)));
      const lines = await ledgerSizeLines(delta);
      if (lines.length) console.log('大きさの増減（HEAD との比較）:\n' + lines.join('\n'));
    }
    return 0;
  }
  const staged = args.length === 1 && args[0] === '--staged';
  const range = args.length === 3 && args[0] === '--range';
  if (args.length && !staged && !range) {
    throw new Error('usage: node scripts/lint-decisions.mjs [--staged | --range BASE HEAD | --commit-msg FILE]');
  }
  process.chdir(git(['rev-parse', '--show-toplevel']).trim());
  const fileArgs = ['ls-files', '-z', '--cached'];
  if (!staged) fileArgs.push('--others', '--exclude-standard');
  const files = new Set(nulList(git(fileArgs)));
  if (!staged) {
    for (const file of nulList(git(['ls-files', '-z', '--deleted']))) files.delete(file);
  }
  const readFile = staged ? readAt(null) : file => readFileSync(file, 'utf8');
  const legacy = new Set(nulList(git(['ls-tree', '-rz', '--name-only', 'HEAD', '--', LEGACY])));
  const { errors, uncovered, areas } = await checkTree(files, legacy, readFile);
  if (areas.has('public-site')) {
    // PR checkout may be a synthetic merge. Compare the two ends of the PR itself.
    const [base, head] = range ? args.slice(1) : ['origin/main', 'HEAD'];
    const hasBase = range || spawnSync('git', ['rev-parse', '--verify', '--quiet', base]).status === 0;
    const before = hasBase ? readAt(git(['merge-base', base, head]).trim()) : null;
    const read = range ? readAt(head) : readFile;
    rules(read(legalSpec));
    errors.push(...checkPages(readJson(read, legalLimits), read, before));
  }
  for (const hit of scanLegacyReferences(staged)) {
    errors.push(hit.file + ':' + hit.line + ': legacy ADR reference is banned (the retired term and numbers); write decisions in ' + DECISIONS + ' and current behavior in ' + SPECS);
  }
  const history = range ? checkHistory(args[1], args[2]) : { errors: [], ledgerMissing: false };
  errors.push(...history.errors);
  for (const error of errors) console.error(error);
  if (history.ledgerMissing) console.error(decisionIntentText(readAt(args[2])));
  if (errors.length) return 1;
  console.log('Decision ledger: ' + areas.size + ' areas, ' + uncovered + ' unassigned folders.');
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error.stderr?.trim() || error.message);
  process.exitCode = 1;
}
