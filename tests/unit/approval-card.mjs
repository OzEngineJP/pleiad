// 承認カード・質問カード（docs/design-system.md §4.5）。
//   - 押したらサーバーが受け取るまで「◯◯を送っています…」。受け取ってから決着の一行に畳む（先に「拒否した」にしない）
//   - 送れなかったら押す前の形に戻し、理由をカードの中に出す（会話の末尾のシステム行に逃がさない）。押し直せる
//   - 決着後の一行に対象の要約（web/approval-summary.mjs）。押すと承認したときの入力を開ける
import { approvalTarget } from '../../web/approval-summary.mjs';
import { createHistoryApprovals } from '../../web/history-approvals.mjs';
import { createHistoryApprovalCards } from '../../web/history-approval-cards.mjs';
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
});
