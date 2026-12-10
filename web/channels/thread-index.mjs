const INDEX_EVENTS = new Set(['channelThread', 'channelPost', 'channelsChanged', 'channelRead', 'botsChanged']);

/**
 * スレッドの索引（channels.threads の全件）を読む。全件の要求は一度に 1 本だけ。
 * 読み込み中にもう一度頼まれたら、その結果を受けてから最後に 1 回だけやり直す。
 * 走っている読み込みの結果は捨てない: bot の投稿のイベントが続いても、初回の結果で一度描いて loaded を立てる（脇のスケルトンを残さない）。
 */
export function createThreadIndex({ loadThreadIndex, onIndex, onReady }) {
  let loaded = false;
  let running = null;
  let again = false;
  let timer;
  let disposed = false;

  async function drain() {
    let index;
    do {
      again = false;
      index = await loadThreadIndex().catch(() => null);
      if (disposed) return;
      if (!index && loaded) continue;
      loaded = true;
      if (index) onIndex(index);
      onReady();
    } while (again);
    return index;
  }

  function refresh() {
    if (disposed) return Promise.resolve();
    clearTimeout(timer);
    if (running) { again = true; return running; }
    running = drain().finally(() => { running = null; });
    return running;
  }

  function schedule() {
    if (disposed) return;
    clearTimeout(timer);
    timer = setTimeout(() => { void refresh(); }, 150);
  }

  return {
    refresh, schedule,
    get loaded() { return loaded; },
    onEvent(event) { if (INDEX_EVENTS.has(event.type)) schedule(); },
    dispose() { disposed = true; clearTimeout(timer); },
  };
}
