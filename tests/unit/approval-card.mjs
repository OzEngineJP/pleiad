// 承認カード・質問カード（docs/design-system.md §4.5）。
//   - 押したらサーバーが受け取るまで「◯◯を送っています…」。受け取ってから決着の一行に畳む（先に「拒否した」にしない）
//   - 送れなかったら押す前の形に戻し、理由をカードの中に出す（会話の末尾のシステム行に逃がさない）。押し直せる
//   - 決着後の一行に対象の要約（web/approval-summary.mjs）。押すと承認したときの入力を開ける
import { approvalTarget } from '../../web/approval-summary.mjs';
import { createHistoryActions } from '../../web/history-actions.mjs';
import { createHistoryApprovals } from '../../web/history-approvals.mjs';
import { createHistoryApprovalCards } from '../../web/history-approval-cards.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { flushSync, historyBodies, withReactHistory } from '../lib/history-react.mjs';

export const name = 'approval-card';
export const title = '承認カード: 受け取られるまで送信中・失敗はカードの中・決着後の一行に対象と開閉';

export default withReactHistory(async function (t) {
  t.ok('対象は path → file_path → command → url → pattern の順に最初に見つかったもの',
    approvalTarget({ content: 'x', path: 'a.txt' }) === 'a.txt'
    && approvalTarget({ file_path: 'D:/x/b.md', content: 'y' }) === 'D:/x/b.md'
    && approvalTarget({ Replacement: 'new', Path: 'C:\\x\\c.json', Target: 'old' }) === 'C:\\x\\c.json'
    && approvalTarget({ description: 'list', command: 'ls -la' }) === 'ls -la'
    && approvalTarget({ url: 'https://example.com', prompt: 'p' }) === 'https://example.com');
  t.ok('対象のキーが無ければ最初の文字列の値。無ければ空', approvalTarget({ n: 1, note: 'hello' }) === 'hello' && approvalTarget({ n: 1 }) === '' && approvalTarget(null) === '');
  t.ok('改行は 1 行に詰め、長いものは切る', approvalTarget({ command: 'a\n  b' }) === 'a b' && approvalTarget({ command: 'x'.repeat(300) }).length === 201);
  t.ok('配列の command（Codex）は空白でつなぐ', approvalTarget({ command: ['git', 'status'] }) === 'git status');

  const thread = document.querySelector('main');
  const approvals = createHistoryApprovals();
  for (const id of ['p', 'q']) approvals.cards.set(id, { id });
  let permission, question;
  let respond;
  const send = () => new Promise((resolve, reject) => { respond = { resolve, reject }; });
  const project = (kind, capture) => node => {
    const paint = historyBodies()[kind](node);
    return data => {
      capture(data);
      if (!data.status?.sending) paint(data);
    };
  };
  const cards = createHistoryApprovalCards({
    approvals, historyBodies: {
      permission: project('permission', data => { permission = data; }),
      question: project('question', data => { question = data; }),
    },
    historyActions: { decide: send, answer: send }, activity: { afterPermission() {} },
    wrap: node => { const row = document.createElement('div'); row.className = 'mw'; row.append(node); return row; },
    hhmm: () => '12:00',
  });
  let card;
  flushSync(() => { card = cards.permissionCard({ id: 'p', toolName: 'Bash', input: { command: 'ls -la' } }, thread); });
  const failed = permission.decide({ allow: false });
  t.ok('承認: サーバーの受け取りを待ってから決着の形にする', Boolean(permission.status.sending) && permission.settled === undefined);
  respond.reject(new Error('offline'));
  await failed;
  t.ok('承認: 送れなかった理由はカードの中に出し、押し直せる', permission.status.error.includes('offline') && !thread.querySelector('.sys'));
  const accepted = permission.decide({ allow: true });
  respond.resolve();
  await accepted;
  flushSync(() => {});
  await new Promise(resolve => setTimeout(resolve, 20));
  const code = card.querySelector('code, pre');
  const toggle = card.querySelector('.done-toggle');
  const collapsed = code?.closest('[hidden]');
  flushSync(() => toggle?.click());
  t.ok('承認: 決着後は要約に対象を出し、畳んだ入力を開ける', permission.target === 'ls -la' && Boolean(permission.settled)
    && collapsed && !collapsed.hidden && code.textContent.includes('ls -la'));

  const questions = [{ question: 'Which?', options: [{ label: 'A' }] }];
  flushSync(() => cards.questionCard({ id: 'q', questions }, thread));
  const interrupted = question.answer({ 'Which?': 'A' });
  const waiting = Boolean(question.status.sending) && question.settled === undefined;
  respond.reject(new Error('offline'));
  await interrupted;
  const inline = question.status.error.includes('offline') && !thread.querySelector('.sys');
  const answered = question.answer({ 'Which?': 'A' });
  respond.resolve();
  await answered;
  t.ok('質問: 受け取りを待ち、失敗はカードの中に出し、回答を受け取ったら畳む', waiting && inline && question.settled === 'Which?: A');

  const restored = cards.permissionCard({ id: 'restored', toolName: 'Bash' }, thread);
  const wrapper = restored.closest('.mw');
  approvals.open.fold('restored', { by: null });
  t.ok('ホストの入れ替わりでは同じ識別子のカードを復元できるよう、古いカードの行ごと取り除く', !wrapper.isConnected && !approvals.open.has('restored'));

  // ---- スレッドの置き場（.th-perms）へ permissionCard(ev, perms) で描く専用カード（秘密情報の入力・設定の変更・アプリの承認・ホスト専用）
  const perms = document.createElement('div');
  perms.className = 'th-perms';
  thread.append(perms);
  const threadApprovals = createHistoryApprovals();
  const savedSecrets = [];
  const decided = [];
  let rev = 0;
  const setWaiting = list => threadApprovals.apply({
    type: 'waitingCards', hostInstance: undefined, revision: ++rev, cards: list, resolutions: [],
  });
  const threadCards = createHistoryApprovalCards({
    approvals: threadApprovals,
    historyBodies: historyBodies(),
    historyActions: {
      saveSecret: async (requestId, fields) => { savedSecrets.push({ requestId, fields }); },
      decide: async (id, choice) => { decided.push({ id, choice }); },
      answer: async () => {},
    },
    activity: { afterPermission() {} },
    openTask() {},
    wrap: (node, key) => {
      const row = document.createElement('div');
      row.className = 'mw';
      if (key) row.dataset.key = key;
      row.append(node);
      return row;
    },
    hhmm: () => '12:00',
  });

  // 1. 秘密情報の入力のカード（保存）
  const secretSaveEv = {
    id: 'perm-secret-save',
    sessionId: 's-thread',
    toolName: 'pleiad_control',
    input: {},
    secretRequest: {
      requestId: 'secret-req-save',
      kind: 'secret',
      name: 'SAMPLE_API_TOKEN',
      label: 'サンプル鍵',
      reason: '試験のために必要',
      scope: 'all',
      agent: { id: 'claude', label: 'Claude Code' },
    },
  };
  setWaiting([secretSaveEv]);
  let secretCard;
  flushSync(() => { secretCard = threadCards.permissionCard(secretSaveEv, perms); });
  const secretWrap = secretCard.closest('.mw');
  const secretInput = secretCard.querySelector('input[type="password"]');
  const secretButtons = [...secretCard.querySelectorAll('.card-actions button')].map(b => b.textContent);
  t.ok('スレッドの秘密情報の入力: 入力欄と［やめる］［保存］が出て、汎用承認の［許可］は出ない',
    Boolean(secretCard.querySelector('.sr-card')) && Boolean(secretInput)
    && secretButtons.join(',') === 'やめる,保存' && secretCard.textContent.includes('試験のために必要')
    && perms.contains(secretWrap), secretCard.outerHTML);
  secretInput.value = 'fixture-secret-val';
  flushSync(() => { [...secretCard.querySelectorAll('.card-actions button')].find(b => b.textContent === '保存').click(); });
  await new Promise(resolve => setTimeout(resolve, 0));
  t.ok('スレッドの秘密情報の入力: ［保存］で secrets.answerRequest へ値が届き、resolvePermission は呼ばれない',
    savedSecrets.length === 1 && savedSecrets[0].requestId === 'secret-req-save'
    && savedSecrets[0].fields?.value === 'fixture-secret-val' && decided.length === 0
    && secretCard.classList.contains('done') && secretCard.textContent.includes('SAMPLE_API_TOKEN を保存しました'),
    JSON.stringify({ savedSecrets, decided, text: secretCard.textContent }));
  setWaiting([]);
  t.ok('スレッドの秘密情報の入力: 決着後は名簿から外れ、畳んだ 1 行が残る', !threadApprovals.open.has('perm-secret-save') && secretWrap.isConnected);

  // 2. 秘密情報の入力のカード（やめる）
  const secretCancelEv = {
    id: 'perm-secret-cancel',
    sessionId: 's-thread',
    toolName: 'pleiad_control',
    input: {},
    secretRequest: {
      requestId: 'secret-req-cancel',
      kind: 'secret',
      name: 'SAMPLE_CANCEL_TOKEN',
      label: 'キャンセル鍵',
      reason: '中断の確認',
      scope: 'all',
      agent: { id: 'claude', label: 'Claude Code' },
    },
  };
  setWaiting([secretCancelEv]);
  let cancelCard;
  flushSync(() => { cancelCard = threadCards.permissionCard(secretCancelEv, perms); });
  flushSync(() => { [...cancelCard.querySelectorAll('.card-actions button')].find(b => b.textContent === 'やめる').click(); });
  await new Promise(resolve => setTimeout(resolve, 0));
  t.ok('スレッドの秘密情報の入力: ［やめる］で拒否が届き、1 行に畳まれる',
    decided.length === 1 && decided[0].id === 'perm-secret-cancel' && decided[0].choice?.allow === false
    && cancelCard.classList.contains('done') && cancelCard.textContent.includes('やめました'), JSON.stringify(decided));
  setWaiting([]);

  // 2b. 別の画面で片付いた秘密情報の入力のカードは .th-perms から取り除かれる
  const secretElsewhereEv = {
    ...secretCancelEv,
    id: 'perm-secret-elsewhere',
    secretRequest: { ...secretCancelEv.secretRequest, requestId: 'secret-req-elsewhere' },
  };
  setWaiting([secretElsewhereEv]);
  let elsewhereCard;
  flushSync(() => { elsewhereCard = threadCards.permissionCard(secretElsewhereEv, perms); });
  const elsewhereWrap = elsewhereCard.closest('.mw');
  setWaiting([]);
  t.ok('スレッドの秘密情報の入力: 別の画面で片付いたら .th-perms から取り除かれる', !elsewhereWrap.isConnected);

  // 3. 設定の変更の承認カード（settingChange）
  const settingEv = {
    id: 'perm-setting',
    sessionId: 's-thread',
    toolName: 'pleiad_control',
    input: {},
    settingChange: {
      op: 'settings.set',
      key: 'confirmAgentSites',
      words: 'setting',
      requestId: 'set-req-1',
      receipt: 'abcdef0123456789abcdef0123456789',
      rows: [{ path: 'confirmAgentSites', before: 'true', after: 'false' }],
      reason: '確認を省く',
      agent: { id: 'claude', label: 'Claude Code' },
    },
  };
  setWaiting([settingEv]);
  let settingCard;
  flushSync(() => { settingCard = threadCards.permissionCard(settingEv, perms); });
  const settingButtons = [...settingCard.querySelectorAll('.card-actions button')].map(b => b.textContent);
  t.ok('スレッドの設定の変更: 専用の承認カードが出て［拒否］と［変更を許可］が並ぶ',
    Boolean(settingCard.querySelector('.cu-ap')) && settingButtons.join(',') === '拒否,変更を許可', settingCard.outerHTML);
  flushSync(() => { [...settingCard.querySelectorAll('.card-actions button')].find(b => b.textContent === '変更を許可').click(); });
  await new Promise(resolve => setTimeout(resolve, 0));
  t.ok('スレッドの設定の変更: 受領証つきで許可が届き、1 行に畳まれる',
    decided.at(-1)?.id === 'perm-setting' && decided.at(-1)?.choice?.allow === true
    && decided.at(-1)?.choice?.receipt === 'abcdef0123456789abcdef0123456789'
    && settingCard.classList.contains('done'), JSON.stringify(decided.at(-1)));
  setWaiting([]);

  // 4. アプリの操作の承認カード（computerApp）
  const computerEv = {
    id: 'perm-computer',
    sessionId: 's-thread',
    toolName: 'pleiad_computer',
    input: {},
    computerApp: {
      agent: { id: 'claude', label: 'Claude Code' },
      apps: [{ id: 'notepad', name: 'メモ帳', risk: 'low' }],
      reason: '文字の確認',
    },
  };
  setWaiting([computerEv]);
  let computerCard;
  flushSync(() => { computerCard = threadCards.permissionCard(computerEv, perms); });
  const allowSessionBtn = [...computerCard.querySelectorAll('.card-actions button')].find(b => b.textContent === 'この会話で許可');
  t.ok('スレッドのアプリの承認: 専用の承認カードと［この会話で許可］が出る', Boolean(computerCard.querySelector('.cu-ap')) && Boolean(allowSessionBtn), computerCard.outerHTML);
  flushSync(() => { allowSessionBtn.click(); });
  await new Promise(resolve => setTimeout(resolve, 0));
  t.ok('スレッドのアプリの承認: scope=session で許可が届き、1 行に畳まれる',
    decided.at(-1)?.id === 'perm-computer' && decided.at(-1)?.choice?.allow === true && decided.at(-1)?.choice?.scope === 'session'
    && computerCard.classList.contains('done'),
    JSON.stringify(decided.at(-1)));
  setWaiting([]);

  // 5. ホスト専用の承認カード（remote.hostOnly）
  const hostOnlyEv = {
    id: 'perm-host-only',
    sessionId: 's-thread',
    title: 'ホスト側の承認が必要',
    remote: { hostName: 'Remote-PC', hostOnly: true, taskId: 'task-1' },
  };
  setWaiting([hostOnlyEv]);
  let hostCard;
  flushSync(() => { hostCard = threadCards.permissionCard(hostOnlyEv, perms); });
  const hostWrap = hostCard.closest('.mw');
  const hostButtons = [...hostCard.querySelectorAll('button')].map(b => b.textContent);
  t.ok('スレッドのホスト専用承認: ［許可］ボタンを出さない専用の知らせカードが出る',
    !hostButtons.includes('許可') && hostCard.textContent.includes('Remote-PC'), hostCard.outerHTML);
  setWaiting([]);
  t.ok('スレッドのホスト専用承認: 別の画面で片付いたら .th-perms から取り除かれる', !hostWrap.isConnected);

  // 6. 記録の無い id をほかのホスト（host-b）表示中に送信したとき: ルーターで止まり、カードは黙って畳まれずエラー表示を出す
  {
    const localSent = [];
    const remoteSent = [];
    const router = createHostRouter({
      localHostId: () => 'hostlocalzzzzzzzzzzuqtvcue',
      localRequestHost: async (command, args) => { localSent.push({ command, args }); return {}; },
      hostConnections: {
        hostConnection: id => ({
          hostId: id, kind: 'desktop', state: 'ready', generation: 1,
          command: async (command, args) => { remoteSent.push({ hostId: id, command, args }); return {}; },
        }),
      },
    });
    router.setCurrent('hostbzzzzzzzzzzzzzzq4kuqxt', 's-b');
    const unrecordedApprovals = createHistoryApprovals();
    const unrecordedCards = createHistoryApprovalCards({
      approvals: unrecordedApprovals,
      historyBodies: historyBodies(),
      historyActions: createHistoryActions(router.requestHost),
      activity: { afterPermission() {}, show() {}, suspend() {} },
      openTask() {},
      wrap: (node, key) => { const row = document.createElement('div'); row.className = 'mw'; if (key) row.dataset.key = key; row.append(node); return row; },
      hhmm: () => '12:00',
    });

    const unrecordedSecEv = {
      id: 'unrecorded-perm-sec',
      sessionId: 's-b',
      toolName: 'pleiad_control',
      input: {},
      secretRequest: {
        requestId: 'unrecorded-sec-req',
        kind: 'secret',
        name: 'UNRECORDED_KEY',
        label: '未記録の鍵',
        reason: 'ルーターの失敗表示を確かめる',
        scope: 'all',
      },
    };
    let unrecordedSecCard;
    flushSync(() => { unrecordedSecCard = unrecordedCards.permissionCard(unrecordedSecEv, perms); });
    unrecordedSecCard.querySelector('input[type="password"]').value = 'should-not-leak';
    flushSync(() => { [...unrecordedSecCard.querySelectorAll('.card-actions button')].find(b => b.textContent === '保存').click(); });
    await new Promise(resolve => setTimeout(resolve, 0));
    const secFail = unrecordedSecCard.querySelector('.res.fail')?.textContent ?? '';
    t.ok('記録の無い秘密の回答は host-b へ送らず失敗し、カードは黙って畳まれずエラーを出す',
      localSent.length === 0 && remoteSent.length === 0
      && !unrecordedSecCard.classList.contains('done') && secFail.includes('secret request id has no known host'),
      JSON.stringify({ localSent, remoteSent, done: unrecordedSecCard.classList.contains('done'), secFail }));

    const unrecordedPermEv = { id: 'unrecorded-perm-tool', sessionId: 's-b', toolName: 'Bash', input: { command: 'echo hi' } };
    let unrecordedPermCard;
    flushSync(() => { unrecordedPermCard = unrecordedCards.permissionCard(unrecordedPermEv, thread); });
    flushSync(() => { [...unrecordedPermCard.querySelectorAll('.card-actions button')].find(b => b.textContent === '許可').click(); });
    await new Promise(resolve => setTimeout(resolve, 0));
    const permFail = unrecordedPermCard.querySelector('.res.fail')?.textContent ?? '';
    t.ok('記録の無い承認は host-b へ送らず失敗し、カードは黙って畳まれずエラーを出す',
      localSent.length === 0 && remoteSent.length === 0
      && !unrecordedPermCard.classList.contains('done') && permFail.includes('approval id has no known host'),
      JSON.stringify({ localSent, remoteSent, done: unrecordedPermCard.classList.contains('done'), permFail }));
  }
});
