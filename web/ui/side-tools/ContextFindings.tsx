import { Fragment, type ReactNode } from 'react';
import { Button } from '../components/Button';
import { RunArc } from '../history/ConversationHeader';
import { type SideToolsTranslation } from './translations';

export type ContextStatus = { text: string; pending?: boolean; error?: boolean; retry?: () => void };

export function ContextState({ status, translate: t }: { status: ContextStatus; translate: SideToolsTranslation }) {
  return <div className="scx-state" role="status">
    {status.pending ? <span className="run" aria-hidden="true"><RunArc /></span>
      : status.error ? <span className="scx-state-mark" aria-hidden="true">!</span> : null}
    <span>{status.text}</span>
    {status.retry && <Button className="btn btn-quiet" onClick={status.retry}>{t('sessionContext.state.retry')}</Button>}
  </div>;
}

type Place = { path: string; line?: number; displayPath: string; label: string; scope: string };
type FindingSide = Place & { segments: { text: string; common: boolean }[] };

export type ContextFindingsModel = {
  known: boolean;
  count: number;
  more: number;
  status: ContextStatus | null;
  duplicates: FindingSide[][];
  missing: (Place & { target: string; hint: string })[];
  expanded: boolean;
  onExpand: (open: boolean) => void;
  onOpen: (path: string, line: number | null, element: HTMLElement) => void;
};

export type ContextReviewModel = { urged: boolean; disabled: boolean; error: string; request: () => void };

export function ContextFindings({ model, translate: t, number }: { model: ContextFindingsModel; translate: SideToolsTranslation; number: (n: number) => string }) {
  const title = t('sessionContext.findings.title');
  const result = <><span className="scx-state-mark" aria-hidden="true">✓</span><span>{t('sessionContext.state.noFindings')}</span></>;
  const where = ({ path, line, displayPath, scope, label }: Place) => <div className="scx-where">
    <span className="sc">{scope}</span><span className="cx-path" title={path}>{displayPath}</span>
    <Button className="btn" aria-label={label} onClick={event => model.onOpen(path, line ?? null, event.currentTarget)}>{t('sessionContext.findings.open')}</Button>
  </div>;
  const heading = (label: string, content: ReactNode) => <p className="scx-ih"><span className="scx-ik">{label}</span>{content}</p>;
  const details = model.count > 0 && <details className="scx-issues" open={model.expanded}
    onToggle={event => model.onExpand(event.currentTarget.open)}>
    <summary>{title}<span className="scx-n">{number(model.count)}</span></summary>
    {model.duplicates.map((sides, index) => <div className="scx-issue" key={index}>
      {heading(t('sessionContext.findings.duplicate'), <span>{t('sessionContext.findings.duplicateNote')}</span>)}
      {sides.map((side, sideIndex) => <Fragment key={sideIndex}>
        {sideIndex > 0 && <span className="scx-vs" aria-hidden="true">＝</span>}
        <div className="scx-side">{where(side)}<p className="scx-quote">
          {side.segments.map((segment, segmentIndex) => segment.common ? <b key={segmentIndex}>{segment.text}</b>
            : <Fragment key={segmentIndex}>{segment.text}</Fragment>)}
        </p></div>
      </Fragment>)}
    </div>)}
    {model.missing.map((item, index) => <div className="scx-issue" key={index}>
      {heading(t('sessionContext.findings.missing'), <code>{item.target}</code>)}
      <div className="scx-side">{where(item)}<p className="scx-quote">{item.hint}</p></div>
    </div>)}
    {model.more > 0 && <p className="cx-sub scx-more">{t('sessionContext.findings.more', { count: model.more })}</p>}
  </details>;
  if (!model.status) return model.count ? details : <div className="scx-issues">{result}</div>;
  return <div className="scx-issues">
    {model.count === 0 && <span className="scx-issues-title">{title}</span>}
    <ContextState status={model.status} translate={t} />
    {model.known && model.count === 0 && <p className="scx-empty-result">{result}</p>}
    {details}
  </div>;
}

export function ContextReview({ model, translate: t }: { model: ContextReviewModel; translate: SideToolsTranslation }) {
  return <div className="scx-acts">
    <Button className={model.urged ? 'btn btn-primary' : 'btn'} disabled={model.disabled} onClick={model.request}>{t('sessionContext.review.ask')}</Button>
    <span className="cx-sub">{t('sessionContext.review.note')}</span>
    {model.error && <p className="cx-sub scx-err" role="alert">{model.error}</p>}
  </div>;
}
