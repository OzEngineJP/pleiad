/** @typedef {ReturnType<typeof import('../../transport.mjs').createTransport>} Transport */
/** @typedef {ReturnType<typeof import('../../bot-enablement.mjs').createBotEnablement>} BotEnablement */

/**
 * @param {Pick<Transport, 'request' | 'subscribe'>} transport
 * @param {Pick<BotEnablement, 'read' | 'write'>} botEnablement
 */
export function createMemoryPageOperations(transport, botEnablement) {
  const invoke = (op, args = {}) => transport.request('invoke', { op, args });
  return {
    invoke,
    readEnabled: botEnablement.read,
    writeEnabled: botEnablement.write,
    setPreference: (key, value) => transport.request('setPref', { key, value }),
    readStatus: () => invoke('memory.learnStatus'),
    retry: () => invoke('memory.learnNow'),
    readChanges: () => invoke('memory.lastChanges'),
    undo: ({ id, rev, runId, type }) => invoke('memory.sortUndo', { change: { id, rev, runId, type } }),
    async readDirectory(on) {
      const directory = await invoke('bots.list');
      const all = (directory?.bots ?? []).filter(bot => !bot.plain);
      const [common, displayed] = await Promise.all([
        invoke('memory.list', { layer: 'user' }).then(entries => entries.length > 0),
        on ? all : Promise.all(all.map(bot => invoke('memory.list', { layer: bot.id })
          .then(entries => entries.length > 0 ? bot : null))).then(values => values.filter(Boolean)),
      ]);
      return { common, bots: common && !displayed.length ? all : displayed };
    },
    subscribe(refresh) {
      return transport.subscribe(frame => {
        if (frame.kind === 'ready' || (frame.kind === 'event'
          && ['prefs', 'auth', 'botEnablementChanged', 'memoryChanged'].includes(frame.event.type))) refresh();
      });
    },
  };
}
