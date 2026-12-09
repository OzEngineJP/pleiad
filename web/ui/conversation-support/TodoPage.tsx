import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { Glyph } from '../components/Glyph';
import { MarkdownContent } from '../components/MarkdownContent';
import type { SurfaceRoot } from '../components/MessageOverlays';
import type { OverlayOpener } from '../components/useOverlay';
import { PageTitleField } from '../workspace-pages/PageTitleField';
import { LinkIcon, TodoMark } from './TodoMenu';
import { backIcon, closeIcon, collapseIcon, expandIcon, linkIcon, moreIcon } from '../../icons.mjs';
import { t } from '../../i18n.mjs';
import { isComposingKey } from '../../keyboard.mjs';
import './todo-page.css';

/** Another ToDo shown in 前の作業 / 次の作業; pressing it shows that ToDo on the same page. */
export type TodoPageChip = { id: string; title: string; kind: string; kindLabel: string; open: () => void };
/** A deliverable (file, folder, URL) the same as the links menu of the list. */
export type TodoPageLink = {
  id: string; kind: string; name: string; where: string; title: string; label: string;
  missing: boolean; open: () => void; context?: (x: number, y: number) => void;
};
export type TodoPageView = {
  id: string; title: string; body: string; kind: string; statusLabel: string;
  owner?: { name: string; logo?: Node | null };
  /** The ToDo waits for the person's reply. */
  human: boolean;
  /** Opens the conversation to answer in; missing where there is none (the button stays, disabled). */
  answer?: () => void;
  child?: { label: string; open: () => void };
  /** The conversation that made the ToDo. */
  origin?: { label: string; open: () => void };
  prev: TodoPageChip[]; next: TodoPageChip[]; links: TodoPageLink[];
  narrow: boolean;
  /** The title and body cannot be written (a scope the person only reads); the controls stay, disabled. */
  readOnly?: boolean;
  onMenu: (button: HTMLButtonElement) => void;
  onStatus: (button: HTMLButtonElement) => void;
  onTitle: (title: string) => void;
  onBody: (text: string) => void;
  onClose: () => void;
  opener: OverlayOpener;
};

const ICON = {
  status: '<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.2 2.4 2.4 4.6-5"/>',
  person: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 19.5a7 7 0 0 1 14 0"/>',
  sub: '<path d="M6 4v7a4 4 0 0 0 4 4h9"/><path d="m15 11 4 4-4 4"/>',
  up: '<path d="M12 19V6m-5 5 5-5 5 5"/>',
  down: '<path d="M12 5v13m-5-5 5 5 5-5"/>',
  chain: linkIcon,
  chat: '<path d="M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v7a2.5 2.5 0 0 1-2.5 2.5H11l-4 3.5V16a2 2 0 0 1-2-2Z"/>',
};

function Field({ icon, name, children }: { icon: keyof typeof ICON | 'diamond'; name: string; children: ReactNode }) {
  return <div>
    <dt>{icon === 'diamond' ? <span className="tdp-dg" aria-hidden="true">◆</span> : <Glyph markup={ICON[icon]} />}<span>{name}</span></dt>
    <dd>{children}</dd>
  </div>;
}

/** A DOM node made outside React (the agent's logo) placed as it is. */
function NodeSlot({ node }: { node: Node }) {
  const slot = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => { slot.current?.replaceChildren(node.cloneNode(true)); }, [node]);
  return <span ref={slot} className="tdp-logo" aria-hidden="true" />;
}

function Chip({ chip }: { chip: TodoPageChip }) {
  return <Button className="tdp-cell" data-kind={chip.kind} onClick={chip.open}>
    <span className="td-pm" data-kind={chip.kind} role="img" aria-label={chip.kindLabel}><TodoMark kind={chip.kind} /></span>
    <span>{chip.title}</span>
  </Button>;
}

