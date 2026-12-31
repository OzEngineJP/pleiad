import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { fileReference, baseName } from '../../file-reference.mjs';
import { setCommentEntry } from '../../chat-ref.mjs';
import { safeUrl } from '../../md-render.mjs';
import { fetchPresentBody, isLazy, needsPress, pressReason, presentBodyUrl, presentFileInfo, presentFileUrl, presentSession, savePresentFile, whenNear } from '../../present-lazy.mjs';
import { fmt } from '../../i18n.mjs';
import { codeBlock, langFromPath, mountRenderedMarkdown, presentImg, withCsp } from '../../render.mjs';
import { commentIcon, copyIcon, downloadIcon, expandIcon, fileIcon, imageIcon, moreIcon, openInBrowserIcon, panelIcon, tableIcon, visualizeIcon } from '../../icons.mjs';
import { hostOfMedia } from '../../host-media.mjs';
import { isolatedVisualizationUrl, visualizationBundleNotice, visualizationOsAllowed } from '../../visualize-frame.mjs';
import { Button } from '../components/Button';
import { VisualizationFrame } from '../side-tools/VisualizationFrame';
import { t } from './history-text';
import { PresentWait } from './HistoryWait';
import { useHostMediaSrc, type MediaScope } from './useHostMedia';
import { PresentPreview, copyPresentValue, type PresentPreviewState } from './PresentViewer';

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
  if (!Number.isFinite(bytes)) return t('timeline.present.unknownSize');
  if (bytes < 1e3) return `${fmt.number(bytes)} B`;
  if (bytes < 1e6) return `${fmt.number(bytes / 1e3, { maximumFractionDigits: bytes < 1e5 ? 1 : 0 })} KB`;
  const [unit, scale] = bytes >= 1e9 ? ['GB', 1e9] : ['MB', 1e6];
  const digits = unit === 'GB' ? 2 : over || bytes < 1e8 ? 1 : 0;
  const step = scale / 10 ** digits;
  const value = over ? Math.ceil(bytes / step) * step / scale : bytes / scale;
  return `${fmt.number(value, { maximumFractionDigits: digits })} ${unit}`;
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

function PresentImage({ event, imageRef }: { event: PresentEvent; imageRef: RefObject<HTMLImageElement | null> }) {
  // 原本を持つ画像（新しい記録）は原本の URL を、見える近くに来てから読む
  const original = presentFileInfo(event) ? presentFileUrl(event) : null;
  const lazy = original !== null || isLazy(event, 'dataUri');
  const src = presentImg(original ?? (isLazy(event, 'dataUri') ? presentBodyUrl(event, 'dataUri') : event.dataUri ?? event.path));
  // ほかのホストの会話の画像は、その会話のホストから取った blob の URL（手元は src のまま）
  const image = imageRef;
  const [visible, setVisible] = useState(!lazy);
  useEffect(() => {
    if (!visible && image.current) return whenNear(image.current, () => setVisible(true));
  }, [visible]);
  const hosted = useHostMediaSrc(visible ? src : null, mediaScope(event));
  const size = event.lazy?.size ?? presentFileInfo(event)?.pixels;
  const [pending, setPending] = useState(lazy);
  const [failed, setFailed] = useState(false);
  if (src === null || failed || hosted.failed) return <div className="present-note">{t('timeline.present.badImage')}</div>;
  return <img ref={image} style={size ? { width: '100%', maxWidth: size.width, aspectRatio: size.width + ' / ' + size.height, minHeight: 0 }
    : lazy ? { width: '100%', height: 160, objectFit: 'contain' } : undefined} className={pending || !hosted.src ? 'present-pending' : undefined} src={hosted.src} alt={event.caption ?? ''} loading="lazy"
    data-file-path={event.path && fileReference(event.path) ? event.path : undefined}
    onLoad={lazy ? () => setPending(false) : undefined} onError={lazy ? () => setFailed(true) : undefined} />;
}

function Icon({ html }: { html: string }) {
  return <span style={{ display: 'contents' }} ref={node => { if (node) mountRenderedMarkdown(node, html); }} />;
}

