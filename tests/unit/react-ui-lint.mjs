import { comparisonRef, comparisonSources, git } from '../lib/lint-comparison.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';
import react from 'eslint-plugin-react';
import ts from 'typescript';
import parser from '@typescript-eslint/parser';
import { webUiFindings } from '../lib/react-ui-inventory.mjs';
import { ITEM_SHOWS, showsRule } from '../../web/setting-shows.mjs';
import { checkNames, generateSettingsIndex, readSettingsIndex, unreachedFields } from '../../scripts/generate-settings-index.mjs';
import { settingsPages } from '../../web/frame-settings.mjs';
import { SEARCH_WORDS } from '../../web/settings-search.mjs';

export const name = 'react-ui-lint';
export const title = 'React の部品は共通部品と画面のデータ層を使う';
const root = fileURLToPath(new URL('../../', import.meta.url));
const baselinePath = 'tests/fixtures/react-ui-baseline.json';
const inventoryPath = 'tests/fixtures/react-legacy-dom-inventory.md';
// 0.47.0-beta.6 より前の比較元は、仕分け表を docs/migrations/react/ に置いていた。
const formerInventoryPaths = ['docs/migrations/react/legacy-dom-inventory.md'];
// 比べる相手（main）の記録にある旧い名前のファイルを、改名後の名前へ読み替える（#134 の名前の移行）。
// 名前だけが変わったファイルの違反が「新しく増えた」と数えられないようにする。
const renamedSinceBase = {
  'web/ply-instructions-card.mjs': 'web/pleiad-instructions-card.mjs', // legacy-name-ok
  'web/remote-badge.mjs': 'web/remote-shell.mjs', // U-5-1: モバイル殻・リモート窓用の最小抽出
};
const renamePath = file => renamedSinceBase[file] ?? file;
const renameKey = key => {
  const old = Object.keys(renamedSinceBase).find(file => key.startsWith(file + ' '));
  return old ? renamedSinceBase[old] + key.slice(old.length) : key;
};
const renameKeys = counts => Object.fromEntries(Object.entries(counts).map(([key, value]) => [renameKey(key), value]));
const authored = file => /\.(?:[cm]?[jt]sx?|html)$/.test(file) &&
  !/^web\/(generated|vendor|locales)\//.test(file);
