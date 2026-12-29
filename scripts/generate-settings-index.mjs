// web/settings-index.generated.mjs（設定の検索が探す欄の名前と、その欄があるページ・タブ）を、画面のソースから作る。
// 生成ファイルは編集元と同じコミットに含める。
// 使い方: node scripts/generate-settings-index.mjs（--check は古ければ失敗する。画面のソースとの一致は tests/unit/react-ui-lint.mjs が確かめる）
//
// 拾い方: 設定の登録（web/ui/frame/desktopSettings.tsx の page('<ページ>', …)）から、描く部品を順にたどる。
// `tab === '<タブ>'` の条件で、その部品がどのタブのものかを決める（条件の無い所は、全部のタブに共通のもの）。
// 拾うのは、行（SettingRow・AiChoiceRow の label）、節（SettingSection の title）、data-setting-label の属性。
//   - 名前は t('鍵')（三項の両側・同じファイルの定数でもよい）で書く。
//   - 名前がデータで決まる行・節（端末・エージェントの名前など）は unlisted を付ける（検索に載らない）。
//   - 鍵を組み立てているときは、行の中に settings-label: 鍵, 鍵 とコメントで書く。
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { settingsPages } from '../web/frame-settings.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = 'web/settings-index.generated.mjs';
const REGISTRY = 'web/ui/frame/desktopSettings.tsx';
/** 登録でなく、枠が直に描く本文（ブラウザー版で Plus の設定の契約が無いとき。web/ui/frame/SettingsBody.tsx） */
const FRAME_BODIES = [
  ['profile', 'web/ui/frame/settings/plus-page.tsx', 'PlusBrowserPage'],
  ['workspace', 'web/ui/frame/settings/plus-page.tsx', 'PlusWorkspacePage'],
];
const NAMED = new Map([['SettingRow', 'label'], ['AiChoiceRow', 'label'], ['SettingSection', 'title']]);
/** 名前を受け取って描くだけの部品。中には入らない */
const SHARED = /^web\/ui\/(?:components|patterns)\//;
export const banner = '// 生成ファイル。直さない。node scripts/generate-settings-index.mjs で、設定の画面のソースから作る。\n';

const isFunction = node => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node);

/**
 * 画面のソースから、欄の一覧と問題（どのページか分からない・名前が読めない）を作る
 * @param {{ read?: (file: string) => string | null, registry?: string, bodies?: typeof FRAME_BODIES, pages?: typeof settingsPages }} [options]
 */
