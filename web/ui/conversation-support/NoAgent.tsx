import { useLayoutEffect, useRef } from 'react';
import { Button } from '../components/Button';

export type NoAgentView = {
  visible: boolean;
  leaving: boolean;
  checking: boolean;
  title: string;
  recheckLabel: string;
  recheck: () => void;
  renderAgentRows: (host: HTMLElement) => void;
};

export function NoAgent({ visible, checking, title, recheckLabel, recheck, renderAgentRows }: NoAgentView) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (visible && list.current) renderAgentRows(list.current); });
  if (!visible) return null;
  return <div className="setup-in">
      <div className="setup-h" role="status">{title}</div>
      <div className="alist" role="list" ref={list} />
      <div className="recheck"><Button className="btn" aria-busy={checking} onClick={recheck}>
        {checking && <span className="run" aria-hidden="true"><svg viewBox="0 0 14 14">
          <path d="M7 2 A5 5 0 1 1 2 7" />
        </svg></span>}{recheckLabel}
      </Button></div>
  </div>;
}
