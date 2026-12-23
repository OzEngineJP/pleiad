import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { SOURCE_LINE_LIMIT, type markdownContent, type parseTable } from '../../file-preview-content.mjs';
import { ToolIcon } from './ToolIcon';
import { Button } from '../components/Button';
import { DelayedWait } from '../components/DelayedWait';
import { useShownMotion } from '../components/useShownMotion';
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
  partial?: 'head' | 'tail';
  mime?: string;
  data?: string;
  bytes?: Uint8Array<ArrayBuffer>;
  /** 画像を読む URL（本体の右パネル。/file-preview は画像の中身を返さず、ホストの /local-file から読む） */
  url?: string;
  reason?: string;
};
type MediaRenderer = (element: HTMLElement, file: PreviewFile, signal: AbortSignal) => void | Promise<void>;
export type FilePreviewContentProps = {
  file: PreviewFile;
  source?: boolean;
  line?: number | null;
  onOpen?: (item: DirectoryItem, element: HTMLElement) => void;
  onMenu?: (item: DirectoryItem, x: number, y: number, element: HTMLButtonElement) => void;
  loadAsset?: (path: string, base: string, signal: AbortSignal) => ReturnType<Parameters<typeof markdownContent>[2]>;
  renderHtml?: MediaRenderer;
  renderPdf?: MediaRenderer;
  renderMarkdown?: typeof markdownContent;
  parseTable?: typeof parseTable;
  formatSize?: (bytes: number) => string;
  translate?: SideToolsTranslation;
  onNote?: (note: string) => void;
  pageLayout?: boolean;
  onDocumentRead?: (error?: unknown) => void;
};

function Source({ text, line, partial, onNote, pageLayout, translate: t }: { text: string; line?: number | null; partial?: PreviewFile['partial']; onNote?: FilePreviewContentProps['onNote']; pageLayout?: boolean; translate: SideToolsTranslation }) {
  const lines = text.split(/\r?\n/);
  if (partial && !lines.at(-1) && lines.length > 1) lines.pop();
  const tail = partial === 'tail';
  const outside = partial && line && (tail || line > lines.length);
  const selectedLine = outside ? undefined : pageLayout && line ? Math.max(1, Math.min(line, lines.length)) : line;
  const start = tail ? Math.max(0, lines.length - SOURCE_LINE_LIMIT) : Math.max(0, Math.min(lines.length - SOURCE_LINE_LIMIT, (selectedLine || 1) - 2500));
  const end = Math.min(lines.length, start + SOURCE_LINE_LIMIT);
  const target = useRef<HTMLSpanElement>(null);
  const note = outside ? t('filePreview.source.outside', { line }) : partial ? '' : !pageLayout && line && line > lines.length ? t('filePreview.source.noLine', { line, total: lines.length })
    : lines.length > SOURCE_LINE_LIMIT ? t('filePreview.source.truncated', { start: start + 1, end, total: lines.length }) : '';
  useLayoutEffect(() => { onNote?.(note); }, [note, onNote]);
  useLayoutEffect(() => { if (!partial) target.current?.scrollIntoView?.({ block: 'center' }); }, [line, text, partial]);
  return <pre className={pageLayout ? 'source' : 'file-preview-source'} role={pageLayout ? 'region' : undefined} aria-label={pageLayout ? t('pages:source') : undefined}>{lines.slice(start, end).map((value, index) => {
    const number = start + index + 1;
    const selected = number === selectedLine;
    return <span key={number} id={tail ? undefined : `line-${number}`} className={pageLayout ? `source-line${selected ? ' selected' : ''}` : `file-preview-line${selected ? ' on' : ''}`} ref={selected ? target : undefined}>
      {!tail && <span className={pageLayout ? 'line-number' : 'file-preview-line-number'} aria-hidden="true">{number}</span>}{pageLayout ? <code>{value || ' '}</code> : value || ' '}
    </span>;
  })}</pre>;
}

