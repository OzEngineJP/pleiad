import { Button } from '../components/Button';
import { useShownMotion } from '../components/useShownMotion';
import { UpdateStops } from '../frame/icons';

export type UpdateNoticesProps = {
  notice: { visible: boolean; text: string; notesLabel: string; dismissLabel: string };
  /** stops は、今更新すると引き継げない会話が動いているときの説明（無ければ空）。文字は出さず、印の title と aria-label にだけ置く */
  prompt: { visible: boolean; text: string; stage: string; progress: number | null; progressing: boolean; applying: boolean; stops: string; viewLabel: string; laterLabel: string };
  onNotes: () => void; onDismiss: () => void; onView: () => void; onLater: () => void;
};

export function UpdateNotices({ notice, prompt, onNotes, onDismiss, onView, onLater }: UpdateNoticesProps) {
  const noticeRef = useShownMotion<HTMLDivElement>(notice.visible);
  const promptRef = useShownMotion<HTMLDivElement>(prompt.visible);
  const progressRef = useShownMotion<HTMLProgressElement>(prompt.progressing, { kind: 'fast' });
  const viewRef = useShownMotion<HTMLButtonElement>(!prompt.applying, { kind: 'fast' });
  const laterRef = useShownMotion<HTMLButtonElement>(!prompt.progressing, { kind: 'fast' });
  return <>
    <div className="update-notice" id="updateNotice" ref={noticeRef}>
      <span id="updateNoticeText">{notice.text}</span>
      <Button id="viewUpdateNotes" className="btn" onClick={onNotes}>{notice.notesLabel}</Button>
      <Button id="dismissUpdateNotice" className="btn" onClick={onDismiss}>{notice.dismissLabel}</Button>
    </div>
    <div className="update-notice" id="updatePrompt" ref={promptRef}>
      <div className="update-line">
        <span id="updatePromptText" role="status" aria-live="polite">{prompt.text}</span>
        <UpdateStops id="updatePromptStops" label={prompt.stops} />
      </div>
      <progress id="updatePromptProgress" max={100} value={prompt.progress ?? undefined} ref={progressRef} aria-label={prompt.stage} />
      <Button id="viewAvailableUpdate" className="btn" ref={viewRef} onClick={onView}>{prompt.viewLabel}</Button>
      <Button id="deferUpdate" className="btn" ref={laterRef} onClick={onLater}>{prompt.laterLabel}</Button>
    </div>
  </>;
}
