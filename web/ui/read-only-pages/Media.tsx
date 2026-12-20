import { useEffect, useRef, useState, type ReactNode } from 'react';
import { blockedOrigin, externalOrigin } from '../../browser-confirm-policy.mjs';
import { api, pageTheme, text } from '../../pages/bridge.mjs';
import { browserEmbedded, unavailablePreview } from '../../pages/media.mjs';
import { Shown, ShownButton } from '../components/Shown';
import { useHtmlPaper } from '../preview/html-paper';
import type { PageFile } from './model';

export type FinishRead = (error?: unknown) => void;
/** 中の HTML で利用者が触れた（entry.tsx が「触れた」に数える。ページの文書の上の操作と同じ扱い） */
export const PAGE_TOUCHED = 'pleiad:page-touched';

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
    const theme = pageTheme();
    if (theme) url.searchParams.set('theme', theme);
    return url.href;
  } catch { return raw; }
}

/**
 * 中の HTML のリンク（橋の LINK_BRIDGE が知らせる、別の出どころ・新しい窓のリンク）を、このページを出している画面へ渡す。
 * 受け手は元の HTML のタブと同じ（web/browser-unify.mjs の localRequest）。Chrome のタブで直に開いたページは新しいタブで開く
 */
function relayLink(data: { url?: unknown; newWindow?: unknown; external?: unknown }) {
  let url: URL;
  try { url = new URL(String(data.url)); } catch { return; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
  const message = { type:'pleiad-preview-open-link', url:url.href, newWindow:data.newWindow === true, external:data.external === true };
  if (parent !== window) { parent.postMessage(message, location.origin); return; }
  window.open(url.href, '_blank', 'noopener,noreferrer');
}

/** プレビューの中の HTML（html-key の iframe）。ページ全体を 1 枚の紙にする（web/ui/preview/html-paper.ts）。止めた外部の読み込みの知らせは、プレビューの見出しの下の帯に出す */
export function HtmlFrame({ file, onReady, onBar, picture }: {
  file: PageFile; onReady: FinishRead; onBar: (bar: ReactNode) => void;
  /** 送る PNG の下地（見えている範囲を、中の文書に頼んで 1 枚の絵にする。web/visualize-document.mjs の PREVIEW_BRIDGE） */
  picture?: { current?: (page: number, crop?: { x: number; y: number; w: number; h: number }) => Promise<{ source: CanvasImageSource; crop: { x: number; y: number; w: number; h: number } } | undefined> };
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const allowed = useRef(new Set<string>());
  const [url, setUrl] = useState<string>();
  const [blocked, setBlocked] = useState(new Map<string, string>());
  const [attempt, setAttempt] = useState(0);
  /** 今の枠の URL と、読み込み直す直前の中の位置（橋の pleiad:page-scroll。横のスクロールなど、紙の外に出ない分） */
  const shown = useRef<string>(undefined);
  const scroll = useRef<{ x: number; y: number }>(undefined);
  useEffect(() => {
    if (browserEmbedded) { onReady(); return; }
    const controller = new AbortController();
    const { signal } = controller;
    void api('html-key', [['path', file.path], ...Array.from(allowed.current, origin => ['once', origin])], signal)
      .then(result => {
        if (signal.aborted) return;
        setBlocked(new Map());
        const next = paperUrl(result.url);
        // 読み直し（entry.tsx は HTML を作り直さない）: 同じ鍵なら URL も同じで src では読み込み直せないので、中の橋（LINK_BRIDGE）に頼む。
        // 橋は直前の位置を返し、読み込み直した後に戻す（load の受け手）
        if (next === shown.current) frame.current?.contentWindow?.postMessage({ type:'pleiad:page-command', command:{ type:'reload' } }, new URL(next).origin);
        else { scroll.current = undefined; setUrl(next); }
        shown.current = next;
        onReady();
      }, error => { if (!signal.aborted && attempt === 0) onReady(error); });
    return () => controller.abort();
  }, [file.path, onReady, attempt]);
  useEffect(() => {
    const node = frame.current;
    if (!node || !url) return;
    const origin = new URL(url).origin;
    const sendTheme = () => node.contentWindow?.postMessage({ type:'pleiad:env', env:{ theme:pageTheme() } }, origin);
    window.addEventListener('pleiad:refresh', sendTheme);
    window.addEventListener('pleiad:theme', sendTheme);
    const loaded = () => {
      sendTheme();
      const target = node.contentWindow;
      // 中で触れた・入力した（ACTIVITY_BRIDGE）を受け取る。触れたページは、ファイルが変わっても読み直さず「更新を表示」を出す（entry.tsx）
      target?.postMessage({ type:'pleiad:page-activity-init' }, origin);
      const at = scroll.current;
      scroll.current = undefined;
      if (at && (at.x || at.y)) target?.postMessage({ type:'pleiad:page-command', command:{ type:'scroll-restore', x:at.x, y:at.y } }, origin);
    };
    node.addEventListener('load', loaded);
    return () => {
      window.removeEventListener('pleiad:refresh', sendTheme);
      window.removeEventListener('pleiad:theme', sendTheme);
      node.removeEventListener('load', loaded);
    };
  }, [url]);
  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === 'pleiad-preview-open-link') { relayLink(event.data); return; }
      if (event.data?.type === 'pleiad:page-scroll') {
        const { x, y } = event.data;
        if (Number.isFinite(x) && Number.isFinite(y)) scroll.current = { x:Math.max(0, x), y:Math.max(0, y) };
        return;
      }
      if (event.data?.type === 'pleiad:page-activity') { document.dispatchEvent(new Event(PAGE_TOUCHED)); return; }
      if (event.data?.type !== 'pleiad-preview-blocked') return;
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
  // 送る PNG の下地: 見えている範囲を、中の文書（隔離の origin）に頼んで絵にする
  useEffect(() => {
    if (!picture) return;
    picture.current = async (_page, crop) => {
      const win = frame.current?.contentWindow;
      if (!win || !crop) return undefined;
      let origin = '*';
      try { if (url) origin = new URL(url).origin; } catch { /* そのまま * */ }
      const shot = await new Promise<{ blob: Blob; width: number; height: number } | null>(resolve => {
        const reqId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const timer = setTimeout(() => { window.removeEventListener('message', onMessage); resolve(null); }, 4000);
        function onMessage(event: MessageEvent) {
          if (event.source !== win || event.data?.type !== 'pleiad-preview-captured' || event.data.reqId !== reqId) return;
          clearTimeout(timer);
          window.removeEventListener('message', onMessage);
          resolve(event.data.ok && event.data.blob ? { blob: event.data.blob, width: event.data.width, height: event.data.height } : null);
        }
        window.addEventListener('message', onMessage);
        win.postMessage({ type: 'pleiad-preview-capture', reqId, crop }, origin);
      });
      if (!shot) return undefined;
      try {
        const bitmap = await createImageBitmap(shot.blob);
        return { source: bitmap, crop };
      } catch { return undefined; }
    };
    return () => { if (picture.current) picture.current = undefined; };
  }, [picture, url]);
  if (browserEmbedded || !url) return null;
  return <iframe ref={frame} className="html-preview" title={file.name} src={url} referrerPolicy="no-referrer"
    sandbox="allow-scripts allow-same-origin allow-downloads allow-forms allow-modals allow-popups allow-pointer-lock" />;
}
