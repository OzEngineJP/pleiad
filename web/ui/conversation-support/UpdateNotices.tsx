import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../components/Button';
import { Shown, ShownButton } from '../components/Shown';
import { useShownMotion } from '../components/useShownMotion';
import { UpdateStops } from '../frame/icons';

export type UpdateNoticesProps = {
  notice: { visible: boolean; text: string; notesLabel: string; dismissLabel: string };
  /** stops は、今更新すると引き継げない会話が動いているときの説明（無ければ空）。文字は出さず、印の title と aria-label にだけ置く */
  prompt: { visible: boolean; text: string; stage: string; progress: number | null; progressing: boolean; applying: boolean; stops: string; viewLabel: string; laterLabel: string };
  rows: { visible: boolean; text: string; linkLabel: string; dismissLabel: string };
  onNotes: () => void; onDismiss: () => void; onView: () => void; onLater: () => void;
  onRowsLink: () => void; onRowsDismiss: () => void; onRowsShown: () => void;
};

export function UpdateNotices({ notice, prompt, rows, onNotes, onDismiss, onView, onLater, onRowsLink, onRowsDismiss, onRowsShown, rowsHost }: UpdateNoticesProps & { rowsHost: HTMLElement }) {
  const progressRef = useShownMotion<HTMLProgressElement>(prompt.progressing, { kind: 'fast' });
  const rowsTextRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!rows.visible) return;
    const textNode = rowsTextRef.current;
    const noticeNode = textNode?.closest('#rowsPrivacyNotice');
    if (!textNode || !noticeNode) return;
    let done = false;
    let intersecting = false;
    const check = () => {
      if (done || !intersecting || document.visibilityState !== 'visible' || (typeof document.hasFocus === 'function' && !document.hasFocus())) return;
      const box = textNode.getBoundingClientRect();
      if (!box.width || !box.height) return;
      // IntersectionObserver は重なりを見ない。設定・チャンネルの面に覆われている間は、
      // 中央の一番上がこの案内でないので「出た」と数えない
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (!hit || !noticeNode.contains(hit)) return;
      done = true;
      onRowsShown();
    };
    const observer = new IntersectionObserver(entries => {
      intersecting = entries.some(entry => entry.target === textNode && entry.isIntersecting && entry.intersectionRatio >= 0.8);
      check();
    }, { threshold: [0, 0.8] });
    observer.observe(textNode);
    const frame = requestAnimationFrame(check);
    const mutations = new MutationObserver(check);
    mutations.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    const composer = textNode.closest('.composer');
    if (composer) mutations.observe(composer, { attributes: true, attributeFilter: ['inert'] });
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      observer.disconnect(); mutations.disconnect(); cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', check); window.removeEventListener('focus', check);
    };
  }, [rows.visible, onRowsShown]);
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
      <Button id="dismissRowsPrivacy" className="btn btn-icon dialog-close dialog-close-corner" aria-label={rows.dismissLabel} title={rows.dismissLabel} onClick={onRowsDismiss}>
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
