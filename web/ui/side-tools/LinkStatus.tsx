import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';

type LinkStatusData = { label: string; url: string; bottom?: number };
type LinkStatusRoot = { render: (node: ReactNode) => void; unmount: () => void };

export function mountLinkStatus(root: LinkStatusRoot, host: HTMLElement) {
  let current: LinkStatusData | null = null;
  let visible = false;

  function render(data: LinkStatusData) {
    root.render(createPortal(
      <div className={visible ? 'url-status on' : 'url-status'} aria-hidden="true" style={{ bottom: data.bottom }}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5H5V6h5" /></svg>
        <span className="dest">{data.label}</span><span className="u">{data.url}</span>
      </div>, host,
    ));
  }

  return {
    show(data: LinkStatusData) {
      visible = true;
      current = data;
      render(data);
    },
    hide() {
      if (!visible || !current) return;
      visible = false;
      render(current);
    },
    dispose: () => root.unmount(),
  };
}
