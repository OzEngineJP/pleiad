import { useCallback } from 'react';
import { mountRenderedMarkdown, plainTextHtml } from '../../render.mjs';
import { STILL_PATHS } from '../../run-arc-path.mjs';
import { OpenDelegate } from './DelegateCard';
import { RoutingIcon } from '../conversation-support/RoutingRetry';
import { t } from './history-text';

export function InterruptionContents({ label, at, limitNote }: { label: string; at?: string; limitNote?: string }) {
  const limited = limitNote !== undefined;
  const head = <>
    <svg viewBox="0 0 14 14" className="stop-mark" aria-hidden="true">
      <rect x="2.5" y="2.5" width="9" height="9" rx="1.8" />
    </svg>
    <span>{label}</span>
    {at && <><span className={limited ? 'sep' : undefined}>·</span><span className="t">{at}</span></>}
  </>;
  if (!limited) return head;
  return <>
    <span className="limit-interrupt-head">{head}</span>
    <span className="limit-interrupt-sub"><span>{limitNote}</span></span>
  </>;
}

function LinkedSystemBody({ body }: { body: string }) {
  const mount = useCallback((node: HTMLDivElement | null) => {
    if (node) mountRenderedMarkdown(node, plainTextHtml(body, { paths: false }));
  }, [body]);
  return <div className="sys-body" ref={mount} />;
}

export function SystemMessage({ label, body, at }: { label: string; body: string; at?: string }) {
  return <details className="sys-fold">
    <summary><span>{label}</span>{at && <span className="t">{at}</span>}</summary>
    <LinkedSystemBody body={body} />
  </details>;
}

export function TaskResult({ shape, label, title, note, at, logo, result, full, observe, open }: {
  shape: keyof typeof STILL_PATHS; label: string; title: string; note?: string; at?: string; logo?: HTMLElement | null;
  result: string; full: string; observe: (element: HTMLElement) => (() => void) | undefined; open?: () => void;
}) {
  const measure = useCallback((node: HTMLSpanElement | null) => {
    if (node) return observe(node);
  }, [observe]);
  return <>
    <details className="sys-fold">
      <summary aria-label={`${label}: ${title}`}>
        <span className="tn-verb">
          <span className={`state-mark ${shape}`} role="img" title={label} aria-label={label}>
            <svg viewBox="0 0 14 14" aria-hidden="true"><path d={STILL_PATHS[shape]} /></svg>
          </span>
        </span>
        {logo && <RoutingIcon node={logo} />}
        <span className="tn-title">{title}</span>
        {note && <span className="tn-note">· {note}</span>}
        <span className="tn-res" ref={measure}><span className="tc-go-slot" />{at && <span className="t">{at}</span>}</span>
        <svg className="tc-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2.5 7.5 6 4 9.5" /></svg>
      </summary>
      <LinkedSystemBody body={result} />
      <details className="tc-fold tc-json">
        <summary>{t('chat.sys.taskFull')}</summary>
        <LinkedSystemBody body={full} />
      </details>
    </details>
    {open && <OpenDelegate label={t('timeline.delegate.openChild')} open={open} />}
  </>;
}
