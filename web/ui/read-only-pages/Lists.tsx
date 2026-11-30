import { fileIcon, folderIcon } from '../../icons.mjs';
import { date, size, text } from '../../pages/bridge.mjs';
import { fileHref, Glyph, MenuRow, PageLink } from './Links';
import type { Plugins } from './model';

export type FileEntry = { path: string; kind: string; name: string; size: number; modifiedAt?: string | number };
export type FileMetadata = { size: number; fetchedAt: string | number };

export function Metadata({ file }: { file: FileMetadata }) {
  return <p className="metadata">{text('fetched', { time:date(file.fetchedAt), size:size(file.size) })}</p>;
}

export function FileRow({ file }: { file: FileEntry }) {
  const folder = file.kind === 'directory';
  return <MenuRow className="file-row" target={{ path:file.path, kind:file.kind }}>
    <PageLink className="file-name" href={fileHref(file.path, file.kind)}>
      <Glyph className={folder ? 'file-icon folder' : 'file-icon'} markup={folder ? folderIcon : fileIcon} />
      <span>{file.name}</span>
    </PageLink>
    <span className="file-size">{folder ? '—' : size(file.size)}</span>
    <time className="file-date">{date(file.modifiedAt)}</time>
  </MenuRow>;
}

export function Directory({ file }: { file: FileMetadata & { items: FileEntry[] } }) {
  return <>
    <Metadata file={file} />
    <div className="directory">
      <div className="file-row column-head">
        <span>{text('name')}</span><span>{text('size')}</span><span className="file-date">{text('modified')}</span>
      </div>
      {file.items.map(entry => <FileRow key={entry.path} file={entry} />)}
      {!file.items.length && <p className="empty">{text('emptyFolder')}</p>}
    </div>
  </>;
}

export function PluginList({ entries }: { entries: Plugins }) {
  return ['instruction', 'skill', 'mcp'].map(kind => {
    const rows = entries.filter(entry => entry.kind === kind && entry.status !== 'duplicate');
    return <section className="plugin-group" key={kind}>
      {/* i18n-dynamic: plugins. */}
      <h2>{text(`plugins.${kind}`)}</h2>
      {!rows.length && <p className="empty">{text('plugins.empty')}</p>}
      {rows.map((entry, index) => {
        const title = entry.name ?? entry.title ?? entry.path ?? entry.id;
        return <MenuRow className="plugin-row" key={entry.id ?? entry.path ?? index} target={entry.path ? { path:entry.path } : undefined}>
          {entry.path ? <PageLink className="plugin-name" href={fileHref(entry.path)}>{title}</PageLink>
            : <span className="plugin-name">{title}</span>}
          {entry.status && <span className="plugin-status">{text(`plugins.status.${entry.status}`, { defaultValue:entry.status })}</span>}
          {entry.description && <p className="plugin-description">{entry.description}</p>}
        </MenuRow>;
      })}
    </section>;
  });
}
