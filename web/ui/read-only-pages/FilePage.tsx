import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { parseTable } from '../../file-preview-content.mjs';
import { t } from '../../i18n.mjs';
import { MERMAID_SOURCE_MAX } from '../../page-frame.mjs';
import { date, pageUrl, previewComments, request, requestResult, sessionId, size, text, watchComments } from '../../pages/bridge.mjs';
import { markdownForFile, readMarkdownAsset } from '../../pages/markdown.mjs';
import { readPdf } from '../../pages/media.mjs';
import { Button } from '../components/Button';
import type { MermaidResult } from '../preview/kind-bodies';
import { kindOf } from '../preview/kinds';
import { Preview, type PreviewFile, type PreviewHost } from '../preview/Preview';
import type { SideToolsTranslation } from '../side-tools/translations';
import { Directory } from './Lists';
import { HtmlFrame, type FinishRead } from './Media';
import type { PageFile } from './model';

/** Mermaid の図をホストに頼んで待つ長さ（ホストの描画の上限 15 秒より少し長く。届かない読み手ではソースへ戻す） */
const MERMAID_WAIT = 20_000;
/** 本体の右パネル（同じ origin の iframe）に図にしてもらう。Chrome のタブでは頼めないので、すぐ unavailable（ソースへ戻す） */
function hostMermaid(source: string): Promise<MermaidResult> {
  if (parent === window || source.length > MERMAID_SOURCE_MAX) return Promise.resolve({ reason:'unavailable' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<MermaidResult>(resolve => { timer = setTimeout(() => resolve({ reason:'unavailable' }), MERMAID_WAIT); });
  const asked = (requestResult('mermaid', { source }) as Promise<MermaidResult>).catch((): MermaidResult => ({ reason:'unavailable' }));
  return Promise.race([asked, late]).finally(() => clearTimeout(timer));
}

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
  const image = useImageSource(file);
  // コメントの道具は、束（CommentTray）のあるメインの会話のページだけで出す（ホストが知らせる）
  const comments = useSyncExternalStore(watchComments, previewComments);
  // 左右に並べる差分はタブの URL に残さない（?view= は原文かどうかだけ）
  const [split, setSplit] = useState(false);
  const preview = useMemo((): PreviewFile => {
    const found = kindOf(file.kind, file.name);
    // 動画は元のファイルを読めるときだけ（大きすぎるものは見せられない知らせ）
    const kind = found === 'video' && !file.downloadable ? 'none' : found;
    const src = kind === 'video' ? pageUrl('api/raw', file.path) : image;
    return {
      id:file.path, name:file.name, kind, path:file.path,
      meta:text('fetched', { time:date(file.fetchedAt), size:size(file.size) }),
      text:file.text, src, bytes:file.bytes ?? (file.kind === 'pdf' && file.data ? Uint8Array.from(atob(file.data), value => value.charCodeAt(0)) : undefined),
      line:file.line ?? undefined, delimiter:file.delimiter,
      // i18n-dynamic: errors.
      note:kind === 'none' ? text(`errors.${file.reasonCode ?? 'unsupported'}`) : undefined,
    };
  }, [file, image]);
  const host = useMemo((): PreviewHost => ({
    content:{ renderMarkdown:markdownForFile(file), loadAsset:readMarkdownAsset, parseTable, translate },
    html:({ onReady, onBar }) => <HtmlFrame file={file} onReady={onReady} onBar={onBar} />,
    readPdf,
    mermaid:hostMermaid,
    download:file.downloadable ? pageUrl('api/raw', file.path, { download:'1' }) : undefined,
    fileMenu:(x, y) => request('file-menu', { path:file.path, kind:'file', x, y }),
    ready:finish,
  }), [file, finish]);
  return <Preview file={preview} where="panel" scope={sessionId} comments={comments} host={host}
    view={source ? 'source' : split ? 'split' : 'render'}
    onView={view => { setSplit(view === 'split'); onSource(view === 'source'); }}
    footer={attachment && <div className="pv-foot">
      <Button className="primary" onClick={() => request('use-file', { path:file.path })}>{text('useFile')}</Button>
    </div>} />;
}