const controls = ['button', 'input', 'select', 'textarea', 'dialog'];
const sharedRoles = ['menu', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'tablist', 'tab', 'tabpanel', 'dialog', 'alertdialog'];
const transport = /(^|\/)(transport|client|browser-view|browser-wire|bulk-replies)(\.[cm]?[jt]sx?)?(?:[?#].*)?$/;
const property = node => node?.name ?? node?.value;

const screenRules = {
  rules: {
    boundary: {
      create(context) {
        function report(node, operation) {
          context.report({ node, message: 'Use the shared UI or data layer ({{operation}}).', data: { operation } });
        }
        return {
          ImportExpression(node) {
            if (typeof node.source.value !== 'string' || transport.test(node.source.value)) report(node, 'dynamic import');
          },
          Identifier(node) {
            if (['WebSocket', 'fetch', 'XMLHttpRequest', 'EventSource', 'cmd'].includes(node.name)) report(node, node.name);
          },
          CallExpression(node) {
            const method = property(node.callee.property);
            if (method === 'cmd' ||
                (method === 'createElement' && controls.includes(property(node.arguments[0]))) ||
                ['querySelector', 'querySelectorAll', 'getElementById', 'insertAdjacentHTML', 'replaceChildren'].includes(method)) {
              report(node, method);
            }
          },
          MemberExpression(node) {
            const method = property(node.property);
            if (['innerHTML', 'outerHTML'].includes(method)) report(node, method);
          },
          JSXAttribute(node) {
            if (property(node.name) === 'dangerouslySetInnerHTML') report(node, 'dangerouslySetInnerHTML');
            const tag = property(node.parent.name);
            if (property(node.name) === 'role' && /^[a-z]/.test(tag) &&
                sharedRoles.includes(node.value?.value) && !context.filename.includes('/ui/components/')) {
              report(node, node.value.value);
            }
          },
        };
      },
    },
  },
};

function webSources(directory) {
  return readdirSync(path.join(directory, 'web'), { recursive: true, withFileTypes: true })
    .filter(item => item.isFile())
    .map(item => path.relative(directory, path.join(item.parentPath, item.name)).replaceAll('\\', '/'))
    .filter(authored).sort();
}

/** 設定の 1 行になる部品。item を必ず書く */
const ROWS = new Set(['SettingRow', 'AiChoiceRow']);
const SCREEN_DIRS = ['web/ui/frame/settings/', 'web/ui/data-location/'];

/** 式が取りうる文字列（三項の両側も）。読めない式は null */
function literals(node) {
  if (!node) return null;
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return literals(node.expression);
  if (ts.isConditionalExpression(node)) {
    const both = [literals(node.whenTrue), literals(node.whenFalse)];
    return both.every(Boolean) ? both.flat() : null;
  }
  return null;
}

// 画面の走査で既に作った構文木を使う。設定画面の行には item が必須。
function settingVisitor(file, tree, used, problems) {
  const screen = SCREEN_DIRS.some(dir => file.startsWith(dir));
  const at = node => tree.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const names = (node, values) => {
    for (const name of values) {
      used.add(name);
      if (!showsRule(name)) problems.push({ rule: 'setting-shows-name', file, line: at(node), message: `${name}: 欄が無い（web/setting-shows.mjs の ITEM_SHOWS か、設定の defineSetting の shows）` });
    }
  };
  return node => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ROWS.has(node.tagName.getText())) {
      const item = node.attributes.properties.find(property => ts.isJsxAttribute(property) && property.name.getText() === 'item');
      const values = item ? literals(item.initializer) : null;
      if (values) names(node, values);
      else if (screen) problems.push({ rule: 'setting-shows-row', file, line: at(node), message: '設定の行が欄を指していない。item="設定のキーか項目の名前" を文字列で書く' });
    }
    // 節の item は任意（中の行がそれぞれ持つ）。書いてあれば名前を確かめる
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText() === 'SettingSection') {
      const item = node.attributes.properties.find(property => ts.isJsxAttribute(property) && property.name.getText() === 'item');
      if (item) names(node, literals(item.initializer) ?? []);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'shows') {
      const values = literals(node.arguments[0]);
      if (values) names(node, values);
    }
  };
}

function checkSettingDetector(t) {
  const found = source => {
    const file = 'web/ui/frame/settings/Planted.tsx';
    return inventory([file], () => source).settingProblems.map(problem => problem.rule);
  };
  const cases = [
    ['item の無い行は落ちる', () => found('const a = <SettingRow label="x" />;').includes('setting-shows-row')],
    ['item の無い「使う AI」の行は落ちる', () => found('const a = <AiChoiceRow label="x" />;').includes('setting-shows-row')],
    ['読めない式の item は落ちる', () => found('const a = <SettingRow item={name} label="x" />;').includes('setting-shows-row')],
    ['欄の無い名前は落ちる', () => found('const a = <SettingRow item="planted.name" label="x" />;').includes('setting-shows-name')],
    ['欄の無い shows() は落ちる', () => found("const a = shows('planted.name');").includes('setting-shows-name')],
    ['正しい書き方は通る', () => found(`const a = <SettingRow item={x ? 'voice' : 'account'} label="x" />;`).length === 0],
  ];
  for (const [label, run] of cases) t.ok(label, run());
}

/**
 * 設定の検索が探す欄の一覧（scripts/generate-settings-index.mjs が画面のソースから作る）。見つけ方の試験は settings-index。
 *   - 置いてある一覧が、今の画面から作ったものと同じ
 *   - 行と節の名前が t('鍵') で読め、どれかのページからたどれる（データで決まる名前には unlisted を付ける）
 *   - 一覧の名前と、言い換えの表（SEARCH_WORDS）の両側が、辞書とページの表にある
 */
