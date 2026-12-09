import type { ReactNode } from 'react';
import { t } from './history-text';
import { DelayedWait } from '../components/DelayedWait';

export function MarkedHeading({ text, mark }: { text: (marker: string) => string; mark: string }) {
  const marker = '\uE000';
  const [before, after] = text(marker).split(marker);
  return <>{before && <span className="card-kind-rest">{before}</span>}
    <span className="card-kind">{mark}</span>{after && <span className="card-kind-rest">{after}</span>}</>;
}

export function RunMark() {
  return <span className="run"><svg viewBox="0 0 14 14"><path d="M7.00,2.00 A5,5 0 1 1 2.00,7.00" /></svg></span>;
}

export interface CardStatus {
  sending?: string;
  startedAt?: number;
  error?: string;
}

export function CardResult({ status, children, liveClass = '' }: { status?: CardStatus; children?: ReactNode; liveClass?: string }) {
  if (status?.error) return <span className="res fail" role="alert">{status.error}</span>;
  const className = ['res', liveClass].filter(Boolean).join(' ');
  return <span className={className}>{status?.sending ? <>
    <DelayedWait as="span" key={status.startedAt} startedAt={status.startedAt} label={status.sending}><RunMark /></DelayedWait>
    <span className="visually-hidden">{status.sending}</span>
  </> : children}</span>;
}

export function ApprovalHeading({ mark = t('chat.approval.headingMark') }: { mark?: string }) {
  return <MarkedHeading mark={mark} text={marker => t('chat.approval.heading', { mark: marker })} />;
}
