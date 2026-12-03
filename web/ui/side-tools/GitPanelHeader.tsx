import { Fragment, type KeyboardEvent } from 'react';
import { Button } from '../components/Button';
import { ToolIcon } from './ToolIcon';

export type GitBranchProps = {
  label: string;
  git: boolean;
  linked: string | null;
  counts: { text: string; title?: string }[];
};

export function GitBranch({ label, git, linked, counts }: GitBranchProps) {
  if (!git) return label;
  return <>
    <span className="bn"><ToolIcon name="branch" /><span>{label}</span></span>
    {linked && <span className="git-tag">{linked}</span>}
    {counts.length > 0 && <span className="meta">{counts.map(({ text, title }, index) =>
      <Fragment key={text}>{index > 0 && <span aria-hidden="true">·</span>}<span title={title}>{text}</span></Fragment>)}</span>}
  </>;
}

export type GitTabsProps = {
  selected: string;
  tabs: { id: 'changes' | 'worktrees'; label: string; name: string }[];
  onSelect?: (id: 'changes' | 'worktrees', focus?: boolean) => void;
};

export function GitTabs({ selected, tabs, onSelect }: GitTabsProps) {
  const keySelect = (event: KeyboardEvent, id: 'changes' | 'worktrees') => {
    const keys = tabs.map(tab => tab.id);
    const at = keys.indexOf(id);
    const to = event.key === 'ArrowRight' ? keys[(at + 1) % keys.length]
      : event.key === 'ArrowLeft' ? keys[(at + keys.length - 1) % keys.length]
      : event.key === 'Home' ? keys[0]
      : event.key === 'End' ? keys.at(-1)
      : null;
    if (!to) return;
    event.preventDefault();
    onSelect?.(to, true);
  };
  return tabs.map(({ id, label, name }) => <Button key={id} className="gp-tab" role="tab"
    id={`gp-tab-${id}`} aria-controls="gp-panel" data-t={id} aria-label={name} title={name}
    aria-selected={selected === id} tabIndex={selected === id ? 0 : -1}
    onClick={() => onSelect?.(id)} onKeyDown={event => keySelect(event, id)}>
    <ToolIcon name={id === 'changes' ? 'graphTab' : 'worktreeTab'} /><span className="tl">{label}</span>
  </Button>);
}

export function GitNotice({ text }: { text: string }) {
  return <div className="gp-toast on" role="status">{text}</div>;
}
