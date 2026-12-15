// Chrome の接続のカード（web/history-approval-cards.mjs の browserHandoffCard）:
//   1 つの画面でほかのホストの会話を開いているとき、enable / consent / resume / takeOver は
//   カードの持ち主のホストへ送り、手元の PC へは送らない。
//   connect / raiseDialog はホストの PC の画面でしかできないので、ほかのホストのカードではボタンを出さない。
//   手元のカードの動きは今までどおり（同じボタン・同じ宛先）。
import { createHistoryActions } from '../../web/history-actions.mjs';
import { createHistoryApprovals } from '../../web/history-approvals.mjs';
import { createHistoryApprovalCards } from '../../web/history-approval-cards.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { createSideToolOperations } from '../../web/ui/data/side-tools.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { t } from '../../web/i18n.mjs';
import { flushSync, historyBodies, withReactHistory } from '../lib/history-react.mjs';

export const name = 'chrome-card-host';
export const title = 'Chrome の接続のカード: ほかのホストのカードは持ち主へ送り、ホスト専用のボタンは出さない';

const OWN = 'ownhostownhostownhoqgp5zic';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function rig() {
  const localSent = [];
  const remoteSent = [];
  const router = createHostRouter({
    localHostId: () => OWN,
    localRequestHost: async (command, args) => { localSent.push({ command, args }); return {}; },
    hostConnections: {
      hostConnection: id => ({
        hostId: id, kind: 'desktop', state: 'ready', generation: 1,
        command: async (command, args) => { remoteSent.push({ hostId: id, command, args }); return {}; },
      }),
    },
  });
  return { router, localSent, remoteSent };
}

function approvalsWith(ev, hostId) {
  const approvals = createHistoryApprovals();
  approvals.connectHost(hostId, `instance-${hostId}`);
  approvals.apply({ type: 'waitingCards', hostInstance: `instance-${hostId}`, revision: 1, cards: [ev] }, hostId);
  return approvals;
}

function cardsFor(approvals, router) {
  const request = router.requestHost;
  return createHistoryApprovalCards({
    approvals,
    historyBodies: historyBodies(),
    historyActions: createHistoryActions(request),
    handoffActions: createHistoryActions(request),
    historyBrowser: createSideToolOperations({ request }).browser,
    activity: { show() {}, suspend() {}, afterPermission() {} },
    wrap: (node, key) => {
      const row = document.createElement('div');
      row.className = 'mw';
      if (key) row.dataset.key = key;
      row.append(node);
      return row;
    },
    hhmm: () => '12:00',
    chromeAgentName: () => 'Agent',
  });
}

async function show(ev, { hostId = OWN, register = true, hostOf } = {}) {
  const { router, localSent, remoteSent } = rig();
  const approvals = approvalsWith(ev, hostId);
  if (hostOf) approvals.hostOf = hostOf;
  if (register) router.recordEvent(hostId, { type: 'waitingCards', cards: [ev] });
  const thread = document.querySelector('main');
  let card;
  flushSync(() => { card = cardsFor(approvals, router).permissionCard(ev, thread); });
  return { card, localSent, remoteSent, thread };
}

function press(container, label) {
  const button = [...container.querySelectorAll('button')].find(b => b.textContent === label);
  if (!button) return false;
  flushSync(() => button.click());
  return true;
}

const has = (container, label) => [...container.querySelectorAll('button')].some(b => b.textContent === label);
const handoff = (id, extra) => ({ id, sessionId: 's-b', browserHandoff: { reason: 'connect', agent: 'Agent', ...extra } });

