import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fmt } from '../../i18n.mjs';
import { fetchPresentBlob, fetchPresentBody, fetchPresentText, isLazy, needsPress, presentBodyUrl, presentFileInfo, presentFileUrl, presentSession, savePresentFile } from '../../present-lazy.mjs';
import { copyPathText, notify } from '../../file-actions.mjs';
import { writeClipboard } from '../../clipboard.mjs';
import { closeIcon, copyIcon, downloadIcon, shareIcon, fileIcon, imageIcon, visualizeIcon, tableIcon } from '../../icons.mjs';
import { codeBlock, langFromPath, mountRenderedMarkdown, presentImg, renderMarkdown, withCsp } from '../../render.mjs';
import { Button } from '../components/Button';
import { Dialog, DialogClose } from '../components/Dialog';
import { hostOfMedia } from '../../host-media.mjs';
import { VisualizationFrame } from '../side-tools/VisualizationFrame';
import { useHostMediaSrc, type MediaScope } from './useHostMedia';
import { t } from './history-text';
import type { PresentEvent, PresentFile } from './PresentCard';

type Scope = MediaScope;
type Progress = { loaded: number; total: number };
export type PresentPreviewState = {
  events: PresentEvent[];
  index: number;
  mobile: boolean;
  /** ［プレビュー］から来た大きい原本は、開いたこの 1 件だけすぐ読む */
  load?: boolean;
};

const TEXT_TYPES = new Set(['html', 'markdown', 'code', 'text', 'table']);
const sizeUnits: [number, string][] = [[1e9, 'GB'], [1e6, 'MB'], [1e3, 'KB']];

function sizeText(bytes: number | undefined) {
  if (!Number.isFinite(bytes)) return t('timeline.present.unknownSize');
  const [scale, unit] = sizeUnits.find(([limit]) => (bytes ?? 0) >= limit) ?? [1, 'B'];
  return `${fmt.number((bytes ?? 0) / scale, { maximumFractionDigits: unit === 'B' ? 0 : 1 })} ${unit}`;
}

function fileName(event: PresentEvent, file = presentFileInfo(event)) {
  return file?.name || event.caption || event.path?.split(/[\\/]/).at(-1) || t('timeline.present.kind.file');
}

function scopeOf(event: PresentEvent): Scope {
  return { hostId: event.mediaHost ?? null, sessionId: presentSession(event) };
}

function Icon({ html }: { html: string }) {
  return <span style={{ display: 'contents' }} ref={node => { if (node) mountRenderedMarkdown(node, html); }} />;
}

function typeIcon(event: PresentEvent) {
  const type = presentFileInfo(event)?.type;
  if (type === 'image' || event.kind === 'image') return imageIcon;
  if (type === 'table') return tableIcon;
  if (event.kind === 'visualization') return visualizeIcon;
  return fileIcon;
}

function Loading({ loaded, total, label }: { loaded: number; total: number; label?: string }) {
  const size = total || 0;
  const ratio = size ? Math.min(1, loaded / size) : 0;
  return <div className="present-viewer-loading" role="status" aria-label={t('timeline.present.loadingBody')}>
    {label && <b>{label}</b>}
    <span className="present-load-bar"><i style={{ width: size ? `${ratio * 100}%` : '35%' }} /></span>
    <span className="present-load-text">{sizeText(loaded)} / {sizeText(size)}</span>
  </div>;
}

