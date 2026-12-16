import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { fileReference, baseName } from '../../file-reference.mjs';
import { safeUrl } from '../../md-render.mjs';
import { fetchPresentBody, isLazy, needsPress, presentBodyUrl, presentFileInfo, presentFileUrl, presentSession, savePresentFile, whenNear } from '../../present-lazy.mjs';
import { fmt } from '../../i18n.mjs';
import { codeBlock, langFromPath, mountRenderedMarkdown, presentImg, withCsp } from '../../render.mjs';
import { moreIcon, openInBrowserIcon, panelIcon } from '../../icons.mjs';
import { isolatedVisualizationUrl, openVisualizationTab, visualizationBundleNotice, visualizationOsAllowed } from '../../visualize-frame.mjs';
import { observeWideCard } from '../../visualize-widen.mjs';
import { Button } from '../components/Button';
import { VisualizationFrame } from '../side-tools/VisualizationFrame';
import { t } from './history-text';
import { PresentWait } from './HistoryWait';
import { useHostMediaSrc, type MediaScope } from './useHostMedia';

type Bundle = { hash?: string; entry?: string; htmlOnly?: boolean };
/** 原本の情報（core/present-file.mjs。web/present-lazy.mjs の presentFileInfo） */
export type PresentFile = {
  name?: string; mime?: string; type?: string; size: number; sha256?: string; store: 'blob' | 'upload' | 'path';
  mtimeMs?: number; pixels?: { width: number; height: number }; tooLarge?: boolean;
};
export type PresentEvent = {
  /** 提示の id（原本は /present-body?sessionId&id で取る）。ライブのイベントは sessionId も持つ */
  id?: string; sessionId?: string;
  kind?: string; caption?: string; path?: string; content?: string; dataUri?: string;
  truncated?: boolean; error?: string; mode?: string; bundle?: Bundle; file?: PresentFile;
  lazy?: { sessionId?: string; size?: { width: number; height: number } };
  /** 画像・本文を読むホスト（ほかのホストのチャンネルの投稿など、描く面が決める。無ければ会話のホスト。web/host-media.mjs） */
  mediaHost?: string | null;
};
const mediaScope = (event: PresentEvent): MediaScope => ({ hostId: event.mediaHost ?? null, sessionId: presentSession(event) });

// 文字として描ける原本の種類。ほかの種類（PDF・動画・圧縮など）の原本は本文として取らない
const TEXT_TYPES = new Set(['html', 'markdown', 'code', 'text', 'table']);

/** 本文（文字）を取る URL。印のままの本文（以前の記録）か、本文を載せずに原本を持つ提示（新しい記録）の文字の原本 */
function contentUrlOf(event: PresentEvent) {
  if (isLazy(event, 'content')) return presentBodyUrl(event, 'content');
  const file = presentFileInfo(event);
  return file && !file.tooLarge && event.content === undefined && TEXT_TYPES.has(file.type ?? '')
    ? presentFileUrl(event) ?? undefined : undefined;
}

/** 見える近くに来るまで枠だけを置き、来たら children を描く（本文は取らない。原本を URL で読む枠に使う） */
function WhenNear({ children }: { children: () => ReactNode }) {
  const wait = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!near && wait.current) return whenNear(wait.current, () => setNear(true));
  }, [near]);
  return near ? <>{children()}</> : <PresentWait pendingRef={wait} />;
}

/**
 * 原本の大きさ。上限の「500 MB」（500,000,000 バイト）と同じ 10 進の物差しで出す。
 * 上限を超えたものは切り上げる（500,000,001 バイトを「500 MB」と出して、上限の内に見せない）
 */
function decimalSize(bytes: number, over = false) {
  const [unit, scale] = bytes >= 1e9 ? ['GB', 1e9] : ['MB', 1e6];
  const digits = unit === 'GB' ? 2 : over || bytes < 1e8 ? 1 : 0;
  const step = scale / 10 ** digits;
  const value = over ? Math.ceil(bytes / step) * step / scale : bytes / scale;
  return `${fmt.number(value, { maximumFractionDigits: digits })} ${unit}`;
}

/**
 * 大きい原本は押すまで取らない（名前・大きさと［表示］［保存］）。500 MB を超えて保存していないものは［保存］だけ。
 * 表示の判定（タイムラインで「ボタンだけにする」大きさ）が入るまでの仮の門（web/present-lazy.mjs の needsPress）
 */
