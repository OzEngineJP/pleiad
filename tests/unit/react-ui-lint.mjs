import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';
import react from 'eslint-plugin-react';
import ts from 'typescript';
import parser from '@typescript-eslint/parser';

export const name = 'react-ui-lint';
export const title = 'React の部品は共通部品と画面のデータ層を使う';
const root = fileURLToPath(new URL('../../', import.meta.url));
const baselinePath = 'tests/fixtures/react-ui-baseline.json';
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
    .filter(item => item.isFile() && /\.(mjs|cjs|js|tsx?|jsx)$/.test(item.name))
    .map(item => path.relative(directory, path.join(item.parentPath, item.name)).replaceAll('\\', '/'))
    .filter(file => !/^web\/(generated|vendor)\//.test(file)).sort();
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

function metric(files, read) {
  return { clientLines: read('web/client.mjs').trimEnd().split(/\r?\n/).length, ...inventory(files, read) };
}
const read = file => readFileSync(path.join(root, file), 'utf8');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });

export default function (t) {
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
  const after = metric(files, read);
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
      const grew = Object.keys(before.counts).filter(key => before.counts[key] > (previous.counts[key] ?? 0));
      const raisedCaps = ['clientLines', 'callSites', 'callFiles'].filter(key => before[key] > previous[key]);
      t.ok('既存違反の基準は削減のみ', grew.length === 0 && raisedCaps.length === 0, [...grew, ...raisedCaps].join('\n'));
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ref = process.argv[2];
  const current = metric(webSources(root), read);
  if (!ref) console.log(JSON.stringify(current, null, 2));
  else {
    // Keep the original caps while recording precisely the remaining exceptions.
    const caps = JSON.parse(read(baselinePath));
    console.log(JSON.stringify({ ...caps, counts: current.counts }, null, 2));
  }
}
