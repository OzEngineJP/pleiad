// 更新の門（update-lock）が、止める必要の無いものを数えない。
//   1. ホストの子の承認の写し（別の PC の子の承認を依頼元の会話に出すカード。承認の実体はホスト側にあり、つなぎ直したホストが作り直す）
//   2. 子の承認を祖先の会話へ複製したカード（元のカードが 1 件として数えられている）
//   3. 登録した接続先の Codex の保持役に載った裏の端末（保持役は接続先ごとに見る。ほかの接続先の端末は引き継げない）
// 2026-12-15 00:04 JST、ホストのカードが見えないまま更新を 3 回止めた
import { withServer } from '../lib/server-harness/server.mjs';
import { startFakeChrome } from '../lib/fake-chrome.mjs';
import { sleep } from '../lib/ws-client.mjs';

export const name = 'update-lock-relay';
export const title = '更新の門: ホストの子の承認の写し・祖先への複製は数えず、登録した接続先の保持役の端末は止めない（ほかの接続先の端末は止める）';

async function until(check, ms, label) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timeout: ${label}`);
    await sleep(50);   // wait: サーバーの状態が変わるまで
  }
}

export default async function (t) {
  const chrome = await startFakeChrome({ permission: 'hold' });
  try {
    await withServer(async (client, run) => {
      const { sessionId } = await client.cmd('newSession', { backend: 'fake', cwd: process.cwd() });
      await client.cmd('watchSession', { sessionId });
      const input = 'https://a.example/';
      const opening = client.cmd('chromeNavigate', { sessionId, action: 'navigate', input });
      await until(() => chrome.pending() > 0, 8000, 'Chrome の接続許可待ち');
      const lock = await run('lockInfo');
      t.ok('住所欄からの Chrome の接続許可待ちは更新を止めない', lock.ok === true, JSON.stringify(lock));
      chrome.approve();
      const { targetId } = await opening;
      t.ok('更新のロックを解いた後に許可すると入力したページが開く', chrome.browser.targets().some(tab => tab.targetId === targetId && tab.url === input));
    }, { env: { PLEIAD_CHROME_USER_DATA: chrome.userDataDir } });
  } finally { await chrome.stop(); }

  await withServer(async (client, run) => {
    const { sessionId } = await client.cmd('newSession', { backend: 'fake', cwd: process.cwd() });
    const id = await run('remoteCard', sessionId);
    await client.waitFor(e => e.type === 'waitingCards' && e.cards.some(c => c.id === id), { ms: 5000 });
    const lock = await run('lockInfo');
    t.ok('ホストの子の承認の写しだけでは、更新の門を止めない', lock.ok === true && lock.reason === null && lock.sessions.length === 0, JSON.stringify(lock));
  });

  await withServer(async (client, run) => {
    const { sessionId: parent } = await client.cmd('newSession', { backend: 'fake', cwd: process.cwd() });
    const { sessionId: child } = await client.cmd('newSession', { backend: 'fake', cwd: process.cwd() });
    await run('localChildCard', child, parent);
    await client.waitFor(e => e.type === 'waitingCards' && e.cards.some(c => c.sessionId === parent) && e.cards.some(c => c.sessionId === child), { ms: 5000 });
    const lock = await run('lockInfo');
    t.ok('子の承認は止める（元のカード 1 件）が、止めている会話に複製の先の親の会話を並べない',
      lock.ok === false && lock.sessions.length === 1 && lock.sessions[0].sessionId === child, JSON.stringify(lock));
  });

  await withServer(async (client, run) => {
    const { sessionId: parent } = await client.cmd('newSession', { backend: 'fake', cwd: process.cwd() });
    const { sessionId: child } = await client.cmd('newSession', { backend: 'fake', cwd: process.cwd() });
    const remoteId = await run('remoteCard', parent);
    await run('localChildWithdrawableCard', child, parent);
    await client.waitFor(e => e.type === 'waitingCards' && e.cards.some(c => c.id === remoteId)
      && e.cards.some(c => c.sessionId === child) && e.cards.some(c => c.sessionId === parent && c.targetSessionId === child), { ms: 5000 });
    const from = client.mark();
    const lock = await run('lockInfo');
    t.ok('取り下げ対象の承認と中継の写しがあっても、門は通り、取り下げは元の承認 1 件',
      lock.ok === true && lock.withdrawn?.count === 1 && lock.withdrawn.kinds.includes('pleiad_shell'), JSON.stringify(lock));
    await client.waitFor(e => e.type === 'waitingCards' && e.cards.length === 1 && e.cards[0].id === remoteId, { ms: 5000, from });
    const answer = await run('childAnswer');
    t.ok('元の承認には取り下げの答えが返り、ホストの写しは取り下げられず残る',
      answer?.withdrawn === true && answer?.allow === false && client.waitingCards.length === 1 && client.waitingCards[0].id === remoteId,
      JSON.stringify({ answer, cards: client.waitingCards }));
  });

  await withServer(async (client, run) => {
    const mine = (await client.cmd('newSession', { backend: 'fake', cwd: process.cwd() })).sessionId;
    const other = (await client.cmd('newSession', { backend: 'fake', cwd: process.cwd() })).sessionId;
    const idle = () => until(async () => !(await client.cmd('running')).turns?.length, 10_000, 'ターンが終わる');
    await client.runTurn({ sessionId: mine, prompt: 'term account:registered 端末を残した' }, { ms: 30_000 });
    await idle();
    const held = await run('lockInfo');
    t.ok('登録した接続先の保持役に載った端末は、更新の門を止めない', held.ok === true && held.sessions.length === 0, JSON.stringify(held));
    await client.runTurn({ sessionId: other, prompt: 'term account:unregistered 端末を残した' }, { ms: 30_000 });
    await idle();
    const lost = await run('lockInfo');
    t.ok('保持役に載っていない接続先の端末は止める（止めている会話はその会話だけ）',
      lost.ok === false && lost.sessions.length === 1 && lost.sessions[0].sessionId === other, JSON.stringify(lost));
  }, { env: { FAKE_HOLDS_ACCOUNT: 'registered' } });
}
