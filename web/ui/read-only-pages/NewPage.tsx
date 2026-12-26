import { personStorage } from '../../person-storage.mjs';
import { useEffect, useState } from 'react';
import { fileIcon, folderIcon } from '../../icons.mjs';
import { date, hosted, pageUrl, request, sessionId, text } from '../../pages/bridge.mjs';
import { Button } from '../components/Button';
import { DelayedWait } from '../components/DelayedWait';
import { FileRow } from './Lists';
import { fileHref, Glyph, MenuRow, PageLink, ShortcutGlyph } from './Links';
import { Skeleton } from './Skeleton';
import { readGitCount, readRecent, readTree, type FolderTree, type Recent } from './model';

const gitKey = `pleiad:new-git:${sessionId}`;
function recallGit() {
  try {
    const cached = personStorage(sessionStorage).getItem(gitKey);
    return cached === 'repo' || cached === 'none' ? cached : null;
  }
  catch { return null; }
}

function Visualizations({ items }: { items: Recent['visualizations'] }) {
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  return <section className="viz-section" data-slot="viz">
    <h2>{text('new.visualizations')}</h2>
    <div className="viz-list">{(all ? items : items.slice(0, 5)).map(item => {
      const missing = item.missing === true || !item.path;
      const viz = { hash:item.hash, entry:item.entry, title:item.title };
      return <MenuRow key={`${item.hash}:${item.url}:${item.path ?? ''}`}
        className={missing ? 'viz-row viz-missing' : 'viz-row'}
        target={{ viz, ...(item.path ? { path:item.path, kind:'file' } : {}), missing:item.missing === true }}>
        <PageLink className="viz-link" title={item.title} href={missing ? item.url : fileHref(item.path!)} onClick={event => {
          if (!hosted()) return;
          event.preventDefault();
          request('open-viz', { viz, ...(item.path ? { path:item.path } : {}), missing:item.missing === true });
        }}>
          <ShortcutGlyph className="viz-icon" kind="viz" />
          <span className="viz-title">{item.title}</span>
        </PageLink>
        <span className="viz-time">{item.at ? date(item.at) : ''}</span>
        {missing && <span className="viz-saved">{text('new.savedVersion')}</span>}
      </MenuRow>;
    })}</div>
    {items.length > 5 && <Button className="viz-toggle" onClick={() => setAll(value => !value)}>
      {all ? text('new.showLess') : text('new.showAll', { count:items.length })}
    </Button>}
  </section>;
}

function recentSource(file: Recent['files'][number]) {
  // i18n-dynamic: new.sources.
  const source = [file.actor, text(`new.sources.${file.source}`)];
  const minutes = file.at == null ? NaN : Math.max(0, Math.floor((Date.now() - new Date(file.at).getTime()) / 60000));
  if (Number.isFinite(minutes)) source.push(new Intl.RelativeTimeFormat(document.documentElement.lang, { numeric:'auto' }).format(-minutes, 'minute'));
  return source.filter(Boolean).join(' · ');
}

export function NewPage({ revision, finish }: { revision: number; finish: (error?: unknown) => void }) {
  const [repo, setRepo] = useState(recallGit);
  const [count, setCount] = useState<number | null | undefined>();
  const [data, setData] = useState<Recent>();
  const [tree, setTree] = useState<FolderTree>();
  const [treePending, setTreePending] = useState(false);
  useEffect(() => {
    let active = true;
    void readGitCount().then(value => {
      if (!active) return;
      const known = value === null ? 'none' : 'repo';
      setRepo(known);
      setCount(value);
      try { personStorage(sessionStorage).setItem(gitKey, known); } catch { /* Storage is optional. */ }
    }, () => { if (active) { setRepo('none'); setCount(null); } });
    void (async () => {
      try {
        const next = await readRecent();
        if (!active) return;
        const lead = next.folders[0];
        setData(next);
        setTreePending(Boolean(lead));
        if (lead) {
          const nextTree = await readTree(lead.path).catch(() => undefined);
          if (!active) return;
          setTree(nextTree);
          setTreePending(false);
        } else setTree(undefined);
        if (active) finish();
      } catch (error) {
        if (active) finish(error);
      }
    })();
    return () => { active = false; };
  }, [revision, finish]);

  return <>
    <section data-slot="conv">
      <h2>{text('new.conversation')}</h2>
      <div className="shortcuts">
        <PageLink className="shortcut" data-kind="git" href={pageUrl('git')} aria-label={!repo ? text('new.changesLead') : undefined}>
          <ShortcutGlyph className="shortcut-icon" kind="git" />
          <span className={!repo ? 'shortcut-pending' : undefined}>
            {repo === 'repo' ? count === undefined ? text('new.changesLead') : text('new.changes', { count }) : repo === 'none' ? text('new.git') : ''}
          </span>
          {count === undefined && <span className="history-line cnt" aria-hidden="true" />}
        </PageLink>
        <PageLink className="shortcut" data-kind="plugins" href={pageUrl('plugins')}>
          <ShortcutGlyph className="shortcut-icon" kind="plugins" /><span>{text('new.plugins')}</span>
        </PageLink>
      </div>
    </section>
    {data && <Visualizations items={data.visualizations} />}
    <section data-slot="recent">
      <h2>{text('new.recent')}</h2>
      {!data ? <DelayedWait label={text('new.recent')}><Skeleton kind="recent" /></DelayedWait> :
        data.files.length ? data.files.map(file => <MenuRow key={file.path} className="recent-row" target={{ path:file.path }}>
          <PageLink className="recent-link" href={fileHref(file.path)}>
            <Glyph className="file-icon" markup={fileIcon} /><span className="recent-name">{file.name}</span>
          </PageLink>
          <span className="recent-source">{recentSource(file)}</span>
        </MenuRow>) : <p className="empty">{text('new.emptyRecent')}</p>}
    </section>
    <section data-slot="folders">
      <h2>{text('new.folders')}</h2>
      {!data ? <DelayedWait label={text('new.folders')}><Skeleton kind="folders" /></DelayedWait> :
        data.folders.length ? data.folders.map(folder => <MenuRow key={folder.path} className="folder-row" target={{ path:folder.path, kind:'directory' }}>
          <PageLink title={folder.path} href={fileHref(folder.path, 'directory')}>
            <Glyph className="file-icon folder" markup={folderIcon} /><span>{folder.name}</span>
          </PageLink>
        </MenuRow>) : <p className="empty">{text('new.emptyFolders')}</p>}
      {tree ? <div className="folder-grid">{tree.children.slice(0, 6).map(item =>
        <FileRow key={item.id} file={{ ...item, path:item.id, size:0 }} />)}</div> :
        treePending && <DelayedWait label={text('new.folders')}><Skeleton kind="grid" /></DelayedWait>}
    </section>
  </>;
}