function settingsIndex(files) {
  const known = new Set(files);
  const index = readSettingsIndex({ read: file => known.has(file) ? read(file) : null });
  const screens = files.filter(file => file.endsWith('.tsx') && SCREEN_DIRS.some(dir => file.startsWith(dir)));
  const names = checkNames({ fields: index.fields, words: SEARCH_WORDS, dictionary: JSON.parse(read('web/locales/ja/ui.json')), pages: settingsPages });
  const problems = [...index.problems, ...unreachedFields(index, screens), ...names.map(problem => ({ ...problem, file: 'web/settings-search.mjs', line: 0 }))]
    .map(p => `${p.file}:${p.line} [${p.rule}] ${p.message}`);
  try { generateSettingsIndex({ check: true, index }); } catch (error) { problems.push(error.message); }
  return { problems, fields: index.fields.length };
}

function inventory(files, read) {
  const used = new Set(), settingProblems = [];
  let callSites = 0, callFiles = 0;
  for (const file of files) {
    const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
    const check = file.startsWith('web/ui/') && file.endsWith('.tsx')
      ? settingVisitor(file, source, used, settingProblems) : null;
    let count = 0;
    function walk(node) {
      check?.(node);
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'cmd') {
        count++;
      }
      ts.forEachChild(node, walk);
    }
    walk(source);
    callSites += count;
    if (count) callFiles++;
  }
  const unused = Object.keys(ITEM_SHOWS).filter(name => !used.has(name));
  return { callSites, callFiles, settingProblems, unused };
}

function metric(files, read, retained) {
  return {
    clientLines: read('web/client.mjs').trimEnd().split(/\r?\n/).length,
    ...inventory(files.filter(file => !file.endsWith('.html')), read),
    webCounts: webInventory(files, read, retained),
  };
}
const read = file => readFileSync(path.join(root, file), 'utf8');

function retainedPaths(document) {
  const section = /^## 残す\r?\n([\s\S]*?)(?=^## )/m.exec(document)?.[1];
  if (!section) throw new Error('Missing retained DOM inventory section');
  return new Set([...section.matchAll(/^\| \x60(web\/[^\x60]+)\x60 \| \S.* \|\r?$/gm)].map(row => row[1]));
}

function webInventory(files, read, retained) {
  const counts = {};
  for (const file of files) {
    for (const [kind, count] of Object.entries(webUiFindings(file, read(file), retained.has(file)))) {
      counts[file + ' ' + kind] = count;
    }
  }
  return Object.fromEntries(Object.entries(counts).sort());
}

/**
 * main より増えたキーのうち、理由の付いていないもの。理由（baseline の reasons[キー]）が許すのは、
 * この PR で理由を足したか書き換えた（比べる相手の版の reasons と違う）ときだけ。空・空白だけの理由は許さない。
 * main に入った後は理由が main の版と同じになるので、次に同じキーを増やす PR は理由を書き換える差分が必ず要る
 */
export function unexplainedGrowth(current, previousWeb, previousReasons) {
  const reasons = current.reasons ?? {};
  const explained = key => typeof reasons[key] === 'string' && reasons[key].trim() !== '' &&
    reasons[key] !== (previousReasons ?? {})[key];
  return Object.keys(current.webCounts).filter(key => current.webCounts[key] > (previousWeb[key] ?? 0) && !explained(key));
}

/** 理由のキーが今の実測に無い（もう使っていない）もの。古い理由を残さない */
export const staleReasons = current => Object.keys(current.reasons ?? {}).filter(key => !(key in current.webCounts));

