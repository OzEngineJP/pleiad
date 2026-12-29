#!/usr/bin/env node
/* ==================== 宛先の別名（'local'）の lint ====================
   画面（web/）が持つホストの印は、いつも実際のホストの ID（HostId。web/host-ref.mjs）。「手元」を表す別名 'local' を ID として持つと、
   宛先が分からないときに黙って手元へ倒れ、同じ 4 桁の会話 ID を持つ別のホストの操作が手元へ届く（#798 の監査の C1〜C31・H1〜H19 の根）。
   自分のホストの ID は接続の hello で知り、分からないときは NO_HOST で失敗する（docs: workspace-architecture 段 2）。

     node scripts/lint-host-ref.mjs

   web/ の JS・TS から、次を見つけたら落ちる（コメントは数えない）:
     - 文字列 'local' / "local"（`?? 'local'`・`=== 'local'`・`return 'local'` を含む）。設定の値の出どころの印（kind: 'local'）は ID ではないので通す
     - 消した仕組みの名前: normalizeHost（宛先の推測）・onUnrouted（宛先の無い返事を記録だけして捨てる経路）
     - 脇の一覧で、ホストの絞り込みの候補と、つながっていないホストの行の「オフライン」以外に、接続状態を出す呼び出し
     - 手元の会話の一覧（state.sessions など）を id で直に引く所が、LIST_HANDLING の数より多い。ほかのホストの会話は手元の一覧に無いので、
       直に引くと「行が無い」扱いになる（中断の再開・コンテキスト・! が出ない）。会話の行は web/conversation-rows.mjs から取る
   許す所は EXCEPTIONS に、ファイルと形と理由で固定する（増やさない）。
   npm test からは tests/unit/host-ref-lint.mjs が lintRepo() と selftest() を直接呼ぶ。 */
import '../tests/lib/source-read-guard.cjs';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from '../tests/lint-data-paths.mjs';
import ts from 'typescript';
import { destinationOf } from '../web/host-destinations.mjs';
import { direct as pendingDestinations } from '../tests/lib/pending-destinations.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SCAN_DIRS = ['web'];
const SKIP_DIRS = new Set(['node_modules', 'generated', 'locales', 'vendor']);
const CODE_EXT = new Set(['.mjs', '.js', '.cjs', '.ts', '.tsx']);

