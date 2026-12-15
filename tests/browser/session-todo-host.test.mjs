// @vitest-environment jsdom
import '../lib/source-read-guard.cjs';
import { expect, test, vi } from 'vitest';
import { createSessionTodo } from '../../web/session-todo.mjs';
import { placeKey, setOwnHostSource } from '../../web/host-ref.mjs';
import { stoppedTreatment } from '../../web/stopped-treatment.mjs';
import { createRoot } from 'react-dom/client';
import { mountTodoRow } from '../../web/ui/conversation-support/TodoRow';
import { mountTodoControls } from '../../web/ui/conversation-support/TodoControls';
import { mountTodoCanvas, mountTodoEdges, mountTodoMap } from '../../web/ui/conversation-support/TodoPresentation';

vi.mock('../../web/i18n.mjs', () => ({ t: key => key }));
const mount = render => (host, ...args) => render(createRoot(host), ...args);

function setup(invoke, drawTabRail = () => {}) {
  const host = document.createElement('main');
  document.body.append(host);
  let closeTab;
  const todo = createSessionTodo({
    host, header: document.createElement('header'), entry: document.createElement('button'),
    narrow: { matches: false }, invoke,
    mountControls: (...args) => mount(mountTodoControls)(document.createDocumentFragment(), ...args),
    mountRow: (...args) => mount(mountTodoRow)(document.createDocumentFragment(), ...args),
    mountTabs: (_rail, _alternate, _chooser, _panel, _label, _activate, remove) => {
      closeTab = remove;
      return { drawTabRail, presentBoard() {}, picker: { show() {} } };
    },
    mountCanvas: mount(mountTodoCanvas), mountEdges: mount(mountTodoEdges), mountMap: mount(mountTodoMap),
  });
  return { todo, host, closeTab };
}

test('手元の保存済みタブを保持し、同じ番号の別ホストのタブとは分ける', async () => {
  const own = 'a'.repeat(26), remote = 'b'.repeat(26);
  const list = id => [{ type: 'list', id, key: 'list:' + id, name: id }];
  setOwnHostSource(() => own);
  localStorage.setItem('pleiad.todoTabs', JSON.stringify({ conversations: {
    same: list('local'), [placeKey(remote, 'same')]: list('remote'),
  } }));
  let shown;
  const { todo, host, closeTab } = setup(async () => ({ rev: 0, items: [] }), rows => { shown = rows.map(row => row.id); });
  try {
    todo.load('same', own);
    expect(shown).toEqual(['conversation', 'list:local']);
    todo.load('same', remote);
    expect(shown).toEqual(['conversation', 'list:remote']);
    closeTab('list:remote');
    expect(JSON.parse(localStorage.getItem('pleiad.todoTabs')).conversations).toEqual({ same: list('local') });
    todo.load('same', own);
    expect(shown).toEqual(['conversation', 'list:local']);
  } finally {
    todo.reset();
    host.remove();
    localStorage.removeItem('pleiad.todoTabs');
    setOwnHostSource(null);
  }
});

test.each(['other', 'same'])('非表示の会話の更新の印は通知元にだけ付く（表示中 %s）', async current => {
  const first = 'a'.repeat(26), second = 'b'.repeat(26);
  const items = [{ id: 'item', text: 'shared', status: 'todo', links: [] }];
  const { todo, host } = setup(async () => ({ rev: 2, items }));
  try {
    await todo.load(current, first);
    todo.onEvent({
      type: 'todosChanged', sessionId: 'same', rev: 2, items,
      by: { kind: 'agent' }, changed: [{ id: 'item', action: 'added' }],
    }, second);
    await todo.load('same', first);
    expect(todo.hasUnseen()).toBe(false);
    await todo.load('same', second);
    expect(todo.hasUnseen()).toBe(true);
  } finally {
    todo.reset();
    host.remove();
  }
});

test('同じ会話番号でホストを切り替えると、前のホストの遅い一覧は残らない', async () => {
  const first = 'a'.repeat(26), second = 'b'.repeat(26);
  const old = Promise.withResolvers();
  const reads = [];
  const invoke = (op, args, options, hostId) => {
    reads.push([hostId, op, args.sessionId, stoppedTreatment(op, args, options)]);
    return hostId === first ? old.promise : { rev: 1, items: [{ id: 'new', text: 'new', status: 'done', links: [] }] };
  };
  const { todo, host } = setup(invoke);
  todo.load('same', first);
  const late = todo.reconnected();
  todo.load('same', second);
  expect(reads.at(-1)).toEqual([second, 'todos.list', 'same', 'background']);
  expect(reads[0]).toEqual([first, 'todos.list', 'same', 'background']);
  old.resolve({ rev: 9, items: [{ id: 'old', text: 'old', status: 'todo', links: [] }] });
  await late;
  expect(todo.stats()).toEqual({ n: 1, done: 1 });
  todo.reset();
  host.remove();
});
