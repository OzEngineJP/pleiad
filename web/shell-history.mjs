/** Project shell runs into the main history and any open channel threads. */
export function createShellHistory({ currentSession, appendRun, atBottom, followBottom }) {
  const rows = new Map();
  const paints = new Map();

  function update(runId) {
    const row = rows.get(runId);
    if (!row?.node.isConnected) return;
    const stick = atBottom();
    row.update();
    if (stick) followBottom();
  }

  function schedule(runId) {
    if (paints.has(runId)) return;
    paints.set(runId, requestAnimationFrame(() => {
      paints.delete(runId);
      update(runId);
    }));
  }

  function receive(event) {
    const { type, sessionId, runId } = event;
    const row = rows.get(runId);
    if (sessionId !== currentSession() && !(type !== 'shell.start' && row?.node.isConnected)) return;
    if (type === 'shell.start') {
      if (row?.node.isConnected) return;
      const { command, at, backend } = event;
      appendRun({
        role: 'user', kind: 'shell', text: '! ' + command, command, stdout: '', stderr: '', at, backend,
        runId, pending: true, running: true, live: true,
      });
      return;
    }
    if (type === 'shell.handed') {
      for (const id of event.runIds ?? []) {
        const handed = rows.get(id);
        if (!handed) continue;
        handed.message.pending = false;
        update(id);
      }
      for (const id of event.keptIds ?? []) {
        const kept = rows.get(id);
        if (!kept) continue;
        Object.assign(kept.message, { pending: false, skip: false, kept: true });
        update(id);
      }
      return;
    }
    if (!row) return;
    const { message } = row;
    if (type === 'shell.skip' && message.pending) {
      message.skip = Boolean(event.skip);
      update(runId);
    }
    if (type === 'shell.output') {
      message[event.stream] = (message[event.stream] || '') + event.text;
      schedule(runId);
    }
    if (type === 'shell.done') {
      Object.assign(message, {
        running: false, exitCode: event.exitCode ?? null, stopped: event.stopped, timedOut: event.timedOut,
        truncated: event.truncated, error: event.error ?? null,
        ...(event.timeoutMs ? { timeoutMs: event.timeoutMs } : {}),
        ...(typeof event.stdout === 'string' ? { stdout: event.stdout } : {}),
      });
      if (paints.has(runId)) cancelAnimationFrame(paints.get(runId));
      paints.delete(runId);
      update(runId);
    }
  }

  return {
    message(runId) { return rows.get(runId)?.message; },
    register(message, node, update) { rows.set(message.runId, { message, node, update }); },
    update,
    receive,
  };
}
