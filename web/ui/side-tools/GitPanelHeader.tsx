import { Fragment } from 'react';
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
};

export function GitTabs({ selected, tabs }: GitTabsProps) {
  return tabs.map(({ id, label, name }) => <Button key={id} className="gp-tab" role="tab"
    id={`gp-tab-${id}`} aria-controls="gp-panel" data-t={id} aria-label={name} title={name}
    aria-selected={selected === id} tabIndex={selected === id ? 0 : -1}>
    <ToolIcon name={id === 'changes' ? 'graphTab' : 'worktreeTab'} /><span className="tl">{label}</span>
  </Button>);
}
