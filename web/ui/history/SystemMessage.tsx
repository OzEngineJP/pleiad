import { useCallback } from 'react';
import { mountRenderedMarkdown, plainTextHtml } from '../../render.mjs';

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

export function SystemMessage({ label, body, at }: { label: string; body: string; at?: string }) {
  const mount = useCallback((node: HTMLDivElement | null) => {
    if (node) mountRenderedMarkdown(node, plainTextHtml(body, { paths: false }));
  }, [body]);
  return <details className="sys-fold">
    <summary><span>{label}</span>{at && <span className="t">{at}</span>}</summary>
    <div className="sys-body" ref={mount} />
  </details>;
}
