import { createPortal, flushSync } from 'react-dom';
import { collapseIcon, expandIcon, panelIcon } from '../../icons.mjs';
import { Button } from '../components/Button';
import { DialogPanel } from '../components/Dialog';
import { Glyph } from '../components/Glyph';
import { Input } from '../components/Input';
import type { SurfaceRoot } from '../components/MessageOverlays';
import { TabPanel } from '../components/Tabs';
import { TodoArtifacts, type ArtifactsView } from './TodoArtifacts';

type Translate = (key: string) => string;
type Axis = 'width' | 'height' | 'both';

/** The elements of the ToDo panel that web/session-todo.mjs and web/session-todo-tabs.mjs fill, move and wire. */
export type TodoFrame = {
  veil: HTMLDivElement; root: HTMLDivElement; grab: HTMLDivElement; head: HTMLDivElement;
  countEl: HTMLSpanElement; seg: HTMLSpanElement; editBtn: HTMLButtonElement; editLt: HTMLSpanElement;
  maxBtn: HTMLButtonElement; closeBtn: HTMLButtonElement;
  tabsBar: HTMLDivElement; rail: HTMLDivElement; allTabs: HTMLButtonElement; addTab: HTMLButtonElement;
  panel: HTMLDivElement; alternate: HTMLDivElement; chooser: HTMLElement;
  stage: HTMLDivElement; nativeStatus: HTMLParagraphElement; body: HTMLDivElement;
  emptyEl: HTMLDivElement; emptyAdd: HTMLButtonElement; canvasHost: HTMLDivElement; foldBtn: HTMLButtonElement;
  bar: HTMLDivElement; mapEl: HTMLDivElement; zoom: HTMLDivElement;
  zOut: HTMLButtonElement; zIn: HTMLButtonElement; zFit: HTMLButtonElement;
  addWrap: HTMLDivElement; addClip: HTMLDivElement; addForm: HTMLFormElement; addInput: HTMLInputElement;
  resize: Map<Axis, HTMLElement>;
};

let nextPanel = 0;

/**
 * Draws the whole ToDo panel (the veil and the dialog: head, tab bar, tab panel with the list/flow stage and the add field,
 * the chooser and the resize handles) at the end of host. Returns its elements, the deliverables view (drawn at the end of
 * the stage body; null clears it) and the maximise button's state.
 */