function checkDetector(t) {
  const reasonCases = [
    ['理由を足して増やす', { webCounts: { a: 2 }, reasons: { a: '数えるのに DOM を読むしかない' } }, { a: 1 }, {}, []],
    ['理由なしで増やす', { webCounts: { a: 2 } }, { a: 1 }, {}, ['a']],
    ['空白だけの理由で増やす', { webCounts: { a: 2 }, reasons: { a: '  ' } }, { a: 1 }, {}, ['a']],
    ['理由を変えずに増やす', { webCounts: { a: 2 }, reasons: { a: '同じ理由' } }, { a: 1 }, { a: '同じ理由' }, ['a']],
    ['理由を書き換えて増やす', { webCounts: { a: 2 }, reasons: { a: '新しい理由' } }, { a: 1 }, { a: '古い理由' }, []],
    ['基準を編集せずに減らす', { webCounts: { a: 1 } }, { a: 2 }, {}, []],
    ['増やさなければ理由は要らない', { webCounts: { a: 1 } }, { a: 1 }, {}, []],
  ];
  for (const [label, current, previousWeb, previousReasons, expected] of reasonCases) {
    const actual = unexplainedGrowth(current, previousWeb, previousReasons);
    t.ok('増加の理由の検査: ' + label, JSON.stringify(actual) === JSON.stringify(expected), JSON.stringify(actual));
  }
  t.ok('増加の理由の検査: 今の実測に無いキーの理由は古い理由として落とす',
    JSON.stringify(staleReasons({ webCounts: { a: 1 }, reasons: { a: '使っている', b: '消えたキー' } })) === '["b"]' &&
    staleReasons({ webCounts: { a: 1 } }).length === 0);
  const cases = [
    ['good.tsx', "// document.querySelector('x');\nconst el = value => value; el('button'); <Checkbox checked />;", {}],
    ['bad.tsx', '<><input type="checkbox"/><Button role="switch"/><textarea/></>;',
      { 'control input': 1, 'control checkbox': 1, 'control switch': 1, 'control textarea': 1 }],
    ['aliases.tsx', "import { el as make } from './dom.mjs'; import { Input as Field } from './Controls';" +
        "const build = make; build('button'); <Field type={multi ? 'checkbox' : 'radio'}/>;" +
        "const run = ctx['cmd']; const { cmd: send } = deps; node.querySelector('div');",
      { 'dom el': 1, 'control button': 1, 'control checkbox': 1, 'control radio': 1, 'command injected': 2, 'dom querySelector': 1 }],
    ['template.mjs', 'const html = \x60<template><input type="$' + "{multi ? 'checkbox' : 'radio'}" + '"><select></select></template>\x60;',
      { 'control input': 1, 'control checkbox': 1, 'control radio': 1, 'control select': 1 }],
    ['page.html', '<!-- <input> --><button role="switch">Go</button><script>document.body.replaceChildren()</script>',
      { 'control button': 1, 'control switch': 1, 'dom replaceChildren': 1, 'dom document.body': 1 }],
    ['input.mjs', "const input = doc['createElement']('input'); input.type = 'checkbox';",
      { 'dom createElement': 1, 'control input': 1, 'control checkbox': 1 }],
    ['walker.mjs', "document.createTreeWalker(root, 1); doc['createNodeIterator'](root);",
      { 'dom createTreeWalker': 1, 'dom createNodeIterator': 1 }],
    ['retained.mjs', "document.body.innerHTML = '<input>'; ctx.cmd();",
      { 'control input': 1, 'command injected': 1 }, true],
  ];
  const sorted = value => JSON.stringify(Object.entries(value).sort());
  for (const [file, source, expected, retained] of cases) {
    const actual = webUiFindings('web/' + file, source, retained);
    t.ok('検出器の試験 ' + file, sorted(actual) === sorted(expected), JSON.stringify(actual));
  }
}

