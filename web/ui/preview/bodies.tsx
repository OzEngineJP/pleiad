// プレビューの種類ごとの中身。どれも doc（拡大する面）の中に、拡大しない大きさ（doc の px）で描く。
// 大きさは Preview が doc を測って決めるので、中身は自分の自然な大きさで置くだけ。
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { markdownContent, parseTable } from '../../file-preview-content.mjs';
import { t } from '../../i18n.mjs';
import { FilePreviewContent, type FilePreviewContentProps } from '../side-tools/FilePreviewContent';
import type { SideToolsTranslation } from '../side-tools/translations';
import type { Box } from './ink';
import { DiffBody, JsonBody, MermaidBody, VideoBody, type MermaidResult } from './kind-bodies';
import type { ChatRef } from './comments';
import type { PvKind } from './kinds';

export type PreviewFile = {
  /** 書き込みを分ける鍵（ふつうはパス） */
  id: string;
  name: string;
  kind: PvKind;
  path?: string;
  /** 見出しの名前の右（大きさ・読んだ時刻） */
  meta?: string;
  text?: string;
  /** 原文は大きすぎて返せない（表示は原本を流して行う） */
  sourceLimited?: boolean;
  partial?: 'head' | 'tail';
  /** 画像・svg の絵（blob: か data:）・動画・PDF の元のファイルの URL */
  src?: string;
  bytes?: Uint8Array<ArrayBuffer>;
  line?: number;
  delimiter?: string;
  /** 見せられないときの知らせ */
  note?: string;
  /** パスの無いもの（会話の中の画像・図）の指し方。コメントに写す（comment-text.mjs が AI への文のパスの代わりにする） */
  ref?: ChatRef;
};

export type PreviewHost = {
  content?: {
    renderMarkdown?: typeof markdownContent;
    loadAsset?: FilePreviewContentProps['loadAsset'];
    parseTable?: typeof parseTable;
    translate?: SideToolsTranslation;
  };
  /** HTML の中身（読み手ごとに作り方が違う: 右パネルのページは html-key の iframe）。picture は送る PNG の下地を作るのに使う */
  html?: (props: { onReady: (error?: unknown) => void; onBar: (bar: ReactNode) => void;
    picture: { current?: (page: number, crop?: Box) => Promise<Picture | undefined> } }) => ReactNode;
  readPdf?: (source: Uint8Array<ArrayBuffer> | string, signal: AbortSignal) => Promise<PDFDocumentProxy | undefined>;
  /** Mermaid の図にする（描けない読み手は渡さない: ソースへ戻る） */
  mermaid?: (source: string) => Promise<MermaidResult>;
  /** 元のファイルを落とす先（保存・見せられない種類のリンク） */
  download?: string;
  reveal?: () => void;
  openDefault?: () => void;
  openBrowser?: () => void;
  /** ファイルの操作のメニュー（アプリのメニューを x, y に開く） */
  fileMenu?: (x: number, y: number) => void;
  /** 中身を読み終えた（失敗なら error） */
  ready?: (error?: unknown) => void;
};

export type Picture = { source: CanvasImageSource; crop: Box; upscale?: number };
export type PdfInfo = { count: number; pageW: number; pageH: number; gap: number };
/** 見えている doc の縦の範囲と、止まった後の倍率（PDF が見えるページだけ描くため） */
export type Visible = { y0: number; y1: number; z: number };

/** 動画の操作（Preview のキー・タップ・書き込みの道具から呼ぶ） */
export type Media = { toggle: () => void; pause: () => void; seek: (seconds: number) => void };

export type BodyProps = {
  file: PreviewFile;
  view: string;
  host: PreviewHost;
  visible: Visible;
  onReady: (error?: unknown) => void;
  onNote: (note: string) => void;
  onBar: (bar: ReactNode) => void;
  onPdf: (info: PdfInfo) => void;
  picture: { current?: (page: number, crop?: Box) => Promise<Picture | undefined> };
  /** 拡大しない層（動画の操作の帯の置き場）。面の中・doc の外 */
  over: HTMLElement | null;
  media: { current?: Media };
  /** 動画の今の時刻（コメントの札を時刻で絞るため） */
  onTime?: (seconds: number) => void;
  /** 動画の帯の上に重ねるもの（コメントの時刻の印）。長さを受けて描く */
  track?: (total: number) => ReactNode;
};

/** doc に付ける種類の名前（見た目は preview.css） */
export function docClass(kind: PvKind, view: string) {
  if (view === 'source' || kind === 'code') return 'doc-code';
  if (kind === 'json') return 'doc-json';
  if (kind === 'diff') return `doc-diff${view === 'split' ? ' split' : ''}`;
  if (kind === 'mermaid') return 'img checker';
  if (kind === 'video') return 'doc-video';
  if (kind === 'image') return 'img';
  if (kind === 'svg') return 'img checker';
  if (kind === 'md') return 'doc-md';
  if (kind === 'csv') return 'doc-csv';
  if (kind === 'html') return 'doc-html';
  if (kind === 'pdf') return 'doc-pdf';
  return '';
}

