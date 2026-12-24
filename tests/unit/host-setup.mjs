// 同じ PC の WSL のホストのエージェント設定（web/host-setup.mjs）: ログインの状態・アカウント・接続先はそのホストへ宛てた口で読み書きし、
// 手元の「ログインが必要」の一行（authNeed）には触れない。そのホストの知らせ（ログインの進み・接続先の変更）はここで受ける
import { N } from '../lib/dom-stub.mjs';
import { createHostSetup } from '../../web/host-setup.mjs';

export const name = 'host-setup';
export const title = 'WSL のエージェント設定: ホストの口で読む・手元の authNeed に触れない・ホストの知らせを受ける';

export default async function test(t) {
  const globals = { document: globalThis.document, window: globalThis.window };
  globalThis.document = { createElement: (tag) => new N(tag), createTextNode: (text) => { const n = new N('span'); n.textContent = text; return n; }, documentElement: { lang: 'en' } };
  globalThis.window = { dispatchEvent() {} };
  try {
    const sent = [];
    let loggedIn = false;
    const request = async (command, args = {}) => {
      sent.push({ command, args });
      if (command === 'authStatus') return { supported: true, installed: true, loggedIn, account: loggedIn ? 'wsl-user' : undefined };
      if (command === 'claudeAccounts') return { accounts: [{ id: 'a1', name: 'Work' }] };
      if (command === 'compatEndpoints') return { endpoints: [], defaults: {} };
      return {};
    };
    const asked = [];
    const local = new Map();
    const $ = (id) => { asked.push(id); if (!local.has(id)) local.set(id, new N('div')); return local.get(id); };
    const opened = [];
    const agents = [{ id: 'claude', label: 'Claude', capabilities: { accounts: 'token', compatEndpoints: true } }];
    const setup = createHostSetup({
      request, agents: () => agents, prefs: () => ({ backends: {} }), $, labelOf: (id) => id, forgetVocab() {},
      settingsConnection: () => ({ openSettings: (page, path) => opened.push([page, path]) }),
      usageSource: { get: () => null }, sys() {}, append() {},
    });

    await setup.load();
    t.ok('ログインの状態はそのホストの口で読む', sent.some((x) => x.command === 'authStatus' && x.args.backend === 'claude'));
    t.ok('読んだ状態はそのホストの状態に入る（手元の state ではない）', setup.state.auth.get('claude')?.loggedIn === false);
    t.ok('手元の「ログインが必要」の一行には触れない', !asked.includes('authNeed'));

    let painted = 0;
    setup.auth.authListeners.add(() => { painted += 1; });
    loggedIn = true;
    t.ok('そのホストのログインの終わりはここで受ける', setup.event({ type: 'auth', backend: 'claude', phase: 'cancelled' }) === true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    t.ok('ログインの終わりで状態を読み直して描く', setup.state.auth.get('claude')?.loggedIn === true && painted > 0);

    t.ok('接続先の変更の知らせもここで受ける', setup.event({ type: 'compatEndpointsChanged' }) === true);
    t.ok('会話の知らせは受けない', setup.event({ type: 'turnEnd' }) === false);

    await setup.choices.loadAccounts('claude');
    t.ok('アカウントの一覧もそのホストの口で読む', sent.some((x) => x.command === 'claudeAccounts'));
    // 入力欄・行のメニューの候補（CLI のログイン → そのホストのアカウント）
    const options = setup.choices.accountOptionsOf('claude', '', null, '');
    t.ok('入力欄の候補はそのホストのアカウント', options.map((o) => o.label).includes('Work') && options[0].value === '');
    t.ok('アカウントの名前もそのホストの一覧から引く', setup.choices.accountLabel('a1', 'claude') === 'Work');

    setup.auth.openAgentConns('claude');
    t.ok('接続先の一覧を開くのは設定のエージェント設定のページ', opened.some(([page, path]) => page === 'setup' && path?.[0] === 'claude'));
    t.ok('手元の初回の案内の窓は触らない', !asked.includes('onboardingDialog'));
  } finally {
    globalThis.document = globals.document;
    globalThis.window = globals.window;
  }
}
