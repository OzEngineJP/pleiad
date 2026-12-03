import { useCallback } from 'react';
import { mountRenderedMarkdown, plainTextHtml } from '../../render.mjs';

export function SystemMessage({ label, body, at }: { label: string; body: string; at?: string }) {
  const mount = useCallback((node: HTMLDivElement | null) => {
    if (node) mountRenderedMarkdown(node, plainTextHtml(body, { paths: false }));
  }, [body]);
  return <details className="sys-fold">
    <summary><span>{label}</span>{at && <span className="t">{at}</span>}</summary>
    <div className="sys-body" ref={mount} />
  </details>;
}
