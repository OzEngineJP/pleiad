import { useStore } from 'zustand';
import { Button } from '../components/Button';
import { useShownMotion } from '../components/useShownMotion';
import type { createUiStore } from '../data/ui-store.mjs';

export type ResumeStripProps = {
  store: ReturnType<typeof createUiStore>;
  resumeLabel: string;
  closeLabel: string;
  resume: () => void;
  dismiss: () => void;
};

export function ResumeStrip({ store, resumeLabel, closeLabel, resume, dismiss }: ResumeStripProps) {
  const strip = useStore(store, state => state.resumeStrip);
  const stripRef = useShownMotion<HTMLDivElement>(Boolean(strip.visible));
  const resumeRef = useShownMotion<HTMLButtonElement>(Boolean(strip.canResume));
  return <div id="resumeStrip" className={`side-undo resume-strip${strip.failed ? ' failed' : ''}`}
    role="status" ref={stripRef}>
    <span className="side-undo-text" id="resumeStripText">{strip.text}</span>
    <Button className="btn" id="resumeAll" ref={resumeRef} disabled={strip.busy} onClick={resume}>{resumeLabel}</Button>
    <Button className="btn btn-icon side-undo-close" id="closeResumeStrip" title={closeLabel} aria-label={closeLabel} onClick={dismiss}>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
    </Button>
  </div>;
}
