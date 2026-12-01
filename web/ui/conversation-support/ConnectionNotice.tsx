import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from 'zustand';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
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
  checking?: boolean;
  /** 押す前に確かめたい操作（クラウドのホストの確認）。出ている間は確認のダイアログを開く */
  dialog?: { title: string; text: string; yes: string; no: string; error?: string };
};

export type ConnectionNoticeProps = {
  store: ReturnType<typeof createUiStore>;
  noteHost: HTMLElement;
  sideHost: HTMLElement;
  liveHost: HTMLElement;
  recheck: () => void;
  leave: () => void;
  /** 案内のボタン・確認のダイアログが押された（view.action を渡す） */
  act: (action: string) => void;
};

export function ConnectionNotice({ store, noteHost, sideHost, liveHost, recheck, leave, act }: ConnectionNoticeProps) {
  const view = useStore(store, state => state.connectionNotice);
  const announcement = useStore(store, state => state.connectionAnnouncement);
  const note = useRef<HTMLDivElement>(null);
  const turnFocus = useRef(false);
  const action = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  // 確認のダイアログは、出た案内ごとに 1 回自動で開く。閉じたら入力欄の上のボタンから開き直せる
  const dialog = view.kind === 'host' ? view.dialog : undefined;
  const dialogKey = dialog ? view.id ?? '' : '';
  const [closedKey, setClosedKey] = useState('');
  useEffect(() => { if (!dialog) setClosedKey(''); }, [dialog]);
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
    : view.kind === 'host' ? () => (dialog ? setClosedKey('') : act(view.action ?? ''))
      : leave;
  return <>
    {createPortal(<div className="conn-lost" id="connLost" hidden={!view.side}
      data-kind={view.kind === 'lost' || view.kind === 'wait' || !view.side ? undefined : view.kind}>{view.side}</div>, sideHost)}
    {createPortal(<div ref={note} className="conn-note" id="connNote" hidden={view.kind === 'hidden'}
      data-kind={view.kind === 'hidden' ? undefined : view.kind} tabIndex={-1}>
      {detailed ? <>
        <div><b>{view.title}</b><div>{view.text}</div>
          {view.kind === 'stale' && <div className="conn-result" hidden={!view.result}>{view.result}</div>}
        </div>
        {view.actionLabel && <Button ref={action} className="btn" aria-disabled={view.kind === 'stale' ? Boolean(view.checking) : undefined}
          onClick={press}>{view.actionLabel}</Button>}
      </> : <>
        {(view.kind === 'lost' || view.kind === 'wait') && <RunningMark />}
        <span>{view.kind === 'paused' ? view.title : view.text}</span>
      </>}
    </div>, noteHost)}
    {createPortal(<div className="visually-hidden" id="connLive" role="status">{announcement}</div>, liveHost)}
    {dialog && closedKey !== dialogKey && <Dialog className="conn-dialog" label={dialog.title} opener={() => action.current}
      initialFocus={confirm} onClose={() => setClosedKey(dialogKey)}>
      <div className="conn-dialog-in">
        <div className="cl-handle" />
        <h3>{dialog.title}</h3>
        <p>{dialog.text}</p>
        {dialog.error && <p className="conn-dialog-error" role="alert">{dialog.error}</p>}
        <div className="conn-dialog-actions">
          <Button className="btn btn-quiet" onClick={() => setClosedKey(dialogKey)}>{dialog.no}</Button>
          <Button ref={confirm} className="btn btn-primary" onClick={() => act(view.action ?? '')}>{dialog.yes}</Button>
        </div>
      </div>
    </Dialog>}
  </>;
}
