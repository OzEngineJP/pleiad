/** 画面ごとのブラウザーパネルの開閉を覚える。行き先の切り替えでは、今の画面の状態をしまってから次の画面の状態を返す */
export function createBrowserDestinationMemory(initial = null) {
  const openByDestination = new Map();
  let destination = initial ?? null;
  return {
    get destination() { return destination; },
    noteOpen(open) { if (destination) openByDestination.set(destination, open === true); },
    change(next, currentlyOpen = false) {
      const target = typeof next === 'string' && next ? next : null;
      if (target === destination) return { changed: false, target, open: Boolean(target && openByDestination.get(target)) };
      if (destination) openByDestination.set(destination, currentlyOpen === true);
      destination = target;
      return { changed: true, target, open: Boolean(target && openByDestination.get(target)) };
    },
  };
}
