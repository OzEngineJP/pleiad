// 殻のホスト一覧（mobile/www/app.js）を DOM とネイティブの代役で動かし、読み直し（refresh）で一覧と上の 1 行が出ることを見る
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export const name = 'mobile-host-list';
export const title = '殻のホスト一覧: 読み直しで一覧と上の 1 行（届かない・中継が無い）が出る・両方で組んだホストは 1 行で、開く経路を状態の行に出して渡す（DOM とネイティブの代役）';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CODE = fs.readFileSync(path.join(ROOT, 'mobile/www/app.js'), 'utf8');

function element(tag = 'div') {
  const el = {
    tagName: tag.toUpperCase(), hidden: false, textContent: '', className: '', innerHTML: '', href: '', value: '',
    children: [], style: {}, dataset: {}, attrs: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute(k, v) { el.attrs[k] = v; },
    getAttribute: k => el.attrs[k] ?? null,
    append(...nodes) { el.children.push(...nodes); },
    replaceChildren(...nodes) { el.children = [...nodes]; },
    addEventListener() {}, removeEventListener() {}, remove() {}, focus() {}, select() {},
    querySelector: () => null, querySelectorAll: () => [],
    getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
  return el;
}

async function run(list, calls = [], extra = {}, { plus, platform } = {}) {
  const nodes = new Map();
  const toasts = [];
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
  const Remote = {
    list: async () => list,
    addListener() {}, info: async () => ({ encrypted: true }), takePairLink: async () => ({ payload: null }),
    notifyState: async () => ({}),
    open: async a => { calls.push(['open', a]); },
    rename: async a => { calls.push(['rename', a]); },
    remove: async a => { calls.push(['remove', a]); },
    ...extra,
  };
  const window = {
    shellI18n: { t: (k, vars) => k + (vars?.store ? ' '+vars.store : ''), apply() {}, ago: () => '', lang: 'ja' },
    Capacitor: { getPlatform: () => platform, Plugins: { PleiadRemote: Remote, PleiadPlus: plus } },
    scrollY: 0, innerWidth: 400, addEventListener() {},
    prompt: () => 'new name', confirm: () => true,
  };
  const timers = [];
  vm.runInNewContext(CODE, {
    window, document, console, Date, Map, Promise,
    setTimeout: (fn, ms) => { timers.push(fn); return timers.length; }, clearTimeout() {},
  });
  // refresh().then(takeLink) が終わるまで回す
  for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
  const toast = nodes.get('toast');
  if (toast && !toast.hidden && toast.textContent) toasts.push(toast.textContent);
  return { hosts: nodes.get('hosts'), banner: nodes.get('hostBanner'), toasts, body: document.body, nodes };
}

// 行の部品: [開くボタン [名前, 状態の行 [点, 文字]], …ボタン]
const rowText = row => row.children[0].children[1].children[1].textContent;
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };
async function menu(r, row) {
  row.children[1].onclick({ stopPropagation() {} });
  return r.body.children.at(-1).children.map(b => b.textContent);
}
async function pick(r, label) {
  r.body.children.at(-1).children.find(b => b.textContent === label).onclick();
  await settle();
}

