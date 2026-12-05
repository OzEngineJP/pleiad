// 設定 › Pleiad Plus（web/plus-settings.mjs）: 状態ごとの行とボタン、送るコマンド、届かないときの一行、メニューの出し入れ（DOM の代役）
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { N } from '../lib/dom-stub.mjs';
import { makeEnv } from '../lib/window-env.mjs';
import { loadReactView } from '../lib/load-react-view.mjs';
import { renderPlus, setupPlusSettings } from '../../web/plus-settings.mjs';
import { createPlusSettings } from '../../web/plus-settings-source.mjs';
import { t as translate } from '../../web/i18n.mjs';
import { plusKeyRow, plusRowVisible } from '../../web/plus-key-row.mjs';

export const name = 'plus-settings';
export const title = '設定 › Pleiad Plus: 状態ごとの中身とボタン・コマンド・届かない行・メニューの出し入れ・登録の外れ・始め直しの確かめ（DOM の代役）';

const text = nodes => nodes.map(n => n.textContent).join(' ');
// dom-stub の querySelector は [data-fk=…] を読めないので自前で探す
function byFk(nodes, fk) {
  const walk = n => {
    if (n.dataset?.fk === fk) return n;
    for (const c of n.children ?? []) { const hit = walk(c); if (hit) return hit; }
    return null;
  };
  for (const n of nodes) { const hit = walk(n); if (hit) return hit; }
  return null;
}
const buttonTexts = nodes => {
  const out = [];
  const walk = n => { if (n.tagName === 'BUTTON') out.push(n.textContent); for (const c of n.children ?? []) walk(c); };
  for (const n of nodes) walk(n);
  return out;
};

const BASE = { available: true, state: 'on', needsUpdate: false, signedIn: false, login: { phase: 'idle' }, account: null, reachable: true, error: null, urls: { account: 'https://account.example.com', profile: null }, host: null, checkedAt: '' };
// resetAt は UTC の正午にする（日付はその場の時間帯で出すので、真夜中にすると UTC の CI で前の日になる）
const ACCOUNT = { uid: 'u1', email: 'user@example.com', provider: 'google.com', status: 'plus', plan: { name: 'Pleiad Plus' }, limits: { creditsPerMonth: 500 }, usage: { credits: 120, resetAt: '2026-11-01T12:00:00Z' } };