export function readSettingsIndex({ read = file => { const at = path.join(ROOT, file); return existsSync(at) ? readFileSync(at, 'utf8') : null; },
  registry = REGISTRY, bodies = FRAME_BODIES, pages = settingsPages } = {}) {
  const modules = new Map();
  const fields = new Map();
  const problems = [];
  const reached = new Set();
  const walked = new Set();

  /** 1 ファイルの構文木・名前の宣言・取り込み */
  function load(file) {
    if (modules.has(file)) return modules.get(file);
    const source = read(file);
    if (source === null) return undefined;
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const module = { file, tree, functions: new Map(), values: new Map(), imports: new Map(), dynamic: [] };
    modules.set(file, module);
    const visit = node => {
      if (ts.isFunctionDeclaration(node) && node.name) module.functions.set(node.name.text, node);
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        if (isFunction(node.initializer)) module.functions.set(node.name.text, node.initializer);
        else if (!module.values.has(node.name.text)) module.values.set(node.name.text, node.initializer);
      }
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
        for (const item of node.importClause.namedBindings.elements) module.imports.set(item.name.text, { from: node.moduleSpecifier.text, name: (item.propertyName ?? item.name).text });
      }
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteralLike(node.arguments[0])) module.dynamic.push(node.arguments[0].text);
      ts.forEachChild(node, visit);
    };
    visit(tree);
    return module;
  }

  /** 取り込み先のファイル。画面のソース（.ts・.tsx）だけをたどる */
  function target(module, from) {
    if (!from.startsWith('.')) return undefined;
    const base = path.posix.join(path.posix.dirname(module.file), from);
    const file = [base, `${base}.tsx`, `${base}.ts`, `${base}/index.tsx`].find(name => /\.tsx?$/.test(name) && read(name) !== null);
    return file && !SHARED.test(file) ? load(file) : undefined;
  }

  /** 名前が指す部品・関数。無ければ undefined */
  function resolve(module, name) {
    const own = module.functions.get(name);
    if (own) return { module, node: own };
    const imported = module.imports.get(name);
    if (imported) {
      const from = target(module, imported.from);
      return from && follow(from, imported.name);
    }
    for (const from of module.dynamic) {
      const found = target(module, from);
      const node = found?.functions.get(name);
      if (node) return { module: found, node };
    }
    return undefined;
  }
  const follow = (module, name) => module.functions.has(name) ? { module, node: module.functions.get(name) } : resolve(module, name);

  /** 辞書の鍵。読めなければ null */
  function keysOf(module, node) {
    if (!node) return null;
    if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) return keysOf(module, node.expression);
    if (ts.isConditionalExpression(node)) {
      const both = [keysOf(module, node.whenTrue), keysOf(module, node.whenFalse)];
      return both.every(Boolean) ? both.flat() : null;
    }
    if (ts.isIdentifier(node)) return module.values.has(node.text) ? keysOf(module, module.values.get(node.text)) : null;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't') return literalsOf(node.arguments[0]);
    return null;
  }
  function literalsOf(node) {
    if (!node) return null;
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return literalsOf(node.expression);
    if (ts.isConditionalExpression(node)) {
      const both = [literalsOf(node.whenTrue), literalsOf(node.whenFalse)];
      return both.every(Boolean) ? both.flat() : null;
    }
    return null;
  }

  /** 条件が成り立つとき・成り立たないときのタブ。タブの話をしていない条件なら、どちらも今のまま */
  function narrow(condition, tabs) {
    if (!tabs.length) return [tabs, tabs];
    if (ts.isParenthesizedExpression(condition)) return narrow(condition.expression, tabs);
    if (ts.isPrefixUnaryExpression(condition) && condition.operator === ts.SyntaxKind.ExclamationToken) return narrow(condition.operand, tabs).toReversed();
    if (ts.isBinaryExpression(condition)) {
      const kind = condition.operatorToken.kind;
      if (kind === ts.SyntaxKind.AmpersandAmpersandToken) return [narrow(condition.right, narrow(condition.left, tabs)[0])[0], tabs];
      if (kind === ts.SyntaxKind.BarBarToken) {
        const [left, right] = [narrow(condition.left, tabs), narrow(condition.right, tabs)];
        const said = [left, right].filter(([yes]) => yes.length < tabs.length);
        return [said.length ? tabs.filter(tab => said.some(([yes]) => yes.includes(tab))) : tabs, tabs];
      }
      const name = [condition.left, condition.right].filter(ts.isStringLiteralLike).map(node => node.text).find(text => tabs.includes(text));
      const same = kind === ts.SyntaxKind.EqualsEqualsEqualsToken, other = kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
      if (!name || !(same || other)) return [tabs, tabs];
      const split = [[name], tabs.filter(tab => tab !== name)];
      return same ? split : split.toReversed();
    }
    // on('<タブ>') のような、タブを聞く小さな関数
    if (ts.isCallExpression(condition) && condition.arguments.length === 1 && ts.isStringLiteralLike(condition.arguments[0]) && tabs.includes(condition.arguments[0].text)) {
      const name = condition.arguments[0].text;
      return [[name], tabs.filter(tab => tab !== name)];
    }
    return [tabs, tabs];
  }

  const attribute = (element, name) => element.attributes.properties.find(item => ts.isJsxAttribute(item) && item.name.getText() === name);

  function add(module, element, page, tabs, all) {
    const tag = element.tagName.getText();
    const named = NAMED.get(tag) ?? 'data-setting-label';
    const own = attribute(element, named);
    if (!own) return;
    reached.add(element);
    if (attribute(element, 'unlisted')) return;
    const line = module.tree.getLineAndCharacterOfPosition(element.getStart()).line + 1;
    const said = /settings-label:\s*([\w.,\s]+)/.exec(element.getFullText())?.[1];
    const keys = said ? said.split(',').map(key => key.trim()).filter(Boolean) : keysOf(module, own.initializer);
    if (!keys) {
      problems.push({ rule: 'settings-index-label', file: module.file, line, message: `${tag} の名前の鍵が読めない。t('鍵') で書くか、データで決まる名前なら unlisted を付ける（組み立てた鍵は settings-label: 鍵, 鍵）` });
      return;
    }
    const items = literalsOf(attribute(element, 'item')?.initializer) ?? [];
    for (const label of keys) for (const at of !all.length || tabs.length === all.length ? [page] : tabs.map(tab => `${page}/${tab}`)) {
      const id = `${at} ${label}`;
      if (!fields.has(id)) fields.set(id, { at, label, ...(items.length === 1 && { item: items[0] }) });
    }
  }

  /** 部品の中身をたどる。tabs は、ここが描かれうるタブ */
  function walk(module, root, page, tabs, all) {
    const id = `${module.file}:${root.pos}:${page}:${tabs.join()}`;
    if (walked.has(id)) return;
    walked.add(id);
    const visit = (node, tabs) => {
      if (ts.isConditionalExpression(node)) {
        const [yes, no] = narrow(node.condition, tabs);
        visit(node.condition, tabs);
        visit(node.whenTrue, yes);
        visit(node.whenFalse, no);
        return;
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        visit(node.left, tabs);
        visit(node.right, narrow(node.left, tabs)[0]);
        return;
      }
      if (ts.isBlock(node)) {
        let here = tabs;
        for (const statement of node.statements) {
          visit(statement, here);
          // if (tab === 'x') return …; の後ろは、それ以外のタブ
          if (ts.isIfStatement(statement) && !statement.elseStatement && leaves(statement.thenStatement)) here = narrow(statement.expression, here)[1];
        }
        return;
      }
      if (ts.isIfStatement(node)) {
        const [yes, no] = narrow(node.expression, tabs);
        visit(node.expression, tabs);
        visit(node.thenStatement, yes);
        if (node.elseStatement) visit(node.elseStatement, no);
        return;
      }
      // 名前の付いた内側の関数は、使っている所でたどる
      if (ts.isFunctionDeclaration(node) && node !== root) return;
      if (ts.isVariableDeclaration(node) && node.initializer && isFunction(node.initializer) && ts.isIdentifier(node.name)) return;
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) add(module, node, page, tabs, all);
      if (ts.isIdentifier(node) && uses(node)) {
        const found = resolve(module, node.text);
        if (found) walk(found.module, found.node, page, tabs, all);
      }
      ts.forEachChild(node, child => visit(child, tabs));
    };
    ts.forEachChild(root, child => visit(child, tabs));
  }
  /** 名前を使っている所か（宣言・プロパティの名前は違う） */
  const uses = ({ parent, text }) => !((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isBindingElement(parent)) && parent.name?.getText() === text)
    && !ts.isJsxAttribute(parent);
  const leaves = node => ts.isReturnStatement(node) || (ts.isBlock(node) && node.statements.some(ts.isReturnStatement));
  const tabsOf = id => (pages.find(([page]) => page === id)?.[5] ?? []).map(([tab]) => tab);

  const main = load(registry);
  const start = node => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'page' && ts.isStringLiteralLike(node.arguments[0]) && node.arguments[1]) {
      const page = node.arguments[0].text;
      const tabs = tabsOf(page);
      walk(main, node.arguments[1], page, tabs, tabs);
      return;
    }
    ts.forEachChild(node, start);
  };
  start(main.tree);
  for (const [page, file, name] of bodies) {
    const module = load(file);
    const found = module && follow(module, name);
    if (!found) problems.push({ rule: 'settings-index-body', file, line: 0, message: `${name} が無い（scripts/generate-settings-index.mjs の FRAME_BODIES）` });
    else walk(found.module, found.node, page, tabsOf(page), tabsOf(page));
  }

  const order = new Map(pages.flatMap(([id, , , , , tabs = []]) => [id, ...tabs.map(([tab]) => `${id}/${tab}`)]).map((at, index) => [at, index]));
  return { fields: [...fields.values()].sort((a, b) => order.get(a.at) - order.get(b.at)), problems, reached, load, attribute };
}

