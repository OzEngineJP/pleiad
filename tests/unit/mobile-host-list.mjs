// モバイルの起動（mobile/www）: 起動画面に PC のホスト一覧は無く、最初の使えるホストへ進む。
// 組織のクラウドは個人のクラウドと同じ形の行で選び、行を開いたときだけ起こす。
// 未ログイン時は「ログイン」「自分の中継サーバーにつなぐ」、QR・貼り付け・ペアリンク確認、再認証・非重複 boot() を確かめる。
import { mobilePage } from '../lib/mobile-page.mjs';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export const name = 'mobile-host-list';
export const title = 'モバイルの起動: 組織クラウドの行・二重起動しない・未ログイン導線・再認証・QR とペアリンク';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const I18N = read('mobile/www/i18n.js');
const APP = read('mobile/www/app.js');
const MOTION = read('mobile/www/motion.js');

function element(tag = 'div') {
  return {
    tagName: tag.toUpperCase(), children: [], style: {}, dataset: {}, value: '',
    classList: { add() {}, remove() {}, toggle() {} },
    hidden: false, textContent: '', innerHTML: '', disabled: false,
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    setAttribute() {}, addEventListener() {}, click() { this.onclick?.(); }, focus() {},
    querySelector() { return null; }, closest() { return null; },
  };
}

async function runShell({ bootResults = [], plusState = null, pairLink = null, clouds = null, openCloudResults = [] } = {}) {
  const nodes = new Map();
  const docListeners = new Map();
  const plusListeners = new Map();
  const remoteListeners = new Map();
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
    addEventListener(ev, fn) { (docListeners.get(ev) ?? docListeners.set(ev, []).get(ev)).push(fn); },
    querySelectorAll: () => [],
  };
  const calls = [];
  const Remote = {
    boot: async opts => {
      calls.push(['boot', opts]);
      return bootResults.length ? bootResults.shift() : { status: 'opened' };
    },
    takePairLink: async () => ({ payload: pairLink }),
    takeOpenPair: async () => ({ open: false }),
    parse: async ({ payload }) => ({ hostId: 'host1234567890abcdef123456', hostName: 'DeskPC', relayUrl: 'https://relay.example', known: false, payload }),
    pair: async ({ payload }) => { calls.push(['pair', payload]); return { host: { hostId: 'host1234567890abcdef123456', via: 'own' } }; },
    open: async opts => { calls.push(['open', opts]); },
    ...(clouds ? {
      clouds: async () => { calls.push(['clouds']); return { clouds }; },
      openCloud: async opts => {
        calls.push(['openCloud', opts]);
        return openCloudResults.length ? openCloudResults.shift() : { status: 'opened' };
      },
    } : {}),
    cancelPair: async () => { calls.push(['cancelPair']); },
    addListener(ev, fn) { (remoteListeners.get(ev) ?? remoteListeners.set(ev, []).get(ev)).push(fn); },
    info: async () => ({ encrypted: true }),
    notifyState: async () => ({}),
  };
  let curPlus = plusState ?? { plus: 'on', login: 'in', status: 'plus' };
  const Plus = {
    state: async () => curPlus,
    login: async () => { calls.push(['login']); },
    addListener(ev, fn) { (plusListeners.get(ev) ?? plusListeners.set(ev, []).get(ev)).push(fn); },
  };
  const window = {
    Capacitor: { getPlatform: () => 'android', Plugins: { PleiadRemote: Remote, PleiadPlus: Plus } },
    scrollY: 0, innerWidth: 360, addEventListener() {},
  };
  const sandbox = vm.createContext({
    navigator: { language: 'ja' },
    window, document, console, Date, Map, Promise, WeakMap,
    setTimeout: fn => { fn(); return 1; }, clearTimeout() {},
  });
  // 切り替えの口（animate の無い DOM の身代わりなので、その場で切り替わる）
  vm.runInContext(I18N, sandbox);
  vm.runInContext(MOTION, sandbox);
  vm.runInContext(APP, sandbox);
  const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };
  await flush();
  return {
    nodes, calls, document, flush,
    emitPlus: s => { curPlus = s; for (const fn of plusListeners.get('state') ?? []) fn(s); return flush(); },
    emitRemote: (ev, data = {}) => { for (const fn of remoteListeners.get(ev) ?? []) fn(data); return flush(); },
    emitVisibility: hidden => { document.hidden = hidden; for (const fn of docListeners.get('visibilitychange') ?? []) fn(); return flush(); },
  };
}

