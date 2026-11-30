import { useLayoutEffect, useRef } from 'react';
import { renderMarkdown } from '../../../render.mjs';

export function sharedMermaidAvailable() {
  return typeof customElements !== 'undefined' && Boolean(customElements.get('md-mermaid'));
}

export function SharedMarkdown({ source }: { source: string }) {
  const mount = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = mount.current!;
    // The shared renderer escapes Markdown before producing the markup. React owns only the mount.
    const range = document.createRange();
    range.selectNodeContents(element);
    element.append(range.createContextualFragment(renderMarkdown(source)));
    return () => { element.textContent = ''; };
  }, [source]);
  return <div className="body wp-shared-markdown" ref={mount} />;
}
