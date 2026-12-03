import { useCallback, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { RunningMark } from '../components/RunningMark';
import { t } from './history-text';

type Operation = 'retry' | 'cancel';

type Recovery = {
  ready?: boolean;
  cause?: string;
  buildRows?: () => HTMLElement;
  waiting?: boolean;
  action?: { label: string; className: string; act: string; aria?: string; run: () => void } | null;
};

export function DeliveryFailure({ error, recovery, act, onError }: {
  error?: string;
  recovery?: Recovery;
  act: (operation: Operation) => Promise<unknown>;
  onError: (message: string) => void;
}) {
  const pending = useRef(new Set<Operation>());
  const [busy, setBusy] = useState<Operation[]>([]);
  const [actionError, setActionError] = useState('');
  const buildRows = recovery?.buildRows;
  const attachRows = useCallback((host: HTMLDivElement | null) => {
    if (!host || !buildRows) return;
    const rows = buildRows();
    host.append(rows);
    return () => rows.remove();
  }, [buildRows]);
  async function run(operation: Operation) {
    if (pending.current.has(operation)) return;
    pending.current.add(operation);
    setBusy([...pending.current]);
    try { await act(operation); }
    catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      if (recovery) onError(message);
      else setActionError(message);
    } finally {
      pending.current.delete(operation);
      setBusy([...pending.current]);
    }
  }
  const failed = t('chat.delivery.failed');
  if (!recovery) {
    const reason = actionError || error;
    return <>
      <b>{failed}</b>{reason && ` · ${reason}`}
      <Button className="btn" disabled={busy.includes('retry')} onClick={() => run('retry')}>{t('outbox.retry')}</Button>
      <Button className="btn" disabled={busy.includes('cancel')} onClick={() => run('cancel')}>{t('outbox.cancel')}</Button>
    </>;
  }
  const { ready, cause, waiting, action } = recovery;
  return <>
    <div className="fail-head">{failed}</div>
    {cause && <div className="fail-cause">{cause}</div>}
    {buildRows && <div className="fail-rows" ref={attachRows} />}
    {waiting && <div className="fix-run"><span className="st wait"><RunningMark />{t('settings.agents.loginPending')}</span></div>}
    <div className="acts">
      {ready && <Button className="btn btn-primary" data-fix="resend" disabled={busy.includes('retry')}
        onClick={() => run('retry')}>{t('chat.sendFail.resend')}</Button>}
      {action && <Button className={action.className} data-act={action.act} aria-label={action.aria}
        onClick={event => { event.stopPropagation(); action.run(); }}>{action.label}</Button>}
      <Button className="btn" data-fix="cancel" disabled={busy.includes('cancel')}
        onClick={() => run('cancel')}>{t('chat.sendFail.cancel')}</Button>
    </div>
  </>;
}
