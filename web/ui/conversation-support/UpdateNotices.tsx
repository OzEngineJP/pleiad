import { Button } from '../components/Button';
import { Shown, ShownButton } from '../components/Shown';
import { useShownMotion } from '../components/useShownMotion';
import { UpdateStops } from '../frame/icons';

export type UpdateNoticesProps = {
  notice: { visible: boolean; text: string; notesLabel: string; dismissLabel: string };
  /** stops は、今更新すると引き継げない会話が動いているときの説明（無ければ空）。文字は出さず、印の title と aria-label にだけ置く */
  prompt: { visible: boolean; text: string; stage: string; progress: number | null; progressing: boolean; applying: boolean; stops: string; viewLabel: string; laterLabel: string };
  onNotes: () => void; onDismiss: () => void; onView: () => void; onLater: () => void;
};

export function UpdateNotices({ notice, prompt, onNotes, onDismiss, onView, onLater }: UpdateNoticesProps) {
  const progressRef = useShownMotion<HTMLProgressElement>(prompt.progressing, { kind: 'fast' });
  return <>
    <Shown className="update-notice" id="updateNotice" shown={notice.visible}>
      <span id="updateNoticeText">{notice.text}</span>
      <Button id="viewUpdateNotes" className="btn" onClick={onNotes}>{notice.notesLabel}</Button>
      <Button id="dismissUpdateNotice" className="btn btn-icon dialog-close dialog-close-corner" aria-label={notice.dismissLabel} title={notice.dismissLabel} onClick={onDismiss}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </Button>
    </Shown>
    <Shown className="update-notice" id="updatePrompt" shown={prompt.visible}>
      <div className="update-line">
        <span id="updatePromptText" role="status" aria-live="polite">{prompt.text}</span>
        <UpdateStops id="updatePromptStops" label={prompt.stops} />
      </div>
      <progress id="updatePromptProgress" max={100} value={prompt.progress ?? undefined} ref={progressRef} aria-label={prompt.stage} />
      <ShownButton id="viewAvailableUpdate" className="btn" shown={!prompt.applying} kind="fast" onClick={onView}>{prompt.viewLabel}</ShownButton>
      <ShownButton id="deferUpdate" className="btn" shown={!prompt.progressing} kind="fast" onClick={onLater}>{prompt.laterLabel}</ShownButton>
    </Shown>
  </>;
}
