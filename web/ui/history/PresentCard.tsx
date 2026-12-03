import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { fileReference, baseName } from '../../file-reference.mjs';
import { safeUrl } from '../../md-render.mjs';
import { fetchPresentBody, isLazy, presentBodyUrl, whenNear } from '../../present-lazy.mjs';
import { codeBlock, langFromPath, mountRenderedMarkdown, presentImg, withCsp } from '../../render.mjs';
import { moreIcon, openInBrowserIcon, panelIcon } from '../../icons.mjs';
import { openVisualizationTab, visualizationBundleNotice, visualizationFrame, visualizationOsAllowed } from '../../visualize-frame.mjs';
import { releaseConfirmedPreview } from '../../preview-confirm.mjs';
import { observeWideCard } from '../../visualize-widen.mjs';
import { Button } from '../components/Button';
import { t } from './history-text';
import { PresentWait } from './HistoryWait';

type Bundle = { hash?: string; entry?: string; htmlOnly?: boolean };
export type PresentEvent = {
  kind?: string; caption?: string; path?: string; content?: string; dataUri?: string;
  truncated?: boolean; error?: string; mode?: string; bundle?: Bundle;
};
const heights = [['small', 240], ['medium', 440], ['large', 760]] as const;

export function presentKind(event: PresentEvent) {
  return event.kind === 'image' || event.kind === 'html' || event.kind === 'file' || event.kind === 'visualization' ? event.kind : 'text';
}

function DeferredContent({ url, content, render }: { url?: string; content?: string; render: (value: string) => ReactNode }) {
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
      void fetchPresentBody(url).then(value => {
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
  }, [url]);
  if (!url || body !== undefined) return render(body ?? content ?? '');
  return <PresentWait pendingRef={wait} failed={failed} retry={() => retry.current?.()} />;
}

function PresentImage({ event }: { event: PresentEvent }) {
  const lazy = isLazy(event, 'dataUri');
  const src = presentImg(lazy ? presentBodyUrl(event, 'dataUri') : event.dataUri ?? event.path);
  const [pending, setPending] = useState(lazy);
  const [failed, setFailed] = useState(false);
  if (src === null || failed) return <div className="present-note">{t('timeline.present.badImage')}</div>;
  return <img className={pending ? 'present-pending' : undefined} src={src} alt={event.caption ?? ''} loading="lazy"
    data-file-path={event.path && fileReference(event.path) ? event.path : undefined}
    onLoad={lazy ? () => setPending(false) : undefined} onError={lazy ? () => setFailed(true) : undefined} />;
}

function VisualizationImage({ content, event, body }: { content: string; event: PresentEvent; body: RefObject<HTMLDivElement | null> }) {
  useEffect(() => {
    const iframe = visualizationFrame(content, event.caption, { conversation: true, bundle: event.bundle });
    body.current?.prepend(iframe);
    return () => { releaseConfirmedPreview(iframe); iframe.remove(); };
  }, [body, content, event]);
  return null;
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
    ? fetchPresentBody(presentBodyUrl(event, 'content')).then(use).catch(() => {}) : use(event.content ?? '');
  const icon = (html: string) => <span style={{ display: 'contents' }}
    ref={node => { if (node) mountRenderedMarkdown(node, html); }} />;
  const emit = (button: HTMLButtonElement, name: string, detail: object) => {
    button.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }));
  };
  return <span className="present-tools" role="group" aria-label={t('filePreview.visual.actions')}>
    <span className="visualize-title">{label} · {caption}</span>
    <Button className="h-btn h-icon visualize-widen" title={widenLabel} aria-label={widenLabel}
      onClick={() => setWide(value => !value)}>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={wide
        ? 'M3 12h6.5M21 12h-6.5M6.5 8.5L10 12l-3.5 3.5M17.5 8.5L14 12l3.5 3.5'
        : 'M3.5 12h17M7.5 8l-4 4 4 4M16.5 8l4 4-4 4'} /></svg>
    </Button>
    <Button className="h-btn h-icon visualize-open" title={t('timeline.present.open')} aria-label={t('timeline.present.open')}
      onClick={click => {
        click.stopPropagation();
        const button = click.currentTarget;
        if (!openVisualizationTab(bundle, button, caption, path)) {
          void withContent(content => emit(button, 'ply-visualize-browser', { content, title: caption, bundle, path }));
        }
      }}>{icon(panelIcon)}</Button>
    {path && visualizationOsAllowed() && <Button className="h-btn h-icon visualize-external" title={t('browser.openExternal')}
      aria-label={t('browser.openExternal')} onClick={click => {
        click.stopPropagation();
        emit(click.currentTarget, 'ply-visualize-external', { path });
      }}>{icon(openInBrowserIcon)}</Button>}
    <Button className="h-btn h-icon visualize-menu" title={t('files.currentActions')} aria-label={t('files.currentActions')}
      onClick={click => {
        click.stopPropagation();
        const button = click.currentTarget;
        const rect = button.getBoundingClientRect();
        emit(button, 'ply-visualize-menu', { x: rect.left, y: rect.bottom + 4, path, hash: bundle?.hash, entry: bundle?.entry, title: caption, withContent });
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

export function PresentContents({ event, card }: { event: PresentEvent; card: HTMLElement }) {
  const kind = presentKind(event);
  const body = useRef<HTMLDivElement>(null);
  const contentUrl = isLazy(event, 'content') ? presentBodyUrl(event, 'content') : undefined;
  const [height, setHeight] = useState<number>(heights[1][1]);
  // i18n-dynamic: timeline.present.kind.
  const label = kind === 'html' ? 'HTML' : t(`timeline.present.kind.${kind}`);
  const visualization = kind === 'visualization' && !event.error && !event.truncated;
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
    <div className="present-body" ref={body}>
      {event.truncated ? <div className="present-note">{t('timeline.present.truncated')}</div>
        : kind === 'image' ? <PresentImage event={event} />
          : kind === 'html' ? <DeferredContent key={contentUrl} url={contentUrl} content={event.content} render={content => <iframe sandbox="" referrerPolicy="no-referrer"
            loading="lazy" style={{ height }} srcDoc={withCsp(content)} />} />
            : kind === 'visualization' ? event.error ? <div className="present-note">{event.error}</div> : <>
              <DeferredContent key={contentUrl} url={contentUrl} content={event.content} render={content => <VisualizationImage content={content} event={event} body={body} />} />
              {notice && <p className="present-note">{notice}</p>}
            </> : <DeferredContent key={contentUrl} url={contentUrl} content={event.content} render={content => <div style={{ display: 'contents' }}
              ref={node => { if (node) mountRenderedMarkdown(node, codeBlock(content, langFromPath(event.path))); }} />} />}
    </div>
    {visualization && <VisualizationTools card={card} event={event} label={label} />}
    {event.path && kind !== 'visualization' && <PresentPath path={event.path} />}
  </>;
}