export function mountTodoControls(root: SurfaceRoot, host: HTMLElement, t: Translate) {
  const panelId = `todo-tab-panel-${++nextPanel}`;
  const frame = { resize: new Map() } as TodoFrame;
  const part = <K extends keyof TodoFrame>(key: K) => (node: TodoFrame[K] | null) => { if (node) frame[key] = node; };
  const handle = (axis: Axis) => (node: HTMLElement | null) => { if (node) frame.resize.set(axis, node); };
  let arts: ArtifactsView | null = null, max = false;
  const draw = () => flushSync(() => root.render(createPortal(<>
    <div className="veil todo-veil" ref={part('veil')} />
    <DialogPanel className="pop todo-pop" aria-label={t('todo.title')} hidden data-mode="view" ref={part('root')}>
      <div className="sheet-grab" ref={part('grab')} />
      <div className="td-head" ref={part('head')}>
        <div className="td-ttl"><b>{t('todo.title')}</b><span className="td-count" ref={part('countEl')} /></div>
        <span className="sp" />
        <span className="seg td-seg" role="group" aria-label={t('todo.view.label')} hidden ref={part('seg')}>
          <Button data-v="flow">{t('todo.view.flow')}</Button>
          <Button data-v="list">{t('todo.view.list')}</Button>
          <Button data-v="links">{t('todo.links.title')}</Button>
        </span>
        <Button className="td-edit" aria-label={t('todo.edit')} title={t('todo.edit')} aria-pressed={false} ref={part('editBtn')}>
          <span className="ic"><svg className="i" viewBox="0 0 16 16" style={{ strokeWidth: 1.1 }} aria-hidden="true">
            <path d="M10.5 2.8l2.7 2.7L5.5 13.2l-3.4.7.7-3.4z" />
          </svg></span>
          <span className="lb"><span ref={part('editLt')}>{t('todo.editEnd')}</span></span>
        </Button>
        <Button className="td-hbtn td-max" title={max ? t('todo.restore') : t('todo.max')} aria-label={max ? t('todo.restore') : t('todo.max')}
          ref={part('maxBtn')}><Glyph markup={max ? collapseIcon : expandIcon} /></Button>
        <Button className="td-hbtn td-close" aria-label={t('todo.close')} title={t('todo.close')} ref={part('closeBtn')}>×</Button>
      </div>
      <div className="td-tabs" ref={part('tabsBar')}>
        <div className="td-tabrail-host" style={{ display: 'contents' }} ref={part('rail')} />
        <Button className="td-tab-tool" title={t('todoTabs.allTabs')} aria-label={t('todoTabs.allTabs')} aria-controls={`${panelId}-chooser`}
          aria-expanded={false} ref={part('allTabs')}><Glyph markup={panelIcon} /></Button>
        <Button className="td-tab-tool" title={t('todoTabs.addTab')} aria-label={t('todoTabs.addTab')} aria-controls={`${panelId}-chooser`}
          aria-expanded={false} ref={part('addTab')}>＋</Button>
      </div>
      <TabPanel className="td-tab-panel" id={panelId} ref={part('panel')}>
        <div className="td-stage" ref={part('stage')}>
          <p className="td-tab-state td-native-status" role="status" hidden ref={part('nativeStatus')} />
          <div className="td-body" ref={part('body')}>
            <div className="td-empty" ref={part('emptyEl')}><div>{t('todo.empty')}</div><Button ref={part('emptyAdd')}>{t('todo.add')}</Button></div>
            <div style={{ display: 'contents' }} ref={part('canvasHost')} />
            {arts && <TodoArtifacts view={arts} />}
          </div>
          <Button className="td-fold" hidden ref={part('foldBtn')}>{t('todo.fold')}</Button>
          {/* The band under the flow: zoom and the position map sit in an opaque band instead of over the content */}
          <div className="td-bar" ref={part('bar')}>
            <div className="td-map" aria-hidden="true" ref={part('mapEl')} />
            <div className="td-zoom" role="group" aria-label={t('todo.zoom.label')} ref={part('zoom')}>
              <Button className="z-out" aria-label={t('todo.zoom.out')} title={t('todo.zoom.outTitle')} ref={part('zOut')}>−</Button>
              <Button className="z-in" aria-label={t('todo.zoom.in')} title={t('todo.zoom.inTitle')} ref={part('zIn')}>＋</Button>
              <Button className="z-fit" aria-label={t('todo.zoom.fit')} title={t('todo.zoom.fitTitle')} ref={part('zFit')} />
            </div>
          </div>
        </div>
        <div className="td-addwrap" ref={part('addWrap')}>
          <div className="td-addclip" inert ref={part('addClip')}>
            <form className="td-add" ref={part('addForm')}>
              <Input className="field" type="text" placeholder={t('todo.add')} aria-label={t('todo.add')} autoComplete="off" ref={part('addInput')} />
            </form>
          </div>
        </div>
        <div className="td-tab-content" ref={part('alternate')} />
      </TabPanel>
      <section className="td-tab-chooser" id={`${panelId}-chooser`} aria-labelledby={`${panelId}-chooser-title`} hidden ref={part('chooser')} />
      <div className="td-resize td-resize-width" tabIndex={0} role="separator" aria-orientation="vertical"
        aria-label={t('todo.resize.width')} ref={handle('width')} />
      <div className="td-resize td-resize-height" tabIndex={0} role="separator" aria-orientation="horizontal"
        aria-label={t('todo.resize.height')} ref={handle('height')} />
      <Button className="td-resize td-resize-both" ref={handle('both')} />
    </DialogPanel>
  </>, host)));
  draw();
  return {
    ...frame,
    renderArtifacts(view: ArtifactsView | null) { arts = view; draw(); },
    setMax(on: boolean) { max = on; draw(); },
  };
}
