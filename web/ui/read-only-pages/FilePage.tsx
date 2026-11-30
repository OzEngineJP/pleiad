import { useEffect, useMemo, useState } from 'react';
import { parseTable } from '../../file-preview-content.mjs';
import { t } from '../../i18n.mjs';
import { pageUrl, request, text } from '../../pages/bridge.mjs';
import { markdownForFile, readMarkdownAsset } from '../../pages/markdown.mjs';
import { Button } from '../components/Button';
import { FilePreviewContent } from '../side-tools/FilePreviewContent';
import type { SideToolsTranslation } from '../side-tools/translations';
import { Directory, Metadata } from './Lists';
import { HtmlPage, PdfPage, type FinishRead } from './Media';
import type { PageFile } from './model';

const translate: SideToolsTranslation = (key, options) => {
  if (key === 'filePreview.source.truncated') return text('sourceLimit', { ...options, from:options?.start, to:options?.end });
  if (key === 'filePreview.table.truncated') return text('tableLimit');
  return String(t(key, options));
};

export function FilePage({ file, attachment, source, finish }: { file: PageFile; attachment: boolean; source: boolean; finish: FinishRead }) {
  const showSource = source && typeof file.text === 'string';
  const waitsForContent = !showSource && ['html', 'pdf', 'markdown'].includes(file.kind);
  useEffect(() => { if (!waitsForContent) finish(); }, [waitsForContent, finish]);
  if (file.kind === 'directory') return <Directory file={{ ...file, items:file.items ?? [] }} />;
  return <>
    <Metadata file={file} />
    <div className="file-body">
      {!showSource && file.kind === 'html' ? <HtmlPage file={file} finish={finish} />
        : !showSource && file.kind === 'pdf' ? <PdfPage file={file} finish={finish} />
        : <FileBody key={`${file.kind}:${showSource}`} file={file} source={showSource} finish={finish} />}
    </div>
    {attachment && <div className="attachment-actions">
      <Button className="primary" onClick={() => request('use-file', { path:file.path })}>{text('useFile')}</Button>
    </div>}
  </>;
}

function FileBody({ file, source, finish }: { file: PageFile; source: boolean; finish: FinishRead }) {
  const [note, setNote] = useState('');
  const renderMarkdown = useMemo(() => markdownForFile(file), [file]);
  const preview = useMemo(() => ({ ...file, line:file.line ?? undefined }), [file]);
  const sourceView = source || file.kind === 'text';
  if (!source && !['text', 'markdown', 'table', 'image'].includes(file.kind)) return <>
    {/* i18n-dynamic: errors. */}
    <p className="empty">{text(`errors.${file.reasonCode ?? 'unsupported'}`)}</p>
    {file.downloadable && <a className="download" href={pageUrl('api/raw', file.path, { download:'1' })} download={file.name}>
      {text('download')}
    </a>}
  </>;
  return <>
    {sourceView && note && <p className="limit-note">{note}</p>}
    <FilePreviewContent file={preview} pageLayout source={source}
      renderMarkdown={renderMarkdown} loadAsset={readMarkdownAsset} parseTable={parseTable}
      translate={translate} onNote={setNote} onDocumentRead={finish} />
    {!sourceView && note && <p className="limit-note">{note}</p>}
  </>;
}