/** 設定の画面のソースにあるのに、どのページからもたどれなかった行・節 */
export function unreachedFields(index, files) {
  const problems = [];
  for (const file of files) {
    const module = index.load(file);
    if (!module) continue;
    const visit = node => {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && !index.reached.has(node) &&
          index.attribute(node, NAMED.get(node.tagName.getText()) ?? 'data-setting-label')) {
        problems.push({ rule: 'settings-index-unreached', file, line: module.tree.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          message: `${node.tagName.getText()} が、どの設定のページにあるか分からない（web/ui/frame/desktopSettings.tsx の登録からたどれない）` });
      }
      ts.forEachChild(node, visit);
    };
    visit(module.tree);
  }
  return problems;
}

const textAt = (dictionary, key) => key.split('.').reduce((node, name) => node?.[name], dictionary);

/** 一覧の名前と言い換えの表が、辞書・ページの表にあるか */
export function checkNames({ fields, words, dictionary, pages }) {
  const problems = [];
  const known = new Set(pages.flatMap(([id, , , , , tabs = []]) => [`page.${id}`, ...tabs.map(([tab]) => `page.${id}/${tab}`)]));
  for (const { at, label } of fields) {
    const text = textAt(dictionary, label);
    if (typeof text !== 'string') problems.push({ rule: 'settings-index-key', message: `${at}: ${label} が辞書（web/locales/ja/ui.json）に無い` });
    else if (text.includes('{{')) problems.push({ rule: 'settings-index-params', message: `${at}: ${label} は名前に差し込みがある。データで決まる名前なら、行に unlisted を付ける` });
  }
  for (const [key, name] of Object.entries(words)) {
    if (key.startsWith('page.') ? !known.has(key) : typeof textAt(dictionary, key) !== 'string') {
      problems.push({ rule: 'settings-search-words', message: `SEARCH_WORDS の ${key} が、ページの表にも辞書にも無い` });
    }
    if (typeof textAt(dictionary, `settings.searchWords.${name}`) !== 'string') problems.push({ rule: 'settings-search-words', message: `settings.searchWords.${name} が辞書に無い` });
  }
  const used = new Set(Object.values(words));
  for (const name of Object.keys(textAt(dictionary, 'settings.searchWords') ?? {})) {
    if (!used.has(name)) problems.push({ rule: 'settings-search-words', message: `settings.searchWords.${name} は、SEARCH_WORDS のどこからも使われていない` });
  }
  return problems;
}

