// 決着の便りが、押した操作の応答より先に届いたカード（web/history-approvals.mjs・web/history-approval-cards.mjs）。
// 「AI に戻す」などの応答を待つ間、カードは card-roll の名簿に「送信中」として残る（web/card-roll.mjs の keepSending）。
// その後に届く waitingCards には決着の resolutions が載らない（core/server.mjs の waitingChanged は差分で渡す）ので、
// 応答が戻ったときに通知のときと同じ決着の一行へ畳めるよう、畳み方を取り置き（takeDeferredFold）から引く（foldIfResolved）。
//   - Chrome の操作待ち（browserHandoff）: 「済み · AI に戻しました · 時刻」
//   - 端末の Chrome の待ち（chromeWait）: カード自身の決着の一行
// 修正前は、応答が戻ってもカードは「あなたが操作中」のまま残っていた。
import { settledLine as handoffSettledLine } from '../../web/browser-handoff-card.mjs';
import { chromeSettledLine } from '../../web/chrome-wait-card.mjs';
import { createHistoryApprovalCards } from '../../web/history-approval-cards.mjs';
import { createHistoryApprovals } from '../../web/history-approvals.mjs';
import { t } from '../../web/i18n.mjs';
import { flushSync, historyBodies, withReactHistory } from '../lib/history-react.mjs';

export const name = 'waiting-card-responded-fold';
export const title = '決着の便りが応答より先に届いたカード: 応答が戻った所で、通知のときと同じ一行に畳む（Chrome の操作待ち・端末の Chrome の待ち）';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

export default withReactHistory(async function (t_) {
  const thread = document.querySelector('main');
  const approvals = createHistoryApprovals({ ownHostId: () => 'hostownzzzzzzzzzzzzl56od73' });
  const decides = [];
  let resumeBack;
  const cards = createHistoryApprovalCards({
    approvals,
    historyBodies: historyBodies(),
    historyActions: { decide: id => new Promise(resolve => decides.push({ id, resolve })), answer: () => new Promise(() => {}) },
    historyBrowser: { resume: () => new Promise(resolve => { resumeBack = resolve; }) },
    activity: { afterPermission() {}, show() {}, suspend() {} },
    openTask() {},
    wrap: node => { const row = document.createElement('div'); row.className = 'mw'; row.append(node); return row; },
    hhmm: () => '12:00',
    chromeAgentName: () => '',
  });

  // ---- Chrome の操作待ち（browserHandoff）: 「AI に戻す」の応答が、決着の便りより後になる
  const handoff = { id: 'perm-h', sessionId: 's', browserHandoff: { reason: 'login', state: 'operating', by: 'pc', message: 'ログインしてください' } };
  approvals.apply({ type: 'waitingCards', hostInstance: undefined, revision: 1, cards: [handoff], resolutions: [] });
  let handoffCard;
  flushSync(() => { handoffCard = cards.permissionCard(handoff, thread); });
  flushSync(() => [...handoffCard.querySelectorAll('button')].find(b => b.textContent === 'AI に戻す').click());
  const resolution = { id: 'perm-h', sessionId: 's', allow: true, response: { kind: 'resumed', continued: false } };
  approvals.apply({ type: 'waitingCards', hostInstance: undefined, revision: 2, cards: [], resolutions: [resolution] });
  t_.ok('応答を待つカードは、決着の便りが先に届いてもその場では畳まない（応答がまだ戻っていない）',
    approvals.open.has('perm-h') && !handoffCard.classList.contains('done') && !handoffCard.querySelector('.card-head .res'), handoffCard.outerHTML);
  resumeBack();
  await tick();
  t_.ok('「AI に戻す」の応答が戻ったら、通知のときと同じ決着の一行（済み · AI に戻しました · 時刻）に畳む',
    handoffCard.classList.contains('done')
    && handoffCard.querySelector('.card-head .res')?.textContent === `${handoffSettledLine(t, resolution)} · 12:00`,
    handoffCard.outerHTML);
  t_.ok('畳んだあとは名簿からも外れる', !approvals.open.has('perm-h'));

  // ---- 端末の Chrome の待ち（chromeWait）: 「Chrome を使わずに続けてもらう」の応答が、決着の便りより後になる
  const wait = { id: 'perm-w', sessionId: 's', chromeWait: { reason: 'login', state: 'asked' }, remote: { hostName: 'PC-1', online: true, taskId: 'task-1' }, title: 'task' };
  approvals.apply({ type: 'waitingCards', hostInstance: undefined, revision: 3, cards: [wait], resolutions: [] });
  let waitCard;
  flushSync(() => { waitCard = cards.permissionCard(wait, thread); });
  flushSync(() => [...waitCard.querySelectorAll('button')].find(b => b.textContent === t('chat.chromeWait.skip')).click());
  const waitResolution = { id: 'perm-w', sessionId: 's', by: 'device', allow: false };
  approvals.apply({ type: 'waitingCards', hostInstance: undefined, revision: 4, cards: [], resolutions: [waitResolution] });
  t_.ok('端末の Chrome の待ちも、応答を待つ間はその場では畳まない',
    approvals.open.has('perm-w') && !waitCard.classList.contains('done'), waitCard.outerHTML);
  decides.at(-1).resolve();
  await tick();
  t_.ok('応答が戻ったら、カード自身の決着の一行に畳む（時刻を添える）',
    waitCard.classList.contains('done')
    && waitCard.querySelector('.card-kind')?.textContent === `${chromeSettledLine(t, { by: 'device', allow: false, reason: 'login', host: 'PC-1' })} · 12:00`,
    waitCard.outerHTML);
  t_.ok('端末の Chrome の待ちも、畳んだあとは名簿から外れる', !approvals.open.has('perm-w'));
});