export default async function (t) {
  const own = { hostId: 'h1', hostName: 'desk', via: 'own', state: 'closed' };
  const plus = { hostId: 'h2', hostName: 'laptop', via: 'plus', state: 'connected', online: true };

  let r = await run({ hosts: [own, plus], plusError: null });
  t.ok('読み直しで失敗の札を出さない', r.toasts.length === 0, r.toasts.join(' / '));
  t.ok('読み直しで 2 台が一覧に出る', r.hosts?.children.length === 2 && r.hosts.hidden === false, String(r.hosts?.children.length));
  t.ok('失敗が無ければ上の 1 行は隠れる', r.banner?.hidden === true && r.banner.textContent === '');

  r = await run({ hosts: [plus], plusError: 'no-relay' });
  t.ok('中継が無いとき: 上の 1 行に出て、一覧も出る', r.banner?.hidden === false && r.banner.textContent === 'plus.noRelay' && r.hosts?.children.length === 1 && r.toasts.length === 0, r.toasts.join(' / '));

  r = await run({ hosts: [], plusError: 'offline' });
  t.ok('届かないとき: 上の 1 行に出る', r.banner?.hidden === false && r.banner.textContent === 'plus.unreachable' && r.toasts.length === 0, r.toasts.join(' / '));

  // 自分の中継と Pleiad Plus の両方で組んだホスト（both）は 1 行。via はタップで開く経路（PC が Plus でオンラインなら Plus）
  const bothPlus = { hostId: 'h3', hostName: 'studio', via: 'plus', both: true, state: 'closed', online: true, lastConnectedAt: 1 };
  const bothOwn = { hostId: 'h4', hostName: 'office', via: 'own', both: true, state: 'connected', lastConnectedAt: 1 };
  const bothOwnClosed = { ...bothOwn, hostId: 'h5', hostName: 'den', state: 'closed' };
  let calls = [];
  r = await run({ hosts: [bothPlus, bothOwn, bothOwnClosed, plus, own], plusError: null }, calls);
  const rows = Object.fromEntries(r.hosts.children.map(row => [row.children[0].children[0].textContent, row]));
  t.ok('両方で組んだホストも 1 台 1 行', r.hosts.children.length === 5, String(r.hosts.children.length));
  t.ok('Plus で開く行: 「オンライン · Pleiad Plus」（使った日は出さない）', rowText(rows.studio) === 'plus.online · hosts.route.plus', rowText(rows.studio));
  t.ok('自分の中継で開く行: 「オンライン · 自分の中継サーバー」', rowText(rows.office) === 'state.connected · hosts.route.own', rowText(rows.office));
  t.ok('自分の中継でまだつないでいない行: 使った日だけ', rowText(rows.den) === 'hosts.lastUsed', rowText(rows.den));
  t.ok('片方だけのホストは経路を出さない', rowText(rows.laptop) === 'plus.online · hosts.lastUsed' || rowText(rows.laptop) === 'plus.online · hosts.neverUsed', rowText(rows.laptop));

  rows.studio.children[0].onclick(); await settle();
  rows.office.children[0].onclick(); await settle();
  t.ok('タップで行の経路を渡す', JSON.stringify(calls.filter(c => c[0] === 'open').map(c => c[1].via)) === '["plus","own"]', JSON.stringify(calls));

  calls.length = 0;
  t.ok('両方で組んだ行の操作に「削除」がある', (await menu(r, rows.studio)).includes('hosts.remove'));
  await pick(r, 'hosts.rename');
  t.ok('両方で組んだ行の名前は両方の記録に付ける（via: both）', calls[0]?.[0] === 'rename' && calls[0][1].via === 'both', JSON.stringify(calls));
  calls.length = 0;
  await menu(r, rows.studio);
  await pick(r, 'hosts.remove');
  t.ok('削除は自分の中継の組み合わせを消す', calls[0]?.[0] === 'remove' && calls[0][1].via === 'own', JSON.stringify(calls));
  t.ok('Plus だけの行には「削除」が無い', !(await menu(r, rows.laptop)).includes('hosts.remove'));

  // Plus の行: 外された PC・取り消された端末（押すとホストに承認を頼む）
  const removed = { hostId: 'h6', hostName: 'gone', via: 'plus', state: 'removed' };
  const revoked = { hostId: 'h7', hostName: 'asked', via: 'plus', state: 'revoked' };
  r = await run({ hosts: [removed, revoked], plusError: null });
  const prow = Object.fromEntries(r.hosts.children.map(row => [row.children[0].children[0].textContent, row]));
  t.ok('外された PC の行: 「Plus のアカウントから外されています」', rowText(prow.gone).startsWith('plus.removed'), rowText(prow.gone));
  t.ok('取り消された Plus の行: 押すと承認を頼むと書く', rowText(prow.asked).startsWith('plus.revoked'), rowText(prow.asked));

  // 承認を頼んだ結果: 断られた・期限切れ・外された PC は、行に理由を出す
  for (const [code, text] of [['denied', 'err.plus-denied'], ['expired', 'err.plus-expired'], ['unknown-host', 'err.plus-removed']]) {
    const asked = [];
    r = await run({ hosts: [revoked], plusError: null }, asked, { admit: async a => { asked.push(['admit', a]); throw Object.assign(new Error(code), { code }); } });
    r.hosts.children[0].children[0].onclick(); await settle();
    t.ok(`承認を頼んで ${code}: 行に ${text}`, asked[0]?.[0] === 'admit' && rowText(r.hosts.children[0]) === text, `${JSON.stringify(asked)} ${rowText(r.hosts.children[0])}`);
  }

  // 断られた直後の読み直し（一覧の取り直し）が遅くても、断られた旨はすぐ行に出る。1 時間の間にもう一度選んでも、PC が断れば同じ説明
  {
    let lists = 0;
    const asked = [];
    r = await run(null, asked, {
      list: () => (++lists === 1 ? Promise.resolve({ hosts: [revoked], plusError: null }) : new Promise(() => {})),
      admit: async a => { asked.push(['admit', a]); throw Object.assign(new Error('denied'), { code: 'denied' }); },
    });
    r.hosts.children[0].children[0].onclick(); await settle();
    t.ok('断られた旨は、一覧の取り直しを待たずに出る', lists === 2 && rowText(r.hosts.children[0]) === 'err.plus-denied', `${lists} ${rowText(r.hosts.children[0])}`);
    r.hosts.children[0].children[0].onclick(); await settle();
    t.ok('もう一度選んで断られても、待ち続けずに同じ説明', asked.length === 2 && rowText(r.hosts.children[0]) === 'err.plus-denied', `${asked.length} ${rowText(r.hosts.children[0])}`);
  }

  for (const platform of ['ios', 'android']) {
    let change;
    let completeAction;
    let request;
    const free = { plus: 'on', login: 'in', uid: 'fake-1', status: 'free', billing: {
      state: 'none', canPurchase: { store: true },
    }, storeConfigured: true };
    r = await run({ hosts: [] }, [], {}, { platform, plus: {
      state: async () => free,
      addListener: (_, listener) => { change = listener; },
      billingAction: params => {
        request = params;
        return new Promise(resolve => { completeAction = resolve; });
      },
    } });
    const openPlan = () => {
      r.nodes.get('plusAccount').onclick();
      r.nodes.get('acctPlus').onclick();
    };
    const control = label => r.nodes.get('plusPlanCard').children.find(node => node.textContent === label);
    const purchase = 'billing.buyStore billing.' + platform;
    openPlan();
    t.ok(`${platform}: サーバーが許可すると購入と復元を表示`, !!control(purchase) && !!control('billing.restore'));
    control(purchase)?.onclick();
    t.ok(`${platform}: ストアにログイン中の uid を渡す`, request?.uid === 'fake-1' && request?.action === 'purchase');
    completeAction?.({ result: 'waiting' }); await settle();
    t.ok(`${platform}: 購入結果だけでは契約状態を変えず確認を案内`,
      !!control('billing.none') && !!control('billing.confirm') && !control(purchase));
    const pending = { ...free, billing: { ...free.billing, state: 'pending', source: platform, contracts: [] } };
    change(pending);
    t.ok(`${platform}: サーバーの保留を表示し、購入が許可されていれば入口を残す`,
      !!control('billing.pending') && !!control('billing.confirm') && !!control(purchase));
    change(free);
    t.ok(`${platform}: 保留が消えたら確認ボタンも消える`, !!control('billing.none') && !control('billing.confirm'));
    change(pending);
    control('billing.confirm')?.onclick();
    change({ ...free, uid: 'fake-2', storeConfigured: false });
    completeAction?.({ result: 'pending' }); await settle();
    t.ok(`${platform}: アカウントを切り替えると前のプラン画面を閉じる`, r.nodes.get('plusPlan').hidden === true);
    openPlan();
    t.ok(`${platform}: ストア設定のないアカウントに操作と前の結果を表示しない`,
      !control(purchase) && !control('billing.restore') && !control('billing.confirm'));
    change({ ...free, uid: 'fake-2', status: 'plus', billing: { state: 'invited' } });
    t.ok(`${platform}: 招待に購入と復元を表示しない`,
      !!control('billing.invitedPlan') && !control(purchase) && !control('billing.restore'));
    r = await run({ hosts: [] }, [], {}, { platform, plus: { state: async () => pending, addListener: () => {} } });
    openPlan();
    t.ok(`${platform}: 起動時にサーバーが保留を返せば確認を案内する`,
      !!control('billing.pending') && !!control('billing.confirm'));
  }
}
