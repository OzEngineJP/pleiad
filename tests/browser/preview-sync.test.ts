import { expect, test, vi } from 'vitest';
import type { InkItem } from '../../web/ui/preview/ink';
import type { PvComment } from '../../web/ui/preview/comments';

const rect: InkItem = { t:'rect', c:'red', x:1, y:1, w:10, h:10 };
const openWindow = async () => {
  vi.resetModules();
  return { ...await import('../../web/ui/preview/ink'), ...await import('../../web/ui/preview/comments') };
};

const key = ['s', 'file', 'render'] as const;
function connectWindows() {
  const queue: (() => void)[] = [];
  const peers: Channel[] = [];
  class Channel extends EventTarget {
    name: string;
    constructor(name: string) { super(); this.name = name; peers.push(this); }
    postMessage(data: unknown) {
      for (const peer of peers) if (this !== peer && this.name === peer.name) {
        const copy = structuredClone(data);
        queue.push(() => { peer.dispatchEvent(new MessageEvent('message', { data:copy })); });
      }
    }
  }
  const flush = () => { while (queue.length) queue.shift()!(); };
  vi.stubGlobal('BroadcastChannel', Channel);
  return { queue, flush };
}

test.each([1, -1])('a thumbnail crossing a keystroke preserves both updates (window order %i)', async order => {
  const { flush } = connectWindows();
  let id = 500;
  vi.stubGlobal('crypto', { randomUUID:() => String(id += order) });
  try {
    const creator = await openWindow(), writer = await openWindow();
    flush();
    creator.commentAdd('s', { id:'note', text:'' } as PvComment);
    flush();
    writer.commentUpdate('s', 'note', { text:'修' });
    creator.commentUpdate('s', 'note', { thumb:'image' });
    flush();
    for (const win of [creator, writer]) {
      expect.soft(win.commentsGet('s')[0]).toMatchObject({ text:'修', thumb:'image' });
    }
    // 入力欄は c.text を表示するので、次の一文字は同期後の表示に続けて入力する。
    writer.commentUpdate('s', 'note', { text:writer.commentsGet('s')[0].text + '正' });
    flush();
    const reader = await openWindow();
    flush();
    for (const win of [creator, writer, reader]) {
      expect.soft(win.commentsGet('s')[0]).toMatchObject({ text:'修正', thumb:'image' });
    }
  } finally { vi.unstubAllGlobals(); vi.resetModules(); }
});

test.each([true, false])('only the edited comment survives a send crossing another window’s edit (send delivered first: %s)', async sendFirst => {
  const { queue, flush } = connectWindows();
  try {
    const main = await openWindow(), panel = await openWindow();
    flush();
    panel.commentsSet('s', ['edited', 'unchanged'].map(id => ({ id, text:'元の文' } as PvComment)));
    flush();
    const sent = main.commentsSnapshot('s');
    panel.commentUpdate('s', 'edited', { text:'書き直した文' });
    main.commentsRemoveSent('s', sent);
    if (sendFirst) queue.reverse();
    flush();
    const reader = await openWindow();
    flush();
    for (const win of [main, panel, reader]) {
      expect.soft(win.commentsGet('s')).toEqual([{ id:'edited', text:'書き直した文' }]);
    }
    main.commentsRemoveSent('s', main.commentsSnapshot('s'));
    flush();
    for (const win of [main, panel, reader]) expect(win.commentsGet('s')).toHaveLength(0);
  } finally { vi.unstubAllGlobals(); vi.resetModules(); }
});

test('preview windows keep independent edits when messages cross', async () => {
  const { flush } = connectWindows();
  try {
    const a = await openWindow(), b = await openWindow();
    flush();
    a.inkSet(...key, [rect]);
    b.inkSet(...key, [{ ...rect, c:'blue' }]);
    a.commentAdd('s', { id:'a' } as PvComment);
    b.commentAdd('s', { id:'b' } as PvComment);
    flush();
    for (const win of [a, b]) {
      expect.soft(win.commentsGet('s').map(c => c.id).sort()).toEqual(['a', 'b']);
      expect.soft(win.inkGet(...key).map(i => i.c).sort()).toEqual(['blue', 'red']);
    }
    expect.soft(a.commentsGet('s')).toEqual(b.commentsGet('s'));
    expect.soft(a.inkGet(...key)).toEqual(b.inkGet(...key));
    const sent = a.inkSnapshot('s');
    b.inkSet(...key, [...b.inkGet(...key), { ...rect, c:'green' }]);
    a.inkClearSent('s', sent);
    flush();
    for (const win of [a, b]) expect.soft(win.inkGet(...key).map(i => i.c)).toEqual(['green']);
  } finally { vi.unstubAllGlobals(); vi.resetModules(); }
});

test('initial replies cannot restore comments and ink removed before delivery', async () => {
  const { queue, flush } = connectWindows();
  try {
    const stale = await openWindow(), editor = await openWindow();
    flush();
    const notes = ['gone', 'keep'].map(id => ({ id } as PvComment));
    const shapes: InkItem[] = [rect, { ...rect, c:'blue' }];
    editor.commentsSet('s', notes);
    editor.inkSet(...key, shapes);
    flush();
    expect(stale.commentsGet('s')).toEqual(notes);
    expect(stale.inkGet(...key)).toEqual(shapes);

    const reader = await openWindow();
    const greetings = queue.splice(0);
    editor.commentRemove('s', 'gone');
    editor.inkRemoveItem(...key, rect);
    // 削除を配る前に両窓が返答する。新しい窓には削除、古い一覧、削除後の一覧の順で届く。
    for (const greet of greetings) greet();
    flush();
    expect.soft(reader.commentsGet('s')).toEqual(notes.slice(1));
    expect.soft(reader.inkGet(...key)).toEqual(shapes.slice(1));

    // 元に戻す操作は同じ印でも新しい版なので受け入れる。
    editor.commentsSet('s', notes);
    editor.inkSet(...key, shapes);
    flush();
    expect(reader.commentsGet('s')).toEqual(notes);
    expect(reader.inkGet(...key)).toEqual(shapes);
  } finally { vi.unstubAllGlobals(); vi.resetModules(); }
});

test('a window opened after the last deletion learns about it from initial replies alone', async () => {
  const { queue, flush } = connectWindows();
  try {
    const editor = await openWindow();
    await openWindow();
    flush();
    editor.commentAdd('s', { id:'gone' } as PvComment);
    editor.inkSet(...key, [rect]);
    flush();
    editor.commentsClear('s');
    editor.inkClear('s');
    const delayed = queue.splice(0);
    const reader = await openWindow();
    flush();
    expect.soft(reader.commentsGet('s')).toEqual([]);
    expect.soft(reader.inkSnapshot('s').size).toBe(0);
    for (const deliver of delayed) deliver();
  } finally { vi.unstubAllGlobals(); vi.resetModules(); }
});
