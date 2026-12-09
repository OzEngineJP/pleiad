// ToDo の題と本文: 題が無い項目の見せる題（本文から作る）・題を external.title に足すだけで保存する（データの形式は上げない）・
// 題だけの項目は text にも題を入れる（前の版でも読める）・字数の上限が無い・足した会話（origin）とその名前（originTitle）・人の返事待ちの読み出し。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTodos, fromStored, toStored, TodoError, TODO_WAIT_ADOPT_MS } from '../../core/todos.mjs';
import { openData, DATA_SCHEMA } from '../../core/data-schema.mjs';
import { todoTable } from '../../core/db.mjs';
import { registry } from '../../core/ops/index.mjs';
import { deriveTitle, todoTitle, todoBody, DERIVED_TITLE_MAX } from '../../web/todo-title.mjs';
import { originTitle } from '../../web/session-todo.mjs';

export const name = 'todo-title';
export const title = 'ToDo の題と本文: 本文から作る題・external.title への保存（形式 8 のまま）・前の版との行き来・字数の上限なし・origin・返事待ち';

const throwsCode = (fn, code) => { try { fn(); return false; } catch (e) { return e instanceof TodoError && e.code === code; } };

export default async function (t) {
  // ---- 本文から作る題（web/todo-title.mjs）
  t.ok('作る題は最初の「。」の手前まで', deriveTitle('画面を確かめる。次に直す。').title === '画面を確かめる');
  t.ok('「（」の手前でも切る・「、」では切らない', deriveTitle('設定を直す（保存の動き）').title === '設定を直す' && deriveTitle('読んで、直す').title === '読んで、直す');
  const long = 'あ'.repeat(DERIVED_TITLE_MAX + 5);
  t.ok(`${DERIVED_TITLE_MAX} 字を超えたら切って「…」`, deriveTitle(long).title === `${'あ'.repeat(DERIVED_TITLE_MAX)}…`);
  t.ok('Markdown の見出し・箇条の印は外し、空の行は飛ばす', deriveTitle('\n\n## 見出し\n本文').title === '見出し' && deriveTitle('- [ ] 箇条の作業').title === '箇条の作業');
  t.ok('題があればそれを使う（改行は詰める）', todoTitle({ title: ' 付けた\n題 ', text: '本文' }) === '付けた 題');
  t.ok('題が無く本文がそのまま題になったら、本文は空として見せる', todoBody({ title: null, text: '短い作業' }) === '' && todoTitle({ text: '短い作業' }) === '短い作業');
  t.ok('題が無く本文が長いときは本文を全部見せる', todoBody({ title: null, text: '一文目。二文目。' }) === '一文目。二文目。');
  t.ok('題があるときは本文をそのまま見せる', todoBody({ title: '題', text: '本文' }) === '本文');

  // ---- 作った会話の名前（web/session-todo.mjs の originTitle。Chats・Channels で同じ決まり）
  const shown = {
    sessions: [
      { id: 'chat', title: 'チャットの題' },
      { id: 'untitled', title: '(no title)' },
      { id: 'thread', title: '会話の題', bot: { channelId: 'c1', threadId: 't1' } },
      { id: 'thread-hidden', title: 'スレッドの無い会話の題', bot: { channelId: 'c1', threadId: 't9' } },
      { id: 'dm', title: 'DM の題', bot: { channelId: 'c2', threadId: null } },
    ],
    threadIndex: { threads: [{ channelId: 'c1', threadId: 't1', title: 'スレッドの題' }, { channelId: 'c3', threadId: 't9', title: '別のチャンネルの題' }] },
  };
  t.ok('originTitle: bot のスレッドの会話はスレッドの題（脇の索引）', originTitle(shown, 'thread') === 'スレッドの題');
  t.ok('originTitle: 索引にスレッドが無ければ会話の題（チャンネルも合わせて引く）', originTitle(shown, 'thread-hidden') === 'スレッドの無い会話の題');
  t.ok('originTitle: スレッドの無い bot の会話・Chats の会話は会話の題', originTitle(shown, 'dm') === 'DM の題' && originTitle(shown, 'chat') === 'チャットの題');
  t.ok('originTitle: 題の無い会話・見つからない会話は空（既定の文言に任せる）', originTitle(shown, 'untitled') === '' && originTitle(shown, 'gone') === '' && originTitle({}, 'chat') === '' && originTitle(null, 'chat') === '');

  // ---- 保存の形の読み替え（core/todos.mjs）
  const stored = toStored({ id: 'x', title: '題だけ', text: '', external: { assignee: 'Codex' } });
  t.ok('題だけの項目は text にも題を入れ、題は external.title に足す', stored.text === '題だけ' && stored.external.title === '題だけ' && stored.external.assignee === 'Codex' && !('title' in stored));
  const read = fromStored(stored);
  t.ok('読むと題と空の本文に戻り、external から題を外す', read.title === '題だけ' && read.text === '' && read.external.assignee === 'Codex' && !('title' in read.external));
  t.ok('題も外の欄も無ければ external は null のまま', toStored({ id: 'y', title: null, text: '本文', external: null }).external === null && fromStored({ id: 'y', text: '本文', external: null }).title === null);
  t.ok('題と本文があれば text は本文のまま', toStored({ id: 'z', title: '題', text: '本文' }).text === '本文' && fromStored({ id: 'z', text: '本文', external: { title: '題' } }).text === '本文');

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'todo-title-'));
  const dir = path.join(root, 'data');
  await fs.mkdir(dir);
  let clock = 1_800_000_000_000;
  const store = createTodos({ dataDir: dir, now: () => clock++ });
  const s1 = { kind: 'session', id: 's1' };
  const user = { kind: 'user' };
  try {
    const body = '## 手順\n\n- 一つ目\n- 二つ目\n\n' + '長い本文。'.repeat(1000);
    const added = store.add(s1, { entries: [{ title: '題だけの項目' }, { title: '題と本文', text: body }, { text: '本文だけ' }], by: user, origin: 's1' });
    const [onlyTitle, both, onlyText] = added.items;
    t.ok('題だけ・題と本文・本文だけを足せる', onlyTitle.title === '題だけの項目' && onlyTitle.text === '' && both.title === '題と本文' && onlyText.title === null && onlyText.text === '本文だけ');
    t.ok('本文の字数に上限は無い（Markdown の改行も残る）', both.text === body.trim() && both.text.length > 5000 && both.text.includes('\n- 二つ目'));
    t.ok('題の字数にも上限は無い', store.add(s1, { entries: [{ title: '長'.repeat(500) }], by: user }).items.at(-1).title.length === 500);
    t.ok('題も本文も空なら INVALID', throwsCode(() => store.add(s1, { entries: [{ title: '  ', text: ' ' }], by: user }), 'INVALID'));
    t.ok('足した会話は origin に残る', onlyTitle.origin?.sessionId === 's1' && both.origin?.sessionId === 's1');

    const handle = openData(dir);
    try {
      t.ok('データの形式は上げない', DATA_SCHEMA === 8);
      const rows = todoTable(handle.db).list('session', 's1');
      const row = id => rows.find(r => r.id === id);
      t.ok('保存の行: 題だけの項目は text に題・external.title に題', row(onlyTitle.id).text === '題だけの項目' && row(onlyTitle.id).external.title === '題だけの項目' && !('title' in row(onlyTitle.id)));
      t.ok('保存の行: 題の無い項目の external に題は無い', !row(onlyText.id).external?.title);
    } finally { handle.release(); }

    // ---- 変える
    const renamed = store.update(s1, { changes: [{ id: onlyText.id, title: '付けた題' }], by: user }).items.find(x => x.id === onlyText.id);
    t.ok('題を付けても本文はそのまま', renamed.title === '付けた題' && renamed.text === '本文だけ');
    const cleared = store.update(s1, { changes: [{ id: onlyText.id, title: null }], by: user }).items.find(x => x.id === onlyText.id);
    t.ok('title: null で題を外す', cleared.title === null && cleared.text === '本文だけ');
    t.ok('本文の無い項目の題は外せない（INVALID・何も変えない）', throwsCode(() => store.update(s1, { changes: [{ id: onlyTitle.id, title: '' }], by: user }), 'INVALID')
      && store.list(s1).items.find(x => x.id === onlyTitle.id).title === '題だけの項目');
    const withBody = store.update(s1, { changes: [{ id: onlyTitle.id, text: '後から書いた本文' }], by: user }).items.find(x => x.id === onlyTitle.id);
    t.ok('題だけの項目に本文を書くと、題と本文の両方になる', withBody.title === '題だけの項目' && withBody.text === '後から書いた本文');
    const emptied = store.update(s1, { changes: [{ id: onlyTitle.id, text: '' }], by: user }).items.find(x => x.id === onlyTitle.id);
    t.ok('本文を空にすると、題だけの項目に戻る', emptied.title === '題だけの項目' && emptied.text === '');

    // ---- 前の版が保存の行を書き直しても題は残る（前の版は external の知らない欄を残す）
    const handle2 = openData(dir);
    try {
      const tt = todoTable(handle2.db);
      const old = tt.list('session', 's1').find(r => r.id === both.id);
      tt.replace('session', 's1', [{ ...old, status: 'done', external: { ...old.external, assignee: '前の版' } }]);
    } finally { handle2.release(); }
    const afterOld = store.list(s1).items.find(x => x.id === both.id);
    t.ok('前の版の書き込みの後も題と本文を読める', afterOld.title === '題と本文' && afterOld.text === body.trim() && afterOld.status === 'done' && afterOld.assignee === '前の版');

    // ---- 人の返事待ち（持ち主をまたいで読む）
    store.update(s1, { changes: [{ id: onlyTitle.id, humanWaiting: true }], by: user });
    store.add({ kind: 'session', id: 's2' }, { entries: [{ title: '済んだ質問', status: 'done', humanWaiting: true }, { text: '別の会話の質問', humanWaiting: true }], by: user });
    const waits = store.humanWaits();
    t.ok('humanWaits は終わっていない返事待ちを持ち主ごとに返す（題と本文は読み替えた形）', waits.length === 2
      && waits.some(w => w.scope.id === 's1' && w.title === '題だけの項目' && w.text === '')
      && waits.some(w => w.scope.id === 's2' && w.title === null && w.text === '別の会話の質問'), JSON.stringify(waits));
    t.ok('humanWaits の sessionIds: 会話の持ち主はその会話', waits.every(w => w.sessionIds.length === 1 && w.sessionIds[0] === w.scope.id), JSON.stringify(waits));
    store.add({ kind: 'bot', id: 'b1' }, { entries: [{ title: 'bot の質問', humanWaiting: true }], by: user, origin: 'thread-session' });
    store.add({ kind: 'bot', id: 'b1' }, { entries: [{ title: '足した会話の無い質問', humanWaiting: true }], by: user });
    const botWaits = store.humanWaits().filter(w => w.scope.kind === 'bot');
    t.ok('humanWaits の sessionIds: bot の持ち主は足した会話（無ければ空）', botWaits.length === 2
      && botWaits.find(w => w.title === 'bot の質問')?.sessionIds.join() === 'thread-session'
      && botWaits.find(w => w.title === '足した会話の無い質問')?.sessionIds.length === 0, JSON.stringify(botWaits));

    // ---- 返事待ちにした時刻（external.humanWaitingAt）: 付けたときに持ち、付け直しでは変えず、外すと消す。
    // 時刻の無い返事待ち（前の版が付けたまま外さなかった）は humanWaits（横の帯・通知）に入れず、付け直されたら入る
    const waitingAt = (scope, id) => { const h = openData(dir); try { return todoTable(h.db).item(scope.kind, scope.id, id)?.external?.humanWaitingAt; } finally { h.release(); } };
    const firstAt = waitingAt(s1, onlyTitle.id);
    store.update(s1, { changes: [{ id: onlyTitle.id, humanWaiting: true, text: '付け直した本文' }], by: user });
    t.ok('返事待ちにした時刻を持ち、付け直しでは変えない', Number.isFinite(firstAt) && waitingAt(s1, onlyTitle.id) === firstAt);
    const s3 = { kind: 'session', id: 's3' };
    const h3 = openData(dir);
    try { todoTable(h3.db).replace('session', 's3', [{ id: 'todo_legacy', text: '前の版の質問', status: 'todo', order: 1, after: [], links: [], external: { humanWaiting: true }, createdAt: 1, updatedAt: 1 }]); } finally { h3.release(); }
    const inWaits = id => store.humanWaits().some(w => w.id === id);
    t.ok('時刻の無い返事待ちは humanWaits に入れない（ToDo のパネルには返事待ちと出す）', !inWaits('todo_legacy') && store.list(s3).items[0].humanWaiting === true);
    t.ok('adoptWait: 時刻の無い項目へ、最後の変更よりずっと後に載った行は false（前の版が起動時に載せた行）。時刻を持つ項目・無い項目の行は true',
      store.adoptWait({ scope: s3, id: 'todo_legacy', at: 1 + TODO_WAIT_ADOPT_MS + 1 }) === false && !inWaits('todo_legacy')
      && store.adoptWait({ scope: s1, id: onlyTitle.id, at: clock + TODO_WAIT_ADOPT_MS * 10 }) === true && store.adoptWait({ scope: s1, id: 'todo_gone', at: clock }) === true);
    store.update(s3, { changes: [{ id: 'todo_legacy', humanWaiting: true }], by: user });
    t.ok('付け直すと、その時刻を持って humanWaits に入る', inWaits('todo_legacy') && Number.isFinite(waitingAt(s3, 'todo_legacy')));
    store.update(s3, { changes: [{ id: 'todo_legacy', humanWaiting: false }], by: user });
    t.ok('外すと時刻も消え、humanWaits から抜ける', !inWaits('todo_legacy') && waitingAt(s3, 'todo_legacy') === undefined);
    store.close();

    // ---- 操作（todos.*）: origin は AI なら自分の会話、画面なら開いている会話
    const ops = createTodos({ dataDir: dir });
    const sessionsDep = { get: async id => (['me', 'other'].includes(id) ? { row: { id, backend: 'codex' }, children: [], history: [] } : null) };
    const deps = { locale: 'ja', sessions: sessionsDep, todos: ops, modeOf: async () => ({ scope: 'workspace', autonomy: 'ask' }), audit: () => {} };
    const agent = sessionId => ({ by: 'agent', via: 'mcp', sessionId });
    const human = { by: 'human', via: 'ui', local: true };
    const byAi = await registry.invoke(agent('me'), 'todos.add', { sessionId: 'other', items: [{ title: 'AI が足した題' }] }, deps);
    t.ok('AI が別の会話へ足すと origin は AI の会話・題が返る', byAi.ok && byAi.result.items[0].origin?.sessionId === 'me' && byAi.result.items[0].title === 'AI が足した題', JSON.stringify(byAi).slice(0, 300));
    const byUi = await registry.invoke(human, 'todos.add', { sessionId: 'other', items: [{ title: '人が足した題' }] }, deps);
    t.ok('画面から足すと origin は開いている会話', byUi.ok && byUi.result.items.at(-1).origin?.sessionId === 'other', JSON.stringify(byUi).slice(0, 300));
    const noContent = await registry.invoke(agent('me'), 'todos.add', { items: [{}] }, deps);
    t.ok('題も本文も無い add は INVALID', !noContent.ok && noContent.code === 'INVALID', JSON.stringify(noContent).slice(0, 300));
    const retitle = await registry.invoke(agent('me'), 'todos.update', { sessionId: 'other', items: [{ id: byAi.result.items[0].id, title: '直した題', text: '本文を足す' }] }, deps);
    t.ok('update で題と本文を直せる', retitle.ok && retitle.result.items[0].title === '直した題' && retitle.result.items[0].text === '本文を足す', JSON.stringify(retitle).slice(0, 300));
    ops.close();
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
