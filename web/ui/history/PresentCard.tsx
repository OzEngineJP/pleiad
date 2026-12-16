import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { fileReference, baseName } from '../../file-reference.mjs';
import { safeUrl } from '../../md-render.mjs';
import { fetchPresentBody, isLazy, presentBodyUrl, whenNear } from '../../present-lazy.mjs';
import { codeBlock, langFromPath, mountRenderedMarkdown, presentImg, withCsp } from '../../render.mjs';
import { moreIcon, openInBrowserIcon, panelIcon } from '../../icons.mjs';
import { openVisualizationTab, visualizationBundleNotice, visualizationOsAllowed } from '../../visualize-frame.mjs';
import { observeWideCard } from '../../visualize-widen.mjs';
import { Button } from '../components/Button';
import { VisualizationFrame } from '../side-tools/VisualizationFrame';
import { t } from './history-text';
import { PresentWait } from './HistoryWait';
import { useHostMediaSrc, type MediaScope } from './useHostMedia';

type Bundle = { hash?: string; entry?: string; htmlOnly?: boolean };
export type PresentEvent = {
  kind?: string; caption?: string; path?: string; content?: string; dataUri?: string;
  truncated?: boolean; error?: string; mode?: string; bundle?: Bundle;
  lazy?: { sessionId?: string; size?: { width: number; height: number } };
  /** 画像・本文を読むホスト（ほかのホストのチャンネルの投稿など、描く面が決める。無ければ会話のホスト。web/host-media.mjs） */
  mediaHost?: string | null;
};
const mediaScope = (event: PresentEvent): MediaScope => ({ hostId: event.mediaHost ?? null, sessionId: event.lazy?.sessionId ?? null });
const heights = [['small', 240], ['medium', 440], ['large', 760]] as const;

export function presentKind(event: PresentEvent) {
  return event.kind === 'image' || event.kind === 'html' || event.kind === 'file' || event.kind === 'visualization' ? event.kind : 'text';
}

function DeferredContent({ url, content, render, scope }: { url?: string; content?: string; render: (value: string) => ReactNode; scope: MediaScope }) {
  const { hostId = null, sessionId = null } = scope;
  const wait = useRef<HTMLDivElement>(null);
  const [body, setBody] = useState<string>();
  const [failed, setFailed] = useState(false);
  const retry = useRef<() => void>(undefined);
  useEffect(() => {
    if (!url || !wait.current) return;
    let active = true, pending = false;
    const load = () => {
      if (pending || !active) return;
      pending = true;
      setFailed(false);
      void fetchPresentBody(url, { hostId, sessionId }).then(value => {
        if (active) setBody(value);
      }, () => {
        if (active) setFailed(true);
      }).finally(() => { pending = false; });
    };
    retry.current = load;
    const stop = whenNear(wait.current, load);
    return () => {
      active = false;
      stop?.();
      retry.current = undefined;
    };
  }, [url, hostId, sessionId]);
  if (!url || body !== undefined) return render(body ?? content ?? '');
  return <PresentWait pendingRef={wait} failed={failed} retry={() => retry.current?.()} />;
}

function PresentImage({ event }: { event: PresentEvent }) {
  const lazy = isLazy(event, 'dataUri');
  const src = presentImg(lazy ? presentBodyUrl(event, 'dataUri') : event.dataUri ?? event.path);
  // ほかのホストの会話の画像は、その会話のホストから取った blob の URL（手元は src のまま）
  const image = useRef<HTMLImageElement>(null);
  const [visible, setVisible] = useState(!lazy);
  useEffect(() => {
    if (!visible && image.current) return whenNear(image.current, () => setVisible(true));
  }, [visible]);
  const hosted = useHostMediaSrc(visible ? src : null, mediaScope(event));
  const size = event.lazy?.size;
  const [pending, setPending] = useState(lazy);
  const [failed, setFailed] = useState(false);
  if (src === null || failed || hosted.failed) return <div className="present-note">{t('timeline.present.badImage')}</div>;
  return <img ref={image} style={size ? { width: size.width, aspectRatio: size.width + ' / ' + size.height, minHeight: 0 }
    : lazy ? { width: '100%', height: 160, objectFit: 'contain' } : undefined} className={pending || !hosted.src ? 'present-pending' : undefined} src={hosted.src} alt={event.caption ?? ''} loading="lazy"
    data-file-path={event.path && fileReference(event.path) ? event.path : undefined}
    onLoad={lazy ? () => setPending(false) : undefined} onError={lazy ? () => setFailed(true) : undefined} />;
}

