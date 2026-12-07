import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from 'zustand';
import { Button } from '../components/Button';
import { RunningMark } from '../components/RunningMark';
import type { createUiStore } from '../data/ui-store.mjs';

export type ConnectionView = {
  // wait: ホストにつなぐ前に待っている（起動中・確認中）。host: つなぐ前に止まっている（理由と次の一手）
  kind: 'hidden' | 'lost' | 'done' | 'stale' | 'paused' | 'stop' | 'wait' | 'host';
  id?: string;
  title?: string;
  text?: string;
  side?: string;
  result?: string;
  actionLabel?: string;
  action?: string;
  choices?: { id: string; name?: string }[];
  checking?: boolean;
};

export type ConnectionNoticeProps = {
  store: ReturnType<typeof createUiStore>;
  noteHost: HTMLElement;
  sideHost: HTMLElement;
  liveHost: HTMLElement;
  recheck: () => void;
  leave: () => void;
  /** 案内のボタンが押された（view.action を渡す） */
  act: (action: string) => void;
};

export function ConnectionNotice({ store, noteHost, sideHost, liveHost, recheck, leave, act }: ConnectionNoticeProps) {
  const view = useStore(store, state => state.connectionNotice);
  const announcement = useStore(store, state => state.connectionAnnouncement);
  const note = useRef<HTMLDivElement>(null);
  const turnFocus = useRef(false);
  const action = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (view.kind === 'lost' && turnFocus.current) note.current?.focus({ preventScroll: true });
    if (view.kind !== 'stale') turnFocus.current = false;
  }, [view.kind]);
  function checkAgain() {
    const button = action.current;
    turnFocus.current = Boolean(button && button === button.ownerDocument.activeElement);
    recheck();
  }
  const detailed = view.kind === 'stale' || view.kind === 'stop' || view.kind === 'host';
  const press = view.kind === 'stale' ? checkAgain
    : view.kind === 'host' ? () => act(view.action ?? '')
      : leave;
  return <>
    {createPortal(<div className="conn-lost" id="connLost" hidden={!view.side}
      data-kind={view.kind === 'lost' || view.kind === 'wait' || !view.side ? undefined : view.kind}>{view.side}</div>, sideHost)}
    {createPortal(<div ref={note} className="conn-note" id="connNote" hidden={view.kind === 'hidden'}
      data-kind={view.kind === 'hidden' ? undefined : view.kind}
      data-notice={view.kind === 'host' && view.id ? view.id : undefined} tabIndex={-1}>
      {detailed ? <>
        <div><b>{view.title}</b><div>{view.text}</div>
          {view.kind === 'stale' && <div className="conn-result" hidden={!view.result}>{view.result}</div>}
        </div>
        {view.actionLabel && <Button ref={action} className="btn" aria-disabled={view.kind === 'stale' ? Boolean(view.checking) : undefined}
          onClick={press}>{view.actionLabel}</Button>}
        {view.choices?.map(choice => <Button key={choice.id} className="btn" onClick={() => act(`pc:${choice.id}`)}>{choice.name || choice.id}</Button>)}
      </> : <>
        {(view.kind === 'lost' || view.kind === 'wait') && <RunningMark />}
        <span>{view.kind === 'paused' ? view.title : view.text}</span>
      </>}
    </div>, noteHost)}
    {createPortal(<div className="visually-hidden" id="connLive" role="status">{announcement}</div>, liveHost)}
  </>;
}
