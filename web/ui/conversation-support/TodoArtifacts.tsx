import { Button } from '../components/Button';
import { LinkIcon, TodoMark } from './TodoMenu';

type ArtifactLink = {
  id: string; kind: string; title: string; label: string; name: string; where: string;
  missing: boolean; open: () => void; context?: (x: number, y: number) => void;
};
type ArtifactGroup = { id: string; title: string; mark: string; markLabel: string; reveal: () => void; links: ArtifactLink[] };
export type ArtifactsView = { label: string; show: string; empty: string; groups: ArtifactGroup[] };

/**
 * The ToDo "Deliverables" view: every item's deliverables, grouped by item (folded done items included).
 * The item head shows the item in the list (and flashes it); the link rows are the same as in the deliverables menu.
 */
export function TodoArtifacts({ view }: { view: ArtifactsView }) {
  if (!view.groups.length) return <p className="td-arts-empty">{view.empty}</p>;
  return <div className="td-arts" role="list" aria-label={view.label}>
    {view.groups.map(group => <div key={group.id} className="ar-group" role="listitem" data-id={group.id}>
      <Button className="ar-head" title={view.show} onClick={group.reveal}>
        <span className="td-mark" data-kind={group.mark} role="img" aria-label={group.markLabel}><TodoMark kind={group.mark} /></span>
        <span className="ar-title">{group.title}</span>
      </Button>
      {group.links.map(link => <div key={link.id} className="td-lrow">
        <Button className="li td-link" title={link.title} aria-label={link.label} aria-disabled={link.missing || undefined}
          onClick={link.missing ? undefined : link.open} onContextMenu={link.context && (event => {
            event.preventDefault();
            link.context?.(event.clientX, event.clientY);
          })}>
          <span className="td-kind"><LinkIcon kind={link.kind} /></span>
          <span className="nm">{link.name}</span><span className="wh">{link.where}</span>
        </Button>
      </div>)}
    </div>)}
  </div>;
}