export function settingsIndexSource(fields) {
  const rows = fields.map(({ at, label, item }) => `  { at: '${at}', label: '${label}'${item ? `, item: '${item}'` : ''} },`);
  return `${banner}/** @type {ReadonlyArray<{ at: string, label: string, item?: string }>} at は 'ページ' か 'ページ/タブ'、label は辞書の鍵、item は出す条件の名前 */\n`
    + `export const SETTINGS_INDEX = [\n${rows.join('\n')}\n];\n`;
}

export function generateSettingsIndex({ check = false, index = readSettingsIndex() } = {}) {
  const source = settingsIndexSource(index.fields);
  const at = path.join(ROOT, TARGET);
  const current = existsSync(at) ? readFileSync(at, 'utf8').replace(/\r\n/g, '\n') : null;
  if (current === source) return false;
  if (check) throw new Error(`${TARGET} が古い。node scripts/generate-settings-index.mjs で作り直す`);
  writeFileSync(at, source);
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const index = readSettingsIndex();
  for (const problem of index.problems) console.error(`${problem.file}:${problem.line}  ${problem.message}`);
  const changed = generateSettingsIndex({ check: process.argv.includes('--check'), index });
  console.log(changed ? `updated ${TARGET} (${index.fields.length})` : `${TARGET} is up to date`);
  if (index.problems.length) process.exitCode = 1;
}
