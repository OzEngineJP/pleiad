import { useRef, useState } from 'react';
import { Button } from '../components/Button';
import { ArowList } from '../agents/ArowList';
import { RunningMark } from '../components/RunningMark';
import { t } from './history-text';

type Operation = 'retry' | 'cancel';

type Recovery = {
  ready?: boolean;
  cause?: string;
  /** 設定と同じ形の行（web/ui/agents/ArowList.tsx）。ロゴの列は出さない */
  rows?: { agent: Record<string, any>; kit: Record<string, any>; sdkOnly: boolean; near: Record<string, any> | null };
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
  const { ready, cause, waiting, action, rows } = recovery;
  return <>
    <div className="fail-head">{failed}</div>
    {cause && <div className="fail-cause">{cause}</div>}
    {rows && <div className="fail-rows">
      <ArowList agents={[rows.agent]} kit={rows.kit} logo={false} sdkOnly={rows.sdkOnly} near={rows.near} />
    </div>}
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