export default async function (t) {
  const sent = [], opened = [];
  const deps = { send: c => sent.push(c), openExternal: u => opened.push(u) };
  const render = s => renderPlus(s, deps);

  // needsUpdate: 1 行だけ
  let nodes = render({ ...BASE, needsUpdate: true });
  t.ok('needsUpdate: 「Pleiad を更新してください」の 1 行だけ', text(nodes) === 'Pleiad を更新してください' && !buttonTexts(nodes).length);

  // maintenance: 行だけ。ログイン中はアカウントの行（ボタンは出さない）
  nodes = render({ ...BASE, state: 'maintenance' });
  t.ok('maintenance: 行だけ', text(nodes).includes('Pleiad Plus はメンテナンス中です') && !buttonTexts(nodes).length);
  nodes = render({ ...BASE, state: 'maintenance', signedIn: true, account: ACCOUNT });
  t.ok('maintenance + ログイン中: アカウントの行が出てボタンは出さない', text(nodes).includes('user@example.com') && !buttonTexts(nodes).length);

  // ログインしていない
  nodes = render(BASE);
  t.ok('未ログイン: 「ログインしていません」とボタン「ログイン」', text(nodes).includes('ログインしていません') && buttonTexts(nodes).includes('ログイン'));
  byFk(nodes, 'login').onclick();
  t.ok('「ログイン」は plusLogin を送る', sent.at(-1) === 'plusLogin');
  nodes = render({ ...BASE, error: { code: 'relogin' } });
  t.ok('relogin: 「もう一度ログインしてください」', text(nodes).includes('もう一度ログインしてください'));

  // ログインの途中・失敗
  for (const phase of ['waiting', 'finishing']) {
    nodes = render({ ...BASE, login: { phase } });
    t.ok(`${phase}: 「ブラウザーでログインしています…」と「やめる」`, text(nodes).includes('ブラウザーでログインしています…') && buttonTexts(nodes).includes('やめる'));
  }
  byFk(nodes, 'cancel').onclick();
  t.ok('「やめる」は plusLoginCancel', sent.at(-1) === 'plusLoginCancel');
  nodes = render({ ...BASE, login: { phase: 'failed' } });
  t.ok('failed: 「ログインできませんでした」と「もう一度」', text(nodes).includes('ログインできませんでした') && buttonTexts(nodes).includes('もう一度'));
  byFk(nodes, 'retry').onclick();
  t.ok('「もう一度」は plusLogin', sent.at(-1) === 'plusLogin');

  // locked: API キーの画面と同じ文言
  nodes = render({ ...BASE, error: { code: 'locked' } });
  t.ok('locked: 「この起動では鍵を開けません」', text(nodes).includes('この起動では鍵を開けません') && !buttonTexts(nodes).length);

  // disabled
  nodes = render({ ...BASE, signedIn: true, account: { ...ACCOUNT, status: 'disabled' } });
  t.ok('disabled: アカウントの行と「使えなくなっています」、ボタンはログアウトだけ', text(nodes).includes('user@example.com') && text(nodes).includes('このアカウントは使えなくなっています') && buttonTexts(nodes).join() === 'ログアウト');

  const billingConfig = {
    web: { plansUrl: 'https://account.example.com/billing/plans', manageUrl: 'https://account.example.com/billing/manage' },
    plan: { price: { currency: 'JPY', amount: 980, interval: 'month', taxIncluded: true } },
  };
  const free = { ...BASE, uid: 'u1', signedIn: true, billingConfig,
    account: { ...ACCOUNT, status: 'free', plan: null, limits: null, usage: null,
      billing: { state: 'none', canPurchase: { web: true } } } };
  nodes = render(free);
  t.ok('未契約の状態・価格・申し込みを表示', text(nodes).includes('未契約') && text(nodes).includes('980') && !!byFk(nodes, 'getPlus'));
  byFk(nodes, 'getPlus').onclick();
  t.ok('申し込みはアカウントサイトに利用者と表示言語を渡す',
    opened.at(-1) === 'https://account.example.com/billing/plans?for=u1&lang=ja');
  byFk(nodes, 'manage').onclick();
  t.ok('アカウント管理を開く', opened.at(-1) === 'https://account.example.com');
  t.ok('課金設定がない場合、申し込みを表示しない', !byFk(render({ ...free, billingConfig: null }), 'getPlus'));
  t.ok('異なるオリジンの申し込みを表示しない', !byFk(render({ ...free, billingConfig: {
    ...billingConfig, web: { plansUrl: 'https://untrusted.example/billing/plans' },
  } }), 'getPlus'));
  nodes = render({ ...free, account: { ...free.account, billing: { state: 'pending', canPurchase: { web: false } } } });
  t.ok('確認中は申し込みの代わりに状態を確認できる', !byFk(nodes, 'getPlus') && !!byFk(nodes, 'billingRefresh'));
  nodes = render({ ...free, account: { ...ACCOUNT, plan: { id: 'internal' }, billing: {
    state: 'invited', contracts: [{ source: 'web', state: 'active' }],
  } } });
  t.ok('招待に購入とプラン管理を表示しない', text(nodes).includes('Pleiad Plus（招待）') &&
    !byFk(nodes, 'getPlus') && !buttonTexts(nodes).includes('プラン管理'));

  const contracts = [
    { state: 'canceling', source: 'web', endsAt: '2026-12-27T15:00:00Z',
      manage: { kind: 'stripe_portal', url: billingConfig.web.manageUrl } },
    { state: 'past_due', source: 'android', graceEndsAt: '2026-12-29T14:59:00Z',
      manage: { kind: 'google_play', url: 'https://play.google.com/store/account/subscriptions?package=dev.example&sku=fake' } },
    { state: 'active', source: 'ios',
      manage: { kind: 'app_store', url: 'https://apps.apple.com/account/subscriptions' } },
  ];
  const paid = { ...free, account: { ...ACCOUNT, billing: { ...contracts[0], contracts } } };
  nodes = render(paid);
  t.ok('複数の契約は購入元と日付を日本時間で表示',
    ['Web（Stripe）', 'Google Play', '2026年12月28日', '2026年12月29日 23:59'].every(value => text(nodes).includes(value)));
  byFk(nodes, 'billingManage:web')?.onclick();
  t.ok('Web の契約管理は許可したアカウントサイトを開く', opened.at(-1) === billingConfig.web.manageUrl);
  byFk(nodes, 'billingManage:android')?.onclick();
  t.ok('Google Play の支払い失敗は問い合わせを保って購読管理を開く', opened.at(-1) === contracts[1].manage.url);
  byFk(nodes, 'billingManage:ios')?.onclick();
  t.ok('App Store で購入した契約は App Store の購読管理を開く', opened.at(-1) === contracts[2].manage.url);
  const mismatchedContract = { ...contracts[2], manage: contracts[1].manage };
  t.ok('App Store で購入した契約で Google Play の購読管理を出さない',
    !byFk(render({ ...paid, account: { ...paid.account, billing: mismatchedContract } }), 'billingManage:ios'));
  const badContract = { ...contracts[1], manage: { ...contracts[1].manage, url: 'https://play.google.com/unrelated' } };
  t.ok('ストアの管理先は購読管理のパスだけを開く',
    !byFk(render({ ...paid, account: { ...paid.account, billing: { ...badContract, contracts: [badContract] } } }), 'billingManage:android'));

  // plus: プラン名・今月の利用・同期の置き場・ログアウト
  nodes = render({ ...BASE, signedIn: true, account: ACCOUNT });
  const tx = text(nodes);
  t.ok('plus: アカウントの行（メール・Google でログイン）とプラン', tx.includes('user@example.com') && tx.includes('Google でログイン') && tx.includes('Pleiad Plus'));
  t.ok('plus: 今月の利用の行', tx.includes('今月の利用: 120 / 500 クレジット（11月1日 に戻ります）'), tx);
  nodes = render({ ...BASE, signedIn: true, account: { ...ACCOUNT, status: 'free', plan: null } });
  byFk(nodes, 'logout').onclick();
  t.ok('「ログアウト」は plusLogout', sent.at(-1) === 'plusLogout');
  // 上限
  nodes = render({ ...BASE, signedIn: true, account: { ...ACCOUNT, usage: { credits: 500, resetAt: '2026-11-01T12:00:00Z' } } });
  t.ok('used >= limit: 「上限に達しました」', text(nodes).includes('上限に達しました'));
  // usage・limits が無ければ行は出さない
  nodes = render({ ...BASE, signedIn: true, account: { ...ACCOUNT, usage: null } });
  t.ok('usage が無ければ今月の利用は出さない', !text(nodes).includes('今月の利用'));
  // provider が google.com 以外なら入り方の行は出さない
  nodes = render({ ...BASE, signedIn: true, account: { ...ACCOUNT, provider: 'apple.com' } });
  t.ok('provider が google.com 以外なら下の行は出さない', !text(nodes).includes('Google でログイン'));

  // プランは読めるまで「無料」と言わない（承認 2026-10-21）
  const hasClass = (list, cls) => { const walk = n => (n.className ?? '').split(' ').includes(cls) || (n.children ?? []).some(walk); return list.some(walk); };
  nodes = render({ ...BASE, signedIn: true, account: null, email: 'user@example.com' });
  t.ok('読み込み中: プランは場所取り（.rm-skel）で、「無料」も失敗の行も出さない', hasClass(nodes, 'rm-skel') && !text(nodes).includes('無料') && !text(nodes).includes('読み込めませんでした'), text(nodes));
  t.ok('読み込み中: アカウントの行はログインのときのメールで出す', text(nodes).includes('user@example.com'));
  let retried = 0;
  nodes = renderPlus({ ...BASE, signedIn: true, account: null, reachable: false }, { ...deps, onRetry: () => { retried++; } });
  t.ok('読めなかった: 「読み込めませんでした」と「再試行」、「無料」は出さない', text(nodes).includes('読み込めませんでした') && buttonTexts(nodes).includes('再試行') && !text(nodes).includes('無料'), text(nodes));
  byFk(nodes, 'planRetry').onclick();
  t.ok('「再試行」は onRetry を呼ぶ', retried === 1);
  nodes = renderPlus({ ...BASE, signedIn: true, account: null, reachable: false }, { ...deps, retrying: true });
  t.ok('再試行の間は場所取りに戻る', hasClass(nodes, 'rm-skel') && !buttonTexts(nodes).includes('再試行'));
  nodes = render({ ...BASE, signedIn: true, account: { ...ACCOUNT, plan: { name: 'Pleiad Plus（招待）' } } });
  t.ok('招待のプラン名はサーバーの名前をそのまま出す', text(nodes).includes('Pleiad Plus（招待）'));

  // 鍵の画面の Plus の行も同じ（読めるまで「使っていない」と言わない）
  const keyRowText = info => plusKeyRow({ info: { available: true, state: 'on', ...info }, checked: false, onChoose() {}, onLogin() {} }).row;
  let row = keyRowText({ signedIn: true, status: null, reachable: true });
  t.ok('鍵の行: 読み込み中は場所取りで「使っていません」を出さない', hasClass([row], 'rm-skel') && !row.textContent.includes('使っていません'), row.textContent);
  row = keyRowText({ signedIn: true, status: null, reachable: false });
  t.ok('鍵の行: 読めなかったら「読み込めませんでした」', row.textContent.includes('読み込めませんでした'), row.textContent);
  row = keyRowText({ signedIn: true, status: 'free', reachable: true });
  t.ok('鍵の行: free は「使っていません」のまま', row.textContent.includes('使っていません') && !hasClass([row], 'rm-skel'));

  // この PC の行: taken → 確かめ → plusHostRebind / limit / ほかは出さない
  nodes = render({ ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'taken' } });
  t.ok('host taken: 文と「つなぎ直す」', text(nodes).includes('ほかの Pleiad Plus のアカウントでつないでいます') && buttonTexts(nodes).includes('つなぎ直す'));
  let asked = false;
  nodes = renderPlus({ ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'taken' } }, { ...deps, askRebind: () => { asked = true; } });
  byFk(nodes, 'rebind').onclick();
  t.ok('「つなぎ直す」は確かめを開く', asked);
  nodes = renderPlus({ ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'taken' } }, { ...deps, confirming: true });
  t.ok('確かめの窓: 文と「作り直す」「やめる」', text(nodes).includes('この PC の鍵を作り直します') && buttonTexts(nodes).includes('作り直す') && buttonTexts(nodes).includes('やめる'));
  byFk(nodes, 'rebindYes').onclick();
  t.ok('「作り直す」は plusHostRebind', sent.at(-1) === 'plusHostRebind');
  nodes = render({ ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'limit' } });
  t.ok('host limit: 「このアカウントの上限に達しています」', text(nodes).includes('このアカウントの上限に達しています') && !buttonTexts(nodes).includes('つなぎ直す'));
  nodes = render({ ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'ok' } });
  t.ok('ほかの host.state ならこの PC の行は出さない', !text(nodes).includes('つないでいます'));

  // 登録の外れ: 利用者が外した PC は自分では登録し直さない
  let rereg = 0;
  nodes = renderPlus({ ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'removed' } }, { ...deps, reregister: () => { rereg++; } });
  t.ok('host removed: 外されている旨と「この PC を登録し直す」', text(nodes).includes('この PC は Pleiad Plus の登録から外されています') && byFk(nodes, 'hostReregister')?.textContent === 'この PC を登録し直す', text(nodes));
  byFk(nodes, 'hostReregister').onclick();
  t.ok('「この PC を登録し直す」は reregister を呼ぶ', rereg === 1);
  // 外した hostId を API が登録し直さない場合も、同じ操作で新しい登録に戻る。
  const permanent = { state: 'removed', hostId: 'h1', error: { code: 'host_removed', permanent: true } };
  let askedKey = false;
  rereg = 0;
  nodes = renderPlus({ ...BASE, signedIn: true, account: ACCOUNT, host: permanent }, { ...deps, reregister: () => { rereg++; }, askRebind: () => { askedKey = true; } });
  t.ok('host removed（登録し直せない）: 登録から外された旨と「この PC を登録し直す」', text(nodes).includes('この PC は Pleiad Plus の登録から外されています') && byFk(nodes, 'hostReregister')?.textContent === 'この PC を登録し直す', text(nodes));
  byFk(nodes, 'hostReregister').onclick();
  t.ok('前の登録に戻れない場合も「この PC を登録し直す」は 1 回で呼ぶ', !askedKey && rereg === 1 && !text(nodes).includes('鍵'));
  // api が更新を求めた（host.state update）
  nodes = render({ ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'update' } });
  t.ok('host update: 「Pleiad を更新してください」（ボタンは出さない）', text(nodes).includes('Pleiad を更新してください') && !byFk(nodes, 'hostReregister') && !byFk(nodes, 'rebind'), text(nodes));
  nodes = render({ ...BASE, needsUpdate: true, signedIn: true, account: ACCOUNT, host: { state: 'update' } });
  t.ok('host update と needsUpdate が重なっても、更新の行は 1 つ', text(nodes).split('Pleiad を更新してください').length === 2, text(nodes));
  nodes = render({ ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'registered', notice: 'reregistered' } });
  t.ok('notice reregistered: 「登録が外れていたので、登録し直しました」（ボタンは出さない）', text(nodes).includes('この PC の登録が外れていたので、登録し直しました') && !byFk(nodes, 'hostReregister'));

  // reachable === false: 中身の上に 1 行（⚠ は付けない）
  nodes = render({ ...BASE, reachable: false, signedIn: true, account: ACCOUNT });
  const plain = nodes.map(n => n.outerHTML).join('');
  t.ok('reachable: false → 先頭に「サーバーへの接続に失敗しました」（⚠ 無し）', nodes[0].textContent === 'サーバーへの接続に失敗しました' && !plain.includes('⚠'));

  // ---- メニューの出し入れ（available === false で項目ごと出さない） ----
  // 起動の直後は WS がまだ開いていないので、setup は取らず client.mjs が ready の後に reconnected() を呼ぶ
  for (const [available, want] of [[false, true], [true, false]]) {
    const nodes2 = { plusTab: new N('button'), plusPanel: new N('section') };
    nodes2.plusTab.hidden = true;    // index.html の初期は hidden
    nodes2.plusPanel.hidden = true;
    const savedGet = document.getElementById;
    document.getElementById = id => nodes2[id] ?? null;
    let calls = 0;
    try {
      const settings = setupPlusSettings({ cmd: async () => { calls++; return { ...BASE, available }; }, page: () => {} });
      await new Promise(r => setImmediate(r));
      t.ok(`available === ${available} → setup は取らない（項目は隠れたまま）`, calls === 0 && nodes2.plusTab.hidden === true);
      settings.reconnected();
      await new Promise(r => setImmediate(r));
      t.ok(`available === ${available} → つながったあと plusTab は ${want ? '出さない' : '出す'}`, calls > 0 && nodes2.plusTab.hidden === want);
    } finally { document.getElementById = savedGet; }
  }

  // ---- モバイルの殻でも Plus のページは出す。出さないのは購入への誘導だけ（両 OS）
  {
    const savedWindow = globalThis.window, savedGet = document.getElementById;
    globalThis.window = { plyRemote: { hostId: 'h1', hostName: 'iPad', shell: 'mobile' } };
    const nodes2 = { plusTab: new N('button'), plusPanel: new N('section') };
    document.getElementById = id => nodes2[id] ?? null;
    try {
      const settings = setupPlusSettings({ cmd: async name => name === 'plusStatus' ? { ...BASE, signedIn: true, account: ACCOUNT } : {}, page: () => {} });
      settings.reconnected();
      await new Promise(r => setImmediate(r));
      t.ok('モバイルの殻: Plus が使えればメニューの項目は出す', nodes2.plusTab.hidden === false);
      settings.event({ type: 'plusStatus', status: { ...BASE, signedIn: true, account: ACCOUNT } });
      t.ok('モバイルの殻: ページの中身（アカウント・ログアウト）は出る',
        nodes2.plusPanel.children.length > 0 && buttonTexts(nodes2.plusPanel.children).includes('ログアウト'), nodes2.plusPanel.textContent);
      t.ok('モバイルの殻: 鍵の画面の Pleiad Plus の行も出す', plusRowVisible({ available: true, state: 'on', signedIn: true, status: 'plus' }) === true);
      // free でも「Pleiad Plus にする」（購入への誘導）は出さない
      const FREE = { ...BASE, signedIn: true, account: { ...ACCOUNT, status: 'free', plan: null, limits: null, usage: null }, urls: { account: 'https://account.example.com', profile: 'https://account.example.com/me' } };
      nodes = render(FREE);
      t.ok('モバイルの殻: free でも購入への誘導は出さず「アカウントを管理」は出す',
        !buttonTexts(nodes).includes('Pleiad Plus にする') && buttonTexts(nodes).includes('アカウントを管理'), buttonTexts(nodes).join('・'));
      byFk(nodes, 'manage').onclick();
      t.ok('モバイルの殻: 「アカウントを管理」は購入ではないプロフィールのページを開く', opened.at(-1) === 'https://account.example.com/me');
      nodes = render({ ...FREE, urls: { account: 'https://account.example.com', profile: null } });
      t.ok('モバイルの殻: プロフィールの URL が無ければ「アカウントを管理」も出さない', !buttonTexts(nodes).includes('アカウントを管理'));
    } finally { document.getElementById = savedGet; globalThis.window = savedWindow; }
  }

  {
    const nodes2 = { plusTab: new N('button'), plusPanel: new N('section') };
    const savedGet = document.getElementById;
    document.getElementById = id => nodes2[id] ?? null;
    const refreshed = [];
    try {
      const active = { ...BASE, signedIn: true, account: ACCOUNT };
      const settings = setupPlusSettings({
        cmd: async () => ({}),
        page: () => {},
        refreshBilling: async reconcile => { refreshed.push(reconcile); return active; },
      });
      settings.event({ type: 'plusStatus', status: { ...active, account: { ...ACCOUNT, billing: { state: 'pending' } } } });
      await byFk([nodes2.plusPanel], 'billingRefresh').onclick();
      t.ok('決済状態の確認は課金更新を呼び、返った契約状態を表示する',
        refreshed.length === 1 && refreshed[0] === true && !byFk([nodes2.plusPanel], 'billingRefresh'));
    } finally { document.getElementById = savedGet; }
  }

  const { PlusSettings } = await loadReactView(new URL('../../web/ui/frame/settings/PlusSettings.tsx', import.meta.url));
  // 同期は Plus のアカウントとは別の「設定同期」のページに出る。同じ source で 2 つのページを並べて描く
  const { SyncSettings } = await loadReactView(new URL('../../web/ui/frame/settings/SyncSettings.tsx', import.meta.url));
  function mountSettings(source) {
    const panel = document.body.appendChild(document.createElement('section'));
    const syncPanel = document.body.appendChild(document.createElement('section'));
    const root = createRoot(panel);
    const syncRoot = createRoot(syncPanel);
    flushSync(() => root.render(createElement(PlusSettings, { source, t: translate, openExternal: () => {} })));
    flushSync(() => syncRoot.render(createElement(SyncSettings, { source, t: translate })));
    const event = detail => flushSync(() => source.event(detail));
    return { panel, syncPanel, event, dispose: () => { root.unmount(); syncRoot.unmount(); } };
  }

  // ---- 容量の上限を知らせる（同期のリセットのボタンは無い）・登録し直し ----
  {
    const env = makeEnv();
    const invoked = [];
    let mounted;
    try {
      const source = createPlusSettings({
        request: async (name, args) => {
          if (name !== 'invoke') return null;
          invoked.push([args.op, args.args]);
          return {};
        },
        getPrefs: () => ({}),
      });
      const settings = mounted = mountSettings(source);
      await new Promise(resolve => setImmediate(resolve));
      const panel = () => [settings.panel, settings.syncPanel];
      settings.event({ type: 'plusStatus', status: { ...BASE, signedIn: true, account: { ...ACCOUNT, status: 'free', plan: null } } });
      t.ok('free: 同期のまとまりは出さず、Plus にログインすると使えると案内する',
        !settings.syncPanel.querySelector('#plusSyncSection') && settings.syncPanel.textContent.includes('Pleiad Plus にログインすると使えます'), settings.syncPanel.textContent);
      t.ok('同期は Plus のアカウントのページには出ない', !settings.panel.querySelector('#plusSyncSection'));
      settings.event({ type: 'plusStatus', status: { ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'registered' } } });
      const syncBox = settings.syncPanel.querySelector('#plusSyncSection');
      t.ok('plus: 同期のまとまりが設定同期のページに出る（見出し・スイッチ・同期するもの）', syncBox?.textContent.includes('設定と Pleiad の skill を同期する'), syncBox?.textContent);
      t.ok('同期は Plus のアカウントのページには出ない（plus）', !settings.panel.querySelector('#plusSyncSection'));
      settings.event({ type: 'plusSyncStatus', status: { state: 'waiting_key', wait: { kind: 'preparing' } } });
      t.ok('準備中は同期のリセットを表示しない', !byFk(panel(), 'syncReset'));
      settings.event({ type: 'plusSyncStatus', status: { state: 'quota', totalBytes: 2000, limitBytes: 2000 } });
      t.ok('容量上限でも同期のリセットのボタン・確かめは出さない（上限を知らせるだけ）',
        !byFk(panel(), 'syncReset') && !byFk(panel(), 'syncResetYes') && settings.syncPanel.textContent.includes('同期の容量の上限に達しました'), settings.syncPanel.textContent);
      t.ok('同期のリセットは送らない', !invoked.some(([op]) => op === 'plus.syncReset'));
      // 利用者が外した PC: 「この PC を登録し直す」は plus.hostReregister
      settings.event({ type: 'plusStatus', status: { ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'removed' } } });
      byFk(panel(), 'hostReregister').click();
      await new Promise(r => setImmediate(r));
      t.ok('「この PC を登録し直す」は plus.hostReregister を送る', invoked.some(([op]) => op === 'plus.hostReregister'));
    } finally {
      mounted?.dispose();
      await new Promise(resolve => setImmediate(resolve));
      env.restore();
    }
  }

  // ---- 同期の鍵を渡す承認の窓（status.approvals。端末の承認の窓と同じ rm-dialog）・始め直された同期に加わる操作 ----
  {
    const { mountPlusApproval } = await loadReactView(new URL('../../web/ui/frame/settings/PlusApproval.tsx', import.meta.url));
    const env = makeEnv();
    const savedElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
    Object.defineProperty(globalThis, 'HTMLElement', { value: env.window.HTMLElement, configurable: true });
    // jsdom does not implement the native dialog's modal methods.
    env.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    env.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
    let dispose, settings;
    const invoked = [];
    const replies = {};
    try {
      const source = createPlusSettings({
        request: async (name, args) => {
          if (name !== 'invoke') return null;
          invoked.push([args.op, args.args]);
          return replies[args.op] ?? {};
        },
        getPrefs: () => ({}),
      });
      dispose = mountPlusApproval(createRoot(document.createDocumentFragment()), source);
      settings = mountSettings(source);
      await new Promise(resolve => setImmediate(resolve));
      const dialog = () => document.getElementById('plusSyncApproval');
      const LAP = { hostId: 'h-lap', name: 'lap', platform: 'win32', app: '0.34.0', code: '731058', at: '2026-10-21T05:00:00Z' };
      settings.event({ type: 'plusStatus', status: { ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'registered' } } });
      t.ok('承認の窓: 申し込みが無ければ窓は作らない', dialog() === null);
      settings.event({ type: 'plusSyncStatus', status: { state: 'idle', approvals: [LAP] } });
      let d = dialog();
      t.ok('承認の窓: 申し込みが来たら、どの画面にいても rm-dialog の窓を開く', d?.open === true && d.classList.contains('rm-dialog') && d.getAttribute('aria-labelledby') === 'plusSyncApprovalTitle');
      t.ok('承認の窓: 題・PC の種類と版・3 桁ずつの確認コード・見比べる案内',
        d.textContent.includes('「lap」の同期を許可しますか？') && d.textContent.includes('Windows · 0.34.0') && d.textContent.includes('731 058') && d.textContent.includes('同じ数字が出ている'), d.textContent);
      const cancel = new env.window.Event('cancel', { cancelable: true });
      d.dispatchEvent(cancel);
      t.ok('承認の窓: Esc では黙って閉じない', cancel.defaultPrevented && d.open === true);
      // 同じ申し込みのまま状態が届き直しても、窓を作り直さない
      const before = d.querySelector('h2');
      settings.event({ type: 'plusSyncStatus', status: { state: 'idle', approvals: [LAP] } });
      t.ok('承認の窓: 同じ申し込みなら描き直さない', d.querySelector('h2') === before);
      // 渡さない
      replies['plus.syncDeny'] = { status: { state: 'idle', approvals: [] } };
      byFk([d], 'syncApproveNo').click();
      await new Promise(r => setImmediate(r));
      t.ok('「渡さない」は plus.syncDeny（hostId）を送り、窓を閉じる', invoked.at(-1)?.[0] === 'plus.syncDeny' && invoked.at(-1)[1].hostId === 'h-lap' && d.open === false, JSON.stringify(invoked.at(-1)));
      // 渡す: 読み直したらコードが変わっていた → 新しいコードで出し直す
      settings.event({ type: 'plusSyncStatus', status: { state: 'idle', approvals: [LAP] } });
      replies['plus.syncApprove'] = { shared: false, reason: 'changed', status: { state: 'idle', approvals: [{ ...LAP, code: '222333' }] } };
      byFk([dialog()], 'syncApproveYes').click();
      await new Promise(r => setImmediate(r));
      d = dialog();
      t.ok('「渡す」は見せたコードを付けて plus.syncApprove を送る', invoked.at(-1)?.[0] === 'plus.syncApprove' && invoked.at(-1)[1].hostId === 'h-lap' && invoked.at(-1)[1].code === '731058', JSON.stringify(invoked.at(-1)));
      t.ok('コードが変わっていたら、新しいコードと「変わりました」で窓を出し直す', d.open === true && d.textContent.includes('222 333') && d.textContent.includes('確認コードが変わりました'), d.textContent);
      replies['plus.syncApprove'] = { shared: true, status: { state: 'idle', approvals: [] } };
      byFk([d], 'syncApproveYes').click();
      await new Promise(r => setImmediate(r));
      t.ok('渡せたら窓を閉じる（2 回目は新しいコードで送る）', d.open === false && invoked.at(-1)[1].code === '222333');
      // 申し込みが取り下げられた（gone）: 窓を閉じ、同期の行に一言
      settings.event({ type: 'plusSyncStatus', status: { state: 'idle', approvals: [LAP] } });
      replies['plus.syncApprove'] = { shared: false, reason: 'gone', status: { state: 'idle', approvals: [] } };
      byFk([dialog()], 'syncApproveYes').click();
      await new Promise(r => setImmediate(r));
      t.ok('取り下げられていたら窓を閉じ、同期の行に「取り下げられました」', !dialog()?.open && settings.syncPanel.textContent.includes('申し込みが取り下げられました'), settings.syncPanel.textContent);
      settings.event({ type: 'plusSyncStatus', status: { state: 'waiting_key', wait: { kind: 'preparing', relogin: true } } });
      t.ok('自動で始め直すために再ログインが必要なら案内を出す', settings.syncPanel.textContent.includes('ログインし直してください')
        && byFk([settings.syncPanel], 'syncRelogin') !== null && !byFk([settings.syncPanel], 'syncReset'));
      settings.event({ type: 'plusSyncStatus', status: { state: 'waiting_key', wait: { kind: 'restarted', keyId: 'key-new', byName: 'lap' } } });
      replies['plus.syncAcceptRestart'] = { accepted: true, status: { state: 'waiting_key', wait: { kind: 'approval' } } };
      byFk([settings.syncPanel], 'syncAcceptRestart').click();
      await new Promise(r => setImmediate(r));
      t.ok('始め直された同期に加わる操作は、表示した鍵の ID を送る',
        invoked.at(-1)?.[0] === 'plus.syncAcceptRestart' && invoked.at(-1)[1].keyId === 'key-new');
    } finally {
      dispose?.();
      settings?.dispose();
      await new Promise(resolve => setImmediate(resolve));
      if (savedElement) Object.defineProperty(globalThis, 'HTMLElement', savedElement);
      else delete globalThis.HTMLElement;
      env.restore();
    }
  }

  // ---- ログインで委譲と通話に plus が自動で選ばれた案内（apiKeysChanged の autoPlus。1 度きり） ----
  {
    const nodes2 = { plusTab: new N('button'), plusPanel: new N('section') };
    const savedGet = document.getElementById;
    document.getElementById = id => nodes2[id] ?? null;
    const calls = [];
    let prefs = {};
    try {
      const settings = setupPlusSettings({ cmd: async (name, args) => { calls.push([name, args]); return {}; }, page: () => {}, getPrefs: () => prefs });
      settings.event({ type: 'apiKeysChanged', autoPlus: true });
      const notice = nodes2.plusPanel.children.find(n => n.className === 'mp-card');
      const noticeText = nodes2.plusPanel.textContent;
      t.ok('案内: 本文が出る', notice && noticeText.includes('委譲先の自動選択と音声通話に Pleiad Plus を使います'), noticeText);
      const closeBtn = notice?.querySelector('button');
      t.ok('案内: 閉じるは BUTTON の要素（[object …] の文字に化けない）', closeBtn && closeBtn.tagName === 'BUTTON' && !noticeText.includes('[object'));
      closeBtn?.onclick();
      const setPref = calls.find(([n]) => n === 'setPref');
      t.ok('「閉じる」は plus.autoNoticeSeen を保存する', setPref && setPref[1].key === 'plus' && setPref[1].value.autoNoticeSeen === true, JSON.stringify(setPref));
      t.ok('閉じたあと案内は消える', !nodes2.plusPanel.textContent.includes('委譲先の自動選択'));
      // 既に閉じたことがある（prefs.plus.autoNoticeSeen）なら出さない
      prefs = { plus: { autoNoticeSeen: true } };
      settings.event({ type: 'apiKeysChanged', autoPlus: true });
      t.ok('autoNoticeSeen があれば案内は出さない', !nodes2.plusPanel.textContent.includes('委譲先の自動選択'));
    } finally { document.getElementById = savedGet; }
  }
}
