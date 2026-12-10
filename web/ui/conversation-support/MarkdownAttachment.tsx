import type { CSSProperties } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Button } from '../components/Button';
import type { SurfaceRoot } from '../components/MessageOverlays';

/** An attachment control: the editor handles presses by data-act (web/md-editor.mjs). Icon-only; the name is in title and aria-label. */
type Action = { act: string; label: string; path: string };
type Upload = {
  state: 'importing' | 'sending' | 'failed';
  title: string; name: string; host?: string; status: string; percent?: number; actions: Action[];
};
/** A sent attachment: its hint goes at the end of the caption, its controls at the end of the frame */
type Placed = { caption: HTMLElement | null; hint?: string; frame: HTMLElement; actions: Action[] };
export type MarkdownAttachmentView = { div: HTMLElement } & ({ upload: Upload } | { placed: Placed });

function Actions({ actions }: { actions: Action[] }) {
  return <span className="md-att-acts">
    {actions.map(({ act, label, path }) => <Button key={act} className="btn btn-icon md-att-act" data-act={act} title={label} aria-label={label}>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={path} /></svg>
    </Button>)}
  </span>;
}

function UploadBox({ upload }: { upload: Upload }) {
  return <div className="md-att-up" data-state={upload.state === 'importing' ? 'importing' : undefined} title={upload.title}>
    <span className="md-att-up-name">{upload.name}</span>
    {upload.state === 'importing' && upload.host ? <span className="md-att-up-host">{upload.host}</span> : null}
    {upload.state === 'failed' ? <span className="md-att-up-err">{upload.status}</span> : <>
      <span className="md-att-up-pct" role={upload.state === 'sending' ? 'status' : undefined}>{upload.status}</span>
      <span className="md-att-up-bar" style={upload.state === 'sending' ? { '--p': `${upload.percent ?? 0}%` } as CSSProperties : undefined} />
    </>}
    <Actions actions={upload.actions} />
  </div>;
}

/**
 * The parts of an attachment in the Markdown editor that are not the shared attachment markup: the upload box while it is being
 * sent or fetched (and when it failed), and on a sent attachment the folder hint and the remove control. Redrawing with the same
 * attachment updates the progress in place. unmount takes the parts out again and releases the root (the editor calls it when the
 * attachment's element leaves the editor).
 */
export function mountMarkdownAttachment(root: SurfaceRoot) {
  return {
    render: (view: MarkdownAttachmentView) => flushSync(() => root.render('upload' in view
      ? createPortal(<UploadBox upload={view.upload} />, view.div)
      : <>
        {view.placed.hint && view.placed.caption ? createPortal(<span className="md-att-dir">{view.placed.hint}</span>, view.placed.caption) : null}
        {createPortal(<Actions actions={view.placed.actions} />, view.placed.frame)}
      </>)),
    unmount: () => root.unmount(),
  };
}
