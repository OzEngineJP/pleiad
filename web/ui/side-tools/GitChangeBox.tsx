import type { CSSProperties } from 'react';
import { Button } from '../components/Button';
import { GitCounts, GitFileRow, type GitFile } from './GitFileRow';
import { ToolIcon } from './ToolIcon';
import type { SideToolsTranslation } from './translations';

export type GitChangeItem = { kind: 'file'; file: GitFile; level: number; showDirectory: boolean } |
  { kind: 'group' | 'folder'; id: string; label: string; level: number; open: boolean; count?: number; children: GitChangeItem[] };

export type GitChangeBoxProps = {
  items: GitChangeItem[];
  totals?: { files: number; add: number; del: number };
  commit?: { author: string; date: string; fullDate: string; relative: string; short: string; parents: string; here: boolean; jumpHash?: string };
  message: string;
  tree: boolean;
  translate: SideToolsTranslation;
};

function ChangeFolder({ item, translate }: { item: Exclude<GitChangeItem, {kind:'file'}>; translate: SideToolsTranslation }) {
  const group = item.kind === 'group';
  return <>
    <div className={group ? 'grp' : 'fr folder'} role="treeitem" aria-level={item.level + 1} aria-expanded={item.open}
      tabIndex={-1} data-fold={item.id} style={group ? undefined : { '--lv': item.level } as CSSProperties}>
      <span className="chev"><ToolIcon name="chevron" /></span>
      {group ? <>{item.label}<span className="n">{item.count}</span></> : <>
        <span className="fd"><ToolIcon name="folder" /></span><span className="nm">{item.label}</span><span className="sp" />
      </>}
    </div>
    <div className={`fold${item.open ? '' : ' shut'}`} role="group" inert={!item.open}><div><ChangeItems items={item.children} translate={translate} /></div></div>
  </>;
}

function ChangeItems({ items, translate }: { items: GitChangeItem[]; translate: SideToolsTranslation }) {
  return items.map(item => item.kind === 'file'
    ? <GitFileRow key={item.file.key} file={item.file} level={item.level} showDirectory={item.showDirectory} translate={translate} />
    : <ChangeFolder key={item.id} item={item} translate={translate} />);
}

export function GitChangeBox({ items, totals, commit, message, tree, translate: t }: GitChangeBoxProps) {
  const viewLabel = tree ? t('git.listView') : t('git.treeView');
  const parentLabel = t('git.parent'), parents = commit?.parents || t('git.noParent');
  return <>
    <div className="cl-h">
      <div className="cl-tt">{totals && <><b>{t('git.files', { count: totals.files })}</b>
        {!!(totals.add || totals.del) && <GitCounts added={totals.add} removed={totals.del} />}</>}</div>
      <Button className="btn btn-icon sm" data-v="" aria-pressed={tree} aria-label={viewLabel} title={viewLabel}>
        <ToolIcon name={tree ? 'list' : 'tree'} /></Button>
      <Button className="btn btn-quiet" data-cuse=""><ToolIcon name="chat" />{t('git.use')}</Button>
    </div>
    {commit && <div className="cl-meta"><span>{commit.author} · <time dateTime={commit.date} title={commit.fullDate}>{commit.relative}</time>
      {' · '}<code>{commit.short}</code>{' · '}{parentLabel} <code>{parents}</code>
      {commit.here && <> · {t('git.madeHere')}</>}</span>
      {commit.jumpHash && <Button className="btn btn-quiet" data-jump={commit.jumpHash}><ToolIcon name="jump" />{t('git.jump')}</Button>}
    </div>}
    {message && <div className="git-empty">{message}</div>}
    <div className="tree" role="tree" aria-label={t('git.changedFiles')}><ChangeItems items={items} translate={t} /></div>
  </>;
}