function VisualizationTools({ event, card, label }: { event: PresentEvent; card: HTMLElement; label: string }) {
  const { bundle, path = '', caption = '' } = event;
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    card.classList.add('visualize-widen-able');
    return () => {
      card.classList.remove('visualize-widen-able');
      card.style.removeProperty('--widen-l');
      card.style.removeProperty('--widen-r');
    };
  }, [card]);
  useLayoutEffect(() => {
    if (!wide) return;
    const unobserve = observeWideCard(card, () => setWide(false));
    card.classList.add('visualize-widened');
    return () => {
      unobserve();
      card.classList.remove('visualize-widened');
    };
  }, [card, wide]);
  const widenLabel = wide ? t('timeline.present.narrow') : t('timeline.present.widen');
  const withContent = (use: (content: string) => void) => isLazy(event, 'content')
    ? fetchPresentBody(presentBodyUrl(event, 'content'), mediaScope(event)).then(use).catch(() => {}) : use(event.content ?? '');
  const icon = (html: string) => <span style={{ display: 'contents' }}
    ref={node => { if (node) mountRenderedMarkdown(node, html); }} />;
  const emit = (button: HTMLButtonElement, name: string, detail: object) => {
    button.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }));
  };
  const showInBrowser = (button: HTMLButtonElement) => {
    void withContent(content => emit(button, 'pleiad-visualize-browser', { content, title: caption, bundle, path }));
  };
  return <span className="present-tools" role="group" aria-label={t('filePreview.visual.actions')}>
    <span className="visualize-title">{label} · {caption}</span>
    <Button className="h-btn h-icon visualize-widen" title={widenLabel} aria-label={widenLabel}
      onClick={click => {
        if (!wide && card.ownerDocument.body.classList.contains('file-preview-open')) {
          click.stopPropagation();
          showInBrowser(click.currentTarget);
          return;
        }
        setWide(value => !value);
      }}>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={wide
        ? 'M3 12h6.5M21 12h-6.5M6.5 8.5L10 12l-3.5 3.5M17.5 8.5L14 12l3.5 3.5'
        : 'M3.5 12h17M7.5 8l-4 4 4 4M16.5 8l4 4-4 4'} /></svg>
    </Button>
    <Button className="h-btn h-icon visualize-open" title={t('timeline.present.open')} aria-label={t('timeline.present.open')}
      onClick={click => {
        click.stopPropagation();
        const button = click.currentTarget;
        if (!openVisualizationTab(bundle, button, caption, path)) {
          showInBrowser(button);
        }
      }}>{icon(panelIcon)}</Button>
    {path && visualizationOsAllowed() && <Button className="h-btn h-icon visualize-external" title={t('browser.openExternal')}
      aria-label={t('browser.openExternal')} onClick={click => {
        click.stopPropagation();
        emit(click.currentTarget, 'pleiad-visualize-external', { path });
      }}>{icon(openInBrowserIcon)}</Button>}
    <Button className="h-btn h-icon visualize-menu" title={t('files.currentActions')} aria-label={t('files.currentActions')}
      onClick={click => {
        click.stopPropagation();
        const button = click.currentTarget;
        const rect = button.getBoundingClientRect();
        emit(button, 'pleiad-visualize-menu', { x: rect.left, y: rect.bottom + 4, path, hash: bundle?.hash, entry: bundle?.entry, title: caption, withContent });
      }}>{icon(moreIcon)}</Button>
  </span>;
}

