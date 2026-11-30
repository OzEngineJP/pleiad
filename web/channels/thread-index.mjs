const INDEX_EVENTS = new Set(['channelThread', 'channelPost', 'channelsChanged', 'channelRead', 'botsChanged']);

export function createThreadIndex({ loadThreadIndex, onIndex, onReady }) {
  let loaded = false;
  let revision = 0;
  let timer;
  let disposed = false;

  async function refresh() {
    if (disposed) return;
    clearTimeout(timer);
    const attempt = ++revision;
    const index = await loadThreadIndex().catch(() => null);
    if (disposed || attempt !== revision || (!index && loaded)) return;
    loaded = true;
    if (index) onIndex(index);
    onReady();
    return index;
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
