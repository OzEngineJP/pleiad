const INDEX_EVENTS = new Set(['channelThread', 'channelPost', 'channelsChanged', 'botsChanged']);

/**
 * 一時チャットのスレッドを読む。先頭の要求は一度に 1 本だけ。
 * 読み込み中に変更が届いたら、その結果を受けてから最後に 1 回だけやり直す。
 * 走っている読み込みの結果は捨てない: bot の投稿のイベントが続いても、初回の結果で一度描いて loaded を立てる（脇のスケルトンを残さない）。
 */
export function createThreadIndex({ loadThreadIndex, onIndex, onReady }) {
  let loaded = false;
  let latest;
  let paging = false;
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
      if (index) { latest = index; onIndex(index); }
      onReady();
    } while (again);
    return index;
  }

  function refresh() {
    if (disposed) return Promise.resolve();
    clearTimeout(timer);
    if (running) return running;
    running = drain().finally(() => { running = null; });
    return running;
  }

  function schedule() {
    if (disposed) return;
    clearTimeout(timer);
    if (running) { again = true; return; }
    timer = setTimeout(() => { void refresh(); }, 150);
  }

  return {
    refresh, schedule,
    async more() {
      const base = latest;
      if (disposed || running || paging || !base?.threads.length ||
          base.threads.length >= Object.values(base.totals).reduce((a, b) => a + b, 0)) return;
      paging = true;
      try {
        const page = await loadThreadIndex(base.threads.length).catch(() => null);
        if (!page || disposed || base !== latest) return;
        const known = new Set(base.threads.map(r => r.threadId));
        latest = { ...page, threads: [...base.threads, ...page.threads.filter(r => !known.has(r.threadId))] };
        onIndex(latest);
        onReady();
      } finally { paging = false; }
    },
    get loaded() { return loaded; },
    onEvent(event) {
      if (event.type === 'channelRead' && event.threadId && latest?.threads) {
        const match = r => r.channelId === event.channelId && r.threadId === event.threadId && r.unread && r.lastAt <= event.readAt;
        if (latest.threads.some(match)) {
          latest = { ...latest, threads: latest.threads.map(r => match(r) ? { ...r, unread: false } : r) };
          onIndex(latest);
          onReady();
        }
      }
      if (INDEX_EVENTS.has(event.type)) schedule();
    },
    dispose() { disposed = true; clearTimeout(timer); },
  };
}
