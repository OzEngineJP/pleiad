import { useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../components/Button';
import { Shown, ShownButton } from '../components/Shown';
import { useShownMotion } from '../components/useShownMotion';
import { UpdateStops } from '../frame/icons';

const ROWS_SEEN_CHECK_MS = 500; // wait: 覆っていた面がどいて案内が見えたことは出来事で届かないので、見えるまで確かめる間隔

export type UpdateNoticesProps = {
  notice: { visible: boolean; text: string; notesLabel: string; dismissLabel: string };
  /** stops は、今更新すると引き継げない会話が動いているときの説明（無ければ空）。文字は出さず、印の title と aria-label にだけ置く */
  prompt: { visible: boolean; text: string; stage: string; progress: number | null; progressing: boolean; applying: boolean; stops: string; viewLabel: string; laterLabel: string };
  /** targets: この文が案内している行き先。unseen: そのうち、まだ画面に見えたことの無いものがある */
  rows: { visible: boolean; targets: string[]; unseen: boolean; text: string; linkLabel: string; dismissLabel: string };
  onNotes: () => void; onDismiss: () => void; onView: () => void; onLater: () => void;
  onRowsLink: () => void; onRowsDismiss: (targets: string[]) => void; onRowsShown: (targets: string[]) => void;
};

export function UpdateNotices({ notice, prompt, rows, onNotes, onDismiss, onView, onLater, onRowsLink, onRowsDismiss, onRowsShown, rowsHost }: UpdateNoticesProps & { rowsHost: HTMLElement }) {
  const progressRef = useShownMotion<HTMLProgressElement>(prompt.progressing, { kind: 'fast' });
  const rowsTextRef = useRef<HTMLSpanElement>(null);
  // 案内の文が見えていれば、この描画で出している行き先だけを「見えた」と知らせる（後からつながった行き先は、描き直すまで含めない）。
  // 設定やチャンネルの面に覆われている間は、文の上端と下端の一番上にある物が、この文にならない
  const checkRowsShown = useCallback(() => {
    const text = rowsTextRef.current;
    if (!text || document.visibilityState !== 'visible' || !document.hasFocus()) return;
    const { left, width, top, bottom } = text.getBoundingClientRect();
    if ([top + 1, bottom - 1].every(y => text.contains(document.elementFromPoint(left + width / 2, y)))) onRowsShown(rows.targets);
  }, [rows.targets, onRowsShown]);
  useEffect(() => {
    if (!rows.unseen) return;
    const timer = setInterval(checkRowsShown, ROWS_SEEN_CHECK_MS);
    return () => clearInterval(timer);
  }, [rows.unseen, checkRowsShown]);
  // 出てすぐ閉じても、閉じる時に見えていれば数える
  const dismissRows = () => { checkRowsShown(); onRowsDismiss(rows.targets); };
  return <>
    <Shown className="update-notice" id="updateNotice" shown={notice.visible}>
      <span id="updateNoticeText">{notice.text}</span>
      <Button id="viewUpdateNotes" className="btn" onClick={onNotes}>{notice.notesLabel}</Button>
      <Button id="dismissUpdateNotice" className="btn btn-icon dialog-close dialog-close-corner" aria-label={notice.dismissLabel} title={notice.dismissLabel} onClick={onDismiss}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </Button>
    </Shown>
    {createPortal(<Shown className="update-notice" id="rowsPrivacyNotice" shown={rows.visible}>
      <span id="rowsPrivacyNoticeText" ref={rowsTextRef}>{rows.text}</span>
      <Button id="openRowsPrivacy" className="btn" onClick={onRowsLink}>{rows.linkLabel}</Button>
      <Button id="dismissRowsPrivacy" className="btn btn-icon dialog-close dialog-close-corner" aria-label={rows.dismissLabel} title={rows.dismissLabel} onClick={dismissRows}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </Button>
    </Shown>, rowsHost)}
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
