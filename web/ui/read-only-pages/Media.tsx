import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { blockedOrigin, externalOrigin } from '../../browser-confirm-policy.mjs';
import { api, text } from '../../pages/bridge.mjs';
import { browserEmbedded, readPdf, unavailablePreview } from '../../pages/media.mjs';
import { Button } from '../components/Button';
import { PageError } from './Error';
import type { PageFile } from './model';

export type FinishRead = (error?: unknown) => void;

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
      if (event.source !== frame.current?.contentWindow || event.data?.type !== 'ply-preview-blocked') return;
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
    <div className="html-blocked" hidden={!blocked.size}>
      <span role="status">{text('blocked.count', { count:blocked.size })}</span>
      <Button hidden={![...blocked.values()].some(externalOrigin)} onClick={() => {
        for (const origin of blocked.values()) if (externalOrigin(origin) && allowed.current.size < 50) allowed.current.add(origin);
        setAttempt(value => value + 1);
      }}>{text('blocked.loadOnce')}</Button>
    </div>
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
  return <>
    <div className="pdf-controls">
      <Button aria-label={text('previous')} disabled={number === 1} onClick={() => setNumber(value => value - 1)}>‹</Button>
      <span>{text('pdfPage', { page:number, total:doc.numPages })}</span>
      <Button aria-label={text('next')} disabled={number === doc.numPages} onClick={() => setNumber(value => value + 1)}>›</Button>
      <Button onClick={() => setScale(value => Math.max(.5, value - .25))}>−</Button>
      <Button onClick={() => setScale(value => Math.min(3, value + .25))}>+</Button>
    </div>
    <canvas ref={canvas} className="pdf-canvas" />
    <details className="pdf-text"><summary>{text('pdfText')}</summary><pre>{content}</pre></details>
  </>;
}
