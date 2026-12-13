import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { parse } from 'yaml';

// Node で直接実行する入口。Vitest は vite.config.mjs の setupFiles で一括して取り付ける。
export function unguardedEntries(root) {
  const read = name => fs.readFileSync(path.join(root, name), 'utf8');
  const files = dir => fs.readdirSync(path.join(root, dir), { recursive: true })
    .map(name => dir + '/' + name.replaceAll('\\', '/'));
  const entries = new Set();
  for (const file of files('.github/workflows').filter(f => /\.ya?ml$/.test(f))) {
    for (const job of Object.values(parse(read(file)).jobs)) {
      for (const { run } of job.steps ?? []) {
        for (const [, entry] of (run ?? '').matchAll(/\bnode\s+(?:--[\w=-]+\s+)*['"]?(?:\.\/)?(tests\/[\w./-]+\.[cm]?[jt]s)\b/g)) {
          entries.add(entry);
        }
      }
    }
  }

  for (const file of files('tests')) {
    if (/^tests\/(?:lint-[^/]+|delivery-cli|e2e|run|lib\/run-worker)\.mjs$/.test(file)
        || /^tests\/(?:desktop|browser|perf)\/.*\.[cm]?js$/.test(file)) {
      // ページ内で実行するスクリプトと Playwright に渡す関数式には Node の fs がない。
      if (file === 'tests/browser/remote-noise-page.mjs' || file === 'tests/browser/file-menu.cjs') continue;
      if (file.startsWith('tests/browser/') && file.endsWith('.cjs')) {
        const wrapped = ts.createSourceFile(file, '(' + read(file) + '\n)', ts.ScriptTarget.Latest);
        const [stmt] = wrapped.statements;
        if (!wrapped.parseDiagnostics.length && wrapped.statements.length === 1 && ts.isExpressionStatement(stmt)
            && ts.isParenthesizedExpression(stmt.expression)) {
          const expr = stmt.expression.expression;
          if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) continue;
        }
      }
      entries.add(file);
    }
  }

  // 共通の起動処理を通る入口は、その先の静的 import も確かめる。
  const guard = 'tests/lib/source-read-guard.cjs';
  const shared = new Set(['tests/lib/server.mjs', 'tests/lib/test-env.mjs', 'tests/lib/child-modal-rig.mjs']);
  const checked = new Map();
  function guarded(file) {
    if (checked.has(file)) return checked.get(file);
    checked.set(file, false);
    const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest);
    const statements = source.statements.filter(stmt =>
      !(ts.isExpressionStatement(stmt) && ts.isStringLiteral(stmt.expression)));
    const ok = statements.some((stmt, i) => {
      let specifier;
      if (ts.isImportDeclaration(stmt) && !stmt.importClause?.isTypeOnly) {
        specifier = stmt.moduleSpecifier.text;
      } else if (i === 0 && ts.isExpressionStatement(stmt) && ts.isCallExpression(stmt.expression)
          && ts.isIdentifier(stmt.expression.expression) && stmt.expression.expression.text === 'require') {
        specifier = stmt.expression.arguments[0]?.text;
      }
      if (!specifier?.startsWith('.')) return false;
      const target = path.posix.join(path.posix.dirname(file), specifier);
      return target === guard || (shared.has(target) && guarded(target));
    });
    checked.set(file, ok);
    return ok;
  }
  return [...entries].filter(file => !guarded(file)).sort();
}