/** 宛先ではない 'local'（設定の値の出どころの印）。この形の行は通す */
const SETTING_SOURCE = /\bkind\s*(?::|===|!==)\s*(['"])local\1/;

/** 見つけたら落ちる形 */
export const RULES = Object.freeze([
  { name: "手元の別名 'local'", pattern: /(['"])local\1/ },
  { name: '宛先の推測（normalizeHost）', pattern: /\bnormalizeHost\b/ },
  { name: '宛先の無い返事を捨てる経路（onUnrouted）', pattern: /\bonUnrouted\b/ },
]);

/** OWNER 以外で許す行。ファイル・形・理由で固定する（空が理想） */
export const EXCEPTIONS = Object.freeze([
  { file: 'web/hooks-card.mjs', pattern: /\blocal\b/, reason: 'フックの設定の保存先（user / project / local）の名前で、ホストの印ではない' },
  { file: 'web/ui/patterns/SettingRow.tsx', pattern: /case 'local':/, reason: '設定の値の出どころの印（SettingSource）の分岐' },
]);

/** 会話の一覧を id で直に引く形（コメントは数えない） */
const DIRECT_SEARCH = /(?:state\??\.sessions|ports\.sessions|sessions\(\))\s*(?:\?\.|\.)\s*(?:find|some)\b/g;

/** 一覧そのものを扱う所（行の差し替え・並び・まとめ操作・小さい一覧の読み足し）だけは直に引く。ファイルと数で固定する（増やさない） */
export const LIST_HANDLING = Object.freeze({
  'web/channels/index.mjs': 2,            // 自分のホストの面の分岐。小さい一覧に行を読み足してから、行き先を決める
  'web/client-wire/hosts.mjs': 1,         // 手元の一覧にその番号があるかを聞く口（ownHasSession）
  'web/client-wire/lists.mjs': 1,         // 小さい一覧に行があるか
  'web/conversation-startup.mjs': 1,      // 起動で戻す会話が手元の一覧にあるか
  'web/notifications.mjs': 1,             // 手元の一覧に読み足してから知らせる
  'web/repository-status.mjs': 1,         // 作業場所の Git の照会
  'web/session-todo.mjs': 1,              // originTitle は、呼び手が渡したホストの一覧を引く
  'web/session-stream.mjs': 1,            // turnEnd で手元の一覧の行を書き換える
  'web/sidebar-menus.mjs': 3,
  'web/sidebar-threads.mjs': 1,
  'web/sidebar-writes.mjs': 7,
  'web/ui/data/conversation-drafts.mjs': 1,   // 下書きの印を手元の一覧の行に付ける
  'web/ui/data/conversation-writes.mjs': 1,   // 小さい一覧に行を読み足すか
  'web/ui/data/session-settings.mjs': 1,      // 手元の一覧の行を差し替えるか
  'web/unread.mjs': 1,
  'web/voice/chat-send.mjs': 1,           // 呼び手が取り口を渡さないときの既定（web/composer/chat-voice.mjs は渡す）
  'web/work-status.mjs': 1,
});

/** 会話の一覧を直に引く行の番号（許す数を超えたファイルだけを落とす） */
export function directSearchLines(text) {
  const lines = [];
  stripComments(String(text)).split('\n').forEach((lineText, index) => {
    for (const _ of lineText.matchAll(DIRECT_SEARCH)) lines.push(index + 1);
  });
  return lines;
}

/** 1 つのファイルの見つけたもの。[{ rule, line }] */
export function findAliases(text, file = '') {
  const hits = [];
  stripComments(String(text)).split('\n').forEach((lineText, index) => {
    // 設定の値の出どころの印（kind: 'local'）は先に取り除いてから見る
    const visible = lineText.replace(new RegExp(SETTING_SOURCE.source, 'g'), '');
    for (const rule of RULES) {
      if (!rule.pattern.test(visible)) continue;
      if (EXCEPTIONS.some((e) => e.file === file && e.pattern.test(lineText))) continue;
      hits.push({ rule: rule.name, line: index + 1 });
    }
  });
  return hits;
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (CODE_EXT.has(path.extname(name))) out.push(full);
  }
  return out;
}

export function listFiles(root = ROOT) {
  return SCAN_DIRS.filter((dir) => existsSync(path.join(root, dir))).flatMap((dir) => walk(path.join(root, dir)))
    .map((file) => path.relative(root, file).replace(/\\/g, '/')).sort();
}

// 属性のない文や複数行の呼び出しも対象にする。hostHint 自体も候補の hint に限る。行に出してよい状態は、固定の「オフライン」だけ。
function sidebarStateLines(source) {
  const tree = ts.createSourceFile('side.mjs', source, ts.ScriptTarget.Latest, true);
  const lines = [];
  function visit(node, inHint = false) {
    if (ts.isFunctionDeclaration(node)) inHint = node.name?.text === 'hostHint';
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText(tree);
      const offline = node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'offline';
      const option = ts.isPropertyAssignment(node.parent) && node.parent.name.getText(tree) === 'hint';
      if (name === 'hostStateWord' || (name === 'hostStatusText' && !inHint && !offline) || (name === 'hostHint' && !option)) {
        lines.push(tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1);
      }
    }
    ts.forEachChild(node, child => visit(child, inHint));
  }
  visit(tree);
  return lines;
}

// 直に呼ぶ所は画面を開かなくても検査する。変数・展開・関数で渡す引数はルーターで検査する。
function missingDestinations(file, source) {
  if (!/\b(request|requestHost|invoke)\b/.test(source)) return [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const hits = [];
  const field = (obj, key) => obj?.properties?.find(p => p.name?.text === key);
  const indirect = obj => obj && (!ts.isObjectLiteralExpression(obj) || obj.properties.some(ts.isSpreadAssignment));
  function check(call) {
    const fn = call.expression.name?.text ?? call.expression.text;
    if (!['request', 'requestHost', 'invoke'].includes(fn)) return;
    // host.invoke はホストを選んだ後の口。invoke(op)(args) は関数を作るだけ。
    if (fn === 'invoke' && (!ts.isIdentifier(call.expression) || file === 'web/ui/data/side-tools.mjs')) return;
    const [first, args] = call.arguments;
    if (!first || !ts.isStringLiteralLike(first)) return;
    const wrapped = first.text === 'invoke';
    const op = wrapped || fn === 'invoke';
    const name = wrapped ? field(args, 'op')?.initializer?.text : first.text;
    const rule = destinationOf(op ? 'op' : 'command', name);
    if (!name || rule.kind !== 'host') return;
    const inner = wrapped ? field(args, 'args')?.initializer : args;
    if (indirect(args) || indirect(inner) || field(args, 'hostId') || field(args, 'sessionId') || field(inner, 'sessionId')) return;
    hits.push({ name, line: tree.getLineAndCharacterOfPosition(call.getStart(tree)).line + 1 });
  }
  function visit(node) {
    if (ts.isCallExpression(node)) check(node);
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return hits;
}

/** リポジトリ全体。problems が空なら合格 */
export function lintRepo(root = ROOT) {
  const files = listFiles(root);
  const problems = [];
  for (const file of files) {
    const source = readFileSync(path.join(root, file), 'utf8');
    const pending = pendingDestinations[file.slice('web/'.length)]?.split(' ') ?? [];
    for (const { name, line } of missingDestinations(file, source)) {
      const index = pending.indexOf(name);
      if (index >= 0) {
        pending.splice(index, 1);
        continue;
      }
      problems.push({ file, line, message: `${file}:${line}: ${name} に hostId か sessionId を渡す` });
    }
    if (file === 'web/side.mjs') {
      for (const line of sidebarStateLines(source)) {
        problems.push({ file, line, message: `${file}:${line}: ホストの接続状態は絞り込みの候補の hint（hostHint）と、行の「オフライン」にだけ出す` });
      }
    }
    const direct = directSearchLines(source);
    if (direct.length > (LIST_HANDLING[file] ?? 0)) {
      problems.push({ file, line: direct[0], message: `${file}:${direct.join(',')}: 会話の一覧を直に引かない。会話の行は web/conversation-rows.mjs の find(id) / current() で取る（一覧そのものを扱う所だけ LIST_HANDLING）` });
    }
    for (const hit of findAliases(source, file)) {
      problems.push({ file, line: hit.line, message: `${file}:${hit.line}: ${hit.rule}。ホストは実際の ID（HostId）で持ち、分からないときは NO_HOST で失敗する（web/host-ref.mjs）` });
    }
  }
  return { files, problems };
}

/** 走査の自己診断。失敗の理由の配列（空なら合格） */
export function selftest() {
  const fails = [];
  const check = (label, actual, want) => { if (JSON.stringify(actual) !== JSON.stringify(want)) fails.push(`${label}: ${JSON.stringify(actual)} / ${JSON.stringify(want)}`); };
  const names = (text, file = 'web/x.mjs') => findAliases(text, file).map((hit) => hit.rule);
  const alias = RULES[0].name;
  const missing = source => missingDestinations('web/x.mjs', source).map(hit => hit.name);
  check('読み取りの宛先なし', missing("ports.request('gitStatus', { cwd }); requestHost('listDirs');"), ['gitStatus', 'listDirs']);
  check('操作の宛先なし', missing("request('invoke', { op: 'files.listDirs', args: {} });"), ['files.listDirs']);
  check('宛先あり', missing("request('invoke', { op: 'git.status', args: { sessionId } }); request('gitStatus', { hostId });"), []);
  check('絞り込みの候補', sidebarStateLines('function hostHint(h) { return hostStatusText(h.state); } const o = { hint: hostHint(h) };'), []);
  check('行のオフライン', sidebarStateLines('row(hostStatusText("offline"));'), []);
  check('一覧の状態表示', sidebarStateLines('empty(hostStateWord(s));\nrow(hostStatusText(s));\nrow(hostHint(h));'), [1, 2, 3]);
  check("?? 'local'", names("const h = router.hostOfSession(id) ?? 'local';"), [alias]);
  check("return 'local'", names("if (!id) return 'local';"), [alias]);
  check("=== 'local'", names("if (hostId === 'local') return;"), [alias]);
  check('二重引用符', names('const h = "local";'), [alias]);
  check('行頭のコメントは数えない', names("// 手元は 'local'"), []);
  check('行末のコメントは数えない', names("const x = 1; // 'local' は使わない"), []);
  check('設定の出どころの印は通す', names("{ kind: 'local', scopeName }"), []);
  check('設定の出どころの比較は通す', names("rowSource?.kind === 'local'"), []);
  check('印と別名が同じ行なら落ちる', names("{ kind: 'local', host: 'local' }"), [alias]);
  check('フックの保存先は、その部品だけ通す', names("['local', t('x')]", 'web/hooks-card.mjs'), []);
  check('フックの例外はほかのファイルでは効かない', names("['local', t('x')]", 'web/other.mjs'), [alias]);
  check('normalizeHost', names('router.normalizeHost(id)'), [RULES[1].name]);
  check('onUnrouted', names('createHostFrames({ onUnrouted })'), [RULES[2].name]);
  check('別の語は通す', names("const k = 'localhost'; const l = 'locale';"), []);
  check('行番号', findAliases("a\n\nconst x = 'local';").map((hit) => hit.line), [3]);
  check('一覧を直に引く', directSearchLines('a;\nconst r = state.sessions.find(x => x.id === id);\nports.sessions?.some(f);\nsessions().find(f);'), [2, 3, 4]);
  check('コメントの直の探索は数えない', directSearchLines('// state.sessions.find(x)'), []);
  check('行の取り口は通す', directSearchLines('conversationRows.find(id); state.sessions.filter(f);'), []);
  return fails;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const result = lintRepo();
  const fails = selftest();
  if (result.problems.length) console.log(result.problems.map((problem) => problem.message).join('\n'));
  if (fails.length) console.log(`自己診断: ${fails.join(' / ')}`);
  console.log(`ホストの検査で違反 ${result.problems.length} 件（${result.files.length} ファイル）${result.problems.length || fails.length ? ' — 不合格' : ''}`);
  process.exitCode = result.problems.length || fails.length ? 1 : 0;
}
