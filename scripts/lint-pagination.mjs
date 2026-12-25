import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';
import { registry } from '../core/ops/index.mjs';
import { COMMANDS } from '../core/protocol.mjs';

function unwrap(schema) {
  while (schema && ['optional', 'default', 'nullable', 'readonly'].includes(schema.type)) schema = schema.unwrap();
  return schema;
}

export function missing({ id, risk, input, output, paging }) {
  if (risk !== 'read') return [];
  // Single records, finite choices and state snapshots explain their scope at the operation.
  if (typeof paging?.fixed === 'string' && paging.fixed.trim()) return [];
  const result = unwrap(output);
  const fields = result?.shape ?? {};
  if (result?.type !== 'array' && !Object.values(fields).some(field => unwrap(field)?.type === 'array')
    && !/\.(list|search|threads)/i.test(id)) return [];
  const args = unwrap(input)?.shape ?? {};
  const limit = unwrap(args.limit ?? args.perChannel);
  const errors = [];
  if (limit?.type !== 'number' || !limit.isInt || !(limit.minValue >= 1) || !(limit.maxValue < Number.MAX_SAFE_INTEGER)) errors.push('limit');
  const position = field => ['string', 'number', 'tuple'].includes(unwrap(field)?.type);
  if (!['cursor', 'before', 'after', 'offset'].some(key => position(args[key]))) errors.push('cursor');
  if (!['next', 'nextCursor', 'nextBefore', 'nextAfter', 'nextOffset'].some(key => position(fields[key]))) errors.push('next');
  if (args.all) errors.push('all');
  return errors;
}

export function screen(file, source) {
  const found = [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const index = node.arguments.findIndex(ts.isStringLiteralLike);
      const op = node.arguments[index]?.text;
      const args = node.arguments[index + 1];
      if (['agentTasks', 'listSessions', 'listMessages', 'loadSession'].includes(op)
        && (args ? ts.isObjectLiteralExpression(args) : /request|command|cmd|invoke/i.test(node.expression.getText(tree)))
        && !args?.properties.some(p => ['limit', 'window', 'taskIds', 'tail', 'older'].includes(p.name?.text)
          || (op === 'agentTasks' && p.name?.text === 'page' && ts.isPropertyAssignment(p)
            && ts.isObjectLiteralExpression(p.initializer) && p.initializer.properties.some(field => field.name?.text === 'size'))
          || (op === 'loadSession' && (ts.isSpreadAssignment(p) || p.name?.text === 'conversationCost')))) {
        found.push(file + ' ' + op + ' limit');
      }
    }
    if (ts.isObjectLiteralExpression(node)) {
      const parent = node.parent;
      const op = ts.isCallExpression(parent) ? parent.arguments.find(ts.isStringLiteralLike)?.text :
        ts.isVariableDeclaration(parent) ? parent.name.getText(tree) : undefined;
      for (const prop of node.properties) {
        if (!ts.isPropertyAssignment(prop) || op === 'notifications.markRead') continue;
        const key = prop.name.text, value = prop.initializer.getText(tree);
        if ((key === 'all' && (value === 'true' || (op && ts.isCallExpression(parent) && value !== 'false'))) ||
            (key === 'listed' && value === 'true' && file.endsWith('/session-list-sync.mjs')) ||
            (key === 'limit' && (value !== 'null' || (op && ts.isCallExpression(parent))) && /^(?:-1|0|Infinity|null|Number\.MAX_SAFE_INTEGER|['"]all['"])$/.test(value))) {
          found.push(file + ' ' + (op ?? 'options') + ' ' + key);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return found;
}

export function violations() {
  const counts = {};
  const add = key => { counts[key] = (counts[key] ?? 0) + 1; };
  for (const op of registry.ops) for (const key of missing(op)) add(op.id + ' ' + key);
  const legacy = registry.legacyCommands();
  for (const name of COMMANDS) {
    if (!legacy.has(name) && /^(?:list[A-Z]|agentTasks$|search[A-Z])/.test(name)) add('legacy ' + name);
  }
  for (const path of fs.readdirSync('web', { recursive: true })) {
    const file = 'web/' + path.replaceAll('\\', '/');
    if (!/\.[cm]?[jt]sx?$/.test(file) || /^web\/(generated|vendor)\//.test(file)) continue;
    const source = fs.readFileSync(file, 'utf8');
    if (/\b(?:all|listed|limit)['"]?\s*:|agentTasks|listSessions|listMessages|loadSession/.test(source)) screen(file, source).forEach(add);
  }
  return counts;
}

export function increases(current, previous) {
  return Object.entries(current).flatMap(([key, value]) => {
    const max = Object.hasOwn(previous, key) ? previous[key] : 0;
    if (!Number.isSafeInteger(value) || value < 1 || value > max) {
      return [`${key}: ${value} > ${max}. Remove the new exception or lower its count.`];
    }
    return [];
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = process.argv[2] ?? 'origin/main';
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
  const errors = [];
  for (const file of ['tests/pagination-exceptions.json', 'tests/visible-exceptions.json']) {
    const allowed = JSON.parse(fs.readFileSync(file, 'utf8'));
    // Only the introducing PR has no file on the target branch.
    if (git('ls-tree', '--name-only', base, '--', file).trim()) {
      errors.push(...increases(allowed, JSON.parse(git('show', base + ':' + file))));
    }
    if (file.includes('pagination')) {
      const actual = violations();
      for (const key of new Set([...Object.keys(actual), ...Object.keys(allowed)])) {
        if (actual[key] !== allowed[key]) errors.push(
          `${key}: ${actual[key] ?? 0} violations, allowed 0 (exception ${allowed[key] ?? 0}). ` +
          (actual[key] > (allowed[key] ?? 0) ? 'Provide a bounded limit, cursor and next position. Remove unbounded list calls.' : 'Shrink ' + file));
      }
    }
  }
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  }
}