function presentIcon(event: PresentEvent) {
  const type = presentFileInfo(event)?.type;
  if (type === 'image' || event.kind === 'image') return imageIcon;
  if (type === 'table') return tableIcon;
  if (event.kind === 'visualization') return visualizeIcon;
  return fileIcon;
}

function PresentPath({ path, linkRef, moreRef }: { path: string; linkRef: RefObject<HTMLAnchorElement | null>; moreRef: RefObject<HTMLButtonElement | null> }) {
  const label = t('files.actionsFor', { name: baseName(path) });
  const ref = fileReference(path);
  return <div className="present-path">{ref ? <>
    <a ref={linkRef} className="md-link file-link code-link" href={safeUrl(path) ?? ''} data-file-path={path}><code>{path}</code></a>
    <Button ref={moreRef} className="btn btn-icon file-more" data-file-menu={path} aria-haspopup="menu" aria-label={label} title={label}>
      <Icon html={moreIcon} />
    </Button>
  </> : <code>{path}</code>}</div>;
}

function HoverTools({ event, open, comment, panel, menu }: { event: PresentEvent; open: () => void; comment?: (button: HTMLButtonElement) => void; panel: () => void; menu: () => void }) {
  const copy = () => void copyPresentValue(event);
  const hasPath = Boolean(event.path && fileReference(event.path));
  return <span className="present-hover-tools" role="group" aria-label={t('filePreview.visual.actions')} onClick={click => click.stopPropagation()}>
    <Button className="btn btn-icon" title={t('timeline.present.openPreview')} aria-label={t('timeline.present.openPreview')}
      onClick={click => { click.stopPropagation(); open(); }}><Icon html={expandIcon} /></Button>
    {comment && <Button className="btn btn-icon present-comment" title={t('timeline.present.comment')} aria-label={t('timeline.present.comment')}
      onClick={click => { click.stopPropagation(); comment(click.currentTarget); }}><Icon html={commentIcon} /></Button>}
    {hasPath && <Button className="btn btn-icon" title={t('timeline.present.openPanel')} aria-label={t('timeline.present.openPanel')}
      onClick={click => { click.stopPropagation(); panel(); }}><Icon html={panelIcon} /></Button>}
    <Button className="btn btn-icon" title={t('timeline.present.copy')} aria-label={t('timeline.present.copy')}
      onClick={click => { click.stopPropagation(); copy(); }}><Icon html={copyIcon} /></Button>
    {hasPath && <Button className="btn btn-icon" title={t('files.currentActions')} aria-label={t('files.currentActions')}
      onClick={click => { click.stopPropagation(); menu(); }}><Icon html={moreIcon} /></Button>}
  </span>;
}

function VisualizationTools({ event, open, panel, label, copy, comment }: { event: PresentEvent; open: (button: HTMLButtonElement) => void; panel: () => void; label: string; copy: () => void; comment?: (button: HTMLButtonElement) => void }) {
  const { bundle, path = '', caption = '' } = event;
  const contentUrl = contentUrlOf(event);
  const withContent = (use: (content: string) => void) => contentUrl
    ? fetchPresentBody(contentUrl, mediaScope(event)).then(use).catch(() => {}) : use(event.content ?? '');
  const emit = (button: HTMLButtonElement, name: string, detail: object) => {
    button.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }));
  };
  return <span className="present-hover-tools visualize-tools" role="group" aria-label={t('filePreview.visual.actions')} onClick={click => click.stopPropagation()}>
    <span className="visualize-title">{label} · {caption}</span>
    <Button className="btn btn-icon visualize-open" title={t('timeline.present.open')} aria-label={t('timeline.present.open')}
      onClick={click => {
        click.stopPropagation();
        open(click.currentTarget);
      }}><Icon html={expandIcon} /></Button>
    {comment && <Button className="btn btn-icon visualize-comment present-comment" title={t('timeline.present.comment')} aria-label={t('timeline.present.comment')}
      onClick={click => { click.stopPropagation(); comment(click.currentTarget); }}><Icon html={commentIcon} /></Button>}
    {path && <Button className="btn btn-icon visualize-panel" title={t('timeline.present.openPanel')} aria-label={t('timeline.present.openPanel')}
      onClick={click => {
        click.stopPropagation();
        panel();
      }}><Icon html={panelIcon} /></Button>}
    <Button className="btn btn-icon visualize-copy" title={t('timeline.present.copy')} aria-label={t('timeline.present.copy')}
      onClick={click => {
        click.stopPropagation();
        copy();
      }}><Icon html={copyIcon} /></Button>
    {path && visualizationOsAllowed(presentSession(event)) && <Button className="btn btn-icon visualize-external" title={t('browser.openExternal')}
      aria-label={t('browser.openExternal')} onClick={click => {
        click.stopPropagation();
        emit(click.currentTarget, 'pleiad-visualize-external', { path });
      }}><Icon html={openInBrowserIcon} /></Button>}
    <Button className="btn btn-icon visualize-menu" title={t('files.currentActions')} aria-label={t('files.currentActions')}
      data-file-prepare={path}
      onClick={click => {
        click.stopPropagation();
        const button = click.currentTarget;
        const rect = button.getBoundingClientRect();
        emit(button, 'pleiad-visualize-menu', { x: rect.left, y: rect.bottom + 4, path, hash: bundle?.hash, entry: bundle?.entry, title: caption, withContent });
      }}><Icon html={moreIcon} /></Button>
  </span>;
}