function ImagePreview({ file, onNote, pageLayout, translate: t }: Pick<FilePreviewContentProps, 'file' | 'onNote' | 'pageLayout'> & { translate: SideToolsTranslation }) {
  const [zoom, setZoom] = useState(1);
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  const [actualSize, setActualSize] = useState(false);
  useEffect(() => {
    if (!file.bytes) return;
    const href = URL.createObjectURL(new Blob([file.bytes], { type: file.mime }));
    setUrl(href);
    return () => URL.revokeObjectURL(href);
  }, [file.bytes, file.mime]);
  if (failed) return <div role="alert">{t('filePreview.image.failed')} {t('filePreview.image.failedHint')}</div>;
  const src = (file.bytes ? url : file.url ?? `data:${file.mime};base64,${file.data}`) || undefined;
  if (pageLayout) return <img className={actualSize ? 'image-preview actual-size' : 'image-preview'} alt={file.name}
    src={src} onClick={() => setActualSize(value => !value)} onError={() => setFailed(true)} />;
  return <>
    <div className="file-preview-media-tools">
      <Button className="btn" onClick={() => setZoom(value => Math.max(.25, value - .25))} aria-label={t('filePreview.image.zoomOut')}>−</Button>
      <span>{Math.round(zoom * 100)}%</span>
      <Button className="btn" onClick={() => setZoom(value => Math.min(3, value + .25))} aria-label={t('filePreview.image.zoomIn')}>＋</Button>
      <Button className="btn" onClick={() => setZoom(1)}>{t('filePreview.image.fit')}</Button>
    </div>
    <div className="file-preview-image">
      <img alt={file.name} src={src}
        style={{ width: `${zoom * 100}%` }} onError={() => setFailed(true)}
        onLoad={event => onNote?.(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`)} />
    </div>
  </>;
}

function RenderedDocument({ file, render, renderMarkdown, loadAsset, onNote, onDocumentRead, translate: t }: {
  file: PreviewFile; render?: MediaRenderer; renderMarkdown?: typeof markdownContent;
  loadAsset?: FilePreviewContentProps['loadAsset']; onNote?: FilePreviewContentProps['onNote'];
  onDocumentRead?: FilePreviewContentProps['onDocumentRead']; translate: SideToolsTranslation;
}) {
  const host = useRef<HTMLDivElement>(null);
  const article = useRef<HTMLElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  useShownMotion<HTMLDivElement>(status === 'ready', { ref: host });
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const lifetime = new AbortController();
    setStatus('loading');
    const content = render && element.ownerDocument.createElement('div');
    if (content) element.append(content);
    async function paint() {
      if (render && content) await render(content, file, lifetime.signal);
      else if (renderMarkdown && article.current) {
        const note = await renderMarkdown(article.current, file.text ?? '', (path: string) => {
          if (!loadAsset) return Promise.reject(new Error('resource'));
          return loadAsset(path, file.path, lifetime.signal);
        }, lifetime.signal);
        if (!lifetime.signal.aborted) onNote?.(note);
      }
    }
    void paint().then(
      () => { if (!lifetime.signal.aborted) { setStatus('ready'); onDocumentRead?.(); } },
      error => { if (!lifetime.signal.aborted) { setStatus('failed'); onDocumentRead?.(error); } },
    );
    return () => { lifetime.abort(); if (content) content.remove(); };
  }, [file, loadAsset, onNote, onDocumentRead, render, renderMarkdown]);
  return <>
    <div ref={host}>
      {renderMarkdown && <div><article className="body file-preview-document" ref={article} /></div>}
    </div>
    {status === 'loading' && <DelayedWait label={t('filePreview.loading')}>{t('filePreview.loading')}</DelayedWait>}
    {status === 'failed' && !onDocumentRead && <div role="alert">{t('filePreview.error.preview')}</div>}
  </>;
}

function TablePreview({ file, onNote, pageLayout, parseTable: parse, translate: t }: Pick<FilePreviewContentProps, 'file' | 'onNote' | 'pageLayout'> & { parseTable: typeof parseTable; translate: SideToolsTranslation }) {
  const { rows, truncated } = parse(file.text ?? '', file.delimiter, undefined, undefined, !!file.partial);
  const [header = [], ...body] = rows;
  const note = file.partial ? '' : truncated ? t('filePreview.table.truncated')
    : pageLayout ? '' : `${t('filePreview.table.rows', { count: body.length })} · ${t('filePreview.table.columns', { count: Math.max(0, ...rows.map(row => row.length)) })}`;
  useLayoutEffect(() => { onNote?.(note); }, [note, onNote]);
  return <div className={pageLayout ? 'table-scroll' : 'file-preview-table'}><table className={pageLayout ? 'data-table' : undefined}>
    <thead><tr>{header.map((cell, index) => <th scope="col" key={index}>{cell}</th>)}</tr></thead>
    <tbody>{body.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column}>{cell}</td>)}</tr>)}</tbody>
  </table></div>;
}

export function FilePreviewContent({ file, source, line = file.line, onOpen, onMenu, loadAsset, renderHtml, renderPdf, renderMarkdown, parseTable, formatSize, translate: t = untranslated, onNote, pageLayout, onDocumentRead }: FilePreviewContentProps) {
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
  if (source || file.kind === 'text' || (file.kind === 'html' && !renderHtml)) return <Source partial={file.partial} text={file.text ?? ''} line={line} onNote={onNote} pageLayout={pageLayout} translate={t} />;
  if (file.kind === 'markdown' && renderMarkdown) return <RenderedDocument key={file.path} file={file} loadAsset={loadAsset} renderMarkdown={renderMarkdown} onNote={onNote} onDocumentRead={onDocumentRead} translate={t} />;
  if (file.kind === 'image') return <ImagePreview key={file.path} file={file} onNote={onNote} pageLayout={pageLayout} translate={t} />;
  if (file.kind === 'table' && parseTable) return <TablePreview file={file} parseTable={parseTable} onNote={onNote} pageLayout={pageLayout} translate={t} />;
  const render = file.kind === 'html' ? renderHtml : file.kind === 'pdf' ? renderPdf : undefined;
  if (render) return <RenderedDocument key={file.path} file={file} render={render} translate={t} onDocumentRead={onDocumentRead} />;
  return <div className="file-preview-state">{t('filePreview.error.unsupported')} {file.reason}</div>;
}
