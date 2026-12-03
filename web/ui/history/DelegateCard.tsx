import { useCallback, useState, type ReactNode } from 'react';
import { Button } from '../components/Button';
import { t } from './history-text';
import { plainTextHtml } from '../../md-render.mjs';
import { mountRenderedMarkdown } from '../../render.mjs';
import { branchIcon } from '../../icons.mjs';
import { mountFold } from '../../fold.mjs';
import { FoldControls } from './FoldControls';
import { RoutingIcon } from '../conversation-support/RoutingRetry';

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

export function OpenDelegate({ label, open }: { label: string; open: (button: HTMLButtonElement) => void }) {
  return <Button className="btn btn-icon tc-go" aria-label={label} title={label} onClick={event => {
      event.preventDefault();
      event.stopPropagation();
      open(event.currentTarget);
    }}><svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5h10v10M19 5L6 18" /></svg></Button>;
}

export function DelegateOpen({ data }: { data: DelegateCardData }) {
  return data.open && <OpenDelegate label={t('timeline.delegate.openChild')} open={button => data.open?.(data.taskId, button)} />;
}

export function DelegateRequest({ request }: { request: string }) {
  const [fold, setFold] = useState<ReturnType<typeof mountFold> | null>(null);
  const mount = useCallback((text: HTMLDivElement | null) => {
    const host = text?.parentElement;
    if (!text || !host) return;
    mountRenderedMarkdown(text, plainTextHtml(request, { paths: false }));
    const fold = mountFold(host, text, { measure: true });
    setFold(fold);
    return () => fold.destroy();
  }, [request]);
  return <div className="rt-request">
    <div className="rt-request-label">{t('dialog.work.request')}</div>
    <div className="rt-request-text" ref={mount} />
    {fold && <div className="fold-controls"><FoldControls fold={fold} more={t('dialog.work.showFull')} less={t('dialog.work.collapse')} /></div>}
  </div>;
}

export function DelegateRouteLine({ label, automatic, icon, failed }: {
  label: string; automatic?: boolean; icon?: ReactNode; failed?: boolean;
}) {
  return <span className={failed ? 'tc-route' : 'rt-route'} title={label}>
    {automatic && <span className="tc-auto" title={t('routing.autoTitle')}>{t('routing.auto')}</span>}
    {icon}<span className={failed ? 'tc-route-text' : 'rt-route-text'}>{label}</span>
  </span>;
}

export function DelegateRoute({ label, automatic, icon }: NonNullable<DelegateCardData['target']>) {
  return <div className="rt-where">
    <div className="rt-request-label">{t('routing.detail.target')}</div>
    <DelegateRouteLine label={label} automatic={automatic} icon={icon} />
  </div>;
}

export function DelegateWorkspace({ path, branch }: NonNullable<DelegateCardData['worktree']>) {
  const mountIcon = useCallback((node: HTMLSpanElement | null) => {
    if (node) mountRenderedMarkdown(node, branchIcon);
  }, []);
  return <div className="wt-delegate">
    <div className="wt-delegate-label">{t('routing.detail.cwd')}</div>
    <div className="wt-delegate-value" title={path}>
      <span className="wt-ic" ref={mountIcon} />
      <span>{t('worktree.label')}</span><code>{branch}</code>
    </div>
  </div>;
}

export function DelegateRouting({ request, target, worktree }: {
  request?: string; target: { label: string; automatic: boolean; logo: HTMLElement };
  worktree?: DelegateCardData['worktree'];
}) {
  return <>
    {request && <DelegateRequest request={request} />}
    <DelegateRoute {...target} icon={<RoutingIcon node={target.logo} />} />
    {worktree && <DelegateWorkspace {...worktree} />}
  </>;
}

export function DelegateDetails({ data }: { data: DelegateCardData }) {
  const [retryOpen, setRetryOpen] = useState(false);
  return <>
    {data.request && <DelegateRequest request={data.request} />}
    {data.target && <DelegateRoute {...data.target} />}
    {data.worktree && <DelegateWorkspace {...data.worktree} />}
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
