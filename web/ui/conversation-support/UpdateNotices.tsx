import { Button } from '../components/Button';

export type UpdateNoticesProps = {
  notice: { visible: boolean; text: string; notesLabel: string; dismissLabel: string };
  prompt: { visible: boolean; text: string; stage: string; progress: number | null; progressing: boolean; applying: boolean; viewLabel: string; laterLabel: string };
  onNotes: () => void; onDismiss: () => void; onView: () => void; onLater: () => void;
};

export function UpdateNotices({ notice, prompt, onNotes, onDismiss, onView, onLater }: UpdateNoticesProps) {
  return <>
    <div className="update-notice" id="updateNotice" hidden={!notice.visible}>
      <span id="updateNoticeText">{notice.text}</span>
      <Button id="viewUpdateNotes" className="btn" onClick={onNotes}>{notice.notesLabel}</Button>
      <Button id="dismissUpdateNotice" className="btn" onClick={onDismiss}>{notice.dismissLabel}</Button>
    </div>
    <div className="update-notice" id="updatePrompt" hidden={!prompt.visible}>
      <span id="updatePromptText" role="status" aria-live="polite">{prompt.text}</span>
      <progress id="updatePromptProgress" max={100} value={prompt.progress ?? undefined} hidden={!prompt.progressing} aria-label={prompt.stage} />
      <Button id="viewAvailableUpdate" className="btn" hidden={prompt.applying} onClick={onView}>{prompt.viewLabel}</Button>
      <Button id="deferUpdate" className="btn" hidden={prompt.progressing} onClick={onLater}>{prompt.laterLabel}</Button>
    </div>
  </>;
}