function LinkCell({ link }: { link: TodoPageLink }) {
  const icon = <span className="tdp-kind"><LinkIcon kind={link.kind} /></span>;
  if (link.missing) return <span className="tdp-cell static miss" title={link.title}>{icon}<span>{link.name}</span>
    <small>{t('todo.page.missing')}</small></span>;
  return <Button className="tdp-cell rel" title={link.title} aria-label={link.label} onClick={link.open}
    onContextMenu={link.context && (event => { event.preventDefault(); link.context?.(event.clientX, event.clientY); })}>
    {icon}<span>{link.name}</span>
  </Button>;
}

function grow(area: HTMLTextAreaElement) {
  area.style.height = 'auto';
  area.style.height = `${area.scrollHeight}px`;
}

function TodoPage({ view, onHost }: { view: TodoPageView; onHost: (dialog: HTMLDialogElement | null) => void }) {
  const [big, setBig] = useState(false);
  const [editing, setEditing] = useState(false);
  const [titleKey, setTitleKey] = useState(0);
  const [shown, setShown] = useState(view.id);
  const close = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const bodyView = useRef<HTMLElement>(null);
  const backToBody = useRef(false);
  // Another ToDo shown on the same page (前の作業 / 次の作業): a fresh title, no body being written
  if (shown !== view.id) {
    setShown(view.id);
    setEditing(false);
    setTitleKey(key => key + 1);
  }
  useLayoutEffect(() => { content.current?.scrollTo({ top: 0 }); }, [view.id]);
  useLayoutEffect(() => {
    const node = area.current;
    if (editing && node) {
      grow(node);
      node.focus({ preventScroll: true });
      node.setSelectionRange(node.value.length, node.value.length);
    }
    if (!editing && backToBody.current) {
      backToBody.current = false;
      bodyView.current?.focus({ preventScroll: true });
    }
  }, [editing]);

  function saveBody(node: HTMLTextAreaElement) {
    if (node.value !== view.body) view.onBody(node.value);
    setEditing(false);
  }
  // Esc reaches the page before its inputs (the shared Dialog takes it first): the body being written is saved and left,
  // a title being typed goes back to the saved one, and only then the page closes.
  function escape(event: KeyboardEvent) {
    if (isComposingKey(event)) return false;
    const target = event.target;
    if (target instanceof HTMLTextAreaElement && target === area.current) {
      backToBody.current = true;
      target.blur();
      return false;
    }
    if (target instanceof HTMLInputElement && target.classList.contains('wp-title-input') && target.value.trim() !== view.title.trim()) {
      setTitleKey(key => key + 1);
      return false;
    }
    return true;
  }
  const edit = () => { if (!view.readOnly) setEditing(true); };

  let body: ReactNode;
  if (editing) {
    body = <textarea ref={area} className="tdp-src" aria-label={t('todo.page.body')} defaultValue={view.body}
      onInput={event => grow(event.currentTarget)} onBlur={event => saveBody(event.currentTarget)} />;
  } else if (!view.body.trim()) {
    body = <Button ref={node => { bodyView.current = node; }} className="tdp-body-empty" disabled={view.readOnly} onClick={edit}>
      {t('todo.page.bodyEmpty')}
    </Button>;
  } else {
    body = <div ref={node => { bodyView.current = node; }} className="tdp-body" role="group" aria-label={t('todo.page.body')} tabIndex={0}
      onClick={event => { if (!(event.target as Element).closest('a, button')) edit(); }}
      onKeyDown={event => { if (event.key === 'Enter' && event.target === event.currentTarget && !isComposingKey(event.nativeEvent)) { event.preventDefault(); edit(); } }}>
      <MarkdownContent className="body md-content" source={view.body} translate={t} />
    </div>;
  }

  return <Dialog className={`todo-page${big && !view.narrow ? ' big' : ''}`} label={view.title} opener={view.opener}
    initialFocus={view.narrow ? back : close} escape={escape} onClose={view.onClose}>
    <div className="tdp-bar" ref={node => onHost(node?.closest('dialog') ?? null)}>
      {view.narrow && <>
        <Button ref={back} className="td-hbtn" aria-label={t('todo.page.back')} title={t('todo.page.back')} onClick={view.onClose}>
          <Glyph markup={backIcon} />
        </Button>
        <span className="tdp-crumb">{t('todo.page.crumb')}</span>
      </>}
      <span className="tdp-gap" />
      <Button className="td-hbtn tdp-more" aria-haspopup="menu" aria-expanded={false} aria-label={t('todo.page.more')} title={t('todo.page.more')}
        onClick={event => view.onMenu(event.currentTarget)}>
        <Glyph markup={moreIcon} />
      </Button>
      {!view.narrow && <>
        <Button className="td-hbtn" aria-pressed={big} aria-label={t('todo.page.big')} title={t('todo.page.big')} onClick={() => setBig(value => !value)}>
          <Glyph markup={big ? collapseIcon : expandIcon} />
        </Button>
        <Button ref={close} className="td-hbtn" aria-label={t('todo.page.close')} title={t('dialog.closeEsc')} onClick={view.onClose}>
          <Glyph markup={closeIcon} />
        </Button>
      </>}
    </div>
    <div className="tdp-content" ref={content}>
      <PageTitleField key={`${view.id}:${titleKey}`} heading="h2" className="tdp-title" value={view.title} label={t('todo.page.name')}
        maxLength={null} readOnly={view.readOnly}
        onEnter={() => (document.activeElement as HTMLElement | null)?.blur()}
        onCommit={title => { if (title) view.onTitle(title); else setTitleKey(key => key + 1); }} />
      <dl className="tdp-fields">
        <Field icon="status" name={t('todo.page.status')}>
          <Button className="tdp-cell" data-kind={view.kind} aria-haspopup="menu" aria-expanded={false}
            aria-label={`${t('todo.page.status')}: ${view.statusLabel}`} onClick={event => view.onStatus(event.currentTarget)}>
            <span className="td-pm" data-kind={view.kind} aria-hidden="true"><TodoMark kind={view.kind} /></span>
            <span>{view.statusLabel}</span>
          </Button>
        </Field>
        {view.owner && <Field icon="person" name={t('todo.page.owner')}>
          <span className="tdp-cell static">{view.owner.logo && <NodeSlot node={view.owner.logo} />}<span>{view.owner.name}</span></span>
        </Field>}
        {view.human && <Field icon="diamond" name={t('todo.page.human')}>
          <Button className="tdp-cell ask" disabled={!view.answer} onClick={view.answer}><span>{t('todo.page.answer')}</span></Button>
        </Field>}
        {view.child && <Field icon="sub" name={t('todo.page.child')}>
          <Button className="tdp-cell rel" onClick={view.child.open}><span>{view.child.label} ↗</span></Button>
        </Field>}
        {view.prev.length > 0 && <Field icon="up" name={t('todo.page.prev')}>
          <div className="tdp-cells">{view.prev.map(chip => <Chip key={chip.id} chip={chip} />)}</div>
        </Field>}
        {view.next.length > 0 && <Field icon="down" name={t('todo.page.next')}>
          <div className="tdp-cells">{view.next.map(chip => <Chip key={chip.id} chip={chip} />)}</div>
        </Field>}
        {view.links.length > 0 && <Field icon="chain" name={t('todo.page.links')}>
          <div className="tdp-cells">{view.links.map(link => <LinkCell key={link.id} link={link} />)}</div>
        </Field>}
        {view.origin && <Field icon="chat" name={t('todo.page.origin')}>
          <Button className="tdp-cell rel" onClick={view.origin.open}><span>{view.origin.label} ↗</span></Button>
        </Field>}
      </dl>
      {body}
    </div>
  </Dialog>;
}

/**
 * The ToDo's page: the title, its properties and the body, in the shared Dialog with the same order as a database row
 * (bar / title / properties / body). `host()` is the dialog, where menus opened from the page are placed.
 */
export function mountTodoPage(root: SurfaceRoot) {
  let dialog: HTMLDialogElement | null = null;
  const onHost = (node: HTMLDialogElement | null) => { if (node) dialog = node; };
  return {
    render(view: TodoPageView) { flushSync(() => root.render(<TodoPage view={view} onHost={onHost} />)); },
    close() { root.unmount(); dialog = null; },
    host() { return dialog; },
  };
}
