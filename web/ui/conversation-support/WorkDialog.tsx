import { Button } from '../components/Button';
import { t } from '../../i18n.mjs';

function SideIcon({ className }: { className: string }) {
  return <svg className={`i ${className}`} viewBox="0 0 24 24" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="4" /><path d="M9.5 4v16" />
  </svg>;
}

export type WorkDialogLabels = { openListTitle: string; closeListTitle: string; closeList: string; list: string };

export function WorkDialog({ close, labels, setFolded, waiting = false, slot }: {
  close: () => void; labels: WorkDialogLabels; setFolded: (folded: boolean) => void;
  waiting?: boolean; slot?: (name: string) => (node: HTMLElement | null) => void;
}) {
  return <>
    <Button className="side-pm work-open" id="workOpenList" ref={slot?.('workOpenList')} data-shortcut="B" title={labels.openListTitle}
      aria-controls="workList" aria-keyshortcuts="Control+B" aria-label={waiting ? t('dialog.work.openListWaiting') : t('dialog.work.openList')}
      onClick={() => setFolded(false)}><SideIcon className="pm-op" />{waiting && <span className="side-mark" data-kind="wait" aria-hidden="true" />}</Button>
    <Button className="btn btn-icon side-toggle work-close-list" id="workCloseList" ref={slot?.('workCloseList')} data-shortcut="B" title={labels.closeListTitle}
      aria-label={labels.closeList} aria-controls="workList" aria-keyshortcuts="Control+B" onClick={() => setFolded(true)}><SideIcon className="ic-side" /></Button>
    <header>
      <strong id="workTitle" ref={slot?.('workTitle')} data-i18n="dialog.work.title" />
      <span className="work-count" id="workCount" ref={slot?.('workCount')} />
      <Button className="btn btn-icon" data-close="" data-i18n-aria-label="dialog.close" data-i18n-title="dialog.closeWithEscape" onClick={close}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
      </Button>
    </header>
    <div hidden id="workEntries" ref={slot?.('workEntries')}>
      <Button className="btn btn-icon" id="workTocEntry" ref={slot?.('workTocEntry')} hidden aria-controls="filePreview" aria-expanded={false} aria-keyshortcuts="Control+F"
        data-shortcut="F" data-i18n-title="nav.toc.entry" data-i18n-aria-label="nav.toc.entry">
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.3-4.3" /></svg>
      </Button>
      <Button className="btn btn-icon" id="workBrowserEntry" ref={slot?.('workBrowserEntry')} hidden aria-controls="filePreview" aria-expanded={false} />
      <Button className="btn btn-icon more-btn" id="workMore" ref={slot?.('workMore')} hidden aria-haspopup="menu" data-i18n-title="session.more" data-i18n-aria-label="session.more">
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v.01M12 12v.01M12 19v.01" strokeWidth="2.6" /></svg>
      </Button>
    </div>
    <div className="work-split" id="workSplit" ref={slot?.('workSplit')}>
      <div className="work-side" id="workSide"><nav className="work-list" id="workList" ref={slot?.('workList')} aria-label={labels.list} /></div>
      <section className="work-detail">
        <div className="work-dh" id="workHead" ref={slot?.('workHead')} />
        <div className="work-body-frame" id="workBodyFrame" ref={slot?.('workBodyFrame')}>
          <div id="workBody" ref={slot?.('workBody')} />
          {slot && <div ref={slot('workLoadStatus')} />}
        </div>
        <div className="work-composer-slot" id="workComposerSlot" ref={slot?.('workComposerSlot')} />
      </section>
    </div>
  </>;
}
