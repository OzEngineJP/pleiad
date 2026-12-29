/** @typedef {ReturnType<typeof import('../../transport.mjs').createTransport>} Transport */
/** @typedef {ReturnType<typeof import('../../bot-enablement.mjs').createBotEnablement>} BotEnablement */

/**
 * ほかのホストの bot のページが使う口。同じ操作を、そのホストの口（web/host-connection.mjs の hostConnection）へ送る。
 * 手元の線は使わない（手元の memory.* と settings.get を呼ぶと、手元の整理を動かしてしまう）。
 * connect は呼ぶたびに引く（閉じた口は作り直される）。口の状態が変わったときも読み直す。
 * @param {() => ReturnType<ReturnType<typeof import('../../host-connection.mjs').createHostConnections>['hostConnection']>} connect
 * @param {typeof import('../../bot-enablement.mjs').createBotEnablement} createEnablement
 * @param {() => string | undefined} [hostReason]
 */
export function createHostMemoryPageOperations(connect, createEnablement, hostReason) {
  const transport = {
    request: (command, args) => command === 'invoke' ? connect().request(args.op, args.args) : connect().command(command, args),
    subscribe: (listener) => connect().subscribe(listener),
  };
  const operations = createMemoryPageOperations(transport, createEnablement((op, args) => connect().request(op, args)));
  return {
    ...operations,
    hostState: () => connect().state,
    hostReason,
    subscribe(refresh) {
      const offFrames = operations.subscribe(refresh);
      const offState = connect().onState(() => refresh());
      return () => { offFrames(); offState(); };
    },
  };
}

/**
 * @param {Pick<Transport, 'request' | 'subscribe'>} transport
 * @param {Pick<BotEnablement, 'read'>} botEnablement
 */
export function createMemoryPageOperations(transport, botEnablement) {
  const invoke = (op, args = {}) => transport.request('invoke', { op, args });
  return {
    invoke,
    readEnabled: botEnablement.read,
    setPreference: (key, value) => transport.request('setPref', { key, value }),
    readStatus: () => invoke('memory.learnStatus'),
    retry: () => invoke('memory.learnNow'),
    readChanges: () => invoke('memory.lastChanges'),
    undo: ({ id, rev, runId, type }) => invoke('memory.sortUndo', { change: { id, rev, runId, type } }),
    async readDirectory(on) {
      const directory = await invoke('bots.list');
      const all = (directory?.bots ?? []).filter(bot => !bot.plain);
      const displayed = on ? all : (await Promise.all(all.map(bot => invoke('memory.list', { layer: bot.id })
        .then(entries => entries.length > 0 ? bot : null)))).filter(Boolean);
      return { bots: displayed };
    },
    subscribe(refresh) {
      return transport.subscribe(frame => {
        if (frame.kind === 'ready' || (frame.kind === 'event'
          && ['prefs', 'auth', 'botEnablementChanged', 'memoryChanged'].includes(frame.event.type))) refresh();
      });
    },
  };
}
