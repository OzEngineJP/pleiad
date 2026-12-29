// 設定 › アカウント・ワークスペース（web/ui/frame/settings/PlusSettings.tsx・plus-page.tsx）:
// 状態ごとの行とボタン、送るコマンド、アカウントから使用量・ストレージを外しワークスペースへ置いた構成、個人でメンバー・管理を隠すこと、承認の窓
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { makeEnv } from '../lib/window-env.mjs';
import { loadReactView } from '../lib/load-react-view.mjs';
import { createPlusSettings } from '../../web/plus-settings-source.mjs';
import { t as translate } from '../../web/i18n.mjs';
import { plusRowVisible } from '../../web/plus-key-row.mjs';

export const name = 'plus-settings';
export const title = '設定 › アカウント・ワークスペース（PlusSettings / PlusWorkspaceSettings）: 状態・操作・振り分け・承認の窓';

const BASE = {
  available: true, state: 'on', needsUpdate: false, signedIn: false, login: { phase: 'idle' },
  account: null, reachable: true, error: null,
  urls: { account: 'https://account.example.com', profile: null }, host: null, checkedAt: '',
};
// resetAt は UTC の正午にする（日付はその場の時間帯で出すので、真夜中にすると UTC の CI で前の日になる）
const ACCOUNT = {
  uid: 'u1', email: 'user@example.com', provider: 'google.com', status: 'plus',
  plan: { name: 'Pleiad Plus' }, limits: { creditsPerMonth: 500 }, usage: { credits: 120, resetAt: '2026-11-01T12:00:00Z' },
};

const byFk = (root, fk) => root.querySelector(`[data-fk="${fk}"]`);
const buttonTexts = root => [...root.querySelectorAll('button')].map(btn => btn.textContent);

