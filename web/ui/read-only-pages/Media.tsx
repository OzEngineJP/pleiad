import { useEffect, useRef, useState, type ReactNode } from 'react';
import { blockedOrigin, externalOrigin } from '../../browser-confirm-policy.mjs';
import { api, text } from '../../pages/bridge.mjs';
import { browserEmbedded, unavailablePreview } from '../../pages/media.mjs';
import { Shown, ShownButton } from '../components/Shown';
import { useHtmlPaper } from '../preview/html-paper';
import type { PageFile } from './model';

export type FinishRead = (error?: unknown) => void;

function BlockedNotice({ count, external, load }: { count: number; external: boolean; load: () => void }) {
  return <Shown className="html-blocked" shown={count > 0}>
    <span role="status">{text('blocked.count', { count })}</span>
    <ShownButton shown={external} kind="fast" onClick={load}>{text('blocked.loadOnce')}</ShownButton>
  </Shown>;
}

/** 共通のプレビューの紙として読む（隔離の origin が高さとホイールの橋を差し込む。core/isolated-routes.mjs の ?embed=preview） */
function paperUrl(raw: string) {
  try {
    const url = new URL(raw);
    url.searchParams.set('embed', 'preview');
    return url.href;
  } catch { return raw; }
}

/** プレビューの中の HTML（html-key の iframe）。ページ全体を 1 枚の紙にする（web/ui/preview/html-paper.ts）。止めた外部の読み込みの知らせは、プレビューの見出しの下の帯に出す */
export function HtmlFrame({ file, onReady, onBar }: { file: PageFile; onReady: FinishRead; onBar: (bar: ReactNode) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const allowed = useRef(new Set<string>());
  const [url, setUrl] = useState<string>();
  const [blocked, setBlocked] = useState(new Map<string, string>());
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (browserEmbedded) { onReady(); return; }
    const controller = new AbortController();
    const { signal } = controller;
    void api('html-key', [['path', file.path], ...Array.from(allowed.current, origin => ['once', origin])], signal)
      .then(result => {
        if (signal.aborted) return;
        setBlocked(new Map());
        setUrl(paperUrl(result.url));
        onReady();
      }, error => { if (!signal.aborted && attempt === 0) onReady(error); });
    return () => controller.abort();
  }, [file.path, onReady, attempt]);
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
  useEffect(() => {
    if (browserEmbedded) onBar(<p className="limit-note pv-note">{String(unavailablePreview())}</p>);
    else onBar(<BlockedNotice count={blocked.size} external={[...blocked.values()].some(externalOrigin)} load={() => {
      for (const origin of blocked.values()) if (externalOrigin(origin) && allowed.current.size < 50) allowed.current.add(origin);
      setAttempt(value => value + 1);
    }} />);
  }, [blocked, onBar]);
  useEffect(() => () => onBar(null), [onBar]);
  useHtmlPaper(frame, url);
  if (browserEmbedded || !url) return null;
  return <iframe ref={frame} className="html-preview" title={file.name} src={url} referrerPolicy="no-referrer"
    sandbox="allow-scripts allow-same-origin allow-downloads allow-forms allow-modals allow-popups allow-pointer-lock" />;
}
