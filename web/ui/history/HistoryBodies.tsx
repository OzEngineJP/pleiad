import { createPortal, flushSync } from 'react-dom';
import type { ReactNode } from 'react';

interface Placement {
  key: number;
  target: HTMLElement;
  content: ReactNode;
}

interface HistoryRoot {
  render: (children: ReactNode) => void;
  unmount: () => void;
}

// History is already painted in chunks. Commit the bodies in each chunk
// together before scroll restoration, and keep retained rows mounted.
export function createHistoryBodies(thread: HTMLElement, makeRoot: () => HistoryRoot) {
  const batches = new Map<HistoryRoot, Placement[]>();
  let pending: Placement[] = [];
  let key = 0;
  const render = (root: HistoryRoot, placements: Placement[]) => root.render(
    placements.map(({ key, target, content }) => createPortal(content, target, key)),
  );
  function mount(placements: Placement[]) {
    const root = makeRoot();
    batches.set(root, placements);
    flushSync(() => render(root, placements));
  }
  const observer = new MutationObserver(records => {
    if (!records.some(record => record.removedNodes.length)) return;
    for (const [root, placements] of batches) {
      const kept = placements.filter(({ target }) => thread.contains(target));
      if (kept.length === placements.length) continue;
      if (kept.length) {
        batches.set(root, kept);
        render(root, kept);
      } else {
        batches.delete(root);
        root.unmount();
      }
    }
  });
  observer.observe(thread, { childList: true });

  return {
    body(target: HTMLElement, raw: string, user: boolean, mountBody: (body: HTMLDivElement) => void) {
      pending.push({ target, key: key++, content: <div className={user ? 'body md-user' : 'body'} data-raw={raw}
        ref={body => { if (body) mountBody(body); }} /> });
    },
    project(target: HTMLElement, content: ReactNode) { mount([{ key: key++, target, content }]); },
    commit() {
      if (!pending.length) return;
      const placements = pending;
      pending = [];
      mount(placements);
    },
    dispose() {
      observer.disconnect();
      for (const root of batches.keys()) root.unmount();
      batches.clear();
    },
  };
}
