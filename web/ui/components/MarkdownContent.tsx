import { useLayoutEffect, useRef } from 'react';
import { renderMarkdown } from '../../md-render.mjs';

export function MarkdownContent({ className, source, translate }: {
  className: string;
  source: string;
  translate?: (key: string) => string;
}) {
  const mount = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = mount.current!;
    const range = element.ownerDocument.createRange();
    range.selectNodeContents(element);
    const html = renderMarkdown(source, { t: translate, document: element.ownerDocument });
    element.append(range.createContextualFragment(html));
    return () => { element.textContent = ''; };
  }, [source, translate]);
  return <div className={className} ref={mount} />;
}
