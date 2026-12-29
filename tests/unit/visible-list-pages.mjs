import { createListDeltas } from '../../core/session-list-delta.mjs';
import { createSessionListSync } from '../../web/session-list-sync.mjs';
import { sidebarPage } from '../../core/ops/sessions.mjs';
import { taskPage } from '../../core/ops/delegation.mjs';

export const name = 'visible-list-pages';
export const title = '会話と委譲の一覧の続き';

export default async function (t) {
  const rows = ['c', 'b', 'a'].map(id => ({ id, lastModified: 5 }));
  rows.push({ id: 'd', lastModified: 1, completedAt: 3 });
  rows.push({ id: 'child', delegation: { parentSessionId: 'd' } });
  const withBot = [{ id: 'bot', bot: {}, lastModified: 10 }, ...rows];
  const firstPage = sidebarPage(withBot, { size: 1, listed: true, keep: ['d'] });
  t.ok('一覧の上限とは別に開いた家族を含め、bot の行も残す',
    firstPage.rows.map(row => row.id).sort().join() === 'bot,child,d' && firstPage.loaded === 1);
  const secondPage = sidebarPage(withBot, { size: 1, listed: true, cursor: firstPage.next });
  t.ok('続きでは未選択の委譲の子を含めない', secondPage.rows.map(row => row.id).sort().join() === 'a,bot');
  const stopped = (id, reason, extra = {}) => ({ id, lastModified: 0, interrupted: { reason, at: 1 }, ...extra });
  const old = [...rows, stopped('updated', 'update'), stopped('stopped', 'user'), stopped('kid', 'update', { delegation: { parentSessionId: 'd' } })];
  const banded = sidebarPage(old, { size: 1, listed: true, recentOnly: true });
  t.ok('ほかのホストの一覧は、更新で中断した会話をページの外でも返す（帯が数える。委譲の子とほかの中断は足さない）',
    banded.rows.map(row => row.id).sort().join() === 'a,updated' && banded.loaded === 1, banded.rows.map(row => row.id).join());
  t.ok('手元の一覧（listed なし）の返事は変えない', sidebarPage(old, { size: 1, recentOnly: true }).rows.map(row => row.id).join() === 'a');
  const closed = createSessionListSync({ window: { active: () => true, pageSize: () => 5, keep: () => [] } });
  const args = closed.args();
  const recent = sidebarPage([{ id: 'draft', unsent: true, lastModified: 9 },
    { id: 'remote', delegation: { remote: true }, lastModified: 8 }, ...rows], { ...args, size: args.window });
  t.ok('閉じた一覧では下書きや委譲の子より後ろでも起動先の 1 件だけを返す',
    recent.rows.length === 1 && recent.rows[0].id === 'a' && !recent.next);
  const head = sidebarPage(rows, { size: 2, keep: ['child'] });
  t.ok('選択中と親は別枠、未読の集計は返した行を除く', head.rows.map(r => r.id).join() === 'a,b,child,d' && head.unread === 0);
  rows.unshift({ id: 'new', lastModified: 6 });
  const tail = sidebarPage(rows, { size: 2, cursor: head.next });
  t.ok('先頭が変わっても同時刻の続きを返す', tail.rows.map(r => r.id).join() === 'new,a,b,c,d' && !tail.next);
  const sync = createSessionListSync({ window: { active: () => false, pageSize: () => 2, keep: () => [] } });
  const server = createListDeltas(), connection = {};
  const read = () => {
    const args = sync.args();
    const { rows: batch, ...meta } = sidebarPage(rows, { ...args, size: args.window });
    return sync.apply({ ...server.reply(connection, batch, args), ...meta }, args);
  };
  read();
  t.ok('範囲外の未読完了だけを数える', sync.unread() === 1);
  sync.widenExternal();
  t.ok('一画面分を追加する', read().length === 4);
  rows.unshift({ id: 'latest', lastModified: 7 });
  Object.assign(rows.find(r => r.id === 'b'), { title: 'updated', status: 'done' });
  const refreshed = read();
  t.ok('先頭に追加しても境界の行が残り、続きの題と状態も更新する',
    refreshed.map(r => r.id).join() === 'latest,new,a,b' && refreshed[3].title === 'updated' && refreshed[3].status === 'done');
  sync.widenExternal();
  t.ok('最後まで重複も抜けもない', read().map(r => r.id).join() === 'latest,new,a,b,c,d');
  const tasks = ['p', 'q', 'r'].map((sessionId, i) => ({
    taskId: sessionId, sessionId, parentSessionId: i === 1 ? 'p' : 'root',
    status: i ? 'completed' : 'running', createdAt: i,
  }));
  const page = options => taskPage(tasks, ['root'], options);
  const [summary] = page({}).groups;
  t.ok('閉じた入口は集計のみ', !summary.rows.length && summary.live === 1 && summary.ended === 2);
  const first = page({ size: 1 });
  const last = page({ offset: first.next, size: 2 });
  t.ok('親と子の間で区切れる', first.groups[0].rows[0].childCount === 1 &&
    last.groups[0].rows.map(r => r.taskId).join() === 'q,r' && last.next === null);
}