function useOriginal(event: PresentEvent, active: boolean) {
  const file = presentFileInfo(event);
  const scope = scopeOf(event);
  const type = file?.type ?? '';
  // 原本の情報（file）を持たない旧い記録は、大きい本文・画像が印（lazy）のまま届く。カードと同じ口（/present-body?…&i=…）から読む。
  // 印でなければ、記録が持つ本文・画像をそのまま使う
  const legacyField = event.kind === 'image' ? 'dataUri' : 'content';
  const url = presentFileUrl(event) ?? (!file && isLazy(event, legacyField) ? presentBodyUrl(event, legacyField) : undefined);
  const textual = file ? TEXT_TYPES.has(type) : event.kind !== 'image';
  const progressive = active && Boolean(file && url && needsPress(event) && (type === 'image' || TEXT_TYPES.has(type)));
  const [progress, setProgress] = useState<Progress>({ loaded: 0, total: file?.size ?? 0 });
  const [text, setText] = useState<string>();
  const [blobUrl, setBlobUrl] = useState<string>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!progressive || !url) return;
    let live = true;
    let objectUrl = '';
    setError(false);
    setProgress({ loaded: 0, total: file?.size ?? 0 });
    const progressCallback = (loaded: number, total: number) => { if (live) setProgress({ loaded, total: total || file?.size || 0 }); };
    const read = type === 'image'
      ? fetchPresentBlob(url, scope, progressCallback).then(blob => {
        objectUrl = URL.createObjectURL(blob);
        if (live) setBlobUrl(objectUrl);
      })
      : fetchPresentText(url, scope, progressCallback).then(value => { if (live) setText(value); });
    void read.catch(() => { if (live) setError(true); });
    return () => {
      live = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [progressive, url, type, scope.hostId, scope.sessionId, file?.size]);

  // 小さい原本はカードの表示と同じ道で読む。大きいものだけ、上の進捗つきの取得にする
  const plainTextUrl = active && !progressive && url && textual && event.content === undefined ? url : undefined;
  const [plainText, setPlainText] = useState<string>();
  const [plainFailed, setPlainFailed] = useState(false);
  useEffect(() => {
    if (!plainTextUrl) return;
    let live = true;
    setPlainFailed(false);
    void fetchPresentBody(plainTextUrl, scope).then(value => { if (live) setPlainText(value); }, () => { if (live) setPlainFailed(true); });
    return () => { live = false; };
  }, [plainTextUrl, scope.hostId, scope.sessionId]);
  return {
    file, url, progress, error: error || plainFailed,
    text: text ?? event.content ?? plainText,
    imageSrc: blobUrl ?? event.dataUri ?? url ?? (!file && event.kind === 'image' && event.path ? presentImg(event.path) ?? undefined : undefined),
    loading: Boolean(active && ((progressive && !text && !blobUrl && !error) || (plainTextUrl && plainText === undefined && !plainFailed))),
  };
}

function CopyedText({ text, path }: { text: string; path?: string }) {
  return <div className="present-viewer-source" ref={node => {
    if (node) mountRenderedMarkdown(node, codeBlock(text, langFromPath(path)));
  }} />;
}

function RenderedMarkdown({ text }: { text: string }) {
  return <article className="md present-viewer-markdown" ref={node => {
    if (node) mountRenderedMarkdown(node, renderMarkdown(text));
  }} />;
}