/** 自分で読み終えを知らせる種類（ほかは描いたらすぐ読み終え） */
export const waitsForBody = (kind: PvKind, view: string) => kind === 'video'
  || (view !== 'source' && ['md', 'html', 'pdf', 'json', 'diff', 'mermaid'].includes(kind));

export function Body(props: BodyProps) {
  const { file, view } = props;
  if (file.kind === 'video') return <VideoBody {...props} />;
  if (view !== 'source' && (file.kind === 'image' || file.kind === 'svg')) return <ImageBody {...props} />;
  if (view !== 'source' && file.kind === 'html') return <>{props.host.html?.({ onReady:props.onReady, onBar:props.onBar, picture:props.picture })}</>;
  if (view !== 'source' && file.kind === 'pdf') return <PdfBody {...props} />;
  // 読めない・描けないときは、ソースの表示へ戻す
  const source = <TextBody {...props} view="source" />;
  if (view !== 'source' && file.kind === 'json') return <JsonBody {...props} fallback={source} />;
  if (view !== 'source' && file.kind === 'diff') return <DiffBody {...props} />;
  if (view !== 'source' && file.kind === 'mermaid') return <MermaidBody {...props} fallback={source} />;
  return <TextBody {...props} />;
}

function ImageBody({ file, onReady, picture }: BodyProps) {
  const image = useRef<HTMLImageElement>(null);
  const [size, setSize] = useState<[number, number]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!size) return;
    picture.current = async () => image.current ? { source:image.current, crop:{ x:0, y:0, w:size[0], h:size[1] } } : undefined;
    return () => { picture.current = undefined; };
  }, [size, picture]);
  if (failed) return <p className="pv-fail" role="alert">{t('filePreview.image.failed')} {t('filePreview.image.failedHint')}</p>;
  return <img ref={image} className="pv-img" alt={file.name} src={file.src} draggable={false}
    style={size ? { width:size[0], height:size[1] } : undefined}
    onLoad={event => {
      const { naturalWidth, naturalHeight } = event.currentTarget;
      setSize([naturalWidth || 300, naturalHeight || 150]);
      onReady();
    }}
    onError={() => { setFailed(true); onReady(); }} />;
}

/** md・コード・表・ソース。今の読み物の表示（FilePreviewContent）をそのまま doc に置く */
function TextBody({ file, view, host, onReady, onNote }: BodyProps) {
  const coarse = view === 'source' ? 'text' : file.kind === 'md' ? 'markdown' : file.kind === 'csv' ? 'table' : 'text';
  const limited = view === 'source' && file.sourceLimited === true;
  const preview = useMemo(() => ({ kind:coarse, name:file.name, path:file.path ?? file.name, text:file.text ?? '',
    line:file.line, delimiter:file.delimiter, partial:file.partial }), [coarse, file]);
  const content = host.content;
  useEffect(() => { if (limited) onReady(); }, [limited, onReady]);
  if (limited) return <p className="pv-fail" role="alert">{t('sessionContext.diff.tooLarge')}</p>;
  return <FilePreviewContent file={preview} pageLayout source={view === 'source'} renderMarkdown={content?.renderMarkdown}
    loadAsset={content?.loadAsset} parseTable={content?.parseTable} translate={content?.translate} onNote={onNote}
    onDocumentRead={onReady} />;
}

/** PDF のページの大きさ（pt）を画面の px へ */
const PT = 96 / 72;
const PDF_GAP = 18;
/** 描く細かさの上限（倍率 × 画素の密度） */
const PDF_MAX_SCALE = 4;

