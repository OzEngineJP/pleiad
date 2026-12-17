import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';
import react from 'eslint-plugin-react';
import ts from 'typescript';
import parser from '@typescript-eslint/parser';
import { webUiFindings } from '../lib/react-ui-inventory.mjs';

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

function inventory(files, read) {
  const counts = {};
  let callSites = 0, callFiles = 0;
  for (const file of files) {
    const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
    let count = 0;
    function walk(node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'cmd') {
        const argument = node.arguments[0];
        const identifier = argument && ts.isStringLiteralLike(argument) ? argument.text : '<dynamic>';
        const key = `legacy-command ${file} ${identifier}`;
        counts[key] = (counts[key] ?? 0) + 1;
        count++;
      }
      ts.forEachChild(node, walk);
    }
    walk(source);
    callSites += count;
    if (count) callFiles++;
  }
  return { counts: Object.fromEntries(Object.entries(counts).sort()), callSites, callFiles };
}

function metric(files, read, retained) {
  return {
    clientLines: read('web/client.mjs').trimEnd().split(/\r?\n/).length,
    ...inventory(files.filter(file => !file.endsWith('.html')), read),
    webCounts: webInventory(files, read, retained),
  };
}
const read = file => readFileSync(path.join(root, file), 'utf8');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });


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

// Measure the comparison revision with this detector when introducing the inventory.
function comparisonInventory(ref, retained) {
  const files = git('ls-tree', '-r', '--name-only', ref, 'web').trim().split(/\r?\n/).filter(authored);
  const blobs = execFileSync('git', ['cat-file', '--batch'], {
    cwd: root, input: files.map(file => ref + ':' + file + '\n').join(''), maxBuffer: 32 * 1024 * 1024,
  });
  let offset = 0;
  return webInventory(files, file => {
    const end = blobs.indexOf(10, offset);
    const header = /^[a-f\d]+ blob (\d+)$/.exec(blobs.toString('ascii', offset, end));
    if (!header) throw new Error('Missing source at ' + ref + ': ' + file);
    offset = end + 1 + Number(header[1]) + 1;
    return blobs.toString('utf8', end + 1, offset - 1);
  }, retained);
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

/** 理由のキーが基準に無い（もう使っていない）もの。古い理由を残さない */
export const staleReasons = current => Object.keys(current.reasons ?? {}).filter(key => !(key in current.webCounts));

function checkDetector(t) {
  const reasonCases = [
    ['理由を足して増やす', { webCounts: { a: 2 }, reasons: { a: '数えるのに DOM を読むしかない' } }, { a: 1 }, {}, []],
    ['理由なしで増やす', { webCounts: { a: 2 } }, { a: 1 }, {}, ['a']],
    ['空白だけの理由で増やす', { webCounts: { a: 2 }, reasons: { a: '  ' } }, { a: 1 }, {}, ['a']],
    ['理由を変えずに増やす', { webCounts: { a: 2 }, reasons: { a: '同じ理由' } }, { a: 1 }, { a: '同じ理由' }, ['a']],
    ['理由を書き換えて増やす', { webCounts: { a: 2 }, reasons: { a: '新しい理由' } }, { a: 1 }, { a: '古い理由' }, []],
    ['増やさなければ理由は要らない', { webCounts: { a: 1 } }, { a: 1 }, {}, []],
  ];
  for (const [label, current, previousWeb, previousReasons, expected] of reasonCases) {
    const actual = unexplainedGrowth(current, previousWeb, previousReasons);
    t.ok('増加の理由の検査: ' + label, JSON.stringify(actual) === JSON.stringify(expected), JSON.stringify(actual));
  }
  t.ok('増加の理由の検査: 基準に無いキーの理由は古い理由として落とす',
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
  const webDifferences = [...new Set([...Object.keys(before.webCounts), ...Object.keys(after.webCounts)])]
    .filter(key => before.webCounts[key] !== after.webCounts[key])
    .map(key => key + ' (' + (before.webCounts[key] ?? 0) + ' → ' + (after.webCounts[key] ?? 0) + ')');
  t.ok('web 全体の基準に現存する箇所だけを記録する', webDifferences.length === 0, webDifferences.join('\n'));
  t.ok('基準の reasons は、今ある基準のキーだけを指す', staleReasons(before).length === 0, staleReasons(before).join('\n'));
  const differences = [...new Set([...Object.keys(before.counts), ...Object.keys(after.counts)])]
    .filter(key => before.counts[key] !== after.counts[key])
    .map(key => `${key} (${before.counts[key] ?? 0} → ${after.counts[key] ?? 0})`);
  t.ok('既存の直接呼び出しだけを基準に記録する', differences.length === 0, differences.join('\n'));
  t.ok('画面の入口と直接呼び出しが段 1 の親コミット以下',
    after.clientLines <= before.clientLines && after.callSites <= before.callSites && after.callFiles <= before.callFiles,
    `${after.clientLines} 行、${after.callFiles} ファイル、${after.callSites} 呼び出し`);

  const ref = process.env.PLEIAD_TEST_UI_LINT_BASE;
  if (ref && !/^0+$/.test(ref)) {
    const comparison = git('ls-tree', '--name-only', ref, baselinePath).trim();
    if (comparison) {
      const previous = JSON.parse(git('show', `${ref}:${baselinePath}`));
      const previousInventory = [inventoryPath, ...formerInventoryPaths]
        .find(file => git('ls-tree', '--name-only', ref, file).trim());
      const baseRetained = previousInventory ? retainedPaths(git('show', `${ref}:${previousInventory}`)) : retained;
      const previousRetained = new Set([...baseRetained].map(renamePath));
      // 比べる相手は、記録ではなく main の実物をこの検出器で数える（検出する名前を足したとき、既存の分が「増えた」と数えられないように）
      const previousWeb = renameKeys(comparisonInventory(ref, baseRetained));
      const grewWeb = unexplainedGrowth(before, previousWeb, previous.reasons);
      const addedRetained = [...retained].filter(file => !previousRetained.has(file));
      t.ok('web 全体の違反と DOM 操作の許可一覧は削減だけ',
        grewWeb.length === 0 && addedRetained.length === 0, [...grewWeb, ...addedRetained].join('\n'));
      const previousCounts = renameKeys(previous.counts);
      const grew = Object.keys(before.counts).filter(key => before.counts[key] > (previousCounts[key] ?? 0));
      const raisedCaps = ['clientLines', 'callSites', 'callFiles'].filter(key => before[key] > previous[key]);
      t.ok('既存違反の基準は削減のみ', grew.length === 0 && raisedCaps.length === 0, [...grew, ...raisedCaps].join('\n'));
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ref = process.argv[2];
  const current = metric(webSources(root), read, retainedPaths(read(inventoryPath)));
  if (!ref) console.log(JSON.stringify(current, null, 2));
  else {
    // Keep the original caps while recording precisely the remaining exceptions.
    const caps = JSON.parse(read(baselinePath));
    console.log(JSON.stringify({ ...caps, counts: current.counts, webCounts: current.webCounts }, null, 2));
  }
}
