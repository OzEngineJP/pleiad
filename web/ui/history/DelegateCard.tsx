import { useCallback, useState, type ReactNode } from 'react';
import { Button } from '../components/Button';
import { t } from './history-text';
import { plainTextHtml } from '../../md-render.mjs';
import { mountRenderedMarkdown } from '../../render.mjs';
import { ToolElapsed } from './ToolHeading';
import { clock } from '../../tool-bundle.mjs';

const clockText = (milliseconds: number) => clock(milliseconds / 1000);

interface Candidate {
  index: number;
  name: string;
  used: boolean;
  state: string;
  notes: string[];
  windows?: ReadonlyArray<{ label?: string; usedPercent?: number | null }>;
}

export interface DelegateCardData {
  taskId: string;
  request?: string;
  target?: { label: string; automatic?: boolean; icon?: ReactNode };
  facts?: ReadonlyArray<{ label: string; value: string }>;
  candidates?: ReadonlyArray<Candidate>;
  worktree?: { path: string; branch: string };
  retries?: ReadonlyArray<{ id: string; name: string; status: string; icon?: ReactNode }>;
  outcome?: {
    state: 'running' | 'waiting' | 'done' | 'failed' | 'stopped';
    label?: string;
    text?: string;
    when?: string;
    startedAt?: number;
    unmerged?: boolean;
  };
  open?: (taskId: string, button: HTMLButtonElement) => void;
  retry?: (taskId: string, button: HTMLButtonElement, close: () => void) => void;
}

export function DelegateStatus({ outcome }: Pick<DelegateCardData, 'outcome'>) {
  if (!outcome) return null;
  return <>
    {outcome.unmerged && <span className="tc-unmerged">{t('worktree.delegate.unmerged')}</span>}
    {outcome.text && <span className={outcome.state === 'failed' ? 'tc-fail' : undefined}>{outcome.text}</span>}
    {outcome.state === 'running' && outcome.startedAt != null
      ? <ToolElapsed since={outcome.startedAt} format={clockText} delegate />
      : outcome.when && <span className="tc-el">{outcome.when}</span>}
  </>;
}

export function DelegateOpen({ data }: { data: DelegateCardData }) {
  return data.open && <Button className="tc-go" aria-label={t('timeline.delegate.openChild')}
    title={t('timeline.delegate.openChild')} onClick={event => {
      event.stopPropagation();
      data.open?.(data.taskId, event.currentTarget);
    }}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m5 3 5 5-5 5" fill="none" stroke="currentColor" /></svg></Button>;
}

export function DelegateDetails({ data }: { data: DelegateCardData }) {
  const [retryOpen, setRetryOpen] = useState(false);
  const mountRequest = useCallback((node: HTMLDivElement | null) => {
    if (node && data.request) mountRenderedMarkdown(node, plainTextHtml(data.request));
  }, [data.request]);
  return <>
    {data.request && <div className="rt-request">
      <div className="rt-request-label">{t('dialog.work.request')}</div>
      <div className="rt-request-text" ref={mountRequest} />
    </div>}
    {data.target && <div className="rt-where">
      <div className="rt-request-label">{t('routing.detail.target')}</div>
      <span className="rt-route" title={data.target.label}>
        {data.target.automatic && <span className="tc-auto" title={t('routing.autoTitle')}>{t('routing.auto')}</span>}
        {data.target.icon}<span className="rt-route-text">{data.target.label}</span>
      </span>
    </div>}
    {data.worktree && <div className="wt-delegate">
      <div className="wt-delegate-label">{t('routing.detail.cwd')}</div>
      <div className="wt-delegate-value" title={data.worktree.path}>
        <span>{t('worktree.label')}</span><code>{data.worktree.branch}</code>
      </div>
    </div>}
    <div className="rt-detail" role="group" aria-label={t('routing.detail.label')}>
      {Boolean(data.facts?.length) && <dl className="rt-facts">
        {data.facts?.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>}
      {Boolean(data.candidates?.length) && <ol className="rt-cands">
        {data.candidates?.map(candidate => <li className="rt-cand" key={candidate.index}>
          <span>{candidate.name}</span><span>{candidate.state}</span>
          {candidate.notes.map(note => <div key={note}>{note}</div>)}
          {candidate.windows?.map((window, index) => window.usedPercent != null &&
            <div key={index}>{window.label} {Math.round(window.usedPercent)}%</div>)}
        </li>)}
      </ol>}
      <div className="rt-retried">
        {data.retries?.map(({ id, name, status, icon }) => <div className="rt-retried-row" key={id}>
          <span className="rt-retried-label">{t('routing.detail.retried')}</span>
          {icon}<span>{name}</span><span>{status}</span>
          {data.open && <Button onClick={event => data.open?.(id, event.currentTarget)}>{t('timeline.delegate.openChild')}</Button>}
        </div>)}
      </div>
      {data.retry && <div className="rt-actions">
        <Button className="rt-retry-open" aria-expanded={retryOpen} onClick={event => {
          setRetryOpen(true);
          data.retry?.(data.taskId, event.currentTarget, () => setRetryOpen(false));
        }}>{t('routing.retry.open')}</Button>
      </div>}
    </div>
  </>;
}
