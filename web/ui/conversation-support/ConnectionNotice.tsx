import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from 'zustand';
import { Button } from '../components/Button';
import { RunningMark } from '../components/RunningMark';
import { Shown } from '../components/Shown';
import { useShownMotion } from '../components/useShownMotion';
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
  secondaryLabel?: string;
  sendBlocked?: boolean;
  action?: string;
  checking?: boolean;
};

const hidden: ConnectionView = { kind: 'hidden' };

export type ConnectionNoticeProps = {
  store: ReturnType<typeof createUiStore>;
  noteHost: HTMLElement;
  fallback?: ConnectionView;
  sideHost?: HTMLElement;
  liveHost?: HTMLElement;
  recheck: () => void;
  leave: () => void;
  /** 案内のボタンが押された（view.action を渡す） */
  act: (action: string) => void;
};

function ConnectionResult({ result }: { result?: string }) {
  return <Shown className="conn-result" shown={Boolean(result)} kind="fast">{result}</Shown>;
}

export function ConnectionNotice({ store, noteHost, sideHost, liveHost, recheck, leave, act, fallback }: ConnectionNoticeProps) {
  const current = useStore(store, state => state.connectionNotice);
  const view = sideHost || current.sendBlocked ? current : fallback ?? hidden;
  const announcement = useStore(store, state => state.connectionAnnouncement);
  const note = useShownMotion<HTMLDivElement>(view.kind !== 'hidden');
  // 隠れる動きの間は、消える前の中身を見せたままにする（空の枠が薄くなるのを避ける）
  const lastNote = useRef(view);
  const lastSide = useRef(view.side ?? '');
  if (view.kind !== 'hidden') lastNote.current = view;
  if (view.side) lastSide.current = view.side;
  const body = view.kind === 'hidden' ? lastNote.current : view;
  const sideText = view.side || lastSide.current;
  const turnFocus = useRef(false);
  const action = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (view.kind === 'lost' && turnFocus.current) note.current?.focus({ preventScroll: true });
    if (view.kind !== 'stale') turnFocus.current = false;
  }, [view.kind, note]);
  function checkAgain() {
    const button = action.current;
    turnFocus.current = Boolean(button && button === button.ownerDocument.activeElement);
    recheck();
  }
  const detailed = body.kind === 'stale' || body.kind === 'stop' || body.kind === 'host';
  const press = body.kind === 'stale' ? checkAgain
    : body.kind === 'host' ? () => act(body.action ?? '')
      : leave;
  return <>
    {sideHost && createPortal(<Shown className="conn-lost" id="connLost" shown={Boolean(view.side)}
      data-kind={view.kind === 'lost' || view.kind === 'wait' || !view.side ? undefined : view.kind}>{sideText}</Shown>, sideHost)}
    {createPortal(<div ref={note} className="conn-note" id={sideHost ? 'connNote' : undefined}
      data-kind={body.kind === 'hidden' ? undefined : body.kind}
      data-notice={body.kind === 'host' && body.id ? body.id : undefined} tabIndex={-1}>
      {detailed ? <>
        <div><b>{body.title}</b><div>{body.text}</div>
          {body.kind === 'stale' && <ConnectionResult result={body.result} />}
        </div>
        {body.actionLabel && <Button ref={action} className="btn" aria-disabled={body.kind === 'stale' ? Boolean(body.checking) : undefined}
          onClick={press}>{body.actionLabel}</Button>}
        {body.secondaryLabel && <Button className="btn" onClick={() => act('secondary')}>{body.secondaryLabel}</Button>}
      </> : <>
        {(body.kind === 'lost' || body.kind === 'wait') && <RunningMark />}
        <span>{body.kind === 'paused' ? body.title : body.text}</span>
      </>}
    </div>, noteHost)}
    {liveHost && createPortal(<div className="visually-hidden" id="connLive" role="status">{announcement}</div>, liveHost)}
  </>;
}
