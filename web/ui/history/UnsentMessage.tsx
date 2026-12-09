import { useRef, useState } from 'react';
import { Button } from '../components/Button';
import { RunningMark } from '../components/RunningMark';
import { t } from './history-text';

type Operation = 'retry' | 'edit' | 'cancel';
type Waiting = { reason?: string; detail?: string };

export type UnsentMessageProps = {
  kind: 'queued' | 'paused' | 'unknown' | 'failed';
  waiting?: Waiting | null;
  error?: string;
  act?: Partial<Record<Operation, () => Promise<unknown>>>;
};

function queuedLabel(wait?: Waiting | null) {
  if (wait?.reason === 'turn') return wait.detail === 'reserved' ? t('outbox.waitReply') : t('outbox.waitTurn');
  if (wait?.reason === 'order') return t('outbox.waitOrder');
  if (wait?.reason === 'resting') return wait.detail ? t('outbox.waitRestingAt', { time: wait.detail }) : t('outbox.waitResting');
  if (wait?.reason === 'preparing') return t('outbox.preparing');
  return t('chat.delivery.sending');
}

export function UnsentMessage({ kind, waiting, error, act }: UnsentMessageProps) {
  const pending = useRef(new Set<Operation>());
  const [busy, setBusy] = useState<Operation[]>([]);
  const [actionError, setActionError] = useState('');
  // 休みの送信待ちは［いま送る］（retry）に出し、押すと宛先を起こして送り直す
  const resting = kind === 'queued' && waiting?.reason === 'resting';
  const operations: Operation[] = [resting ? 'retry' : kind === 'queued' ? 'edit' : 'retry', 'cancel'];
  const labels = { retry: resting ? t('outbox.sendNow') : t('outbox.retry'), edit: t('schedule.rowEdit'), cancel: t('outbox.cancel') };

  async function run(operation: Operation, action: () => Promise<unknown>) {
    if (pending.current.has(operation)) return;
    pending.current.add(operation);
    setBusy([...pending.current]);
    setActionError('');
    try { await action(); }
    catch (failure) { setActionError(failure instanceof Error ? failure.message : String(failure)); }
    finally {
      pending.current.delete(operation);
      setBusy([...pending.current]);
    }
  }

  return <>
    {kind === 'failed' && <><b>{t('chat.delivery.failed')}</b>{error && ` · ${error}`}</>}
    {kind === 'unknown' && <><b>{t('outbox.status.unknown')}</b><span className="hint">{t('outbox.unknownHint')}</span></>}
    {kind === 'paused' && t('outbox.status.paused')}
    {kind === 'queued' && (waiting?.reason === 'preparing'
      ? <><RunningMark title={t('outbox.preparing')} /><span className="visually-hidden">{t('outbox.preparing')}</span></>
      : queuedLabel(waiting))}
    {operations.map(operation => {
      const action = act?.[operation];
      return action && <Button key={operation} className="btn" disabled={busy.includes(operation)}
        onClick={() => run(operation, action)}>{labels[operation]}</Button>;
    })}
    {actionError && <span className="hint err">{actionError}</span>}
  </>;
}
