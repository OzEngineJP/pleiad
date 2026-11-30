import { formatBytes } from '../../folder-upload.mjs';
import { fmt, t } from '../../i18n.mjs';
import { terminalView, updateTerminal } from '../../terminal.mjs';
import { WorkCommandDetail } from './WorkCommandDetail';
import type { WorkRootFactory } from './mountWorkSupport';

type CommandTask = {
  id: string; label?: string; status?: string; startedAtMs?: number; endedAt?: number; cwd?: string;
  command?: string; output?: string | null; outputTruncated?: boolean; outputTotalBytes?: number;
  stopped?: boolean; failed?: boolean; exitCode?: number;
};
export type CommandItem = {
  key: string; live: boolean; task: CommandTask; entry: { sessionId: string };
};

export function mountWorkCommand(host: HTMLElement, initial: CommandItem, {
  createRoot, read, canRead, changed, note, autoRefresh = true,
}: {
  createRoot: WorkRootFactory;
  read: (sessionId: string, taskId: string) => Promise<{ task: CommandTask | null }>;
  canRead: (item: CommandItem) => boolean;
  changed: (state: { live: false; status: string; endedAt?: number }) => void;
  note: (message: string) => void;
  autoRefresh?: boolean;
}) {
  const root = createRoot(host);
  const terminal = terminalView();
  terminal.setAttribute('aria-label', t('dialog.work.outputLabel'));
  let item = initial, busy = false, disposed = false, timer: ReturnType<typeof setTimeout> | undefined;
  let location = '';
  let output = { command: item.task.label || item.task.id, output: '', running: item.live, exitCode: null as number | null, note: '' };
  function render(status: string) { root.render(<WorkCommandDetail status={status} location={location} terminal={terminal} />); }
  render('');
  async function refresh() {
    if (busy || disposed) return;
    busy = true;
    clearTimeout(timer);
    let keepReading = item.live;
    try {
      const result = canRead(item) ? await read(item.entry.sessionId, item.task.id) : { task: item.live ? { ...item.task, output: null } : null };
      if (disposed) return;
      const task = result.task;
      const done = !task || task.status === 'completed';
      keepReading = !done;
      if (task) {
        location = task.cwd ? t('dialog.work.cwd', { cwd: task.cwd }) : '';
        output = { command: task.command || task.label || item.task.label || item.task.id, output: task.output ?? '', running: !done && task.output !== null,
          exitCode: task.exitCode ?? null, note: task.output === null ? t('dialog.work.outputUnsupported') : task.stopped ? t('dialog.work.state.stopped') : '' };
      } else Object.assign(output, { running: false, note: t('dialog.work.ended') });
      const started = task?.startedAtMs ? t('dialog.work.startedAt', { time: fmt.dateTime(task.startedAtMs) }) : '';
      const truncated = !task?.outputTruncated ? '' : task.outputTotalBytes == null ? t('dialog.work.truncated')
        : t('dialog.work.truncatedOf', { size: formatBytes(task.outputTotalBytes) });
      render([done ? t('dialog.work.ended') : t('dialog.work.live'), started, truncated].filter(Boolean).join(' · '));
      updateTerminal(terminal, output);
      if (done) {
        item = { ...item, live: false };
        changed({ live: false, status: task?.stopped ? 'stopped' : task?.failed || task?.exitCode ? 'failed' : 'completed', endedAt: task?.endedAt });
      }
    } catch (error) {
      if (!disposed) note(t('dialog.work.readFailed', { error: error instanceof Error ? error.message : String(error) }));
    } finally {
      busy = false;
      if (autoRefresh && !disposed && keepReading) timer = setTimeout(refresh, 2_500);
    }
  }
  if (autoRefresh) void refresh();
  return {
    update(next: CommandItem) {
      const live = item.live;
      item = next;
      if (autoRefresh && live && !next.live) void refresh();
    },
    refresh,
    dispose() { disposed = true; clearTimeout(timer); root.unmount(); },
  };
}