export default function (t) {
  checkDetector(t);
  checkSettingDetector(t);
  const files = webSources(root);
  const linter = new Linter({ cwd: root });
  const problems = [];
  for (const file of files.filter(file => file.startsWith('web/ui/') && !/^web\/ui\/(data\/|entry\.tsx$)/.test(file))) {
    const config = {
      files: ['**/*.{js,jsx,ts,tsx,mjs}'],
      plugins: { react, screen: screenRules },
      languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
      linterOptions: { noInlineConfig: true },
      rules: {
        'react/forbid-elements': file.startsWith('web/ui/components/') ? 'off' : ['error', { forbid: controls }],
        'no-restricted-imports': ['error', { patterns: [{ regex: transport.source }] }],
        'screen/boundary': 'error',
        // 設定の保存は停止中でも待ち行列を通るよう、ホストへ直接送らない。
        'no-restricted-syntax': file.startsWith('web/ui/frame/settings/') ? ['error',
          ...['CallExpression[callee.name="requestHost"]', 'CallExpression[callee.property.name="requestHost"]',
            'CallExpression[callee.object.name="transport"][callee.property.name="request"]',
            'CallExpression[callee.property.name="hostConnection"]'].map(selector => ({
            selector, message: '設定の読み書きは settingsConnection.requestFor で画面に渡してください',
          })),
        ] : 'off',
      },
    };
    for (const problem of linter.verify(read(file), config, { filename: file })) {
      problems.push(`${file}:${problem.line} [${problem.ruleId}] ${problem.message}`);
    }
  }
  t.ok('新設した React 部品・組み立て役・フックの例外は 0 件', problems.length === 0, problems.join('\n'));
  // プルダウンは共通の Select（ui-select。開いた一覧を .clist の面にする）1 つに集める。
  const rawSelects = files.filter(file => file.startsWith('web/ui/components/') && file !== 'web/ui/components/Input.tsx' &&
    /<select\b/.test(read(file).replace(/\/\/.*$/gm, '')));
  t.ok('部品の中でも <select> は共通の Select だけが出す', rawSelects.length === 0, rawSelects.join('\n'));
  t.ok('共通の Select は ui-select の面を付ける', /'ui-select'/.test(read('web/ui/components/Input.tsx')) &&
    /\.ui-select::picker\(select\)/.test(read('web/style.css')));
  const before = JSON.parse(read(baselinePath));
  const retained = retainedPaths(read(inventoryPath));
  const after = metric(files, read, retained);
  t.ok('設定の行と shows() が表示条件のある名前を指す', !after.settingProblems.length,
    after.settingProblems.map(p => `${p.file}:${p.line} [${p.rule}] ${p.message}`).join('\n'));
  t.ok('表示条件を定義した項目は画面で使われている', !after.unused.length, after.unused.join(', '));
  const searched = settingsIndex(files);
  t.ok('設定の検索の一覧は画面のソースと同じで、どの欄もページと辞書にある', !searched.problems.length, searched.problems.join('\n'));
  t.ok('設定の検索の一覧は空でない', searched.fields > 0);
  const current = { webCounts: after.webCounts, reasons: before.reasons };
  const stale = staleReasons(current);
  t.ok('理由は今も検出される操作だけを指す', stale.length === 0, stale.join('\n'));
  t.ok('画面の入口と直接呼び出しが段 1 の親コミット以下',
    after.clientLines <= before.clientLines && after.callSites <= before.callSites && after.callFiles <= before.callFiles,
    `${after.clientLines} 行、${after.callFiles} ファイル、${after.callSites} 呼び出し`);

  const ref = comparisonRef(name);
  if (!ref) return;
  const previous = JSON.parse(git('show', `${ref}:${baselinePath}`));
  const previousInventory = [inventoryPath, ...formerInventoryPaths]
    .find(file => git('ls-tree', '--name-only', ref, file).trim());
  const baseRetained = previousInventory ? retainedPaths(git('show', `${ref}:${previousInventory}`)) : retained;
  const previousRetained = new Set([...baseRetained].map(renamePath));
  // 比べる相手は、記録ではなく main の実物をこの検出器で数える（検出する名前を足したとき、既存の分が「増えた」と数えられないように）
  const sources = comparisonSources(ref, ['web'], authored);
  const previousWeb = renameKeys(webInventory(sources.keys(), file => sources.get(file), baseRetained));
  const grewWeb = unexplainedGrowth(current, previousWeb, renameKeys(previous.reasons ?? {}));
  const addedRetained = [...retained].filter(file => !previousRetained.has(file));
  t.ok('web 全体の操作の増加には理由が必要で、DOM 操作の許可一覧は増やさない',
    grewWeb.length === 0 && addedRetained.length === 0, [...grewWeb, ...addedRetained].join('\n'));
  const raisedCaps = ['clientLines', 'callSites', 'callFiles'].filter(key => before[key] > previous[key]);
  t.ok('上限は引き上げない', raisedCaps.length === 0, raisedCaps.join('\n'));
}
