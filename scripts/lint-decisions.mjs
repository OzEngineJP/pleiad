import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { checkPages, comparePage, legalLimits, legalSpec, pages, rules } from './lint-legal-pages.mjs';

const AREAS = 'docs/decision-areas.json';
const LIMITS = 'docs/decision-limits.json';
const MAGIC = 'docs/magic-number-limits.json';
const SCHEMA = 'docs/decision-frontmatter.schema.json';
const DECISIONS = 'docs/decisions/';
const SPECS = 'docs/specs/';
const LEGACY = ['docs', 'adr'].join('/') + '/';
const SLUG = '[a-z][a-z0-9]*(?:-[a-z0-9]+)*';
const slug = new RegExp('^' + SLUG + '$');
const markdown = /\.mdx?$/i;
const SELF_EXEMPT = ['scripts/lint-decisions.mjs', 'tests/unit/decision-ledger.mjs'];
const decisionHeadings = ['決定', '理由', '守り方'];
const MAX_DECISION_LINES = 35;
const MAX_DECISION_BYTES = 1600;
const limitFields = ['decisions', 'specBytes'];
// A raised limit keeps a little room so the next small change to the same area
// does not rewrite the entry again: +2 decisions, and 2.5% of the spec bytes
// rounded up to a multiple of 100.
const DECISION_HEADROOM = 2;
const SPEC_HEADROOM_PER_MILLE = 25;
const SPEC_ROUNDING_BYTES = 100;
const raisedLimit = {
  decisions: used => used + DECISION_HEADROOM,
  specBytes: used => Math.ceil(used * (1000 + SPEC_HEADROOM_PER_MILLE) / (1000 * SPEC_ROUNDING_BYTES)) * SPEC_ROUNDING_BYTES,
};
const limitsTrailer = 'Decision: policy/limits edit';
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
  const limits = readJson(read, LIMITS);
  const object = z => z && typeof z === 'object' && !Array.isArray(z);
  if (!object(policy?.areas) || !Array.isArray(policy.allowedMarkdown) ||
      Object.keys(policy).length !== 2 || !object(limits)) {
    throw new Error('invalid area list or document limits');
  }
  const entries = Object.entries(policy.areas);
  if (!entries.length || Object.keys(limits).length !== entries.length) {
    throw new Error('every area needs exactly one limit entry');
  }
  const roots = [];
  for (const [area, paths] of entries) {
    if (!slug.test(area) || !Array.isArray(paths) || !paths.length || !paths.every(repoPath)) {
      throw new Error('invalid area paths for ' + area);
    }
    if (!Object.hasOwn(limits, area) || !object(limits[area]) ||
        Object.keys(limits[area]).length !== limitFields.length ||
        !limitFields.every(field => Number.isSafeInteger(limits[area][field]) && limits[area][field] >= 0)) {
      throw new Error('invalid document limits for ' + area);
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
  return { roots, limits, allowed };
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
  const { roots, limits, allowed } = readPolicy(read);
  const ajv = new Ajv({ allErrors: true });
  ajv.addSchema(readJson(read, SCHEMA), SCHEMA);
  const validators = {
    Decision: ajv.compile({ $ref: SCHEMA + '#/definitions/decision' }),
    Spec: ajv.compile({ $ref: SCHEMA + '#/definitions/spec' }),
  };
  const usage = new Map(Object.keys(limits).map(area => [area, { decisions: 0, specBytes: 0 }]));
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
      const budget = usage.get(area);
      if (!budget) {
        fail('unknown area ' + area);
        continue;
      }
      const bytes = Buffer.byteLength(source);
      if (kind === 'Decision') {
        budget.decisions += 1;
        if (!decisionBody(body)) fail('expected only the non-empty sections 決定, 理由, 守り方, in order');
        if (bytes > MAX_DECISION_BYTES || source.replace(/\n$/, '').split('\n').length > MAX_DECISION_LINES) {
          fail('decision exceeds 35 lines or 1600 UTF-8 bytes');
        }
      } else {
        budget.specBytes = bytes;
        if (!body.startsWith('## ') || !body.split('\n').some(line => line.trim() && !line.trimStart().startsWith('#'))) {
          fail('spec must begin with a heading and describe current behavior');
        }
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
  const limitUpdates = [];
  if (errors.length) return { errors, limitUpdates, usage, uncovered: uncovered.size };
  // Limits are ceilings: usage at or below the limit passes, so parallel changes
  // to one area do not all rewrite the same entry. Only an overflow fails.
  const areas = Object.keys(limits);
  for (const [i, area] of areas.entries()) {
    const used = usage.get(area);
    const raised = {};
    let needsUpdate = false;
    for (const field of limitFields) {
      const limit = limits[area][field];
      raised[field] = used[field] > limit ? raisedLimit[field](used[field]) : limit;
      if (used[field] > limit) {
        needsUpdate = true;
        errors.push(area + ': ' + field + ' ' + used[field] + ' exceeds the limit ' + limit);
      }
    }
    if (needsUpdate) {
      const comma = i === areas.length - 1 ? '' : ',';
      limitUpdates.push(`  "${area}": { "decisions": ${raised.decisions}, "specBytes": ${raised.specBytes} }${comma}`);
    }
  }
  return { errors, limitUpdates, usage, uncovered: uncovered.size };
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
  if (delta.has(LIMITS)) expected.add(limitsTrailer);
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
  const resolve = ref => git(['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).trim();
  const commits = git(['rev-list', '--reverse', '--topo-order', '--parents', resolve(base) + '..' + resolve(head)]).trim();
  for (const line of commits ? commits.split('\n') : []) {
    const [commit, first, ...otherParents] = line.split(' ');
    const fail = message => errors.push(commit.slice(0, 12) + ': ' + message);
    const message = git(['show', '-s', '--format=%B', commit]);
    const { delta, combined } = newChanges(first, otherParents, commit);
    checkTrailers(delta, first, commit, message, fail, combined);
  }
  return errors;
}

async function main(args) {
  if (args.length === 2 && args[0] === '--commit-msg') {
    const message = readFileSync(args[1], 'utf8');
    const delta = stagedChanges();
    const policies = [AREAS, LIMITS, MAGIC, legalLimits, ...legalFiles];
    const touchesDocuments = [...delta.keys()].some(file => managedPath(file) || policies.includes(file) || file.startsWith(LEGACY));
    // A Decision trailer in the message is checked even when no document changed,
    // so a free-form line fails here as it would in CI instead of passing locally.
    if (!touchesDocuments && !parsedTrailers(message).some(line => decisionTrailer.test(line))) return 0;
    const errors = [];
    checkTrailers(delta, 'HEAD', null, message, error => errors.push(error));
    for (const error of errors) console.error(error);
    return errors.length ? 1 : 0;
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
  const { errors, limitUpdates, usage, uncovered } = await checkTree(files, legacy, readFile);
  if (usage.has('public-site')) {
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
  if (limitUpdates.length) {
    const trailers = staged ? expectedTrailers(stagedChanges(), 'HEAD', null, () => {}) : new Set();
    trailers.add(limitsTrailer);
    errors.push('Replace these entries in ' + LIMITS + ':', ...limitUpdates,
      'Add these Git trailers at the end of the commit message (write your reason in Why):', ...trailers, whyTemplate);
  }
  if (range) errors.push(...checkHistory(args[1], args[2]));
  for (const error of errors) console.error(error);
  if (errors.length) return 1;
  const totals = [...usage.values()];
  console.log('Decision ledger: ' + totals.reduce((sum, area) => sum + area.decisions, 0) +
    ' decisions, ' + totals.filter(area => area.specBytes).length + ' specifications, ' +
    usage.size + ' areas, ' + uncovered + ' unassigned folders.');
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error.stderr?.trim() || error.message);
  process.exitCode = 1;
}
