import { el } from './dom.mjs';

/** Shared terminal surface for tool results and background commands. */
export function terminalView() {
  const box = el('div', 'tc-term');
  box.tabIndex = 0;
  return box;
}

let terminalBatch = 0;
const terminalUpdates = new Map();
const positionOf = box => ({ follow: box.scrollHeight - box.scrollTop - box.clientHeight < 30, position: box.scrollTop });

/** Restore terminal contents without a layout read between every tool result. */
export function batchTerminalUpdates(fn) {
  terminalBatch++;
  try { return fn(); }
  finally {
    if (!--terminalBatch) {
      const updates = [...terminalUpdates].map(([box, paint]) => ({ box, paint, ...positionOf(box) }));
      terminalUpdates.clear();
      for (const { paint } of updates) paint();
      const positions = updates.map(({ box, follow, position }) => [box, follow ? box.scrollHeight : position]);
      for (const [box, position] of positions) box.scrollTop = position;
    }
  }
}

export function paintTerminalPreservingScroll(box, paint) {
  if (terminalBatch) { terminalUpdates.set(box, paint); return; }
  const { follow, position } = positionOf(box);
  paint();
  box.scrollTop = follow ? box.scrollHeight : position;
}
