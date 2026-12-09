// ES module の起動の順（top-level await の間に走る関数が、まだ宣言されていない top-level の let・const・class を読まないか）を
// 構文木で調べる。tests/unit/server-boot-order.mjs が core/server.mjs に使う。
//
// 背景: core/server.mjs の top-level には await（作業場所の照合など、数十秒かかるもの）が並ぶ。その手前で始めた非同期の処理
// （ToDo の返事待ちの同期・通知など）は await の間に走るので、ファイルのもっと後ろで宣言する let を読むと、一時的な死角（TDZ）で
// ReferenceError になる。0.49.1-alpha.8 では、会話の一覧の組み立て（sessionView の compose）が後ろの savedCompactionTimes を読み、
// 起動中の最初の組み立てが失敗して、チャットの一覧が出なくなった。
import ts from 'typescript';

const isFunctionLike = node => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node) || ts.isConstructorDeclaration(node);

/** 関数の中に入らずに、top-level の文の中の await（for await を含む）を探す */
function hasTopLevelAwait(node) {
  let found = false;
  const visit = (child) => {
    if (found || isFunctionLike(child) || ts.isClassLike(child)) return;
    if (ts.isAwaitExpression(child) || (ts.isForOfStatement(child) && child.awaitModifier)) { found = true; return; }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

/**
 * source を読み、次を返す。
 * - declarations: top-level の let・const・class の名前 → { pos（宣言の文の位置）, line }
 * - functions: top-level の関数（function 宣言と、関数を入れた const・let）の名前 → 本体のノード
 * - initializers: そのほかの top-level の const・let の名前 → 初期化の式（関数を引数に取る呼び出しなど。後で辿る）
 */
export function parseModule(source, fileName = 'module.mjs') {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const lineOf = pos => file.getLineAndCharacterOfPosition(pos).line + 1;
  const declarations = new Map();
  const functions = new Map();
  const initializers = new Map();
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) functions.set(statement.name.text, statement);
    if (ts.isClassDeclaration(statement) && statement.name) {
      declarations.set(statement.name.text, { pos: statement.getStart(file), line: lineOf(statement.getStart(file)) });
      functions.set(statement.name.text, statement);
    }
    const list = ts.isVariableStatement(statement) ? statement.declarationList : null;
    if (!list || !(list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const))) continue;
    for (const decl of list.declarations) {
      const names = [];
      const collect = (binding) => {
        if (ts.isIdentifier(binding)) names.push(binding.text);
        else for (const element of binding.elements ?? []) if (!ts.isOmittedExpression(element)) collect(element.name);
      };
      collect(decl.name);
      for (const declared of names) {
        declarations.set(declared, { pos: statement.getStart(file), line: lineOf(statement.getStart(file)) });
        if (decl.initializer && ts.isIdentifier(decl.name)) {
          if (isFunctionLike(decl.initializer)) functions.set(declared, decl.initializer);
          else initializers.set(declared, decl.initializer);
        }
      }
    }
  }
  return { file, lineOf, declarations, functions, initializers };
}

/** node の中で、関数の本体の中（＝後で呼ばれて走る所）にある識別子の読みを集める */
function readsInsideFunctions(node, into, inside = false) {
  const visit = (child, within) => {
    if (ts.isIdentifier(child) && within) {
      const parent = child.parent;
      // obj.name の name・{ name: … } の name・宣言の名前は読みではない
      const notRead = (ts.isPropertyAccessExpression(parent) && parent.name === child) ||
        (ts.isPropertyAssignment(parent) && parent.name === child) ||
        ((ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isFunctionDeclaration(parent) || ts.isBindingElement(parent)) && parent.name === child);
      if (!notRead) into.add(child.text);
    }
    ts.forEachChild(child, grand => visit(grand, within || isFunctionLike(child)));
  };
  visit(node, inside);
}

/** 位置 pos より後ろで、最初の top-level await の文の位置（無ければ Infinity） */
export function firstAwaitAfter(parsed, pos) {
  for (const statement of parsed.file.statements) {
    const start = statement.getStart(parsed.file);
    if (start > pos && hasTopLevelAwait(statement)) return start;
  }
  return Infinity;
}

/**
 * entries（top-level の関数・const の名前）から呼ばれうる top-level の関数を同じファイルの中で辿り、
 * 位置 cut 以降で宣言する let・const・class を読んでいる所を返す（名前 → { via: どの関数から, line: 宣言の行 }）。
 * 辿るのは関数の本体の中の読みだけ（top-level で一度だけ走る文は、起動の順のとおりに走るので見ない）。
 * const の初期化の式（createX({ cb: () => … }) など）の中の関数は、entries に挙げたものだけ辿る。
 * ほかの const は宣言の位置だけを見る（中の callback まで辿ると、ほぼファイル全体に広がって見分けがつかなくなる）。
 */
export function lateReadsFrom(parsed, entries, cut) {
  const { declarations, functions, initializers } = parsed;
  const follow = new Set(entries);
  const seen = new Set();
  const found = new Map();
  const queue = [...entries];
  while (queue.length) {
    const current = queue.shift();
    if (seen.has(current)) continue;
    seen.add(current);
    const reads = new Set();
    if (functions.has(current)) readsInsideFunctions(functions.get(current), reads, true);
    else if (initializers.has(current) && follow.has(current)) readsInsideFunctions(initializers.get(current), reads, false);
    else continue;
    for (const read of reads) {
      const declared = declarations.get(read);
      if (declared && declared.pos >= cut && !found.has(read)) found.set(read, { via: current, line: declared.line });
      if (functions.has(read)) queue.push(read);
    }
  }
  return found;
}
