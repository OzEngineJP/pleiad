// bot のページの畳んだ 1 行。details の 1 行: 左に ›、題、右に今の値。開くと中身（body）が出る。
import { useLayoutEffect, useRef } from 'react';

export type FoldRowApi = {
  el: HTMLDetailsElement | null;
  body: HTMLDivElement | null;
  setValue: (text: string | null | undefined) => void;
};

export function FoldRow({ id, title, ready }: { id?: string; title: string; ready: (api: FoldRowApi) => void }) {
  const root = useRef<HTMLDetailsElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const value = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    ready({
      el: root.current,
      body: body.current,
      setValue: (text) => { if (value.current) value.current.textContent = text ?? ''; },
    });
  }, [ready]);
  return <details ref={root} className="bp-frow" id={id}>
    <summary>
      <svg className="i bp-frow-cv" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
      <span className="bp-frow-t">{title}</span><span ref={value} className="bp-frow-v" />
    </summary>
    <div ref={body} className="bp-frow-body" />
  </details>;
}