function PdfBody({ file, host, visible, onReady, onPdf, picture }: BodyProps) {
  const [doc, setDoc] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState<{ w: number; h: number }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const source = file.bytes?.slice() ?? file.src;
    if (!source || !host.readPdf) { onReady(new Error('unavailable')); return; }
    void host.readPdf(source, signal).then(async result => {
      if (signal.aborted || !result) return;
      const first = await result.getPage(1);
      if (signal.aborted) return;
      const viewport = first.getViewport({ scale:PT });
      const w = Math.round(viewport.width), h = Math.round(viewport.height);
      setDoc(result);
      setPage({ w, h });
      onPdf({ count:result.numPages, pageW:w, pageH:h, gap:PDF_GAP });
      onReady();
    }).catch(reason => { if (!signal.aborted) onReady(reason); });
    return () => controller.abort();
  }, [file, host, onReady, onPdf]);
  useEffect(() => {
    if (!doc || !page) return;
    picture.current = async number => {
      const source = await doc.getPage(number);
      const viewport = source.getViewport({ scale:PT * 2 });
      const canvas = new OffscreenCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const context = canvas.getContext('2d');
      if (!context) return undefined;
      await source.render({ canvas:null, canvasContext:context as unknown as CanvasRenderingContext2D, viewport }).promise;
      return { source:canvas, crop:{ x:0, y:(number - 1) * (page.h + PDF_GAP), w:page.w, h:page.h }, upscale:2 };
    };
    return () => { picture.current = undefined; };
  }, [doc, page, picture]);
  if (!doc || !page) return null;
  const scale = PT * Math.min(PDF_MAX_SCALE, Math.ceil(visible.z * (globalThis.devicePixelRatio || 1) * 2) / 2);
  const stride = page.h + PDF_GAP;
  return <>{Array.from({ length:doc.numPages }, (_, index) => {
    const top = index * stride;
    const shown = top + page.h > visible.y0 - page.h / 2 && top < visible.y1 + page.h / 2;
    return <div key={index} className="pg" style={{ width:page.w, height:page.h }}>
      {shown && <PdfCanvas key={scale} doc={doc} number={index + 1} scale={scale} />}
      {shown && <PdfText doc={doc} number={index + 1} />}
    </div>;
  })}</>;
}

function PdfCanvas({ doc, number, scale }: { doc: PDFDocumentProxy; number: number; scale: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let active = true;
    let task: { cancel: () => void; promise: Promise<unknown> } | undefined;
    void doc.getPage(number).then(page => {
      const target = canvas.current;
      if (!active || !target) return;
      const viewport = page.getViewport({ scale });
      target.width = Math.ceil(viewport.width);
      target.height = Math.ceil(viewport.height);
      task = page.render({ canvas:target, viewport });
      return task.promise;
    }).catch(() => {});
    return () => { active = false; task?.cancel(); };
  }, [doc, number, scale]);
  return <canvas ref={canvas} aria-hidden="true" />;
}

type Matrix = number[];
const multiply = (a: Matrix, b: Matrix) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3],
  a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
/** 字の幅を測る面（文字の層の字を、PDF の字の幅に横へ伸び縮みさせるため） */
let measure: OffscreenCanvasRenderingContext2D | null | undefined;
/** 字の高さのうち、基準の線より上の割合（書体が言わないとき） */
const ASCENT = 0.8;
type TextSpan = { str: string; style: CSSProperties };

/**
 * 描いているページの文字の層（pdf.js の text layer と同じ考え方）。透明な字を絵の上の同じ位置に重ね、選択・コピー・ページ内の検索を効かせる。
 * 選べるのは選択の道具のときだけ（preview.css の .pv-stage[data-tool=select]）。見えていないページの文字は取らない
 */
function PdfText({ doc, number }: { doc: PDFDocumentProxy; number: number }) {
  const [spans, setSpans] = useState<TextSpan[]>([]);
  useEffect(() => {
    let active = true;
    void doc.getPage(number).then(async page => {
      const viewport = page.getViewport({ scale:PT });
      const content = await page.getTextContent();
      if (!active) return;
      measure ??= typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1).getContext('2d') : null;
      const next: TextSpan[] = [];
      for (const item of content.items) {
        if (!('str' in item) || !item.str.trim()) continue;
        const tx = multiply(viewport.transform, item.transform);
        const style = content.styles[item.fontName];
        const angle = Math.atan2(tx[1], tx[0]) + (style?.vertical ? Math.PI / 2 : 0);
        const height = Math.hypot(tx[2], tx[3]);
        if (!height) continue;
        const ascent = height * (style?.ascent || (style?.descent ? 1 + style.descent : ASCENT));
        const left = angle ? tx[4] + ascent * Math.sin(angle) : tx[4];
        const top = angle ? tx[5] - ascent * Math.cos(angle) : tx[5] - ascent;
        const family = style?.fontFamily ?? 'sans-serif';
        const width = (style?.vertical ? item.height : item.width) * viewport.scale;
        let stretch = 1;
        if (measure && width > 0) {
          measure.font = `${height}px ${family}`;
          const natural = measure.measureText(item.str).width;
          if (natural > 0) stretch = width / natural;
        }
        next.push({ str:item.str, style:{ left, top, fontSize:height, fontFamily:family,
          transform:`rotate(${angle}rad) scaleX(${stretch})` } });
      }
      setSpans(next);
    }).catch(() => {});
    return () => { active = false; };
  }, [doc, number]);
  return <div className="pv-text">{spans.map((span, index) => <span key={index} style={span.style}>{span.str}</span>)}</div>;
}
