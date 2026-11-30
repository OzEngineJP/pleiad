import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { markdownContent, parseTable } from '../../file-preview-content.mjs';
import { ToolIcon } from './ToolIcon';
import { Button } from '../components/Button';
import { DelayedWait } from '../components/DelayedWait';
import { untranslated, type SideToolsTranslation } from './translations';

type DirectoryItem = { kind: string; name: string; path: string; size: number };
type PreviewFile = {
  kind: string;
  name: string;
  path: string;
  text?: string;
  items?: DirectoryItem[];
  line?: number;
  delimiter?: string;
  mime?: string;
  data?: string;
  bytes?: Uint8Array<ArrayBuffer>;
  reason?: string;
};
type MediaRenderer = (element: HTMLElement, file: PreviewFile, signal: AbortSignal) => void | Promise<void>;
export type FilePreviewContentProps = {
  file: PreviewFile;
  source?: boolean;
  line?: number | null;
  onOpen?: (item: DirectoryItem, element: HTMLElement) => void;
  onMenu?: (item: DirectoryItem, x: number, y: number, element: HTMLButtonElement) => void;
  loadAsset?: (path: string, base: string, signal: AbortSignal) => Promise<Parameters<typeof markdownContent>[1] extends (...args: any[]) => Promise<infer Asset> ? Asset : never>;
  renderHtml?: MediaRenderer;
  renderPdf?: MediaRenderer;
  renderMarkdown?: typeof markdownContent;
  parseTable?: typeof parseTable;
  formatSize?: (bytes: number) => string;
  translate?: SideToolsTranslation;
  onNote?: (note: string) => void;
};

function Source({ text, line, onNote, translate: t }: { text: string; line?: number | null; onNote?: FilePreviewContentProps['onNote']; translate: SideToolsTranslation }) {
  const lines = text.split(/\r?\n/);
  const start = Math.max(0, Math.min(lines.length - 5000, (line || 1) - 2500));
  const end = Math.min(lines.length, start + 5000);
  const target = useRef<HTMLSpanElement>(null);
  const note = line && line > lines.length ? t('filePreview.source.noLine', { line, total: lines.length })
    : lines.length > 5000 ? t('filePreview.source.truncated', { start: start + 1, end, total: lines.length }) : '';
  useLayoutEffect(() => { onNote?.(note); }, [note, onNote]);
  useLayoutEffect(() => { target.current?.scrollIntoView?.({ block: 'center' }); }, [line, text]);
  return <pre className="file-preview-source">{lines.slice(start, end).map((value, index) => {
    const number = start + index + 1;
    const selected = number === line;
    return <span key={number} id={`line-${number}`} className={`file-preview-line${selected ? ' on' : ''}`} ref={selected ? target : undefined}>
      <span className="file-preview-line-number" aria-hidden="true">{number}</span>{value || ' '}
    </span>;
  })}</pre>;
}

