import { createPortal, flushSync } from 'react-dom';
import { Button } from '../components/Button';
import type { SurfaceRoot } from '../components/MessageOverlays';
import { useRef, type ReactNode } from 'react';
import { useShownMotion } from '../components/useShownMotion';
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

function CallButton({ hidden, on, time, label, onClick }: { hidden: boolean; on: boolean; time: string; label: string; onClick: () => void }) {
  const ref = useShownMotion<HTMLButtonElement>(!hidden);
  return <Button className={`btn vc-call${on ? ' on' : ''}`} ref={ref} title={label} aria-label={label} onClick={onClick}>
    <span className="vc-ci"><Icon><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z" /></Icon></span>
    <span className="vc-tm">{on ? time : ''}</span>
  </Button>;
}

/** 通話の案内の中の小さなボタン（出す・隠すに動きを付ける） */
function NoteButton({ shown, onClick, children }: { shown: boolean; onClick?: () => void; children: ReactNode }) {
  const ref = useShownMotion<HTMLButtonElement>(shown, { kind: 'fast' });
  return <Button className="vc-nb" ref={ref} onClick={onClick}>{children}</Button>;
}

function ReadingHint({ reading, labels, stop, resume }: { reading: Hint | null; labels: Labels; stop: () => void; resume: () => void }) {
  const ref = useShownMotion<HTMLDivElement>(Boolean(reading));
  const stopRef = useShownMotion<HTMLButtonElement>(reading?.mode === 'reading', { kind: 'fast' });
  const resumeRef = useShownMotion<HTMLButtonElement>(reading?.mode === 'cut', { kind: 'fast' });
  // 隠れる動きの間は、消える前の中身を見せたままにする（空の枠が薄くなるのを避ける）
  const last = useRef(reading);
  if (reading) last.current = reading;
  const shown = reading ?? last.current;
  return <div className="vc-hint" ref={ref} data-mode={shown?.mode}>
    <Speaker waves={1} className="i s" /><Speaker muted className="i s off" /><span>{shown?.text}</span>
    <Button className="btn" ref={stopRef} onClick={stop}>{labels.stop}</Button>
    <Button className="btn" ref={resumeRef} onClick={resume}>{labels.resume}</Button>
  </div>;
}

function JumpButton({ direction, label, onClick }: { direction: string | null; label: string; onClick: () => void }) {
  const ref = useShownMotion<HTMLButtonElement>(Boolean(direction), { kind: 'fast' });
  const last = useRef(direction);
  if (direction) last.current = direction;
  return <Button className="vc-jump" ref={ref} aria-label={label} onClick={onClick}>
    <span>{label}</span><span className="vc-ja">{(direction ?? last.current) === 'above' ? '↑' : '↓'}</span>
  </Button>;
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

export function mountVoiceControls(root: SurfaceRoot, slot: Slot, actions: Actions, labels: Labels) {
  const makeSlot = () => {
    const element = slot.header.ownerDocument.createElement('div');
    element.className = 'vc-slot';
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
      {createPortal(<CallButton hidden={callHidden} on={on} time={time} label={callLabel} onClick={actions.call} />, header)}
      {createPortal(<>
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
            <NoteButton shown={Boolean(account)} onClick={account ?? undefined}>{labels.account}</NoteButton>
            <NoteButton shown={Boolean(notice?.settings)} onClick={actions.settings}>{labels.settings}</NoteButton>
          </span>
          <Button className="vc-nx" title={labels.close} aria-label={labels.close} onClick={actions.close}><Icon><path d="M6 6l12 12M18 6L6 18" /></Icon></Button>
        </div></div>
      </div>, note)}
      {createPortal(<ReadingHint reading={reading} labels={labels} stop={actions.stop} resume={actions.resume} />, hint)}
      {createPortal(<JumpButton direction={direction} label={labels.jump} onClick={actions.jump} />, jump)}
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
