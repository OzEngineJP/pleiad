import { useLayoutEffect, useRef, type ComponentProps, type Ref, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Button } from '../components/Button';
import { ShownButton } from '../components/Shown';
import { RunningMark } from '../components/RunningMark';
import { KEY_LABELS } from '../../i18n.mjs';
import { EDIT_TEXT_PATH, PEN_PATH } from '../../resend-band.mjs';
import { t } from './history-text';

interface View {
  title: string;
  quote: string;
  lines: string[];
  hasDraft: boolean;
  sendLabel: string;
  sendAria: string;
  forkOnly: boolean;
  hasTail: boolean;
  /** その場で本文を直す（Channels の投稿の「編集」）。ボタンは［保存］だけ */
  save?: boolean;
  canSend: boolean;
  sending: 'send' | 'branch' | null;
  confirmation: { target: { time: string } } | null;
}

type Actions = {
  jump: () => void;
  cancel: () => void;
  send: () => void;
  branch: () => void;
  keep: () => void;
  switchTarget: () => void;
  key: (event: KeyboardEvent) => void;
};

function Glyph({ children }: { children: ReactNode }) {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true">{children}</svg>;
}

export function ResendNote({ view, actions }: { view: View; actions: Actions }) {
  const keep = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (view.confirmation) keep.current?.focus({ preventScroll: true });
  }, [view.confirmation]);
  return <div onKeyDown={event => { if (!view.sending) actions.key(event.nativeEvent); }}>
    <div className="en-1">
      {/* その場で直す帯は、メニューの「編集」と同じ文の行（web/icons.mjs の editTextIcon） */}
      <Glyph><path d={view.save ? EDIT_TEXT_PATH : PEN_PATH} /></Glyph>
      <b>{view.title}</b>
      <span className="q">{view.quote}</span>
      <span className="en-acts">
        <Button className="en-act" disabled={!!view.sending} onClick={actions.jump}>{t('chat.resend.jump')}</Button>
        <Button className="en-act" disabled={!!view.sending} onClick={actions.cancel}>{t('chat.resend.cancelEdit')}</Button>
      </span>
    </div>
    <div className="en-lines">
      {view.lines.map(line => <div key={line} className="en-2">{line}</div>)}
      {view.hasDraft && <div className="en-2 sub">{t('chat.resend.stashNote')}</div>}
    </div>
    <div className="en-confirm-slot">
      {view.confirmation && <div className="en-confirm" role="group" aria-label={t('chat.resend.switchGroup')}>
        <span>{t('chat.resend.switchAsk', { time: view.confirmation.target.time })}</span>
        <Button ref={keep} className="btn btn-quiet" onClick={actions.keep}>{t('chat.resend.switchKeep')}</Button>
        <Button className="btn btn-primary" onClick={actions.switchTarget}>{t('chat.resend.switchGo')}</Button>
      </div>}
    </div>
  </div>;
}

export function ResendActions({ view, actions, primary }: { view: View; actions: Actions; primary: Ref<HTMLButtonElement> }) {
  const branch = t('chat.resend.branch');
  return <>
    <ShownButton ref={view.forkOnly ? primary : undefined} className={view.forkOnly ? 'btn btn-primary' : 'btn btn-quiet'}
      aria-label={t('chat.resend.branchLabel')} aria-keyshortcuts="Control+Shift+Enter Meta+Shift+Enter"
      title={`${branch} (${KEY_LABELS.scheduleKeys})`} shown={!view.save && (view.forkOnly || view.hasTail)} kind="fast" disabled={!view.canSend}
      onClick={actions.branch}>
      {view.sending === 'branch' && <RunningMark />}
      <Glyph>
        <circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="9" r="2" />
        <path d="M6 7v10M18 11c0 4-6 3-12 6" />
      </Glyph>
      <span>{branch}</span>
    </ShownButton>
    <ShownButton ref={view.forkOnly ? undefined : primary} className="btn btn-primary" aria-label={view.sendAria}
      aria-keyshortcuts="Control+Enter Meta+Enter" title={`${view.sendLabel} (${KEY_LABELS.sendKeys})`}
      shown={!view.forkOnly} kind="fast" disabled={!view.canSend} onClick={actions.send}>
      {view.sending === 'send' && <RunningMark />}
      <Glyph><path d={view.save ? 'm5 12 4 4L19 6' : 'M21 3L10 14M21 3l-7 18-4-7-7-4z'} /></Glyph>
      <span>{view.sendLabel}</span>
    </ShownButton>
  </>;
}

export function presentResendBand(
  root: { render: (view: ReactNode) => void; unmount: () => void },
  note: HTMLElement,
  row: HTMLElement,
  actions: Actions,
) {
  let primary: HTMLButtonElement | null = null;
  const bindPrimary: ComponentProps<typeof Button>['ref'] = node => {
    primary = node;
    return () => { if (primary === node) primary = null; };
  };
  return {
    render(view: View) {
      flushSync(() => root.render(<>
        {createPortal(<ResendNote view={view} actions={actions} />, note)}
        {createPortal(<ResendActions view={view} actions={actions} primary={bindPrimary} />, row)}
      </>));
    },
    focus: () => primary?.focus({ preventScroll: true }),
    destroy: () => root.unmount(),
  };
}