export default withReactHistory(async function (t_) {
  setOwnHostSource(() => OWN);
  // ほかのホストのカード: enable は持ち主のホストへ送る
  {
    const { card, localSent, remoteSent } = await show(handoff('perm-enable-b', { state: 'setup', enable: true }), { hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
    t_.ok('ほかのホストのカード: ［オンにしてつなぐ］を押せる', press(card, t('chat.browserHandoff.connect.enableAllow')));
    await tick();
    t_.ok('ほかのホストのカード: enable は手元へ送らず、カードの持ち主のホストへ送る',
      localSent.length === 0 && remoteSent.length === 1 && remoteSent[0].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && remoteSent[0].command === 'chromeEnable',
      JSON.stringify({ localSent, remoteSent }));
  }

  // ほかのホストのカード: consent も持ち主のホストへ送る
  {
    const { card, localSent, remoteSent } = await show(handoff('perm-consent-b', { state: 'consent' }), { hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
    t_.ok('ほかのホストのカード: ［許可］を押せる', press(card, t('chat.approval.allow')));
    await tick();
    t_.ok('ほかのホストのカード: consent は手元へ送らず、カードの持ち主のホストへ送る',
      localSent.length === 0 && remoteSent.length === 1 && remoteSent[0].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && remoteSent[0].command === 'chromeConsent',
      JSON.stringify({ localSent, remoteSent }));
  }

  // ほかのホストのカード: connect（ホストの PC の画面でしかできない）は出さない
  {
    const { card } = await show(handoff('perm-connect-b', { state: 'denied' }), { hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
    t_.ok('ほかのホストのカード: ［もう一度］（connect）を出さない', !has(card, t('settings.browser.agentBrowser.denied.retry')));
    t_.ok('ほかのホストのカード: そのホストの画面で操作するよう伝える', card.textContent.includes(t('chat.browserHandoff.connect.hostScreenOnly')));
  }

  // ほかのホストのカード: raiseDialog（ホストの PC の画面でしかできない）も出さない
  {
    const { card } = await show(handoff('perm-raise-b', { state: 'permission', dialog: true }), { hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
    t_.ok('ほかのホストのカード: ［ダイアログを前に出す］を出さない', !has(card, t('settings.browser.agentBrowser.permission.raise')));
    t_.ok('ほかのホストのカード: そのホストの画面で操作するよう伝える', card.textContent.includes(t('chat.browserHandoff.connect.hostScreenOnly')));
  }

  // ほかのホストのカード: resume / takeOver も持ち主のホストへ送り、手元へは送らない。宛先の hostId は引数に残さず、ルーターが外す
  {
    const { card, localSent, remoteSent } = await show(handoff('perm-resume-b', { reason: 'operate', state: 'operating' }), { hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
    t_.ok('ほかのホストのカード: ［戻す］（resume）を押せる', press(card, t('tabs:display.resume')));
    await tick();
    t_.ok('ほかのホストのカード: resume は手元へ送らず、持ち主のホストへ hostId を付けずに送る',
      localSent.length === 0 && remoteSent.length === 1 && remoteSent[0].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && remoteSent[0].command === 'chromeResume'
      && !('hostId' in (remoteSent[0].args ?? {})),
      JSON.stringify({ localSent, remoteSent }));
  }
  {
    const { card, localSent, remoteSent } = await show(handoff('perm-takeover-b', { reason: 'operate', state: 'waiting' }), { hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
    t_.ok('ほかのホストのカード: takeOver を押せる', press(card, t('chat.browserHandoff.operate')) || press(card, t('chat.browserHandoff.operateOnPc')));
    await tick();
    t_.ok('ほかのホストのカード: takeOver は手元へ送らず、持ち主のホストへ hostId を付けずに送る',
      localSent.length === 0 && remoteSent.length === 1 && remoteSent[0].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && remoteSent[0].command === 'chromeTakeOver'
      && !('hostId' in (remoteSent[0].args ?? {})),
      JSON.stringify({ localSent, remoteSent }));
  }

  // ほかのホストのカード: 手順（chrome://inspect）はそのホストの PC の画面でするものと伝える。手元のカードは伝えない
  {
    const hostScreenOnly = t('chat.browserHandoff.connect.hostScreenOnly');
    const { card } = await show(handoff('perm-setup-b', { state: 'setup' }), { hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
    t_.ok('ほかのホストの設定の手順のカード: そのホストの画面で操作するよう伝える', card.textContent.includes(hostScreenOnly));
    const { card: manual } = await show(handoff('perm-setup-b2', { state: 'setup', enable: true }), { hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
    t_.ok('ほかのホストの手動の手順（オンにする案内の中）にも、そのホストの画面で操作するよう伝える', manual.textContent.includes(hostScreenOnly));
    const { card: mine } = await show(handoff('perm-setup-local', { state: 'setup' }));
    t_.ok('手元の設定の手順のカードには、ホストの画面だけと伝えない', !mine.textContent.includes(hostScreenOnly));
  }

  // 持ち主が分からないカード: 手元へ送らず、失敗を見せる
  {
    const { card, localSent, remoteSent } = await show(handoff('perm-unknown', { state: 'setup', enable: true }), { hostOf: () => null });
    t_.ok('持ち主が分からないカード: ［オンにしてつなぐ］を押せる', press(card, t('chat.browserHandoff.connect.enableAllow')));
    await tick();
    t_.ok('持ち主が分からないカード: 手元へもほかのホストへも送らず、カードに失敗を出す',
      localSent.length === 0 && remoteSent.length === 0 && card.textContent.includes(t('chat.browserHandoff.unknownHost')),
      JSON.stringify({ localSent, remoteSent, text: card.textContent }));
  }

  // 手元のカード: 今までどおり手元へ送り、ホスト専用のボタンも出す
  {
    const { card, localSent, remoteSent } = await show(handoff('perm-enable-local', { state: 'setup', enable: true }));
    t_.ok('手元のカード: ［オンにしてつなぐ］を押せる', press(card, t('chat.browserHandoff.connect.enableAllow')));
    await tick();
    t_.ok('手元のカード: enable は今までどおり手元へ送る', localSent.length === 1 && localSent[0].command === 'chromeEnable' && remoteSent.length === 0,
      JSON.stringify({ localSent, remoteSent }));
  }
  {
    const { card, localSent, remoteSent } = await show(handoff('perm-connect-local', { state: 'denied' }));
    t_.ok('手元のカード: ［もう一度］（connect）を出す', has(card, t('settings.browser.agentBrowser.denied.retry')));
    t_.ok('手元のカード: ［もう一度］を押せる', press(card, t('settings.browser.agentBrowser.denied.retry')));
    await tick();
    t_.ok('手元のカード: connect は今までどおり手元へ送る', localSent.length === 1 && localSent[0].command === 'chromeConnect' && remoteSent.length === 0,
      JSON.stringify({ localSent, remoteSent }));
  }
});