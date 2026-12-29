// 設定で別の PC を選んでいる間のログイン。切れたログインは後で取り消す。
// 保管はそのホストで何も開かせず、知らせは自分の試みにだけ当てる。
import { awayLogin } from '../../web/ui/data/connections/away-login.mjs';
import { createClaudeAccountsStore } from '../../web/ui/data/connections/claude-accounts-store.mjs';
import { accountLoginShown, shows } from '../../web/setting-shows.mjs';
import { AGENTS } from '../../core/backends/agents.mjs';

export const name = 'away-login';
export const title = '別の PC のアカウントのログイン: 切れた分は取り消し、URL は手元だけで開く';

const tick = () => new Promise(resolve => setImmediate(resolve));

export default async function (t) {
  t.ok('手元で終えられるのは Claude（コード）と Copilot（端末コード）だけ',
    Object.entries(AGENTS).filter(([, a]) => a.accountLoginAway).map(([id, a]) => id + ':' + a.accountLoginAway).join() === 'claude:code,copilot:device');
  const at = remote => name => shows(name, { screen: 'desktop', host: 'pc', remote });
  t.ok('手元の PC ではどの方式も出し、別の PC では方式を返すエージェントだけ',
    accountLoginShown({}, at(false)) && !accountLoginShown({}, at(true)) && accountLoginShown({ accountLoginAway: 'code' }, at(true)));

  // ---- 切れたログインは、同じ口を次に開いたときに取り消す。済んだものは取り消さない
  const calls = [];
  let drop = true;
  const peer = {};
  const request = async (command, args) => {
    calls.push([args.op, args.args.attempt]);
    if (args.op === 'accounts.login' && drop) throw new Error('disconnected');
    return {};
  };
  const first = awayLogin({ target: peer, request });
  await first('invoke', { op: 'accounts.login', args: { id: 'a', attempt: 'lost' } }).catch(() => {});
  drop = false;
  await first('invoke', { op: 'accounts.login', args: { id: 'a', attempt: 'finished' } });
  calls.length = 0;
  awayLogin({ target: peer, request }); await tick();
  t.ok('切れた試みだけに取り消しを送る', JSON.stringify(calls) === JSON.stringify([['accounts.cancel', 'lost']]));
  calls.length = 0;
  awayLogin({ target: peer, request }); await tick();
  t.ok('届いた取り消しは送り直さない', calls.length === 0);

  // ---- 保管: 相手には open: false。PC 版は URL を手元で 1 回だけ開く。ほかの試みの知らせは当たらない
  const saved = globalThis.window;
  globalThis.window = { pleiadDesktop: {} };
  try {
    const opened = [], sent = [];
    const store = createClaudeAccountsStore({ away: true, openUrl: url => opened.push(url), request: async (command, args) => {
      sent.push([command, args]);
      if (command === 'claudeAccounts') return { accounts: [{ id: 'a1', name: 'n' }] };
      return { loginId: 'L1' };
    } });
    await store.load(true);
    await store.fix('a1');
    t.ok('相手には何も開かせない', sent.find(([c]) => c === 'claudeLoginStart')[1].open === false);
    store.loginEvent({ loginId: 'other', phase: 'url', url: 'https://other.example.test/' });
    store.loginEvent({ loginId: 'L1', phase: 'url', url: 'http://plain.example.test/' });
    t.ok('ほかのログインの URL と https でない URL は開かない', opened.length === 0);
    store.cancelFlow();
    await store.fix('a1');
    store.loginEvent({ loginId: 'L1', phase: 'url', url: 'https://claude.example.test/' });
    store.loginEvent({ loginId: 'L1', phase: 'url', url: 'https://claude.example.test/' });
    t.ok('自分のログインの URL を手元で 1 回だけ開く', opened.join() === 'https://claude.example.test/');
  } finally { globalThis.window = saved; }
}
