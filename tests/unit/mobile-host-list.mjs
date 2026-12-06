// U-5-3: 携帯の束ね画面は起動時のホスト一覧ではなく、最初の使えるホストへ進む起動役。
// 画面のDOMとネイティブの口の約束を、Android/iOS のビルド無しに確かめる。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export const name = 'mobile-host-list';
export const title = 'モバイルの起動: 一覧を出さず最初の使えるホストへ進む';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const APP = read('mobile/www/app.js');
const HTML = read('mobile/www/index.html');

function element(tag = 'div') {
  return {
    tagName: tag.toUpperCase(), children: [], style: {}, dataset: {}, classList: {
      add() {}, remove() {}, toggle() {},
    },
    hidden: false, textContent: '', innerHTML: '', disabled: false,
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    setAttribute() {}, addEventListener() {}, click() { this.onclick?.(); }, focus() {},
    querySelector() { return null; }, closest() { return null; },
  };
}

async function runShell({ bootResults = [], plusState = null } = {}) {
  const nodes = new Map();
  const document = {
    hidden: false,
    documentElement: element('html'),
    body: element('body'),
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, element());
      return nodes.get(id);
    },
    createElement: element,
    createTextNode: text => ({ textContent: text }),
    addEventListener() {}, querySelectorAll: () => [],
  };
  const calls = [];
  const Remote = {
    boot: async () => {
      calls.push(['boot']);
      return bootResults.length ? bootResults.shift() : { status: 'opened' };
    },
    addListener() {}, info: async () => ({ encrypted: true }), notifyState: async () => ({}),
  };
  const Plus = {
    state: async () => plusState ?? { plus: 'on', login: 'in', status: 'plus' },
    addListener() {},
  };
  const window = {
    shellI18n: { t: key => key, apply() {}, ago: () => '', lang: 'ja' },
    Capacitor: { getPlatform: () => 'android', Plugins: { PleiadRemote: Remote, PleiadPlus: Plus } },
    scrollY: 0, innerWidth: 360, addEventListener() {},
  };
  vm.runInNewContext(APP, {
    window, document, console, Date, Map, Promise,
    setTimeout: fn => { fn(); return 1; }, clearTimeout() {},
  });
  for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r));
  return { nodes, calls, Remote, Plus };
}

export default async function (t) {
  t.ok('起動画面の HTML にホスト一覧・追加・QR・貼り付け・確認の要素が無い',
    !/(id="hosts"|id="add"|id="scan"|id="code"|id="usePaste"|id="pairConfirm"|id="pairStart")/.test(HTML));
  t.ok('起動画面の HTML にペア画面そのものが無い（承認待ちは起動状況の 1 表示）', !/id="pair"/.test(HTML));
  t.ok('起動画面は boot の入れ物・起動状況・やり直しを持つ', /id="boot"/.test(HTML) && /id="bootStatus"/.test(HTML) && /id="bootRetry"/.test(HTML));

  t.ok('app.js は QR スキャナとペアリンクを読まない', !/BarcodeScanner|takePairLink|pairLink|confirmThenPair|startPair/.test(APP));
  t.ok('app.js は pairing API（parse/pair/admit/cancelPair）を直接使わない（端末の承認は boot の内側）',
    !/Remote\.(?:parse|pair|admit|cancelPair)\b/.test(APP));
  t.ok('app.js はホスト一覧の描画・選択・名前変更・削除を持たない',
    !/function render\(|function openHost\(|hostMenu\(|Remote\.(?:rename|remove)\b/.test(APP));
  t.ok('app.js は起動時に PleiadRemote.boot を呼び、Plus の状態が変わったらやり直す',
    /Remote\.boot\(\)/.test(APP) && /Plus\.addListener\('state'/.test(APP));

  let r = await runShell();
  t.ok('画面の初期化でネイティブの boot を 1 回呼ぶ', r.calls.filter(c => c[0] === 'boot').length === 1, JSON.stringify(r.calls));
  t.ok('開けたときは失敗の文を出さない', r.nodes.get('bootError')?.hidden !== false);

  r = await runShell({ bootResults: [{ status: 'cloud-starting' }, { status: 'opened' }] });
  t.ok('クラウドの起動待ちは状況として表示する', r.nodes.get('bootStatus')?.textContent === 'boot.cloudStarting', r.nodes.get('bootStatus')?.textContent);

  r = await runShell({ bootResults: [{ status: 'signed-out' }] });
  t.ok('未ログインではやり直しではなく Plus のログインを案内する', r.nodes.get('bootStatus')?.textContent === 'boot.signIn', r.nodes.get('bootStatus')?.textContent);
}
