import { useLayoutEffect, useRef } from 'react';
import { renderMarkdown } from '../../../md-render.mjs';

export function SharedMarkdown({ source, translate }: { source: string; translate?: (key: string) => string }) {
  const mount = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = mount.current!;
    // The shared renderer escapes Markdown before producing the markup. React owns only the mount.
    const range = document.createRange();
    range.selectNodeContents(element);
    element.append(range.createContextualFragment(renderMarkdown(source, { t: translate, document: element.ownerDocument })));
    return () => { element.textContent = ''; };
  }, [source, translate]);
  return <div className="body wp-shared-markdown" ref={mount} />;
}