function PressToShow({ event, showable, children }: { event: PresentEvent; showable: boolean; children: () => ReactNode }) {
  const [shown, setShown] = useState(false);
  const file = presentFileInfo(event) as PresentFile;
  if (shown) return <>{children()}</>;
  const size = decimalSize(file.size, Boolean(file.tooLarge));
  return <div className="present-large">
    {file.name && <span className="present-large-name" title={file.name}>{file.name}</span>}
    <p className="present-note">{file.tooLarge ? t('timeline.present.tooLarge', { size }) : t('timeline.present.large', { size })}</p>
    <span className="present-large-actions">
      {!file.tooLarge && showable && <Button className="btn btn-quiet" onClick={click => { click.stopPropagation(); setShown(true); }}>{t('timeline.present.show')}</Button>}
      {presentFileUrl(event, { download: true }) && <Button className="btn" onClick={click => {
        click.stopPropagation();
        void savePresentFile(event).catch(() => {});
      }}>{t('timeline.present.save')}</Button>}
    </span>
  </div>;
}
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
  // 原本を持つ画像（新しい記録）は原本の URL を、見える近くに来てから読む
  const original = presentFileInfo(event) ? presentFileUrl(event) : null;
  const lazy = original !== null || isLazy(event, 'dataUri');
  const src = presentImg(original ?? (isLazy(event, 'dataUri') ? presentBodyUrl(event, 'dataUri') : event.dataUri ?? event.path));
  // ほかのホストの会話の画像は、その会話のホストから取った blob の URL（手元は src のまま）
  const image = useRef<HTMLImageElement>(null);
  const [visible, setVisible] = useState(!lazy);
  useEffect(() => {
    if (!visible && image.current) return whenNear(image.current, () => setVisible(true));
  }, [visible]);
  const hosted = useHostMediaSrc(visible ? src : null, mediaScope(event));
  const size = event.lazy?.size ?? presentFileInfo(event)?.pixels;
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
  const contentUrl = contentUrlOf(event);
  const withContent = (use: (content: string) => void) => contentUrl
    ? fetchPresentBody(contentUrl, mediaScope(event)).then(use).catch(() => {}) : use(event.content ?? '');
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
  const contentUrl = contentUrlOf(event);
  const file = presentFileInfo(event) as PresentFile | null;
  const scope = mediaScope(event);
  const [height, setHeight] = useState<number>(heights[1][1]);
  // i18n-dynamic: timeline.present.kind.
  const label = kind === 'html' ? 'HTML' : t(`timeline.present.kind.${kind}`);
  // 500 MB を超えた可視化は保存していない（束も無い）。枠を出さず［保存］だけにする
  const visualization = kind === 'visualization' && !event.error && !event.truncated && !file?.tooLarge;
  // 原本を持つ可視化で、隔離の origin が束を URL で配れるもの: 本文は取らず、枠が URL で読む（本文は「一度だけ読み込む」の印を作れないときだけ取る）
  const direct = visualization && file !== null && isolatedVisualizationUrl(event.bundle) !== null;
  // 文字として描けない原本だけを持つ提示（ホストの PDF・圧縮などの添付）: 以前の記録（本文を外した印）と同じく「省略」の札にする
  const unreadable = file !== null && (kind === 'file' || kind === 'text' || kind === 'html') && event.content === undefined && !contentUrl;
  const loadContent = useCallback(() => fetchPresentBody(contentUrl ?? '', { hostId: scope.hostId, sessionId: scope.sessionId }),
    [contentUrl, scope.hostId, scope.sessionId]);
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
      {/* 記録に本文（添付の文字の抜粋）を持つものは、今までどおりそれを出す（押す門は原本を取りに行くものだけ） */}
      {event.truncated || (kind === 'visualization' && event.error) || event.content !== undefined || !needsPress(event)
        ? contents()
        : <PressToShow event={event} showable={!unreadable}>{contents}</PressToShow>}
    </div>
    {visualization && <VisualizationTools card={card} event={event} label={label} />}
    {event.path && (kind !== 'visualization' || file?.tooLarge) && <PresentPath path={event.path} />}
  </>;

  function contents() {
    return event.truncated || unreadable ? <div className="present-note">{t('timeline.present.truncated')}</div>
      : kind === 'image' ? <PresentImage event={event} />
        : kind === 'html' ? <DeferredContent key={contentUrl} url={contentUrl} content={event.content} scope={scope} render={content => <iframe sandbox="" referrerPolicy="no-referrer"
          loading="lazy" style={{ height }} srcDoc={withCsp(content)} />} />
          : kind === 'visualization' ? event.error ? <div className="present-note">{event.error}</div> : <>
            {direct
              ? <WhenNear>{() => <VisualizationFrame frameRef={frameRef} content={loadContent} title={event.caption} conversation bundle={event.bundle} />}</WhenNear>
              : <DeferredContent key={contentUrl} url={contentUrl} content={event.content} scope={scope} render={content => <VisualizationFrame frameRef={frameRef} content={content} title={event.caption} conversation bundle={event.bundle} />} />}
            {notice && <p className="present-note">{notice}</p>}
          </> : <DeferredContent key={contentUrl} url={contentUrl} content={event.content} scope={scope} render={content => <div style={{ display: 'contents' }}
            ref={node => { if (node) mountRenderedMarkdown(node, codeBlock(content, langFromPath(event.path))); }} />} />;
  }
}