function ImagePreview({ file, onNote, translate: t }: Pick<FilePreviewContentProps, 'file' | 'onNote'> & { translate: SideToolsTranslation }) {
  const [zoom, setZoom] = useState(1);
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!file.bytes) return;
    const href = URL.createObjectURL(new Blob([file.bytes], { type: file.mime }));
    setUrl(href);
    return () => URL.revokeObjectURL(href);
  }, [file.bytes, file.mime]);
  if (failed) return <div role="alert">{t('filePreview.image.failed')} {t('filePreview.image.failedHint')}</div>;
  return <>
    <div className="file-preview-media-tools">
      <Button className="btn" onClick={() => setZoom(value => Math.max(.25, value - .25))} aria-label={t('filePreview.image.zoomOut')}>−</Button>
      <span>{Math.round(zoom * 100)}%</span>
      <Button className="btn" onClick={() => setZoom(value => Math.min(3, value + .25))} aria-label={t('filePreview.image.zoomIn')}>＋</Button>
      <Button className="btn" onClick={() => setZoom(1)}>{t('filePreview.image.fit')}</Button>
    </div>
    <div className="file-preview-image">
      <img alt={file.name} src={(file.bytes ? url : `data:${file.mime};base64,${file.data}`) || undefined}
        style={{ width: `${zoom * 100}%` }} onError={() => setFailed(true)}
        onLoad={event => onNote?.(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`)} />
    </div>
  </>;
}

function RenderedDocument({ file, render, renderMarkdown, loadAsset, onNote, translate: t }: {
  file: PreviewFile; render?: MediaRenderer; renderMarkdown?: typeof markdownContent;
  loadAsset?: FilePreviewContentProps['loadAsset']; onNote?: FilePreviewContentProps['onNote']; translate: SideToolsTranslation;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const lifetime = new AbortController();
    setStatus('loading');
    async function paint(container: HTMLElement) {
      if (render) await render(container, file, lifetime.signal);
      else if (renderMarkdown) {
        const result = await renderMarkdown(file.text ?? '', (path: string) => {
          if (!loadAsset) return Promise.reject(new Error('resource'));
          return loadAsset(path, file.path, lifetime.signal);
        });
        if (lifetime.signal.aborted) return;
        container.append(result.article);
        onNote?.(String(result.note));
      }
    }
    void paint(element).then(
      () => { if (!lifetime.signal.aborted) setStatus('ready'); },
      () => { if (!lifetime.signal.aborted) setStatus('failed'); },
    );
    return () => {
      lifetime.abort();
      for (const child of [...element.childNodes]) child.remove();
    };
  }, [file, loadAsset, onNote, render, renderMarkdown]);
  return <>
    <div ref={host} hidden={status !== 'ready'} />
    {status === 'loading' && <DelayedWait label={t('filePreview.loading')}>{t('filePreview.loading')}</DelayedWait>}
    {status === 'failed' && <div role="alert">{t('filePreview.error.preview')}</div>}
  </>;
}

function TablePreview({ file, onNote, parseTable: parse, translate: t }: Pick<FilePreviewContentProps, 'file' | 'onNote'> & { parseTable: typeof parseTable; translate: SideToolsTranslation }) {
  const { rows, truncated } = parse(file.text ?? '', file.delimiter);
  const [header = [], ...body] = rows;
  const note = truncated ? t('filePreview.table.truncated')
    : `${t('filePreview.table.rows', { count: body.length })} · ${t('filePreview.table.columns', { count: Math.max(0, ...rows.map(row => row.length)) })}`;
  useLayoutEffect(() => { onNote?.(note); }, [note, onNote]);
  return <div className="file-preview-table"><table>
    <thead><tr>{header.map((cell, index) => <th scope="col" key={index}>{cell}</th>)}</tr></thead>
    <tbody>{body.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column}>{cell}</td>)}</tr>)}</tbody>
  </table></div>;
}

export function FilePreviewContent({ file, source, line = file.line, onOpen, onMenu, loadAsset, renderHtml, renderPdf, renderMarkdown, parseTable, formatSize, translate: t = untranslated, onNote }: FilePreviewContentProps) {
  if (file.kind === 'directory') {
    const items = file.items ?? [];
    return <div className="directory-view">
      <div className="dir-head"><h3 className="dir-title">{file.name}</h3>
        <p className="dir-desc">{t('filePreview.dir.items', { count: items.length })}</p></div>
      {items.length ? <div className="directory-grid">{items.map(item => <Button key={item.path} className="dir-card"
        onClick={event => onOpen?.(item, event.currentTarget)}
        onContextMenu={event => {
          if (!onMenu) return;
          event.preventDefault();
          const bounds = event.currentTarget.getBoundingClientRect();
          if (event.clientX || event.clientY) onMenu(item, event.clientX, event.clientY, event.currentTarget);
          else onMenu(item, bounds.left, bounds.bottom + 4, event.currentTarget);
        }}>
        <span className="dir-card-icon"><ToolIcon name={item.kind === 'directory' ? 'folder' : 'file'} /></span>
        <span className="dir-card-info"><span className="dir-card-name">{item.name}</span>
          <span className="dir-card-meta">{item.kind === 'directory' ? t('filePreview.dir.folder') : formatSize?.(item.size)}</span></span>
      </Button>)}</div> : <div className="dir-empty">{t('filePreview.dir.empty')}</div>}
    </div>;
  }
  if (source || file.kind === 'text' || (file.kind === 'html' && !renderHtml)) return <Source text={file.text ?? ''} line={line} onNote={onNote} translate={t} />;
  if (file.kind === 'markdown' && renderMarkdown) return <RenderedDocument key={file.path} file={file} loadAsset={loadAsset} renderMarkdown={renderMarkdown} onNote={onNote} translate={t} />;
  if (file.kind === 'image') return <ImagePreview key={file.path} file={file} onNote={onNote} translate={t} />;
  if (file.kind === 'table' && parseTable) return <TablePreview file={file} parseTable={parseTable} onNote={onNote} translate={t} />;
  const render = file.kind === 'html' ? renderHtml : file.kind === 'pdf' ? renderPdf : undefined;
  if (render) return <RenderedDocument key={file.path} file={file} render={render} translate={t} />;
  return <div className="file-preview-state">{t('filePreview.error.unsupported')} {file.reason}</div>;
}