function PresentPath({ path }: { path: string }) {
  const label = t('files.actionsFor', { name: baseName(path) });
  const ref = fileReference(path);
  return <div className="present-path">{ref ? <>
    <a className="md-link file-link code-link" href={safeUrl(path) ?? ''} data-file-path={path}><code>{path}</code></a>
    <Button className="btn btn-icon file-more" data-file-menu={path} aria-haspopup="menu" aria-label={label} title={label}>
      <span style={{ display: 'contents' }} ref={node => { if (node) mountRenderedMarkdown(node, moreIcon); }} />
    </Button>
  </> : <code>{path}</code>}</div>;
}

// 本文の URL と表示幅が同じ場合だけ、前回の実寸を読み込み中の枠に使う。
const measuredHeights = new Map<string, number>();

export function PresentContents({ event, card }: { event: PresentEvent; card: HTMLElement }) {
  const kind = presentKind(event);
  const contentUrl = isLazy(event, 'content') ? presentBodyUrl(event, 'content') : undefined;
  const scope = mediaScope(event);
  const [height, setHeight] = useState<number>(heights[1][1]);
  // i18n-dynamic: timeline.present.kind.
  const label = kind === 'html' ? 'HTML' : t(`timeline.present.kind.${kind}`);
  const visualization = kind === 'visualization' && !event.error && !event.truncated;
  const body = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    const node = body.current;
    if (!visualization || !contentUrl || !node) return;
    const measure = () => {
      const key = JSON.stringify([scope.hostId, contentUrl, node.clientWidth]);
      const frame = frameRef.current;
      if (!frame?.style.height) {
        node.style.setProperty('--measured-height', (measuredHeights.get(key) ?? 150) + 'px');
      } else if (frame.offsetHeight) {
        measuredHeights.set(key, frame.offsetHeight);
        if (measuredHeights.size > 128) measuredHeights.delete(measuredHeights.keys().next().value!);
      }
    };
    measure();
    const observe = new ResizeObserver(measure);
    observe.observe(node);
    return () => observe.disconnect();
  }, [visualization, contentUrl, scope.hostId]);
  const notice = visualization && visualizationBundleNotice(event.bundle);
  useEffect(() => {
    if (!visualization) return;
    card.setAttribute('aria-label', t('timeline.present.namedVisualization', { title: event.caption || label }));
    const leave = () => card.classList.remove('point');
    card.addEventListener('pointerleave', leave);
    return () => card.removeEventListener('pointerleave', leave);
  }, [card, event.caption, label, visualization]);
  return <>
    {!visualization && <figcaption className="present-cap"><span className="present-kind">{label}</span>
      <span className="present-title">{event.caption ?? ''}</span>
      {kind === 'html' && !event.truncated && <span className="present-tools">
        {heights.map(([size, px]) => <Button key={size} className={height === px ? 'h-btn on' : 'h-btn'} onClick={() => setHeight(px)}>
          {/* i18n-dynamic: timeline.present.height. */}
          {t(`timeline.present.height.${size}`)}
        </Button>)}
      </span>}
    </figcaption>}
    <div ref={body} className="present-body" style={kind === 'html' ? { '--html-height': height + 'px' } as React.CSSProperties
      : undefined}>
      {event.truncated ? <div className="present-note">{t('timeline.present.truncated')}</div>
        : kind === 'image' ? <PresentImage event={event} />
          : kind === 'html' ? <DeferredContent key={contentUrl} url={contentUrl} content={event.content} scope={scope} render={content => <iframe sandbox="" referrerPolicy="no-referrer"
            loading="lazy" style={{ height }} srcDoc={withCsp(content)} />} />
            : kind === 'visualization' ? event.error ? <div className="present-note">{event.error}</div> : <>
              <DeferredContent key={contentUrl} url={contentUrl} content={event.content} scope={scope} render={content => <VisualizationFrame frameRef={frameRef} content={content} title={event.caption} conversation bundle={event.bundle} />} />
              {notice && <p className="present-note">{notice}</p>}
            </> : <DeferredContent key={contentUrl} url={contentUrl} content={event.content} scope={scope} render={content => <div style={{ display: 'contents' }}
              ref={node => { if (node) mountRenderedMarkdown(node, codeBlock(content, langFromPath(event.path))); }} />} />}
    </div>
    {visualization && <VisualizationTools card={card} event={event} label={label} />}
    {event.path && kind !== 'visualization' && <PresentPath path={event.path} />}
  </>;
}
