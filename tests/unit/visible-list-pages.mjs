import { sidebarPage } from '../../core/ops/sessions.mjs';
import { taskPage } from '../../core/ops/delegation.mjs';

export const name = 'visible-list-pages';
export const title = '会話と委譲の一覧の続き';

export default async function (t) {
  const rows = ['c', 'b', 'a'].map(id => ({ id, lastModified: 5 }));
  rows.push({ id: 'd', lastModified: 1, completedAt: 3 });
  rows.push({ id: 'child', delegation: { parentSessionId: 'd' } });
  const head = sidebarPage(rows, { size: 2, keep: ['child'] });
  t.ok('選択中と親は別枠、未読は一覧全体', head.rows.map(r => r.id).join() === 'a,b,child,d' && head.unread === 1);
  rows.unshift({ id: 'new', lastModified: 6 });
  const tail = sidebarPage(rows, { size: 2, cursor: head.next });
  t.ok('先頭が変わっても同時刻の続きを返す', tail.rows.map(r => r.id).join() === 'c,d' && !tail.next);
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