export default async function (t) {
  const { PlusSettings, PlusDataSync, PlusWorkspaceSettings, PlusPageContext } = await loadReactView(new URL('../../web/ui/frame/settings/PlusSettings.tsx', import.meta.url));

  // ---- 1. アカウント画面（PlusSettings）: 状態ごとの表示とコマンド（使用量・請求・ストレージは出さない） ----
  {
    const env = makeEnv();
    const sent = [];
    const opened = [];
    const invoked = [];
    let prefs = {};
    let currentStatus = BASE;
    let mounted, refused;
    try {
      const source = createPlusSettings({
        request: async (command, args) => {
          if (command === 'plusStatus') return currentStatus;
          if (command === 'invoke') { invoked.push([args.op, args.args]); return {}; }
          sent.push([command, args]);
          if (command === refused) throw new Error('ログインを始められませんでした');
          return {};
        },
        getPrefs: () => prefs,
      });
      const panel = document.body.appendChild(document.createElement('section'));
      const root = createRoot(panel);
      const pageValue = {
        plus: { available: true, connected: true, email: 'user@example.com', operator: false },
        onExternal: url => opened.push(url),
        openSettings: () => {},
      };
      flushSync(() => root.render(createElement(PlusPageContext.Provider, { value: pageValue },
        createElement(PlusSettings, { source, t: translate, openExternal: url => opened.push(url) }))));
      mounted = () => { root.unmount(); };
      const setStatus = status => {
        currentStatus = status;
        flushSync(() => source.event({ type: 'plusStatus', status }));
      };
      await new Promise(resolve => setImmediate(resolve));

      // needsUpdate: 1 行だけ
      setStatus({ ...BASE, needsUpdate: true });
      t.ok('needsUpdate: 「Pleiad を更新してください」の 1 行だけ',
        panel.textContent === 'Pleiad を更新してください' && buttonTexts(panel).length === 0, panel.textContent);

      // maintenance: 行だけ。ログイン中はアカウントの行（ボタンは出さない）
      setStatus({ ...BASE, state: 'maintenance' });
      t.ok('maintenance: 行だけ', panel.textContent.includes('Pleiad Plus はメンテナンス中です') && buttonTexts(panel).length === 0);
      setStatus({ ...BASE, state: 'maintenance', signedIn: true, account: ACCOUNT });
      t.ok('maintenance + ログイン中: アカウントの行が出てボタンは出さない',
        panel.textContent.includes('user@example.com') && buttonTexts(panel).length === 0);

      // 未ログイン・relogin
      setStatus(BASE);
      t.ok('未ログイン: 「ログインしていません」とボタン「ログイン」',
        panel.textContent.includes('ログインしていません') && buttonTexts(panel).includes('ログイン'));
      byFk(panel, 'login').click();
      await new Promise(resolve => setImmediate(resolve));
      t.ok('「ログイン」は plusLogin を送る', sent.at(-1)?.[0] === 'plusLogin');
      setStatus({ ...BASE, error: { code: 'relogin' } });
      t.ok('relogin: 「もう一度ログインしてください」', panel.textContent.includes('もう一度ログインしてください'));

      // ログインの途中・失敗
      for (const phase of ['waiting', 'finishing']) {
        setStatus({ ...BASE, login: { phase } });
        t.ok(`${phase}: 「ブラウザーでログインしてください」と「やめる」`,
          panel.textContent.includes('ブラウザーでログインしてください') && buttonTexts(panel).includes('やめる'));
      }
      byFk(panel, 'cancel').click();
      await new Promise(resolve => setImmediate(resolve));
      t.ok('「やめる」は plusLoginCancel', sent.at(-1)?.[0] === 'plusLoginCancel');
      setStatus({ ...BASE, login: { phase: 'failed' } });
      t.ok('failed: 「ログインできませんでした」と「もう一度」',
        panel.textContent.includes('ログインできませんでした') && buttonTexts(panel).includes('もう一度'));
      byFk(panel, 'retry').click();
      await new Promise(resolve => setImmediate(resolve));
      t.ok('「もう一度」は plusLogin', sent.at(-1)?.[0] === 'plusLogin');

      // locked / disabled
      setStatus({ ...BASE, error: { code: 'locked' } });
      t.ok('locked: 「この起動では鍵を開けません」',
        panel.textContent.includes('この起動では鍵を開けません') && buttonTexts(panel).length === 0);
      setStatus({ ...BASE, signedIn: true, account: { ...ACCOUNT, status: 'disabled' } });
      t.ok('disabled: アカウントの行と「使えなくなっています」、ボタンはログアウトだけ',
        panel.textContent.includes('user@example.com') && panel.textContent.includes('このアカウントは使えなくなっています')
        && buttonTexts(panel).join() === 'ログアウト');

      // plus ログイン中: アカウントには使用量・請求・ストレージを出さない
      setStatus({ ...BASE, signedIn: true, account: ACCOUNT });
      t.ok('plus アカウント: メール・Google でログイン・プランが出て、今月の利用・ストレージは出さない',
        panel.textContent.includes('user@example.com') && panel.textContent.includes('Google でログイン')
        && !panel.textContent.includes('今月の利用') && panel.textContent.includes('プラン')
        && !panel.querySelector('[data-plus-entry="billing"]') && !panel.querySelector('[data-plus-entry="storage"]'),
        panel.textContent);
      byFk(panel, 'manage').click();
      t.ok('アカウント管理を開く', opened.at(-1) === 'https://account.example.com');
      byFk(panel, 'logout').click();
      await new Promise(resolve => setImmediate(resolve));
      t.ok('「ログアウト」は plusLogout', sent.at(-1)?.[0] === 'plusLogout');

      // provider が google.com 以外なら入り方の行は出さない
      setStatus({ ...BASE, signedIn: true, account: { ...ACCOUNT, provider: 'apple.com' } });
      t.ok('provider が google.com 以外なら下の行は出さない', !panel.textContent.includes('Google でログイン'));

      // reachable === false: 先頭に 1 行（⚠ は付けない）
      setStatus({ ...BASE, reachable: false, signedIn: true, account: ACCOUNT });
      t.ok('reachable: false → 「サーバーへの接続に失敗しました」（⚠ 無し）',
        panel.textContent.startsWith('サーバーへの接続に失敗しました') && !panel.innerHTML.includes('⚠'));

      // この PC の行: taken → 確かめ → plusHostRebind / limit / update / removed / reregistered
      setStatus({ ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'taken' } });
      t.ok('host taken: 文と「つなぎ直す」',
        panel.textContent.includes('ほかの Pleiad Plus のアカウントでつないでいます') && buttonTexts(panel).includes('つなぎ直す'));
      flushSync(() => byFk(panel, 'rebind').click());
      t.ok('確かめの窓: 文と「作り直す」「やめる」',
        panel.textContent.includes('この PC の鍵を作り直します') && buttonTexts(panel).includes('作り直す') && buttonTexts(panel).includes('やめる'));
      byFk(panel, 'rebindYes').click();
      await new Promise(resolve => setImmediate(resolve));
      t.ok('「作り直す」は plusHostRebind', sent.at(-1)?.[0] === 'plusHostRebind');
      setStatus({ ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'limit' } });
      t.ok('host limit: 「このアカウントの上限に達しています」',
        panel.textContent.includes('このアカウントの上限に達しています') && !byFk(panel, 'rebind'));
      setStatus({ ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'update' } });
      t.ok('host update: 「Pleiad を更新してください」（ボタンは出さない）',
        panel.textContent.includes('Pleiad を更新してください') && !byFk(panel, 'hostReregister') && !byFk(panel, 'rebind'));
      setStatus({ ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'removed' } });
      t.ok('host removed: 外されている旨と「この PC を登録し直す」',
        panel.textContent.includes('この PC は Pleiad Plus の登録から外されています') && byFk(panel, 'hostReregister')?.textContent === 'この PC を登録し直す');
      byFk(panel, 'hostReregister').click();
      await new Promise(resolve => setImmediate(resolve));
      t.ok('「この PC を登録し直す」は plus.hostReregister を送る', invoked.some(([op]) => op === 'plus.hostReregister'));
      setStatus({ ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'registered', notice: 'reregistered' } });
      t.ok('notice reregistered: 「登録が外れていたので、登録し直しました」',
        panel.textContent.includes('この PC の登録が外れていたので、登録し直しました') && !byFk(panel, 'hostReregister'));

      // 同期のまとまり・容量上限（リセットのボタンは出さない）
      t.ok('プロフィールに同期は出さない', !panel.querySelector('#plusSyncSection'));
      flushSync(() => root.render(createElement(PlusDataSync, { source })));
      setStatus({ ...BASE, login: { phase: 'waiting' } });
      t.ok('同期からの再ログインをその場で中止できる', Boolean(byFk(panel, 'cancel')));
      setStatus({ ...BASE, login: { phase: 'failed' } });
      t.ok('同期からの再ログインをその場でやり直せる', Boolean(byFk(panel, 'retry')));
      setStatus({ ...BASE, signedIn: true, account: { ...ACCOUNT, status: 'free', plan: null } });
      t.ok('free: 同期は出さない', !panel.querySelector('#plusSyncSection'));
      setStatus({ ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'registered' } });
      t.ok('plus: 同期のまとまりがデータの保存先に出る', panel.querySelector('#plusSyncSection')?.textContent.includes('設定と Skill を同期する'), panel.textContent);
      flushSync(() => source.event({ type: 'plusSyncStatus', status: { state: 'quota', totalBytes: 2000, limitBytes: 2000 } }));
      t.ok('容量上限でも同期のリセットのボタン・確かめは出さない',
        !byFk(panel, 'syncReset') && !byFk(panel, 'syncResetYes') && panel.textContent.includes('同期の容量の上限に達しました'), panel.textContent);
      t.ok('同期のリセットは送らない', !invoked.some(([op]) => op === 'plus.syncReset'));
      flushSync(() => source.event({ type: 'plusSyncStatus', status: { state: 'waiting_key', wait: { kind: 'preparing', relogin: true } } }));
      refused = 'plusLogin';
      byFk(panel, 'syncRelogin').click();
      await new Promise(resolve => setImmediate(resolve));
      t.ok('同期からのログインを始められなかったら、その理由を同じページに出す',
        panel.querySelector('[role="alert"]')?.textContent === 'ログインを始められませんでした', panel.textContent);
      refused = undefined;
      await source.send('plusLogin');
      flushSync(() => root.render(createElement(PlusPageContext.Provider, { value: pageValue },
        createElement(PlusSettings, { source, t: translate, openExternal: url => opened.push(url) }))));

      // ログインで委譲と通話に plus が自動で選ばれた案内（文字の「閉じる」ではなくアイコンの閉じるボタン）
      flushSync(() => source.event({ type: 'apiKeysChanged', autoPlus: true }));
      const notice = panel.querySelector('.mp-card');
      t.ok('案内: 本文が出て、文字の「閉じる」ボタンではなくアイコンのボタン',
        notice && notice.textContent.includes('委譲先の自動選択に Pleiad Plus を使います')
        && notice.querySelector('button[aria-label="閉じる"] svg') !== null
        && !buttonTexts(panel).includes('閉じる'));
      flushSync(() => notice.querySelector('button[aria-label="閉じる"]').click());
      const setPref = sent.find(([name]) => name === 'setPref');
      t.ok('閉じるで plus.autoNoticeSeen を保存し、案内を消す',
        setPref && setPref[1].key === 'plus' && setPref[1].value.autoNoticeSeen === true && !panel.querySelector('.mp-card'));
      prefs = { plus: { autoNoticeSeen: true } };
      flushSync(() => source.event({ type: 'apiKeysChanged', autoPlus: true }));
      t.ok('autoNoticeSeen があれば案内は出さない', !panel.querySelector('.mp-card'));

      // モバイルの殻: 「アカウントを管理」はプロフィールの URL だけを開く
      const savedRemote = globalThis.window.plyRemote;
      globalThis.window.plyRemote = { hostId: 'h1', hostName: 'iPad', shell: 'mobile' };
      try {
        setStatus({ ...BASE, signedIn: true, account: { ...ACCOUNT, status: 'free', plan: null },
          urls: { account: 'https://account.example.com', profile: 'https://account.example.com/me' } });
        byFk(panel, 'manage').click();
        t.ok('モバイルの殻: 「アカウントを管理」はプロフィールのページを開く', opened.at(-1) === 'https://account.example.com/me');
        setStatus({ ...BASE, signedIn: true, account: { ...ACCOUNT, status: 'free', plan: null },
          urls: { account: 'https://account.example.com', profile: null } });
        t.ok('モバイルの殻: プロフィールの URL が無ければ「アカウントを管理」を出さない', !byFk(panel, 'manage'));
        t.ok('モバイルの殻: 鍵の画面の Pleiad Plus の行は出す', plusRowVisible({ available: true, state: 'on', signedIn: true, status: 'plus' }) === true);
      } finally {
        globalThis.window.plyRemote = savedRemote;
      }
    } finally {
      mounted?.();
      await new Promise(resolve => setImmediate(resolve));
      env.restore();
    }
  }

  // ---- 1b. ログアウトの返事が戻る前に押した［ログイン］（入口は状態の知らせで先に出る） ----
  for (const failed of [false, true]) {
    const sent = [];
    const logout = Promise.withResolvers();
    const source = createPlusSettings({ request: command => {
      sent.push(command);
      return command === 'plusLogout' ? logout.promise : Promise.resolve({ started: true });
    } });
    const left = source.send('plusLogout');
    const login = source.send('plusLogin');
    const cancel = source.send('plusHostRebind');
    await new Promise(resolve => setImmediate(resolve));
    t.ok('ログアウトの返事を待つ間は、ほかの操作を送らない', sent.join() === 'plusLogout', sent.join());
    if (failed) logout.reject(new Error('失敗')); else logout.resolve(BASE);
    await Promise.all([left, cancel]);
    const result = await login;
    t.ok(`ログアウトの返事（${failed ? '失敗' : '成功'}）の後に、押してあった［ログイン］を始める`,
      sent.join() === 'plusLogout,plusLogin' && result?.started === true, sent.join());
  }

  // ---- 2. ワークスペース画面（PlusWorkspaceSettings）: プラン・使用量・請求・ストレージ・個人/組織の出し分け ----
  {
    const env = makeEnv();
    const opened = [];
    const refreshed = [];
    let currentStatus = BASE;
    let retried = 0;
    let mounted;
    try {
      const source = createPlusSettings({
        request: async (command, args) => {
          if (command === 'plusStatus') {
            if (args?.refresh) retried++;
            return currentStatus;
          }
          return {};
        },
        refreshBilling: async reconcile => { refreshed.push(reconcile); return { ...BASE, signedIn: true, account: ACCOUNT }; },
      });
      const panel = document.body.appendChild(document.createElement('section'));
      const root = createRoot(panel);
      const billingConfig = {
        web: { plansUrl: 'https://account.example.com/billing/plans', manageUrl: 'https://account.example.com/billing/manage' },
        plan: { price: { currency: 'JPY', amount: 980, interval: 'month', taxIncluded: true } },
      };
      const personalWorkspace = { id: 'ws-personal', name: "佐藤's workspace", kind: 'personal', role: 'owner', group: 'personal', writable: true };
      const orgWorkspace = { id: 'ws-org', name: 'Acme', kind: 'organization', role: 'owner', group: 'organization', writable: true };
      const renderWorkspace = (workspace, settings = { organizationName: 'Acme', personalBilling: true, organizationBilling: true, storageEnabled: true }) => {
        flushSync(() => root.render(createElement(PlusPageContext.Provider, {
          value: {
            plus: { available: true, connected: true, email: 'user@example.com', displayName: '佐藤', operator: false, settings },
            workspace,
            onExternal: url => opened.push(url),
            openSettings: () => {},
          },
        }, createElement(PlusWorkspaceSettings, { source, t: translate, openExternal: url => opened.push(url) }))));
      };
      mounted = () => root.unmount();
      renderWorkspace(personalWorkspace);
      const setStatus = status => {
        currentStatus = status;
        flushSync(() => source.event({ type: 'plusStatus', status }));
      };

      // 個人のワークスペース: メンバー・共有ポリシー・管理を隠す
      setStatus({ ...BASE, signedIn: true, account: ACCOUNT });
      const personalGroups = [...panel.querySelectorAll('[data-workspace-group]')].map(el => el.dataset.workspaceGroup);
      t.ok('個人のワークスペース: メンバー・共有ポリシー・管理を隠し、基本情報・ホストと連携・使用量・ストレージを出す',
        personalGroups.join(',') === 'overview,hosts,usage,storage', personalGroups.join(','));
      t.ok('ワークスペース › 使用量: プランと今月の利用が出る',
        panel.textContent.includes('Pleiad Plus') && panel.textContent.includes('今月の利用: 120 / 500 クレジット（11月1日 に戻ります）'),
        panel.textContent);

      // 組織のワークスペース: メンバー・管理を含め全グループを出す
      renderWorkspace(orgWorkspace);
      const orgGroups = [...panel.querySelectorAll('[data-workspace-group]')].map(el => el.dataset.workspaceGroup);
      t.ok('組織のワークスペース（持ち主）: 7 つのグループすべてを出す',
        orgGroups.join(',') === 'overview,members,hosts,policy,usage,storage,admin', orgGroups.join(','));
      {
        // 使用量は、開いているワークスペースのものだけ。組織では個人のプラン・今月の利用・購入や管理のボタンを出さない
        const usageOf = () => panel.querySelector('[data-workspace-group="usage"]');
        const orgUsage = usageOf();
        const orgUsageText = orgUsage?.textContent ?? '';
        t.ok('組織のワークスペース › 使用量: 個人のプラン・今月の利用・購入や管理のボタンを出さない',
          Boolean(orgUsage) && !orgUsageText.includes('今月の利用') && !orgUsageText.includes('Pleiad Plus') && !orgUsageText.includes('プラン管理')
          && !orgUsage.querySelector('.rm-acts, [data-fk="getPlus"], [data-fk="billingRefresh"]'), orgUsageText);
        t.ok('組織のワークスペース › 使用量: 組織の使用状況と請求の入口だけを出し、組織の設定を開く',
          orgUsageText.includes('組織の使用状況と請求'), orgUsageText);
        opened.length = 0;
        const orgBilling = orgUsage.querySelector('button[aria-label="組織の使用状況と請求"]');
        orgBilling?.click();
        t.ok('組織の使用状況と請求の入口は、個人の請求ではなく組織の設定を開く',
          opened.length === 1 && opened[0].endsWith('/settings/organization'), JSON.stringify(opened));
        renderWorkspace(personalWorkspace);
        t.ok('個人のワークスペース › 使用量: 個人のプランと今月の利用を出す', usageOf()?.textContent.includes('今月の利用') === true);
        renderWorkspace(orgWorkspace);
      }

      // ゲスト: 基本情報だけ
      renderWorkspace({ ...orgWorkspace, role: 'guest', writable: false });
      const guestGroups = [...panel.querySelectorAll('[data-workspace-group]')].map(el => el.dataset.workspaceGroup);
      t.ok('ゲスト: 基本情報だけを出す', guestGroups.join(',') === 'overview', guestGroups.join(','));

      // 請求・プランの状態（個人ワークスペースに戻して確認）
      renderWorkspace(personalWorkspace);
      const free = {
        ...BASE, uid: 'u1', signedIn: true, billingConfig,
        account: { ...ACCOUNT, status: 'free', plan: null, limits: null, usage: null, billing: { state: 'none', canPurchase: { web: true } } },
      };
      setStatus(free);
      t.ok('未契約の状態・価格・申し込みを表示',
        panel.textContent.includes('未契約') && panel.textContent.includes('980') && Boolean(byFk(panel, 'getPlus')));
      setStatus({ ...free, billingConfig: null });
      t.ok('課金設定がない場合、申し込みを表示しない', !byFk(panel, 'getPlus'));
      setStatus({ ...free, account: { ...free.account, billing: { state: 'pending', canPurchase: { web: false } } } });
      t.ok('確認中は申し込みの代わりに状態を確認できる', !byFk(panel, 'getPlus') && Boolean(byFk(panel, 'billingRefresh')));
      byFk(panel, 'billingRefresh').click();
      await new Promise(resolve => setImmediate(resolve));
      t.ok('決済状態の確認は課金更新を呼ぶ', refreshed.length === 1 && refreshed[0] === true && !byFk(panel, 'billingRefresh'));

      // 招待・複数契約・上限・読み込み中・再試行
      setStatus({ ...free, account: { ...ACCOUNT, plan: { id: 'internal' }, billing: { state: 'invited', contracts: [{ source: 'web', state: 'active' }] } } });
      t.ok('招待に購入とプラン管理を表示しない',
        panel.textContent.includes('ご利用中（招待）') && !byFk(panel, 'getPlus') && !buttonTexts(panel).includes('プラン管理'));

      const contracts = [
        { state: 'canceling', source: 'web', endsAt: '2026-12-27T15:00:00Z', manage: { kind: 'stripe_portal', url: billingConfig.web.manageUrl } },
        { state: 'past_due', source: 'android', graceEndsAt: '2026-12-29T14:59:00Z', manage: { kind: 'google_play', url: 'https://play.google.com/store/account/subscriptions?package=dev.example&sku=fake' } },
        { state: 'active', source: 'ios', manage: { kind: 'app_store', url: 'https://apps.apple.com/account/subscriptions' } },
      ];
      setStatus({ ...free, account: { ...ACCOUNT, billing: { ...contracts[0], contracts } } });
      t.ok('複数の契約は購入元と日付を日本時間で表示',
        ['Web（Stripe）', 'Google Play', '2026年12月28日', '2026年12月29日 23:59'].every(value => panel.textContent.includes(value)));
      setStatus({ ...BASE, signedIn: true, account: { ...ACCOUNT, usage: { credits: 500, resetAt: '2026-11-01T12:00:00Z' } } });
      t.ok('used >= limit: 「上限に達しました」', panel.textContent.includes('上限に達しました'));
      setStatus({ ...BASE, signedIn: true, account: null, email: 'user@example.com' });
      t.ok('読み込み中: プランは場所取り（.rm-skel）で「無料」を出さない',
        panel.querySelector('.rm-skel') !== null && !panel.textContent.includes('無料'));
      retried = 0;
      setStatus({ ...BASE, signedIn: true, account: null, reachable: false });
      t.ok('読めなかった: 「読み込めませんでした」と「再試行」',
        panel.textContent.includes('読み込めませんでした') && Boolean(byFk(panel, 'planRetry')) && !panel.textContent.includes('無料'));
      byFk(panel, 'planRetry').click();
      await new Promise(resolve => setImmediate(resolve));
      t.ok('「再試行」は plusStatus を refresh: true で呼び直す', retried === 1);
    } finally {
      mounted?.();
      await new Promise(resolve => setImmediate(resolve));
      env.restore();
    }
  }

  // ---- 3. 同期の鍵を渡す承認の窓（PlusApproval） ----
  {
    const { mountPlusApproval } = await loadReactView(new URL('../../web/ui/frame/settings/PlusApproval.tsx', import.meta.url));
    const env = makeEnv();
    const savedElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
    Object.defineProperty(globalThis, 'HTMLElement', { value: env.window.HTMLElement, configurable: true });
    env.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    env.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
    let dispose, unmount;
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
      const panel = document.body.appendChild(document.createElement('section'));
      const root = createRoot(panel);
      flushSync(() => root.render(createElement(PlusDataSync, { source })));
      unmount = () => { root.unmount(); };
      const emit = detail => flushSync(() => source.event(detail));
      await new Promise(resolve => setImmediate(resolve));
      const dialog = () => document.getElementById('plusSyncApproval');
      const LAP = { hostId: 'h-lap', name: 'lap', platform: 'win32', app: '0.34.0', code: '731058', at: '2026-10-21T05:00:00Z' };
      emit({ type: 'plusStatus', status: { ...BASE, signedIn: true, account: ACCOUNT, host: { state: 'registered' } } });
      t.ok('承認の窓: 申し込みが無ければ窓は作らない', dialog() === null);
      emit({ type: 'plusSyncStatus', status: { state: 'idle', approvals: [LAP] } });
      let d = dialog();
      t.ok('承認の窓: 申し込みが来たら、どの画面にいても rm-dialog の窓を開く',
        d?.open === true && d.classList.contains('rm-dialog') && d.getAttribute('aria-labelledby') === 'plusSyncApprovalTitle');
      t.ok('承認の窓: 題・PC の種類と版・3 桁ずつの確認コード・見比べる案内',
        d.textContent.includes('「lap」の同期を許可しますか？') && d.textContent.includes('Windows · 0.34.0')
        && d.textContent.includes('731 058') && d.textContent.includes('同じ数字が出ている'));
      const cancel = new env.window.Event('cancel', { cancelable: true });
      d.dispatchEvent(cancel);
      t.ok('承認の窓: Esc では黙って閉じない', cancel.defaultPrevented && d.open === true);
      const before = d.querySelector('h2');
      emit({ type: 'plusSyncStatus', status: { state: 'idle', approvals: [LAP] } });
      t.ok('承認の窓: 同じ申し込みなら描き直さない', d.querySelector('h2') === before);
      replies['plus.syncDeny'] = { status: { state: 'idle', approvals: [] } };
      byFk(d, 'syncApproveNo').click();
      await new Promise(r => setImmediate(r));
      t.ok('「渡さない」は plus.syncDeny（hostId）を送り、窓を閉じる',
        invoked.at(-1)?.[0] === 'plus.syncDeny' && invoked.at(-1)[1].hostId === 'h-lap' && d.open === false);
      emit({ type: 'plusSyncStatus', status: { state: 'idle', approvals: [LAP] } });
      replies['plus.syncApprove'] = { shared: false, reason: 'changed', status: { state: 'idle', approvals: [{ ...LAP, code: '222333' }] } };
      byFk(dialog(), 'syncApproveYes').click();
      await new Promise(r => setImmediate(r));
      d = dialog();
      t.ok('「渡す」は見せたコードを付けて plus.syncApprove を送る',
        invoked.at(-1)?.[0] === 'plus.syncApprove' && invoked.at(-1)[1].hostId === 'h-lap' && invoked.at(-1)[1].code === '731058');
      t.ok('コードが変わっていたら、新しいコードと「変わりました」で窓を出し直す',
        d.open === true && d.textContent.includes('222 333') && d.textContent.includes('確認コードが変わりました'));
      replies['plus.syncApprove'] = { shared: true, status: { state: 'idle', approvals: [] } };
      byFk(d, 'syncApproveYes').click();
      await new Promise(r => setImmediate(r));
      t.ok('渡せたら窓を閉じる（2 回目は新しいコードで送る）', d.open === false && invoked.at(-1)[1].code === '222333');
      emit({ type: 'plusSyncStatus', status: { state: 'idle', approvals: [LAP] } });
      replies['plus.syncApprove'] = { shared: false, reason: 'gone', status: { state: 'idle', approvals: [] } };
      byFk(dialog(), 'syncApproveYes').click();
      await new Promise(r => setImmediate(r));
      t.ok('取り下げられていたら窓を閉じ、同期の行に「取り下げられました」',
        !dialog()?.open && panel.textContent.includes('申し込みが取り下げられました'), panel.textContent);
      emit({ type: 'plusSyncStatus', status: { state: 'waiting_key', wait: { kind: 'preparing', relogin: true } } });
      t.ok('自動で始め直すために再ログインが必要なら案内を出す',
        panel.textContent.includes('ログインし直してください') && byFk(panel, 'syncRelogin') !== null && !byFk(panel, 'syncReset'));
      emit({ type: 'plusSyncStatus', status: { state: 'waiting_key', wait: { kind: 'restarted', keyId: 'key-new', byName: 'lap' } } });
      replies['plus.syncAcceptRestart'] = { accepted: true, status: { state: 'waiting_key', wait: { kind: 'approval' } } };
      byFk(panel, 'syncAcceptRestart').click();
      await new Promise(r => setImmediate(r));
      t.ok('始め直された同期に加わる操作は、表示した鍵の ID を送る',
        invoked.at(-1)?.[0] === 'plus.syncAcceptRestart' && invoked.at(-1)[1].keyId === 'key-new');
    } finally {
      dispose?.();
      unmount?.();
      await new Promise(resolve => setImmediate(resolve));
      if (savedElement) Object.defineProperty(globalThis, 'HTMLElement', savedElement);
      else delete globalThis.HTMLElement;
      env.restore();
    }
  }
}
