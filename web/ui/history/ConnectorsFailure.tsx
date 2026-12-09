import { Fragment, useLayoutEffect, useRef, type MouseEvent } from 'react';
import { Button } from '../components/Button';
import { RunMark } from './HistoryCard';
import { t } from './history-text';

type Action = 'fix' | 'also';
export type ConnectorsFailureProps = {
  layout: 'outbox' | 'sys'; cause: string; phase: 'failed' | 'waiting' | 'sending' | 'done';
  error: string; done: string; focus: Action | ''; fix: string | null; also: string | null;
  cancel?: (() => void) | null; cancelled: boolean; onFix: (action: Action) => void;
};

export function ConnectorsFailure({ layout, cause, phase, error, done, focus, fix, also, cancel, cancelled, onFix }: ConnectorsFailureProps) {
  const primary = useRef<HTMLButtonElement>(null);
  const secondary = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (focus) (focus === 'fix' ? primary : secondary).current?.focus();
  }, [focus, phase]);
  const run = (action: () => void) => (event: MouseEvent) => { event.stopPropagation(); action(); };
  return <>
    {layout === 'sys' ? <div><b>{t('timeline.result.failed')}</b>{' ' + cause}</div> : <>
      <div className="fail-head">{t('chat.delivery.failed')}</div><div className="fail-cause">{cause}</div>
    </>}
    <div className="acts" role="status">
      {phase === 'done' ? <span className="done">{done}</span> : <>
        {(phase === 'sending' || phase === 'waiting') && <span className="wait"><RunMark /><span className={phase === 'sending' ? 'visually-hidden' : undefined}>
          {phase === 'sending' ? t('chat.connectorsFail.sending') : t('chat.connectorsFail.waiting')}
        </span></span>}
        {phase !== 'sending' && <Fragment key={phase}>
          {fix && <Button ref={primary} className={phase === 'waiting' ? 'btn' : 'btn btn-primary'} data-fix="fix" onClick={run(() => onFix('fix'))}>{fix}</Button>}
          {also && <Button ref={secondary} className="btn" data-fix="also" onClick={run(() => onFix('also'))}>{also}</Button>}
          {cancel && <Button className="btn" data-fix="cancel" disabled={cancelled} onClick={run(cancel)}>{t('chat.connectorsFail.cancel')}</Button>}
          {error && <span className="auth-fail-note">{error}</span>}
        </Fragment>}
      </>}
    </div>
  </>;
}
