import { Button } from '../components/Button';

export interface BranchTip {
  id: string;
  name: string;
  label: string;
  note: string;
  excerpt: boolean;
}

export function BranchTips({ tips, selected, pick, navigate }: {
  tips: BranchTip[];
  selected: string;
  pick: (id: string) => void;
  navigate: (event: KeyboardEvent, id: string) => void;
}) {
  return tips.map(({ id, name, label, note, excerpt }) => <Button key={id} className="branch-tip"
    data-session={id} title={name} aria-label={label} aria-pressed={id === selected}
    onClick={() => pick(id)} onKeyDown={event => navigate(event.nativeEvent, id)}>
    <svg className="branch-ring" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5" /></svg>
    <span className={excerpt ? 'branch-name ex' : 'branch-name'}>{name}</span>
    <span className="branch-note">{note}</span>
  </Button>);
}
