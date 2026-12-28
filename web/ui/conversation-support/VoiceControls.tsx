import '../components/recording.css';
import { HostUpdateNotice } from '../call/parts';
import { createPortal, flushSync } from 'react-dom';
import { Button } from '../components/Button';
import type { SurfaceRoot } from '../components/MessageOverlays';
import { useRef, type ReactNode } from 'react';
import { Shown, ShownButton } from '../components/Shown';
import { ARC_PATH } from '../../run-arc-path.mjs';
import { MIC_OFF_PATHS, PHONE_PATH } from '../../voice/view.mjs';
import { shortcutAria } from '../../keyboard.mjs';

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
  update?: boolean; callHidden: boolean; callLabel: string; on: boolean; time: string;
  micState: string; micLabel: string; speakerMuted: boolean; speakerLabel: string;
};
type Note = { text: string; settings: boolean; account: (() => void) | null };
type Hint = { mode: string; text: string };

function Icon({ children, className = 'i' }: { children: ReactNode; className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true">{children}</svg>;
}

/** 頭の電話のボタン（チャットの通話とチャンネルの通話で同じ部品） */
export function CallButton({ hidden = false, on, time, label, onClick }: { hidden?: boolean; on: boolean; time: string; label: string; onClick: () => void }) {
  return <ShownButton className={`btn vc-call${on ? ' on' : ''}`} shown={!hidden} title={label} aria-label={label} onClick={onClick}>
    <span className="vc-ci"><Icon><path d={PHONE_PATH} /></Icon></span>
    <span className="vc-tm">{on ? time : ''}</span>
  </ShownButton>;
}

/** 通話の案内の中の小さなボタン（出す・隠すに動きを付ける） */
function NoteButton({ shown, onClick, children }: { shown: boolean; onClick?: () => void; children: ReactNode }) {
  return <ShownButton className="vc-nb" shown={shown} kind="fast" onClick={onClick}>{children}</ShownButton>;
}

function ReadingHint({ reading, labels, stop, resume }: { reading: Hint | null; labels: Labels; stop: () => void; resume: () => void }) {
  // 隠れる動きの間は、消える前の中身を見せたままにする（空の枠が薄くなるのを避ける）
  const last = useRef(reading);
  if (reading) last.current = reading;
  const shown = reading ?? last.current;
  return <Shown className="vc-hint" shown={Boolean(reading)} data-mode={shown?.mode}>
    <Speaker waves={1} className="i s" /><Speaker muted className="i s off" /><span>{shown?.text}</span>
    <ShownButton className="btn" shown={reading?.mode === 'reading'} kind="fast" onClick={stop}>{labels.stop}</ShownButton>
    <ShownButton className="btn" shown={reading?.mode === 'cut'} kind="fast" onClick={resume}>{labels.resume}</ShownButton>
  </Shown>;
}

function JumpButton({ direction, label, onClick }: { direction: string | null; label: string; onClick: () => void }) {
  const last = useRef(direction);
  if (direction) last.current = direction;
  return <ShownButton className="vc-jump" shown={Boolean(direction)} kind="fast" aria-label={label} onClick={onClick}>
    <span>{label}</span><span className="vc-ja">{(direction ?? last.current) === 'above' ? '↑' : '↓'}</span>
  </ShownButton>;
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

function voiceSlot(owner: Element) {
  const element = owner.ownerDocument.createElement('div');
  element.className = 'vc-slot';
  return element;
}

type DictationState = { phase: string; note: string; time: string; level: number; undo?: boolean };
type DictationLabels = Record<'start' | 'stop' | 'cancel' | 'close' | 'finishing' | 'undo', string>;

export function mountDictation(root: SurfaceRoot, slot: Slot['composer'], actions: Record<'toggle' | 'cancel' | 'close' | 'undo', () => void>, labels: DictationLabels) {
  const note = voiceSlot(slot.below);
  note.classList.add('dic-note');
  slot.below.after(note);
  const cross = <Icon><path d="M6 6l12 12M18 6L6 18" /></Icon>;
  return {
    paint({ phase, note: text, time, level, undo }: DictationState) {
      const finishing = phase === 'finishing';
      flushSync(() => root.render(<>
        {createPortal(phase === 'hidden' ? null : phase === 'idle' || phase === 'starting'
          ? <>
            {undo ? <Button className="btn btn-icon dic-undo" aria-label={labels.undo} title={labels.undo} onMouseDown={e => e.preventDefault()} onClick={actions.undo}>
              <Icon><path d="M9 14L4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></Icon>
            </Button> : null}
            <Button className="btn btn-icon dic" aria-label={labels.start} title={labels.start} aria-keyshortcuts={shortcutAria('Space', { shift: true })} aria-pressed={phase === 'starting'} onMouseDown={e => e.preventDefault()} onClick={actions.toggle}>
              <Microphone muted={false} />
              {phase === 'starting' && <svg className="vc-mring" viewBox="0 0 32 32" aria-hidden="true"><circle className="vc-rs" cx="16" cy="16" r="14" /></svg>}
            </Button>
          </>
          : <>
            <Button className="btn btn-icon dic-x" title={labels.cancel} aria-label={labels.cancel} onClick={actions.cancel}>{cross}</Button>
            <Button className="btn btn-quiet dic-rec" aria-pressed={!finishing} aria-disabled={finishing} aria-busy={finishing} title={finishing ? undefined : labels.stop} aria-label={finishing ? labels.finishing : labels.stop} onClick={actions.toggle}>
              {finishing ? <svg className="dic-arc" viewBox="0 0 14 14" aria-hidden="true"><path d={ARC_PATH} /></svg> : <span className="nt-dot"><i className="nt-fill" style={{ '--lvl': level } as React.CSSProperties} /><Microphone muted={false} /></span>}
              <span className="nt-tm">{time}</span>
            </Button>
          </>, slot.row)}
        {text && createPortal(<div className="vc-notew on"><div><div className="vc-note show" role="status">
          <Icon><path d="M12 3l10 18H2zM12 10v5M12 18v.01" /></Icon>
          <span className="vc-nt">{text}</span>
          <Button className="vc-nx" aria-label={labels.close} title={labels.close} onClick={actions.close}>{cross}</Button>
        </div></div></div>, note)}
      </>));
    },
    destroy() { root.unmount(); note.remove(); },
  };
}

export function mountVoiceControls(root: SurfaceRoot, slot: Slot, actions: Actions, labels: Labels) {
  const makeSlot = () => voiceSlot(slot.header);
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
      {createPortal(controls.update ? <HostUpdateNotice /> : <CallButton hidden={callHidden} on={on} time={time} label={callLabel} onClick={actions.call} />, header)}
      {createPortal(<>
        {/* 入力欄に通話を始めるボタンは置かない（2026-12-09 に丸い入力欄から外した）。始めるのは頭の行の通話か ⋮ のメニュー */}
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