/** ボタンだけにする大きい提示の行。行・［プレビュー］は同じ開く入口を使い、500 MB を超えたものは［保存］だけにする */
function PressRow({ event, openPreview }: { event: PresentEvent; openPreview: () => void }) {
  const file = presentFileInfo(event) as PresentFile;
  const reason = pressReason(event);
  const over = reason === 'tooLarge';
  const size = decimalSize(file?.size, over);
  const preview = (event_: { stopPropagation: () => void }) => {
    event_.stopPropagation();
    openPreview();
  };
  // 操作の対象は中の［プレビュー］ボタン（Enter・Space はボタンが受ける）。行そのものは、マウスで押せる広い当たりだけにする
  return <div className={`present-large-row${over ? ' over' : ''}`} onClick={over ? undefined : openPreview}>
    <span className="present-row-icon"><Icon html={presentIcon(event)} /></span>
    <span className="present-row-text"><b title={file?.name ?? event.caption ?? ''}>{file?.name ?? event.caption ?? t('timeline.present.kind.file')}</b>
      <span>{over ? t('timeline.present.tooLarge', { size }) : size}</span></span>
    {!over && <Button className="btn btn-quiet present-row-preview" onClick={preview}>{t('timeline.present.preview')}</Button>}
    {over && presentFileUrl(event, { download: true }) && <Button className="btn btn-quiet" onClick={click => {
      click.stopPropagation();
      void savePresentFile(event).catch(() => {});
    }}><Icon html={downloadIcon} />{t('timeline.present.save')}</Button>}
    {event.path && fileReference(event.path) && <Button className="btn btn-icon file-more" data-file-menu={event.path}
      aria-haspopup="menu" aria-label={t('files.actionsFor', { name: baseName(event.path) })} title={t('files.actionsFor', { name: baseName(event.path) })}
      onClick={click => click.stopPropagation()}><Icon html={moreIcon} /></Button>}
  </div>;
}

// 本文の URL と表示幅が同じ場合だけ、前回の実寸を読み込み中の枠に使う。
const measuredHeights = new Map<string, number>();

const mobilePreview = () => typeof matchMedia === 'function' && (matchMedia('(max-width:700px)').matches || matchMedia('(hover:none) and (pointer:coarse)').matches);

/** 画面に出ている提示カード（DOM の並びで引く）。全画面プレビューを左右で送る対象になる */
const mounted = new Map<HTMLElement, PresentEvent>();