function ViewerBody({ event, active, source, onReady }: { event: PresentEvent; active: boolean; source?: boolean; onReady?: () => void }) {
  const original = useOriginal(event, active);
  const { file, url, text, imageSrc, loading, error, progress } = original;
  const type = file?.type ?? '';
  const kind = event.kind === 'visualization' ? 'visualization' : type || event.kind || 'other';
  const hosted = useHostMediaSrc(!original.imageSrc?.startsWith('data:') && !original.imageSrc?.startsWith('blob:') ? original.imageSrc ?? null : null, scopeOf(event));
  const [mediaReady, setMediaReady] = useState(false);
  useEffect(() => {
    setMediaReady(false);
  }, [event]);
  useEffect(() => {
    if (!loading && !['image', 'video', 'audio', 'pdf'].includes(kind)) onReady?.();
  }, [loading, kind, onReady]);
  const ready = () => {
    if (!mediaReady) {
      setMediaReady(true);
      onReady?.();
    }
  };
  if (!active) return null;
  if (loading) return <Loading loaded={progress.loaded} total={progress.total || file?.size || 0} label={fileName(event, file)} />;
  if (error) return <div className="present-viewer-state" role="alert">{t('timeline.present.bodyFailed')}</div>;

  let body: ReactNode;
  if (kind === 'visualization') {
    body = text !== undefined || event.content !== undefined
      ? <VisualizationFrame content={text ?? event.content ?? ''} title={event.caption} conversation bundle={event.bundle} hostId={hostOfMedia(scopeOf(event))} />
      : <div className="present-viewer-state">{t('timeline.present.truncated')}</div>;
  } else if (kind === 'image') {
    const src = original.imageSrc?.startsWith('data:') || original.imageSrc?.startsWith('blob:') ? original.imageSrc : hosted.src;
    body = src ? <img className="present-viewer-image" src={src} alt={event.caption ?? fileName(event, file)} draggable={false} onLoad={ready} onError={ready} />
      : <div className="present-viewer-state">{t('timeline.present.badImage')}</div>;
  } else if (kind === 'video') {
    body = url ? <video className="present-viewer-media" controls playsInline src={url} onCanPlay={ready} onError={ready} /> : unsupported();
  } else if (kind === 'audio') {
    body = url ? <audio className="present-viewer-audio" controls src={url} onCanPlay={ready} onError={ready} /> : unsupported();
  } else if (kind === 'pdf') {
    body = url ? <iframe className="present-viewer-pdf" title={fileName(event, file)} src={url} onLoad={ready} /> : unsupported();
  } else if (kind === 'html') {
    body = source
      ? <CopyedText text={text ?? ''} path={event.path} />
      : <iframe className="present-viewer-html" title={fileName(event, file)} sandbox="" referrerPolicy="no-referrer" srcDoc={withCsp(text ?? '')} onLoad={ready} />;
  } else if (type === 'markdown' && !source) {
    body = <RenderedMarkdown text={text ?? ''} />;
  } else if (TEXT_TYPES.has(type) || ['text', 'file'].includes(event.kind ?? '')) {
    body = <CopyedText text={text ?? ''} path={event.path} />;
  } else body = unsupported();

  return <div className={`present-viewer-content present-viewer-${kind}`}>{body}</div>;

  function unsupported() {
    return <div className="present-viewer-state">
      <p>{t('timeline.present.unsupported')}</p>
      {presentFileUrl(event, { download: true }) && <Button className="btn" onClick={() => void savePresentFile(event).catch(() => {})}>{t('timeline.present.save')}</Button>}
    </div>;
  }
}

function ViewerLoadingVeil({ loading, event }: { loading: boolean; event: PresentEvent }) {
  if (!loading) return null;
  const file = presentFileInfo(event);
  return <div className="present-viewer-veil"><Loading loaded={0} total={file?.size ?? 0} label={fileName(event, file)} /></div>;
}

/**
 * デスクトップのモーダル。PC 版でパスのある提示は、カードの「開く」でまずプレビューの窓（共通の Preview）で開く（PresentCard.openPresent）。
 * ここへ来るのは、窓を開けない環境（ブラウザー版・リモート・窓が断った）とパスの無い提示の戻り先で、タイムラインと同じ描き方を大きな面に載せる
 */
function DesktopPreview({ state, onClose }: { state: PresentPreviewState; onClose: () => void }) {
  const event = state.events[state.index];
  const file = presentFileInfo(event);
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(false), [event]);
  if (!event) return null;
  return <Dialog label={fileName(event, file)} className="present-preview-dialog" onClose={onClose}>
    <div className="present-preview-head">
      <span className="present-preview-icon"><Icon html={typeIcon(event)} /></span>
      <span className="present-preview-title"><b>{fileName(event, file)}</b><span>{sizeText(file?.size)}</span></span>
      <DialogClose onClose={onClose} />
    </div>
    <div className="present-preview-body">
      <ViewerBody event={event} active={true} onReady={() => setReady(true)} />
      <ViewerLoadingVeil loading={!ready && ['image', 'video', 'audio', 'pdf'].includes(file?.type ?? event.kind ?? '')} event={event} />
    </div>
  </Dialog>;
}

function stripHasSource(event: PresentEvent) {
  const type = presentFileInfo(event)?.type;
  return type === 'html' || type === 'markdown' || type === 'code' || type === 'text';
}

