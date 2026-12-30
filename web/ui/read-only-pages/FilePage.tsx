import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { parseTable } from '../../file-preview-content.mjs';
import { t } from '../../i18n.mjs';
import { MERMAID_SOURCE_MAX } from '../../page-frame.mjs';
import { RAW_LIMIT, date, hosted, pageUrl, previewComments, previewCommentScope, previewWindow, request, requestResult, sendWindowAction, size, text, watchComments, watchWindow } from '../../pages/bridge.mjs';
import { markdownForFile, readMarkdownAsset } from '../../pages/markdown.mjs';
import { readPdf } from '../../pages/media.mjs';
import { Button } from '../components/Button';
import type { MermaidResult } from '../preview/kind-bodies';
import { kindOf } from '../preview/kinds';
import type { PreviewWindow as PreviewWindowControls } from '../preview/Head';
import { Preview, type PreviewFile, type PreviewHandle, type PreviewHost } from '../preview/Preview';
import type { SideToolsTranslation } from '../side-tools/translations';
import { Directory } from './Lists';
import { HtmlFrame, type FinishRead } from './Media';
import type { PageFile } from './model';

/** Mermaid の図をホストに頼んで待つ長さ（ホストの描画の上限 15 秒より少し長く。届かない読み手ではソースへ戻す） */
const MERMAID_WAIT = 20_000;
/** 本体の右パネル・別窓（iframe と別ホストの view）に図にしてもらう。Chrome のタブでは頼めないので、すぐ unavailable（ソースへ戻す） */
function hostMermaid(source: string): Promise<MermaidResult> {
  if (!hosted() || source.length > MERMAID_SOURCE_MAX) return Promise.resolve({ reason:'unavailable' });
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

export function FilePage({ file, attachment, source, onSource, onPart, finish }: {
  file: PageFile; attachment: boolean; source: boolean; onSource: (source: boolean) => void;
  onPart: (part: 'head' | 'tail') => void; finish: FinishRead;
}) {
  if (file.kind === 'directory') return <DirectoryPage file={file} finish={finish} />;
  return <FilePreview file={file} attachment={attachment} source={source} onSource={onSource} onPart={onPart} finish={finish} />;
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
  return file.bytes ? url : file.data ? `data:${file.mime};base64,${file.data}`
    : file.downloadable ? pageUrl('api/file', file.path, { v:String(file.fetchedAt) }) : undefined;
}

function FilePreview({ file, attachment, source, onSource, onPart, finish }: {
  file: PageFile; attachment: boolean; source: boolean; onSource: (source: boolean) => void;
  onPart: (part: 'head' | 'tail') => void; finish: FinishRead;
}) {
  const image = useImageSource(file);
  // コメントの道具は、束（CommentTray）の見えている会話のページだけで出す。置き場はその束の scope（スレッドは thread:…）。どちらもホストが知らせる
  const comments = useSyncExternalStore(watchComments, previewComments);
  const scope = useSyncExternalStore(watchComments, previewCommentScope);
  // 左右に並べる差分はタブの URL に残さない（?view= は原文かどうかだけ）
  const [split, setSplit] = useState(false);
  const preview = useMemo((): PreviewFile => {
    const found = file.partial && file.kind !== 'unsupported' && (file.kind !== 'table' || file.partial === 'tail' || file.line)
      ? 'code' : kindOf(file.kind, file.name);
    // 動画は元のファイルを範囲（Range）で読めるときだけ（api/file。古いホストは api/raw に戻す）
    const playable = file.streamable || file.downloadable;
    const kind = found === 'video' && !playable ? 'none' : found;
    const original = file.downloadable ? pageUrl('api/file', file.path) : undefined;
    const src = kind === 'video' ? pageUrl(file.streamable ? 'api/file' : 'api/raw', file.path) : kind === 'pdf' ? original : image;
    return {
      id:file.path, name:file.name, kind, path:file.path,
      meta:text('fetched', { time:date(file.fetchedAt), size:size(file.size) }),
      text:file.text, sourceLimited:file.sourceLimited, src, partial:file.partial,
      bytes:file.bytes ?? (file.kind === 'pdf' && file.data ? Uint8Array.from(atob(file.data), value => value.charCodeAt(0)) : undefined),
      line:file.line ?? undefined, delimiter:file.delimiter,
      // i18n-dynamic: errors.
      note:kind === 'none' ? text(`errors.${file.reasonCode ?? 'unsupported'}`) : undefined,
    };
  }, [file, image]);
  const host = useMemo((): PreviewHost => ({
    content:{ renderMarkdown:markdownForFile(file), loadAsset:readMarkdownAsset, parseTable, translate },
    html:({ onReady, onBar, picture }) => <HtmlFrame file={file} onReady={onReady} onBar={onBar} picture={picture} />,
    readPdf,
    mermaid:hostMermaid,
    download:file.streamable || file.downloadable
      ? pageUrl(file.streamable || file.size > RAW_LIMIT ? 'api/file' : 'api/raw', file.path, { download:'1' }) : undefined,
    fileMenu:(x, y) => request('file-menu', { path:file.path, kind:'file', x, y }),
    ready:finish,
  }), [file, finish]);
  // 窓か右パネルか。同じ読み取り専用ページが、右パネルの iframe とプレビューの窓（OS の窓）の iframe の両方に出る。
  // 描くのはどちらも共通の Preview で、違いはこの where と win だけ（窓用の別の描き方は持たない）。
  // 窓: where="modal"（枠いっぱいに広がる並び）。win は窓の外枠の操作（右パネルへ・最大化・タブを閉じる）を窓へ頼む。
  // 見出しの右の窓ボタン（.pv-win）は、窓の外枠（OS の最大化・閉じる、タブの帯のピン・⋮）が持つので page.css で隠し、
  // 見出しの二度押しの最大化と、狭いときの「…」の中の項目（右パネルに入れる・最大化）だけを win で使う。
  const frame = useSyncExternalStore(watchWindow, previewWindow);
  const handle = useRef<PreviewHandle>(null);
  const win = useMemo((): PreviewWindowControls | undefined => frame ? {
    toPanel:() => sendWindowAction('toPanel'),
    close:() => sendWindowAction('close'),
    ...(frame.max == null ? {} : { max:{ on:frame.max, toggle:() => sendWindowAction('max') } }),
  } : undefined, [frame]);
  // modal の Preview は Esc を受けない（枠の持ち主が閉じるため）。窓では画像の拡大・シートなど中のものだけ Esc で閉じる
  useEffect(() => {
    if (!frame) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && handle.current?.escape()) event.preventDefault(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [frame]);
  return <Preview file={preview} where={frame ? 'modal' : 'panel'} page win={win} handle={handle} scope={scope} comments={comments} host={host}
    onPart={onPart}
    view={source ? 'source' : split ? 'split' : 'render'}
    onView={view => { setSplit(view === 'split'); onSource(view === 'source'); }}
    footer={attachment && <div className="pv-foot">
      <Button className="primary" onClick={() => request('use-file', { path:file.path })}>{text('useFile')}</Button>
    </div>} />;
}