export default async function (t) {
  const { window, calls } = await mobilePage();
  const doc = window.document;
  t.ok('起動画面に PC のホスト一覧や一覧操作を戻さない', !doc.querySelector('#hosts, #list, #add') && calls.length === 0);
  const remote = window.Capacitor.Plugins.PleiadRemote;
  remote.notifyState = async () => ({ permission: 'granted', settings: { enabled: true, lockNames: true } });
  remote.notifyUpdate = async () => ({ ...await remote.notifyState(), saveFailed: true });
  doc.getElementById('notifyOpen').click();
  await new Promise(resolve => setImmediate(resolve));
  const details = doc.querySelector('[data-opt="lockNames"]');
  details.click();
  await new Promise(resolve => setImmediate(resolve));
  t.ok('通知の詳細を切れなかったときは入のままにし、保存失敗を知らせる',
    details.getAttribute('aria-checked') === 'true' && /保存できません|could not save/i.test(doc.getElementById('toast').textContent));
  t.ok('ログイン・自前中継・ペアリングの要素を持つ',
    ['boot', 'bootStatus', 'bootRetry', 'bootCancel', 'bootSignIn', 'bootOwnRelay', 'pair', 'pairConfirm', 'scan', 'usePaste']
      .every(id => doc.getElementById(id)));
  window.close();

  // 1. すでにチャットを開いている間は Plus 状態通知・visibilitychange で boot() を繰り返さない（2.1）
  let r = await runShell();
  t.ok('画面の初期化で boot を 1 回だけ呼ぶ', r.calls.filter(c => c[0] === 'boot').length === 1, JSON.stringify(r.calls));
  await r.emitPlus({ plus: 'on', login: 'in', status: 'plus', tick: 1 });
  await r.emitVisibility(false);
  t.ok('chat opened 後は Plus state 更新や visibilitychange で boot() を再実行しない',
    r.calls.filter(c => c[0] === 'boot').length === 1, JSON.stringify(r.calls));

  // 2. 未ログイン + plus === "off" でも「ログイン」と「自分の中継サーバーにつなぐ」の 2 ボタンが出る（判断3・2.6a）
  r = await runShell({ bootResults: [{ status: 'signed-out' }], plusState: { plus: 'off', login: 'out' } });
  t.ok('signed-out（plus: off を含む）ではログイン・自前中継の 2 つのボタンを出す',
    r.nodes.get('bootStatus')?.textContent === 'Pleiad Plus にログインするか、自分の中継サーバーの PC をつないでください。'
      && r.nodes.get('bootSignIn')?.hidden === false
      && r.nodes.get('bootOwnRelay')?.hidden === false);

  // 3. reauth-required のとき再ログイン導線を出し、再ログイン完了で boot() を 1 度だけやり直す（判断1）
  r = await runShell({ bootResults: [{ status: 'reauth-required' }, { status: 'opened' }] });
  t.ok('reauth-required では案内とログインボタンを出す',
    r.nodes.get('bootStatus')?.textContent === '安全のためもう一度 Pleiad Plus にログインしてください。' && r.nodes.get('bootSignIn')?.hidden === false);
  await r.emitPlus({ plus: 'on', login: 'pending' });
  await r.emitPlus({ plus: 'on', login: 'in', status: 'plus' });
  await r.emitPlus({ plus: 'on', login: 'in', status: 'plus', tick: 2 });
  t.ok('reauth 完了後は boot() を 1 度だけやり直して開く',
    r.calls.filter(c => c[0] === 'boot').length === 2, JSON.stringify(r.calls));

  // 4. pleiad://pair?... で起動したら確認画面 #pairConfirm に着地する（判断4）
  r = await runShell({ pairLink: 'pleiad://pair?v=1' });
  t.ok('ペアリンクでは確認画面 #pairConfirm を開き、勝手につなぎ始めない',
    r.nodes.get('pair')?.hidden === false && r.nodes.get('pairConfirm')?.hidden === false
      && r.calls.filter(c => c[0] === 'pair').length === 0);

  // 5. 窓が閉じた知らせ（hostClosed）で lastBootStatus を消し、起動画面に「もう一度」「QR」「ログイン」を出す（2.1）
  r = await runShell({ bootResults: [{ status: 'opened' }, { status: 'opened' }], plusState: { plus: 'off', login: 'out' } });
  t.ok('開いた直後は QR とログインを出さない',
    r.nodes.get('bootSignIn')?.hidden === true && r.nodes.get('bootOwnRelay')?.hidden === true);
  await r.emitRemote('hostClosed');
  t.ok('窓が閉じた知らせで起動画面に「もう一度」「自分の中継（QR）」「ログイン」が出る',
    r.nodes.get('boot')?.hidden === false
      && r.nodes.get('bootRetry')?.hidden === false
      && r.nodes.get('bootOwnRelay')?.hidden === false
      && r.nodes.get('bootSignIn')?.hidden === false
      && r.nodes.get('bootActions')?.hidden === false);
  await r.emitVisibility(false);
  t.ok('窓を閉じた直後の visibilitychange で勝手に同じ窓へ戻り直さない',
    r.calls.filter(c => c[0] === 'boot').length === 1, JSON.stringify(r.calls));
  r.nodes.get('bootRetry').click();
  await new Promise(resolve => setImmediate(resolve));
  t.ok('「もう一度」を押すと boot() をやり直せる',
    r.calls.filter(c => c[0] === 'boot').length === 2, JSON.stringify(r.calls));

  // 6. 止まっているクラウドは起動・自動の読み直しでは起こさない。「もう一度」を押したときだけ wakeCloud を渡す（#503 と同じ「送るとき・人が押したときに起こす」）
  r = await runShell({ bootResults: [{ status: 'unavailable', code: 'cloud-offline' }, { status: 'unavailable', code: 'cloud-offline' }, { status: 'unavailable', code: 'unavailable' }, { status: 'opened' }] });
  const bootArgs = () => r.calls.filter(c => c[0] === 'boot').map(c => c[1]?.wakeCloud === true);
  t.ok('起動の boot は wakeCloud を立てない', JSON.stringify(bootArgs()) === '[false]', JSON.stringify(r.calls));
  await r.emitVisibility(false);
  t.ok('画面に戻っただけの自動の読み直しも wakeCloud を立てない（クラウドが止まっていても）', JSON.stringify(bootArgs()) === '[false,false]', JSON.stringify(r.calls));
  r.nodes.get('bootRetry').click();
  await new Promise(resolve => setImmediate(resolve));
  t.ok('クラウドが止まっている表示で「もう一度」を押すと wakeCloud を立てて起こす', JSON.stringify(bootArgs()) === '[false,false,true]', JSON.stringify(r.calls));
  r.nodes.get('bootRetry').click();
  await new Promise(resolve => setImmediate(resolve));
  t.ok('止まっている表示でなくなったあとの「もう一度」は起こさない', JSON.stringify(bootArgs()) === '[false,false,true,false]', JSON.stringify(r.calls));

  // 7. 組織のクラウドは個人のクラウドと同じ形の行で出す。一覧を出すだけでは開かず・起こさず、行を開いたときだけ openCloud(wakeCloud: true) で進む
  const cloudRows = [
    { tenantId: 'personal-1', tenantName: '自分のワークスペース', kind: 'personal', role: 'owner', state: 'running', canConnect: true },
    { tenantId: 'org-1', tenantName: 'Oz Engine', kind: 'organization', role: 'owner', state: 'stopped' },
    { tenantId: 'org-2', state: 'starting' },
    { tenantId: 'org-3', state: 'running', reason: 'denied', canConnect: false },
    { tenantId: 'org-4', state: 'running', canConnect: false },
  ];
  r = await runShell({ bootResults: [{ status: 'unavailable', code: 'cloud-offline' }], clouds: cloudRows });
  await r.flush();
  t.ok('クラウドの一覧を読む', r.calls.some(c => c[0] === 'clouds'), JSON.stringify(r.calls));
  t.ok('一覧を出すだけではクラウドを開かない（起こさない）', !r.calls.some(c => c[0] === 'openCloud'), JSON.stringify(r.calls));
  const cloudList = r.nodes.get('clouds');
  t.ok('選択前に起動を要求しない', !r.calls.some(([, args]) => args?.wakeCloud), JSON.stringify(r.calls));
  t.ok('クラウドの行を起動画面に出す', cloudList?.hidden === false && cloudList.children.length === cloudRows.length,
    `hidden=${cloudList?.hidden} rows=${cloudList?.children?.length}`);
  const labels = ['オンライン', '停止中', '起動中', 'ホストで断られました。', '利用できません'];
  labels.forEach((label, i) => {
    const [dot, text] = cloudList.children[i].children[0].children[1].children;
    t.ok(`クラウドの表示「${label}」とランプが一致する`,
      text.textContent === label && dot.className === (i === 0 ? 'dot on' : 'dot'),
      JSON.stringify([text.textContent, dot.className]));
  });
  const orgRow = cloudList?.children?.[1];
  const orgButton = orgRow?.children?.[0];
  t.ok('組織の行は個人と同じ host/open/nm/st の形で「Oz Engine のクラウド」',
    orgRow?.className === 'host' && orgButton?.className === 'open'
      && orgButton?.children?.[0]?.className === 'nm' && orgButton?.children?.[0]?.textContent === 'Oz Engine のクラウド'
      && orgButton?.children?.[1]?.className === 'st',
    JSON.stringify({ row: orgRow?.className, button: orgButton?.className, name: orgButton?.children?.[0]?.textContent }));
  const expired = await runShell({ clouds: cloudRows });
  await expired.emitPlus({ plus: 'on', login: 'out', error: 'relogin' });
  const cached = expired.nodes.get('clouds');
  t.ok('期限切れでは最後に読んだ一覧を残し、再ログインまで開けない',
    cached.children.length === cloudRows.length && cached.children.every(row => row.children[0].disabled));
  await expired.emitPlus({ plus: 'on', login: 'out' });
  t.ok('明示的なログアウトでは一覧を残さない', !cached.children.length);
  orgButton?.click();
  await r.flush();
  t.ok('組織の行を開くと、その tenant で起こしてよい印付きの券取得・接続へ進む',
    JSON.stringify(r.calls.filter(c => c[0] === 'openCloud')) === JSON.stringify([['openCloud', { tenantId: 'org-1', wakeCloud: true }]]),
    JSON.stringify(r.calls));
}