async function copyPresent(event: PresentEvent, text?: string) {
  const file = presentFileInfo(event);
  try {
    if (event.path) return await copyPathText(event.path);
    if (text !== undefined) {
      if (!await writeClipboard(text)) throw new Error('copy');
    } else if (typeof ClipboardItem !== 'undefined' && file?.type === 'image' && presentFileUrl(event)) {
      const blob = await fetchPresentBlob(presentFileUrl(event)!, scopeOf(event));
      await navigator.clipboard.write([new ClipboardItem({ [blob.type || file.mime || 'image/png']: blob })]);
    } else throw new Error('copy');
    notify(t('timeline.present.copied'));
  } catch {
    notify(t('timeline.present.copyFailed'));
  }
}

function Gate({ event, onOpen }: { event: PresentEvent; onOpen: () => void }) {
  const file = presentFileInfo(event);
  return <div className="present-mobile-gate">
    <span className="present-mobile-gate-icon"><Icon html={typeIcon(event)} /></span>
    <b>{fileName(event, file)}</b>
    <span>{sizeText(file?.size)}</span>
    <Button className="btn btn-primary" onClick={onOpen}>{t('timeline.present.preview')}</Button>
  </div>;
}

/** スマホの全画面プレビュー（モック 06）。左右でその会話の提示を送り、下へ引いて閉じる */
function MobilePreview({ state, onClose }: { state: PresentPreviewState; onClose: () => void }) {
  const events = state.events;
  const [index, setIndex] = useState(state.index);
  const [bare, setBare] = useState(false);
  const [source, setSource] = useState(false);
  const [loaded, setLoaded] = useState(() => new Set<number>());
  const [ready, setReady] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const moving = useRef<HTMLDivElement>(null);
  const zoom = useRef({ z: 1, x: 0, y: 0 });
  const event = events[index];
  const file = presentFileInfo(event);
  const pressed = needsPress(event);
  const initial = index === state.index && state.load;
  const active = !pressed || initial || loaded.has(index);
  const hasSource = stripHasSource(event);
  // 拡大・パン・下へ引いて閉じる、は画像・動画だけ。文字の本文は縦のスクロールを画面に任せる（左右のスワイプと 1 回タップは共通）
  const shownKind = file?.type ?? event.kind;
  const scrolls = active && shownKind !== 'image' && shownKind !== 'video';
  const scrollsRef = useRef(scrolls);
  scrollsRef.current = scrolls;

  useEffect(() => {
    setSource(false);
    setReady(false);
    zoom.current = { z: 1, x: 0, y: 0 };
    applyZoom();
  }, [index]);

  const close = onClose;

  const applyZoom = () => {
    const node = moving.current;
    if (!node) return;
    const { z, x, y } = zoom.current;
    node.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${z})`;
  };
  const resetZoom = () => {
    zoom.current = { z: 1, x: 0, y: 0 };
    applyZoom();
  };
  const zoomAt = (z: number, px: number, py: number) => {
    const rect = stage.current?.getBoundingClientRect();
    if (!rect) return;
    const cx = px - rect.left - rect.width / 2, cy = py - rect.top - rect.height / 2;
    const old = zoom.current;
    const next = Math.max(1, Math.min(5, z));
    zoom.current = {
      z: next,
      x: cx - (cx - old.x) * next / old.z,
      y: cy - (cy - old.y) * next / old.z,
    };
    applyZoom();
  };

  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    const points = new Map<number, { x: number; y: number }>();
    let gesture: null | { type: string; sx: number; sy: number; lx: number; ly: number; z0?: number; d0?: number; x0?: number; y0?: number } = null;
    let lastTap: { at: number; x: number; y: number } | null = null;
    let tapTimer = 0;
    const local = (ev: PointerEvent) => {
      const rect = node.getBoundingClientRect();
      return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
    };
    const springBack = () => {
      const target = moving.current;
      if (!target) return;
      target.classList.add('spring');
      target.style.translate = '0px 0px';
      window.setTimeout(() => target.classList.remove('spring'), 230);
    };
    const down = (ev: PointerEvent) => {
      if ((ev.target as HTMLElement).closest('button, a, input, textarea, video, audio')) return;
      node.setPointerCapture?.(ev.pointerId);
      const p = local(ev);
      points.set(ev.pointerId, p);
      if (points.size === 2 && scrollsRef.current) gesture = { type: 'none', sx: 0, sy: 0, lx: 0, ly: 0 };
      else if (points.size === 2) {
        const [a, b] = [...points.values()];
        gesture = { type: 'pinch', sx: 0, sy: 0, lx: 0, ly: 0, z0: zoom.current.z, x0: zoom.current.x, y0: zoom.current.y, d0: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
      } else if (points.size === 1) gesture = { type: 'pending', sx: p.x, sy: p.y, lx: p.x, ly: p.y };
    };
    const move = (ev: PointerEvent) => {
      if (!points.has(ev.pointerId) || !gesture) return;
      const p = local(ev);
      points.set(ev.pointerId, p);
      if (gesture.type === 'pinch' && points.size === 2) {
        const [a, b] = [...points.values()];
        const distance = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        zoom.current.z = Math.max(1, Math.min(5, (gesture.z0 ?? 1) * distance / (gesture.d0 || 1)));
        zoom.current.x = (gesture.x0 ?? 0) + ((a.x + b.x) / 2 - node.clientWidth / 2) * 0.04;
        zoom.current.y = (gesture.y0 ?? 0) + ((a.y + b.y) / 2 - node.clientHeight / 2) * 0.04;
        applyZoom();
        return;
      }
      const dx = p.x - gesture.sx, dy = p.y - gesture.sy;
      if (gesture.type === 'pending') {
        if (Math.hypot(dx, dy) < 8) return;
        if (zoom.current.z > 1.02) gesture.type = 'pan';
        else if (Math.abs(dy) > Math.abs(dx)) gesture.type = dy > 0 && !scrollsRef.current ? 'close' : 'none';
        else gesture.type = 'swipe';
      }
      const target = moving.current;
      if (!target) return;
      if (gesture.type === 'pan') {
        zoom.current.x += p.x - gesture.lx;
        zoom.current.y += p.y - gesture.ly;
        applyZoom();
      } else if (gesture.type === 'close') {
        const off = Math.max(0, dy);
        target.style.translate = `0px ${off}px`;
        target.style.opacity = String(Math.max(.35, 1 - off / 420));
      } else if (gesture.type === 'swipe') target.style.translate = `${dx}px 0px`;
      gesture.lx = p.x;
      gesture.ly = p.y;
    };
    const up = (ev: PointerEvent) => {
      if (!points.has(ev.pointerId)) return;
      const p = points.get(ev.pointerId)!;
      points.delete(ev.pointerId);
      if (!gesture || points.size) return;
      const target = moving.current;
      const dx = p.x - gesture.sx, dy = p.y - gesture.sy;
      if (gesture.type === 'close') {
        if (target) target.style.opacity = '';
        if (dy > 110) close();
        else springBack();
      } else if (gesture.type === 'swipe') {
        const direction = dx < -70 ? 1 : dx > 70 ? -1 : 0;
        const next = index + direction;
        if (direction && next >= 0 && next < events.length) {
          if (target) {
            target.classList.add('spring');
            target.style.translate = `${-direction * 110}% 0px`;
          }
          window.setTimeout(() => {
            if (target) {
              target.classList.remove('spring');
              target.style.translate = '0px 0px';
            }
            setIndex(next);
          }, 160);
        } else springBack();
      } else if (gesture.type === 'pending') {
        const now = performance.now();
        if (scrollsRef.current) {
          // 文字の本文はダブルタップで拡大しない。1 回のタップだけで上下の帯を隠す
          lastTap = null;
          setBare(value => !value);
        } else if (lastTap && now - lastTap.at < 300 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 30) {
          window.clearTimeout(tapTimer);
          lastTap = null;
          if (zoom.current.z > 1.02) resetZoom();
          else zoomAt(2.5, ev.clientX, ev.clientY);
        } else {
          lastTap = { at: now, x: p.x, y: p.y };
          tapTimer = window.setTimeout(() => { setBare(value => !value); lastTap = null; }, 300);
        }
      }
      gesture = null;
    };
    node.addEventListener('pointerdown', down);
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', up);
    // 画面が指の動きを取り上げた（文字の本文の縦スクロールなど）: タップや閉じる・送るとして扱わず、元に戻す
    const cancel = (ev: PointerEvent) => {
      if (!points.has(ev.pointerId)) return;
      points.delete(ev.pointerId);
      if (points.size) return;
      const target = moving.current;
      if (gesture?.type === 'close' || gesture?.type === 'swipe') {
        if (target) target.style.opacity = '';
        springBack();
      }
      gesture = null;
    };
    node.addEventListener('pointercancel', cancel);
    // 画像・動画は touch-action: none に加えて、iOS の古い版や合成のタッチでも、ここでの指の動きを画面のスクロール・ズームに渡さない。
    // 文字の本文は縦のスクロールを画面に任せる（touch-action: pan-y）ので止めない
    const hold = (ev: TouchEvent) => { if (ev.cancelable && !scrollsRef.current) ev.preventDefault(); };
    node.addEventListener('touchmove', hold, { passive: false });
    return () => {
      node.removeEventListener('touchmove', hold);
      window.clearTimeout(tapTimer);
      node.removeEventListener('pointerdown', down);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', up);
      node.removeEventListener('pointercancel', cancel);
    };
  }, [close, events.length, index]);

  const copy = () => {
    void copyPresent(event, event.content);
  };
  const share = () => {
    const title = fileName(event, file);
    const url = presentFileUrl(event);
    if (navigator.share) void navigator.share({ title, text: event.path ?? title, url: url ? new URL(url, location.href).href : undefined }).catch(() => {});
    else void copyPresent(event);
  };

  return <Dialog label={fileName(event, file)} className={`present-mobile-viewer${bare ? ' bare' : ''}`} onClose={onClose} dismissOutside={false}>
    <div className="present-mobile-top">
      <Button className="btn btn-icon" aria-label={t('dialog.close')} onClick={close}><Icon html={closeIcon} /></Button>
      <div className="present-mobile-title"><b>{fileName(event, file)}</b><span>{index + 1} / {events.length}</span></div>
      <Button className="btn btn-icon" aria-label={t('timeline.present.save')} onClick={() => void savePresentFile(event).catch(() => {})}><Icon html={downloadIcon} /></Button>
    </div>
    <div className={`present-mobile-stage${scrolls ? ' scroll' : ''}`} ref={stage}>
      <div className="present-mobile-moving" ref={moving}>
        {active
          ? <ViewerBody event={event} active={true} source={source} onReady={() => setReady(true)} />
          : <Gate event={event} onOpen={() => setLoaded(values => new Set(values).add(index))} />}
        <ViewerLoadingVeil loading={active && !ready && ['image', 'video', 'audio', 'pdf'].includes(file?.type ?? event.kind ?? '')} event={event} />
      </div>
    </div>
    <div className="present-mobile-strip">
      {hasSource && <span className="seg present-mobile-views">
        <Button className={!source ? 'on' : ''} onClick={() => setSource(false)}>{t('filePreview.preview')}</Button>
        <Button className={source ? 'on' : ''} onClick={() => setSource(true)}>{t('filePreview.original')}</Button>
      </span>}
      <Button className="btn present-mobile-action" onClick={copy}><Icon html={copyIcon} /><span>{t('timeline.present.copy')}</span></Button>
      <Button className="btn present-mobile-action" onClick={share}><Icon html={shareIcon} /><span>{t('timeline.present.share')}</span></Button>
    </div>
  </Dialog>;
}

export function PresentPreview({ state, onClose }: { state: PresentPreviewState | null; onClose: () => void }) {
  if (!state || !state.events.length) return null;
  return state.mobile ? <MobilePreview state={state} onClose={onClose} /> : <DesktopPreview state={state} onClose={onClose} />;
}

/** コピー・共有のボタンから使う軽い口。タイムライン側は原本の文字をまだ持たないので、パスか原本を写す */
export function copyPresentValue(event: PresentEvent) {
  return copyPresent(event);
}