/** 全画面プレビューを左右で送る対象。同じ会話の面（#log・チャンネル・補助パネル）に出ている提示カードを DOM の順に集める */
function presentEventsInView(card: HTMLElement, current: PresentEvent) {
  const root = card.closest('#log,#channelsView,#workBody');
  const nodes = [...mounted.keys()].filter(node => node.isConnected && (root ? root.contains(node) : node === card))
    .sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  const events = nodes.map(node => mounted.get(node)!);
  const index = Math.max(0, events.indexOf(current));
  return events.length ? { events, index } : { events: [current], index: 0 };
}

export function PresentContents({ event, card }: { event: PresentEvent; card: HTMLElement }) {
  const kind = presentKind(event);
  const contentUrl = contentUrlOf(event);
  const file = presentFileInfo(event) as PresentFile | null;
  const scope = mediaScope(event);
  const hostId = hostOfMedia(scope);
  const [height, setHeight] = useState<number>(heights[1][1]);
  const [preview, setPreview] = useState<PresentPreviewState | null>(null);
  // i18n-dynamic: timeline.present.kind.
  const label = kind === 'html' ? 'HTML' : t(`timeline.present.kind.${kind}`);
  // 500 MB を超えた可視化は保存していない（束も無い）。枠を出さず［保存］だけにする
  const visualization = kind === 'visualization' && !event.error && !event.truncated && !file?.tooLarge;
  // 原本を持つ可視化で、隔離の origin が束を URL で配れるもの: 本文は取らず、枠が URL で読む（本文は「一度だけ読み込む」の印を作れないときだけ取る）
  const direct = visualization && file !== null && isolatedVisualizationUrl(event.bundle, { hostId }) !== null;
  // 文字として描けない原本だけを持つ提示（ホストの PDF・圧縮などの添付）: 以前の記録（本文を外した印）と同じく「省略」の札にする
  const unreadable = file !== null && (kind === 'file' || kind === 'text' || kind === 'html') && event.content === undefined && !contentUrl;
  // 可視化は大きくても今までどおり枠で描く（押して開く対象ではないので、ボタンだけの行にしない）
  const press = Boolean(!visualization && file && event.content === undefined && !event.truncated && needsPress(event));
  const openable = !visualization && !press && !unreadable && !event.truncated && !event.error;
  const size = event.lazy?.size ?? file?.pixels;
  const tall = kind === 'image' && Boolean(size && size.height / Math.max(1, size.width) > 1.25);
  const loadContent = useCallback(() => fetchPresentBody(contentUrl ?? '', { hostId: scope.hostId, sessionId: scope.sessionId }),
    [contentUrl, scope.hostId, scope.sessionId]);
  const body = useRef<HTMLDivElement>(null);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  // コメントの入口（💬）は、メインの会話（#log）の返事に出ている提示だけ（カードのボタンの並びは変えない）。
  // 子の会話・スレッドでは、開いた先のプレビュー（モーダル・右パネル・窓）のコメントの道具が、その会話の束へ入れる。
  // カードは会話の面へ差し込まれる前に作られるので、差し込まれた後（次の描画）にも確かめる
  const [inReply, setInReply] = useState(false);
  useLayoutEffect(() => {
    const check = () => setInReply(card.closest('#log') !== null && card.closest('.m.user') === null);
    check();
    const frame = requestAnimationFrame(check);
    return () => cancelAnimationFrame(frame);
  }, [card]);
  /** コメントを付けながら開く。画像は画像のモーダル、文字・HTML・可視化は同じプレビューのモーダル（web/ui/side-tools/conversation-panels.mjs の openChatItem） */
  const chatWhat = kind === 'visualization' ? 'visual' : kind === 'html' ? 'html' : kind === 'image' ? 'image'
    : kind === 'text' ? (file?.type === 'markdown' ? 'doc' : file?.type === 'table' ? '' : 'code') : '';
  const picture = useRef<HTMLImageElement>(null);
  const askChatPreview = useCallback((target: EventTarget, tool?: 'comment') => {
    const emit = (detail: object) => target.dispatchEvent(new CustomEvent('pleiad-chat-preview', { bubbles: true, detail: { ...(tool ? { tool } : {}), caption: file?.name ?? event.caption ?? event.path?.split(/[\\/]/).at(-1), what: chatWhat, ...detail } }));
    if (chatWhat === 'image') return emit({ image: picture.current });
    if (chatWhat === 'visual') return emit({ content: contentUrl ? loadContent : event.content ?? '', bundle: event.bundle, hostId });
    const show = (text: string) => emit({ text });
    if (contentUrl) void loadContent().then(show, () => {});
    else show(event.content ?? '');
  }, [chatWhat, file, event, hostId, contentUrl, loadContent]);
  const openComment = useCallback((button: HTMLElement) => askChatPreview(button, 'comment'), [askChatPreview]);
  /**
   * 可視化の「ページで開く」。PC 版は、ほかの種類の提示と同じピンの無いプレビューの窓で元の HTML を開く（受け手は web/file-preview.mjs）。
   * 窓を開けない環境（ブラウザー版・リモート・スマホ）・元のパスの記録が無い・窓が断った（元のファイルが消えた など）ときは、
   * 記録した版を同じプレビューのモーダル（スマホは全画面）で開く
   */
  const openVisual = useCallback((button: HTMLElement) => {
    const modal = () => askChatPreview(button.isConnected ? button : card);
    if (event.path && !mobilePreview()) {
      const detail: { path: string; handled?: Promise<boolean> } = { path: event.path };
      button.dispatchEvent(new CustomEvent('pleiad-present-window', { bubbles: true, detail }));
      if (detail.handled) {
        void detail.handled.then(opened => { if (!opened) modal(); });
        return;
      }
    }
    modal();
  }, [card, event.path, askChatPreview]);
  // コメントの束から開き直すとき、💬 を探して押す代わりにここから頼む（web/chat-ref.mjs）。画像は画像そのものを指すので、カードには置かない
  useEffect(() => (chatWhat && chatWhat !== 'image' ? setCommentEntry(card, () => openComment(card)) : undefined), [card, chatWhat, openComment]);

  /** カードの開く入口はここだけ。スマホは同じ会話の提示を送れる全画面、PC は今のモーダルに開く */
  const openPresent = useCallback((load = false) => {
    if (visualization) return;
    const mobile = mobilePreview();
    // スマホのメインの会話の返事では、提示もプレビューのモーダル（全画面・下の帯）で開く。
    // 押して読み込む大きい原本（press）は、そのまま同じ会話の提示を送れる全画面にする
    if (mobile && inReply && chatWhat && !press) {
      askChatPreview(card);
      return;
    }
    const target = mobile ? presentEventsInView(card, event) : { events: [event], index: 0 };
    const modal = () => setPreview({ ...target, mobile, load });
    const source = body.current;
    if (!mobile && event.path && source) {
      // PC 版でパスのある提示は、右パネルを開かずピンの無いプレビューの窓で開く（受け手は web/file-preview.mjs）。
      // 窓を開けない環境（ブラウザー版・リモート・窓が断った）は、今までのモーダルへ戻す
      const detail: { path: string; handled?: Promise<boolean> } = { path: event.path };
      source.dispatchEvent(new CustomEvent('pleiad-present-window', { bubbles: true, detail }));
      if (detail.handled) {
        void detail.handled.then(opened => { if (!opened) modal(); });
        return;
      }
    }
    modal();
  }, [card, event, visualization, inReply, chatWhat, press, askChatPreview]);

  useLayoutEffect(() => {
    mounted.set(card, event);
    card.classList.toggle('present-press', press);
    card.classList.toggle('present-inline', openable);
    card.classList.toggle('present-managed', openable || visualization);
    card.classList.toggle('present-tall', tall);
    // 会話の中のどの何番目か（コメントの指し方。web/chat-ref.mjs）を数える印
    if (chatWhat && chatWhat !== 'image') card.dataset.chatWhat = chatWhat;
    return () => {
      mounted.delete(card);
      card.classList.remove('present-press', 'present-inline', 'present-managed', 'present-tall');
      delete card.dataset.chatWhat;
    };
  }, [card, event, press, openable, visualization, tall, chatWhat]);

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

  const title = file?.name ?? event.caption ?? event.path?.split(/[\\/]/).at(-1) ?? label;
  const copy = () => void copyPresentValue(event);
  return <>
    {visualization && <VisualizationTools event={event} open={openVisual} panel={() => linkRef.current?.click()} label={label} copy={copy} comment={inReply && chatWhat ? openComment : undefined} />}
    {openable && <HoverTools event={event} open={() => openPresent(false)} comment={inReply && chatWhat ? openComment : undefined} panel={() => linkRef.current?.click()} menu={() => moreRef.current?.click()} />}
    <div ref={body} className="present-body" style={kind === 'html' ? { '--html-height': height + 'px' } as React.CSSProperties : undefined}
      role={openable ? 'button' : undefined} tabIndex={openable ? 0 : undefined} aria-label={openable ? t('timeline.present.openNamed', { name: title }) : undefined}
      onClick={openable ? click => {
        // 枠の中の［再読み込み］などのボタン・リンクは、プレビューを開かない
        if ((click.target as HTMLElement).closest('button, a') !== null) return;
        openPresent(false);
      } : undefined}
      onKeyDown={openable ? key => {
        if (key.key === 'Enter' || key.key === ' ') {
          key.preventDefault();
          openPresent(false);
        }
      } : undefined}>
      <div className="present-media">
        {press ? <PressRow event={event} openPreview={() => openPresent(true)} /> : contents()}
      </div>
    </div>
    {/* ボタンだけの行は、名前と大きさを行の中に持つ。下に同じものをもう一度出さない */}
    {!visualization && !press && <figcaption className="present-cap">
      <span className="present-cap-icon"><Icon html={presentIcon(event)} /></span>
      <span className="present-title" title={title}>{title}</span>
      {file && <span className="present-size">{decimalSize(file.size, Boolean(file.tooLarge))}</span>}
      {kind === 'html' && !event.truncated && <span className="present-tools">
        {heights.map(([sizeName, px]) => <Button key={sizeName} className={height === px ? 'h-btn on' : 'h-btn'} onClick={click => {
          click.stopPropagation();
          setHeight(px);
        }}>
          {/* i18n-dynamic: timeline.present.height. */}
          {t(`timeline.present.height.${sizeName}`)}
        </Button>)}
      </span>}
    </figcaption>}
    {event.path && (kind !== 'visualization' || file?.tooLarge) && <PresentPath path={event.path} linkRef={linkRef} moreRef={moreRef} />}
    {event.path && kind === 'visualization' && !file?.tooLarge && <div className="present-path present-path-actions"><a ref={linkRef} className="md-link file-link code-link present-panel-link" href={safeUrl(event.path) ?? ''} data-file-path={event.path} data-panel-open="1" hidden>{event.path}</a></div>}
    <PresentPreview state={preview} onClose={() => setPreview(null)} />
  </>;

  function contents() {
    return event.truncated || unreadable ? <div className="present-note">{t('timeline.present.truncated')}</div>
      : kind === 'image' ? <PresentImage event={event} imageRef={picture} />
        : kind === 'html' ? <DeferredContent key={contentUrl} url={contentUrl} content={event.content} scope={scope} render={content => <iframe sandbox="" referrerPolicy="no-referrer"
          loading="lazy" style={{ height }} srcDoc={withCsp(content)} />} />
          : kind === 'visualization' ? event.error ? <div className="present-note">{event.error}</div> : <>
            {direct
              ? <WhenNear>{() => <VisualizationFrame frameRef={frameRef} content={loadContent} title={event.caption} conversation bundle={event.bundle} hostId={hostId} />}</WhenNear>
              : <DeferredContent key={contentUrl} url={contentUrl} content={event.content} scope={scope} render={content => <VisualizationFrame frameRef={frameRef} content={content} title={event.caption} conversation bundle={event.bundle} hostId={hostId} />} />}
            {notice && <p className="present-note">{notice}</p>}
          </> : <DeferredContent key={contentUrl} url={contentUrl} content={event.content} scope={scope} render={content => <div style={{ display: 'contents' }}
            ref={node => { if (node) mountRenderedMarkdown(node, codeBlock(content, langFromPath(event.path))); }} />} />;
  }
}
