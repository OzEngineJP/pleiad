import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { blockedOrigin, externalOrigin } from '../../browser-confirm-policy.mjs';
import { t } from '../../i18n.mjs';
import { api, text } from '../../pages/bridge.mjs';
import { browserEmbedded, readPdf, unavailablePreview } from '../../pages/media.mjs';
import { Button } from '../components/Button';
import { useShownMotion } from '../components/useShownMotion';
import { PdfPreview } from '../side-tools/PdfPreview';
import { PageError } from './Error';
import type { PageFile } from './model';

export type FinishRead = (error?: unknown) => void;

const translate = (key: string, values?: Record<string, unknown>) => String(t(key, values));

function BlockedNotice({ count, external, load }: { count: number; external: boolean; load: () => void }) {
  const notice = useShownMotion<HTMLDivElement>(count > 0);
  const button = useShownMotion<HTMLButtonElement>(external, { kind: 'fast' });
  return <div className="html-blocked" ref={notice}>
    <span role="status">{text('blocked.count', { count })}</span>
    <Button ref={button} onClick={load}>{text('blocked.loadOnce')}</Button>
  </div>;
}

export function HtmlPage({ file, finish }: { file: PageFile; finish: FinishRead }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const allowed = useRef(new Set<string>());
  const [url, setUrl] = useState<string>();
  const [blocked, setBlocked] = useState(new Map<string, string>());
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (browserEmbedded) { finish(); return; }
    const controller = new AbortController();
    const { signal } = controller;
    void api('html-key', [['path', file.path], ...Array.from(allowed.current, origin => ['once', origin])], signal)
      .then(result => {
        if (signal.aborted) return;
        setBlocked(new Map());
        setUrl(result.url);
        finish();
      }, error => { if (!signal.aborted && attempt === 0) finish(error); });
    return () => controller.abort();
  }, [file.path, finish, attempt]);
  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow || event.data?.type !== 'pleiad-preview-blocked') return;
      const origin = blockedOrigin(event.data.url);
      const key = String(event.data.url).slice(0, 2048);
      if (!origin || allowed.current.has(origin)) return;
      setBlocked(previous => previous.has(key) || previous.size >= 500 ? previous : new Map(previous).set(key, origin));
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  if (browserEmbedded) return <p className="limit-note">{String(unavailablePreview())}</p>;
  return <>
    <BlockedNotice count={blocked.size} external={[...blocked.values()].some(externalOrigin)} load={() => {
      for (const origin of blocked.values()) if (externalOrigin(origin) && allowed.current.size < 50) allowed.current.add(origin);
      setAttempt(value => value + 1);
    }} />
    {url && <iframe ref={frame} className="html-preview" title={file.name} src={url} referrerPolicy="no-referrer"
      sandbox="allow-scripts allow-same-origin allow-downloads allow-forms allow-modals allow-popups allow-pointer-lock" />}
  </>;
}

export function PdfPage({ file, finish }: { file: PageFile; finish: FinishRead }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const painted = useRef(false);
  const [doc, setDoc] = useState<PDFDocumentProxy>();
  const [number, setNumber] = useState(1);
  const [scale, setScale] = useState(1);
  const [content, setContent] = useState('');
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const data = file.bytes?.slice() ?? Uint8Array.from(atob(file.data ?? ''), value => value.charCodeAt(0));
    void readPdf(data, signal).then(result => {
      if (!signal.aborted && result) setDoc(result);
    }, reason => { if (!signal.aborted) finish(reason); });
    return () => controller.abort();
  }, [file, finish]);
  useEffect(() => {
    const target = canvas.current;
    if (!doc || !target) return;
    let active = true;
    let rendering: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | undefined;
    async function paint(document: PDFDocumentProxy, target: HTMLCanvasElement) {
      const page = await document.getPage(number);
      if (!active) return;
      const width = Math.max(240, target.ownerDocument.documentElement.clientWidth - 48);
      const viewport = page.getViewport({ scale:Math.min(1.4, width / page.getViewport({ scale:1 }).width) * scale });
      target.width = Math.ceil(viewport.width);
      target.height = Math.ceil(viewport.height);
      rendering = page.render({ canvas:target, viewport });
      await rendering.promise;
      const { items } = await page.getTextContent();
      if (!active) return;
      setContent(items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join(''));
      if (!painted.current) { painted.current = true; finish(); }
    }
    void paint(doc, target).catch(reason => {
      if (!active) return;
      if (painted.current) setError(reason);
      else finish(reason);
    });
    return () => { active = false; rendering?.cancel(); };
  }, [doc, number, scale, finish]);
  if (error) return <PageError error={error} />;
  if (!doc) return null;
  return <PdfPreview page={number} pages={doc.numPages} name={file.name} text={content} canvasRef={canvas}
    onPage={offset => setNumber(value => Math.max(1, Math.min(doc.numPages, value + offset)))}
    onZoom={offset => setScale(value => Math.max(.5, Math.min(3, value + offset)))} translate={translate} />;
}
