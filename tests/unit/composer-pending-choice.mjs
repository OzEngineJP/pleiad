import { createConversationOperations } from '../../web/ui/data/conversation-writes.mjs';
import { createSessionListSync } from '../../web/session-list-sync.mjs';

export const name = 'composer-pending-choice';
export const title = '入力欄の設定: 保存中の選択、古い一覧の再取得、失敗時の復元';

export default async function (t) {
  const writes = [];
  const list = createSessionListSync();
  const original = { id: 'A', backend: 'claude', model: 'opus', nextSettings: { cwd: '/reserved' } };
  const other = { ...original, id: 'B' };
  let rows = [original, other];
  const row = id => rows.find(item => item.id === id);
  const operations = createConversationOperations({
    transport: {
      request(name, args) {
        if (name !== 'setTurnSettings') throw new Error(name);
        return new Promise((resolve, reject) => writes.push({ args, resolve, reject }));
      },
    },
    randomId: () => 'revision',
    patchRow(id, patch) {
      rows = list.patch({ rows: [{ id, ...patch(row(id)) }], existingOnly: true }, rows);
    },
  });
  try {
    const write = operations.reserveSettings('A', { backend: 'codex' });
    const old = list.beginSnapshot();
    const refresh = operations.beforeRefresh();
    rows = list.beginSnapshot().finish([original, other]);
    t.ok('保存中の選択では新しいエージェントの既定に戻る', operations.pendingChoice(row('A'))?.reset === true);
    t.ok('別の会話にはその選択が混ざらない', operations.pendingChoice(row('B')) === null);
    operations.receiveEvent({ type: 'nextSettings', sessionId: 'A', nextSettings: { backend: 'codex', model: '' } });
    await new Promise(resolve => setImmediate(resolve));
    writes[0].resolve({});
    await write;
    rows = old.finish([original, { ...other, title: '更新' }]);
    operations.applyRefresh({ snapshot: refresh });
    t.ok('保存前に始まった一覧の再取得にも新しい確定値を載せる', row('A').nextSettings.backend === 'codex');
    t.ok('別の会話の更新も反映する', row('B').title === '更新');
    t.ok('保存後は保留中の選択を除く', operations.pendingChoice(row('A')) === null);

    rows = list.beginSnapshot().finish([{ ...original, nextSettings: { backend: 'codex', model: 'codex-m', cwd: '/reserved' } }, other]);
    t.ok('保存後に始まった一覧の確定値を受ける', row('A').nextSettings.model === 'codex-m');
    const folder = operations.reserveSettings('A', { cwd: '/missing' });
    t.ok('保存中の作業フォルダーを表示用に返す', operations.pendingChoice(row('A'))?.cwd === '/missing');
    await new Promise(resolve => setImmediate(resolve));
    writes[1].reject(Object.assign(new Error('missing folder'), { commandRejected: true }));
    await folder.catch(() => {});
    t.ok('拒否後は直前の確定済みフォルダーを読める', operations.pendingChoice(row('A')) === null && row('A').nextSettings.cwd === '/reserved');
    t.ok('失敗した予約の内容を表示用に返す', operations.settingsFailure('A')?.error === 'missing folder');

    const backend = operations.reserveSettings('B', { backend: 'codex' });
    const model = operations.reserveSettings('B', { model: 'codex-m', rememberModel: true });
    const choice = operations.pendingChoice(row('B'));
    t.ok('続けて選んだモデルは新しいエージェントの選択に重なる', choice?.backend === 'codex' && choice.model === 'codex-m' && choice.reset);
    const same = operations.reserveSettings('B', { backend: 'claude', model: '' });
    t.ok('確定済みのエージェントを選び直すと既定へ戻さない', operations.pendingChoice(row('B'))?.backend === 'claude' && !operations.pendingChoice(row('B')).reset);
    const cancel = operations.reserveSettings('B', { cancel: true });
    t.ok('取り消しが混ざると確定済み設定を表示する', operations.pendingChoice(row('B')) === null);
    for (const index of [2, 3, 4, 5]) {
      await new Promise(resolve => setImmediate(resolve));
      writes[index].resolve({});
    }
    await Promise.all([backend, model, same, cancel]);
  } finally {
    operations.dispose();
  }
}
