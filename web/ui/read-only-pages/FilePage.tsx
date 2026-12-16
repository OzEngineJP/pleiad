import { useEffect, useMemo, useState } from 'react';
import { parseTable } from '../../file-preview-content.mjs';
import { t } from '../../i18n.mjs';
import { date, pageUrl, request, sessionId, size, text } from '../../pages/bridge.mjs';
import { markdownForFile, readMarkdownAsset } from '../../pages/markdown.mjs';
import { readPdf } from '../../pages/media.mjs';
import { Button } from '../components/Button';
import { kindOf } from '../preview/kinds';
import { Preview, type PreviewFile, type PreviewHost } from '../preview/Preview';
import type { SideToolsTranslation } from '../side-tools/translations';
import { Directory } from './Lists';
import { HtmlFrame, type FinishRead } from './Media';
import type { PageFile } from './model';

const translate: SideToolsTranslation = (key, options) => {
  if (key === 'filePreview.source.truncated') return text('sourceLimit', { ...options, from:options?.start, to:options?.end });
  if (key === 'filePreview.table.truncated') return text('tableLimit');
  return String(t(key, options));
};

export function FilePage({ file, attachment, source, onSource, finish }: {
  file: PageFile; attachment: boolean; source: boolean; onSource: (source: boolean) => void; finish: FinishRead;
}) {
  if (file.kind === 'directory') return <DirectoryPage file={file} finish={finish} />;
  return <FilePreview file={file} attachment={attachment} source={source} onSource={onSource} finish={finish} />;
}

function DirectoryPage({ file, finish }: { file: PageFile; finish: FinishRead }) {
  useEffect(() => { finish(); }, [finish]);
  return <Directory file={{ ...file, items:file.items ?? [] }} />;
}

/** 画像の絵の URL（バイト列なら blob:、base64 なら data:） */
function useImageSource(file: PageFile) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (file.kind !== 'image' || !file.bytes) return;
    const href = URL.createObjectURL(new Blob([file.bytes], { type:file.mime }));
    setUrl(href);
    return () => URL.revokeObjectURL(href);
  }, [file]);
  if (file.kind !== 'image') return undefined;
  return file.bytes ? url : file.data ? `data:${file.mime};base64,${file.data}` : undefined;
}

function FilePreview({ file, attachment, source, onSource, finish }: {
  file: PageFile; attachment: boolean; source: boolean; onSource: (source: boolean) => void; finish: FinishRead;
}) {
  const src = useImageSource(file);
  const preview = useMemo((): PreviewFile => {
    const kind = kindOf(file.kind, file.name);
    return {
      id:file.path, name:file.name, kind, path:file.path,
      meta:text('fetched', { time:date(file.fetchedAt), size:size(file.size) }),
      text:file.text, src, bytes:file.bytes ?? (file.kind === 'pdf' && file.data ? Uint8Array.from(atob(file.data), value => value.charCodeAt(0)) : undefined),
      line:file.line ?? undefined, delimiter:file.delimiter,
      // i18n-dynamic: errors.
      note:kind === 'none' ? text(`errors.${file.reasonCode ?? 'unsupported'}`) : undefined,
    };
  }, [file, src]);
  const host = useMemo((): PreviewHost => ({
    content:{ renderMarkdown:markdownForFile(file), loadAsset:readMarkdownAsset, parseTable, translate },
    html:({ onReady, onBar }) => <HtmlFrame file={file} onReady={onReady} onBar={onBar} />,
    readPdf,
    download:file.downloadable ? pageUrl('api/raw', file.path, { download:'1' }) : undefined,
    fileMenu:(x, y) => request('file-menu', { path:file.path, kind:'file', x, y }),
    ready:finish,
  }), [file, finish]);
  return <Preview file={preview} where="panel" scope={sessionId} host={host}
    view={source ? 'source' : 'render'} onView={view => onSource(view === 'source')}
    footer={attachment && <div className="pv-foot">
      <Button className="primary" onClick={() => request('use-file', { path:file.path })}>{text('useFile')}</Button>
    </div>} />;
}
