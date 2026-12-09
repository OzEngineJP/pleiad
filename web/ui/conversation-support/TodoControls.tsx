import { createPortal, flushSync } from 'react-dom';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import type { SurfaceRoot } from '../components/MessageOverlays';
import { TodoArtifacts, type ArtifactsView } from './TodoArtifacts';

type Hosts = { empty: HTMLElement; zoom: HTMLElement; add: HTMLElement; fold: HTMLElement; arts?: HTMLElement };
type Translate = (key: string) => string;

/** Draws the ToDo head and its portals; the returned function draws the deliverables view at the end of hosts.arts (null clears it). */
export function mountTodoControls(root: SurfaceRoot, hosts: Hosts, t: Translate) {
  const render = (arts: ArtifactsView | null) => flushSync(() => root.render(<>
    <div className="td-ttl"><b>{t('todo.title')}</b><span className="td-count" /></div>
    <span className="sp" />
    <span className="seg td-seg" role="group" aria-label={t('todo.view.label')} hidden>
      <Button data-v="flow">{t('todo.view.flow')}</Button>
      <Button data-v="list">{t('todo.view.list')}</Button>
      <Button data-v="links">{t('todo.links.title')}</Button>
    </span>
    <Button className="td-edit" aria-label={t('todo.edit')} title={t('todo.edit')} aria-pressed={false}>
      <span className="ic"><svg className="i" viewBox="0 0 16 16" style={{ strokeWidth: 1.1 }} aria-hidden="true">
        <path d="M10.5 2.8l2.7 2.7L5.5 13.2l-3.4.7.7-3.4z" />
      </svg></span>
      <span className="lb"><span>{t('todo.editEnd')}</span></span>
    </Button>
    <Button className="td-hbtn td-max" />
    <Button className="td-hbtn td-close" aria-label={t('todo.close')} title={t('todo.close')}>×</Button>
    {createPortal(<><div>{t('todo.empty')}</div><Button>{t('todo.add')}</Button></>, hosts.empty)}
    {createPortal(<>
      <Button className="z-out" aria-label={t('todo.zoom.out')} title={t('todo.zoom.outTitle')}>−</Button>
      <Button className="z-in" aria-label={t('todo.zoom.in')} title={t('todo.zoom.inTitle')}>＋</Button>
      <Button className="z-fit" aria-label={t('todo.zoom.fit')} title={t('todo.zoom.fitTitle')} />
    </>, hosts.zoom)}
    {createPortal(<div className="td-addclip" inert>
      <form className="td-add">
        <Input className="field" type="text" placeholder={t('todo.add')} aria-label={t('todo.add')} autoComplete="off" />
      </form>
    </div>, hosts.add)}
    {createPortal(<Button className="td-fold" hidden>{t('todo.fold')}</Button>, hosts.fold)}
    {hosts.arts && arts ? createPortal(<TodoArtifacts view={arts} />, hosts.arts) : null}
  </>));
  render(null);
  return render;
}
