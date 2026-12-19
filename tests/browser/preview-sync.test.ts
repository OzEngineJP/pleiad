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
