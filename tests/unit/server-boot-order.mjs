// 起動の順: 会話の一覧の組み立てが、起動の途中（top-level await の間）に走っても、まだ宣言されていない変数を読まない。
// 0.49.1-alpha.8 では、起動中の ToDo の返事待ちの同期（refreshTodoWaits → 通知の見出し → 一覧の初回の組み立て）が、
// 9000 行ほど後ろで宣言する savedCompactionTimes を読んで TDZ で失敗し、チャットの一覧・検索・ToDo が同じ例外で失敗し続けた。
// 構文木で、一覧の組み立てが読む top-level の変数の宣言の位置を見る。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseModule, lateReadsFrom, firstAwaitAfter } from '../lib/module-boot-order.mjs';

export const name = 'server-boot-order';
export const title = '起動の順: 会話の一覧の組み立ては、起動の途中でも後ろで宣言する変数を読まない';

const SERVER = fileURLToPath(new URL('../../core/server.mjs', import.meta.url));
// 一覧を組み立てる入口。sessionView は createSessionList の引数の compose まで辿る
const LIST_ENTRIES = ['sessionView', 'startSessionView', 'conversationTitleOf', 'sessionList'];

function lateListReads(source, fileName) {
  const parsed = parseModule(source, fileName);
  const anchor = parsed.declarations.get('sessionView');
  if (!anchor) return { missing: true };
  // sessionView ができた直後から、同じ所で登録した聞き手・通知が一覧を組み立てうる。
  // 次の top-level await に入る前に宣言が済んでいないものは、その await の間は TDZ
  const cut = firstAwaitAfter(parsed, anchor.pos);
  return { found: lateReadsFrom(parsed, LIST_ENTRIES, cut), cutLine: cut === Infinity ? null : parsed.lineOf(cut) };
}

const describe = found => [...found].map(([read, { via, line }]) => `${read}（${line} 行で宣言、${via} から）`).join('、');

function checkDetector(t) {
  // 見分け方の自己確認: 後ろで宣言した let を compose が読めば見つけ、前へ移せば見つけない
  const late = [
    'const sessionView = createSessionList({ compose: (id) => row(id, times.get(id)) });',
    'function startSessionView() { return sessionView; }',
    'await reconcile();',
    'let times = new Map();',
  ].join('\n');
  const early = [
    'let times = new Map();',
    'const sessionView = createSessionList({ compose: (id) => row(id, times.get(id)) });',
    'function startSessionView() { return sessionView; }',
    'await reconcile();',
  ].join('\n');
  const lateResult = lateListReads(late, 'late.mjs');
  t.ok('見分け方: await の後ろで宣言した変数を compose が読むと見つける', lateResult.found?.has('times'), describe(lateResult.found ?? new Map()));
  t.ok('見分け方: sessionView より前に宣言すれば見つけない', lateListReads(early, 'early.mjs').found?.size === 0);
  const called = [
    'function startSessionView() { return build(); }',
    'function build() { return times.size; }',
    'const sessionView = createSessionList({});',
    'await reconcile();',
    'const times = new Map();',
  ].join('\n');
  t.ok('見分け方: 一覧の入口から呼ぶ関数の中の読みまで辿る', lateListReads(called, 'called.mjs').found?.has('times'));
}

export default function (t) {
  checkDetector(t);
  const { found, missing, cutLine } = lateListReads(readFileSync(SERVER, 'utf8'), SERVER);
  t.ok('core/server.mjs に sessionView がある（入口の名前が変わったら LIST_ENTRIES を直す）', !missing);
  if (!missing) {
    t.ok(`一覧の組み立てが読む変数は、sessionView の後の最初の top-level await（${cutLine} 行）より前に宣言する`, found.size === 0, describe(found));
  }
}
