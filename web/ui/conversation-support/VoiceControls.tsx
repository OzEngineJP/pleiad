import { createPortal, flushSync } from 'react-dom';
import { Button } from '../components/Button';
import type { SurfaceRoot } from '../components/MessageOverlays';
import type { ReactNode } from 'react';
import { MIC_OFF_PATHS } from '../../voice/view.mjs';

type Slot = {
  header: HTMLElement;
  headerBefore?: HTMLElement;
  composer: { row: HTMLElement; before: HTMLElement; below: HTMLElement };
  overlay: HTMLElement;
  tail: { place: (node: HTMLElement) => void };
  follow: () => void;
};
type Actions = Record<'call' | 'mic' | 'speaker' | 'settings' | 'close' | 'stop' | 'resume' | 'jump', () => void>;
type Labels = Record<'call' | 'settings' | 'account' | 'close' | 'stop' | 'resume' | 'jump', string>;
type Controls = {
  callHidden: boolean; callLabel: string; on: boolean; time: string;
  micState: string; micLabel: string; speakerMuted: boolean; speakerLabel: string;
};
type Note = { text: string; settings: boolean; account: (() => void) | null };
type Hint = { mode: string; text: string };

function Icon({ children, className = 'i' }: { children: ReactNode; className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true">{children}</svg>;
}

function Speaker({ muted, waves = 3, className }: { muted?: boolean; waves?: number; className?: string }) {
  return <Icon className={className}>
    <path d="M4 9v6h4l5 4V5L8 9z" />
    {muted ? <path d="M17 9l5 6M22 9l-5 6" /> : waves === 1 ? <path d="M16.5 8.5a5 5 0 0 1 0 7" /> : <>
      <path className="a1" d="M16 9.5a3.5 3.5 0 0 1 0 5" />
      <path className="a2" d="M18.5 7a7 7 0 0 1 0 10" />
      <path className="a3" d="M21 4.5a10.5 10.5 0 0 1 0 15" />
    </>}
  </Icon>;
}

function Microphone({ muted }: { muted: boolean }) {
  return <Icon>{muted ? MIC_OFF_PATHS.map(d => <path key={d} d={d} />) : <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>}</Icon>;
}

const PHONE_PATH = 'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z';

export function mountVoiceControls(root: SurfaceRoot, slot: Slot, actions: Actions, labels: Labels) {
  const makeSlot = () => {
    const element = slot.header.ownerDocument.createElement('div');
    element.style.display = 'contents';
    return element;
  };
  const header = makeSlot(), composer = makeSlot(), note = makeSlot(), hint = makeSlot(), jump = makeSlot();
  slot.header.insertBefore(header, slot.headerBefore ?? slot.header.firstChild);
  slot.composer.row.insertBefore(composer, slot.composer.before);
  slot.composer.below.after(note);
  slot.overlay.append(jump);
  let controls: Controls = { callHidden: true, callLabel: labels.call, on: false, time: '',
    micState: 'off', micLabel: labels.call, speakerMuted: false, speakerLabel: '' };
  let notice: Note | null = null, noteVisible = false, reading: Hint | null = null, direction: string | null = null;
  function render() {
    const { callHidden, callLabel, on, time, micState, micLabel, speakerMuted, speakerLabel } = controls;
    const micPressed = micState === 'off' || micState === 'denied' ? undefined : micState === 'muted';
    const account = notice?.account;
    flushSync(() => root.render(<>
      {createPortal(<Button className={`btn vc-call${on ? ' on' : ''}`} hidden={callHidden} title={callLabel} aria-label={callLabel} onClick={actions.call}>
        <span className="vc-ci"><Icon><path d={PHONE_PATH} /></Icon></span>
        <span className="vc-tm">{on ? time : ''}</span>
      </Button>, header)}
      {createPortal(<>
        {/* スマホの丸い入力欄の右端の通話（web/composer/pill.mjs。広がると送信に替わる）。通話中は頭の行の時間の札で切る */}
        <Button className="btn btn-icon vc-pillcall" hidden={callHidden || on} title={callLabel} aria-label={callLabel} onClick={actions.call}>
          <Icon><path d={PHONE_PATH} /></Icon>
        </Button>
        <Button className="vc-btn vc-spk vc-callonly" aria-pressed={speakerMuted} aria-label={speakerLabel} title={speakerLabel} onClick={actions.speaker}><Speaker muted={speakerMuted} /></Button>
        <span className="vc-micwrap vc-callonly" data-ms={micState}>
          <Button className="vc-btn vc-mic" aria-pressed={micPressed} aria-label={micLabel} title={micLabel} onClick={actions.mic}>
            <i className="vc-mfill" />
            <svg className="vc-mring" viewBox="0 0 32 32" aria-hidden="true"><circle className="vc-rb" cx="16" cy="16" r="14" /><circle className="vc-rs" cx="16" cy="16" r="14" /></svg>
            <span className="vc-mico"><Microphone muted={micState === 'muted' || micState === 'denied'} /></span>
            <span className="vc-mbang" aria-hidden="true">!</span>
          </Button>
        </span>
      </>, composer)}
      {createPortal(<div className={`vc-notew${noteVisible ? ' on' : ''}`} aria-hidden={noteVisible ? undefined : true}>
        <div><div className={`vc-note${noteVisible ? ' show' : ''}`} role="status">
          <Icon><path d="M12 3l10 18H2z" /><path d="M12 10v5M12 18v.01" /></Icon>
          <span className="vc-nt">{notice?.text}{(account || notice?.settings) && ' '}
            <Button className="vc-nb" hidden={!account} onClick={account ?? undefined}>{labels.account}</Button>
            <Button className="vc-nb" hidden={!notice?.settings} onClick={actions.settings}>{labels.settings}</Button>
          </span>
          <Button className="vc-nx" title={labels.close} aria-label={labels.close} onClick={actions.close}><Icon><path d="M6 6l12 12M18 6L6 18" /></Icon></Button>
        </div></div>
      </div>, note)}
      {createPortal(<div className="vc-hint" hidden={!reading} data-mode={reading?.mode}>
        <Speaker waves={1} className="i s" /><Speaker muted className="i s off" /><span>{reading?.text}</span>
        <Button className="btn" hidden={reading?.mode !== 'reading'} onClick={actions.stop}>{labels.stop}</Button>
        <Button className="btn" hidden={reading?.mode !== 'cut'} onClick={actions.resume}>{labels.resume}</Button>
      </div>, hint)}
      {createPortal(<Button className="vc-jump" hidden={!direction} aria-label={labels.jump} onClick={actions.jump}>
        <span>{labels.jump}</span><span className="vc-ja">{direction === 'above' ? '↑' : '↓'}</span>
      </Button>, jump)}
    </>));
  }
  return {
    paint(next: Controls, nextHint: Hint | null) {
      const hintSame = nextHint?.mode === reading?.mode && nextHint?.text === reading?.text;
      if (hintSame && Object.keys(next).every(key => next[key as keyof Controls] === controls[key as keyof Controls])) return;
      const showHint = !reading && nextHint;
      controls = next;
      reading = nextHint;
      if (showHint) slot.tail.place(hint);
      render();
      if (showHint) slot.follow();
    },
    showNote(next: Note) { notice = next; noteVisible = true; render(); },
    hideNote() { if (noteVisible) { noteVisible = false; render(); } },
    showJump(next: string | null) { if (direction !== next) { direction = next; render(); } },
    destroy() { root.unmount(); for (const element of [header, composer, note, hint, jump]) element.remove(); },
  };
}
