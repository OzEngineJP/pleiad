import { expect, test, vi } from 'vitest';
import type { InkItem } from '../../web/ui/preview/ink';
import type { PvComment } from '../../web/ui/preview/comments';

const rect: InkItem = { t:'rect', c:'red', x:1, y:1, w:10, h:10 };
const openWindow = async () => {
  vi.resetModules();
  return { ...await import('../../web/ui/preview/ink'), ...await import('../../web/ui/preview/comments') };
};

test('preview windows keep independent edits when messages cross', async () => {
  const queue: (() => void)[] = [];
  const peers: Channel[] = [];
  class Channel extends EventTarget {
    name: string;
    constructor(name: string) { super(); this.name = name; peers.push(this); }
    postMessage(data: unknown) {
      for (const peer of peers) if (this !== peer && this.name === peer.name) {
        queue.push(() => { peer.dispatchEvent(new MessageEvent('message', { data:structuredClone(data) })); });
      }
    }
  }
  const flush = () => { while (queue.length) queue.shift()!(); };
  vi.stubGlobal('BroadcastChannel', Channel);
  try {
    const a = await openWindow(), b = await openWindow();
    flush();
    const key = ['s', 'file', 'render'] as const;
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
