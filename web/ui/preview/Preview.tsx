// 共通のプレビュー部品（モック 02）。右パネルのページとモーダルが同じものを使う。
// 見出し（Head）・表示面（拡大・移動）・書き込み（えんぴつ・四角）・書き出し（コピー・保存）を持ち、種類ごとの中身は bodies.tsx。
// 表示面: world を translate(px, py) scale(z) で動かす。幾何は stage.ts、書き込みは doc の座標で ink.ts に持つ。
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore,
  type PointerEvent as ReactPointerEvent, type ReactNode, type Ref } from 'react';
import { t } from '../../i18n.mjs';
import type { MenuItem } from '../components/Menu';
import { Body, docClass, waitsForBody, type Media, type PdfInfo, type Picture, type PreviewFile, type PreviewHost, type Visible } from './bodies';
import { Head, viewLabel, type HeadComments, type PreviewWindow, type Tool, type ZoomAction } from './Head';
import { inkBox, inkClear, inkGet, inkMove, inkResize, inkSet, inkVar, inkWatch, lineD, RECT_MIN, rectOf,
  type Corner, type InkColor, type InkItem, type InkRect } from './ink';
import { isPicture, SNAP_KINDS, TEXT_KINDS, viewsOf } from './kinds';
import { copyPng, snapshot, snapshotName } from './snapshot';
import { clampPan, fitted, PAD, stepZ, zoomAt, type Geometry } from './stage';
import './preview.css';

export type { PreviewFile, PreviewHost } from './bodies';
export { inkClear };
export type PreviewHandle = {
  /** Esc を部品の中で使ったら true（描きかけ・選択・道具を戻す）。false なら窓を閉じてよい */
  escape: () => boolean;
};
/** 倍率と位置（D のタイムラインが開き直したときに戻すため） */
export type PreviewViewState = { z: number; px: number; py: number; fit: boolean };

type Props = {
  file: PreviewFile;
  where: 'panel' | 'modal';
  /** 書き込みの下書きを分ける鍵（会話） */
  scope: string;
  view?: string;
  onView?: (view: string) => void;
  host: PreviewHost;
  win?: PreviewWindow;
  /** 最初の倍率と位置（無ければ全体を表示）。読むのは開いたときだけ */
  initial?: PreviewViewState;
  onViewState?: (state: PreviewViewState) => void;
  comments?: HeadComments;
  footer?: ReactNode;
  handle?: Ref<PreviewHandle>;
};

type Drag =
  | { mode: 'pan'; id: number; x: number; y: number; px: number; py: number; moved: boolean; tap?: boolean }
  | { mode: 'line'; id: number; pts: number[][] }
  | { mode: 'rect'; id: number; from: number[]; to: number[] }
  | { mode: 'move'; id: number; index: number; from: number[]; item: InkItem; moved: boolean }
  | { mode: 'resize'; id: number; index: number; corner: Corner; item: InkRect }
  | { mode: 'pinch'; a: number; b: number; distance: number; z: number };

const NO_COMMENTS: HeadComments = { count:0, open:false, enabled:false };
const DRAG_START = 4;
const TOAST_TIME = 1800;
const BLOB_RELEASE_TIME = 60_000;
const COPIED_TIME = 1200;
const SETTLE_TIME = 120;
const WHEEL_ZOOM = .0025;
const WHEEL_LINE = 16;
const ANIM_TIME = 400;

const pointIn = (element: Element, x: number, y: number) => {
  const box = element.getBoundingClientRect();
  return [x - box.left, y - box.top];
};
const typing = (target: EventTarget | null) => target instanceof HTMLElement
  && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

export function Preview({ file, where, scope, view: viewProp, onView, host, win, initial, onViewState, comments = NO_COMMENTS, footer, handle }: Props) {
  /** 原文の無いもの（大きすぎる・バイナリ）はソースの表示を持たない（?view=source で開いても通常の表示に戻す） */
  const views = typeof file.text === 'string' ? viewsOf(file.kind) : [];
  const [localView, setLocalView] = useState(views[0] ?? 'render');
  const view = viewProp && views.includes(viewProp) ? viewProp : views.length ? localView : 'render';
  const setView = (next: string) => { if (onView) onView(next); else setLocalView(next); };
  const picture = isPicture(file.kind, view);
  const image = picture && file.kind === 'image';
  const snapKind = SNAP_KINDS.includes(file.kind) && view !== 'source';
  const textKind = TEXT_KINDS.includes(file.kind) || view === 'source';
  const none = file.kind === 'none';
  const video = file.kind === 'video';

  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const docRef = useRef<HTMLDivElement>(null);
  const save = useRef<HTMLAnchorElement>(null);
  const pictureOf = useRef<{ current?: (page: number) => Promise<Picture | undefined> }>({}).current;
  const media = useRef<{ current?: Media }>({}).current;
  const geometry = useRef<Geometry & { ready: boolean }>({ z:1, px:0, py:0, fit:true, W:0, H:0, dw:0, dh:0, ready:false });
  const first = useRef(initial);
  const pointers = useRef(new Map<number, number[]>());
  const drag = useRef<Drag | undefined>(undefined);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const [tool, setToolState] = useState<Tool>('select');
  const [space, setSpace] = useState(false);
  const [color, setColorState] = useState<InkColor>('red');
  const [inkOff, setInkOff] = useState(false);
  const [sel, setSel] = useState<number>();
  const [draft, setDraft] = useState<{ index: number; item: InkItem }>();
  const [live, setLive] = useState<InkItem>();
  const [zoomShown, setZoomShown] = useState({ z:1, fit:true });
  const [page, setPage] = useState(1);
  const [pdf, setPdf] = useState<PdfInfo>();
  const [visible, setVisible] = useState<Visible>({ y0:0, y1:0, z:1 });
  const [copied, setCopied] = useState(false);
  const [toast, setToast] = useState<{ text: string; n: number }>();
  const [note, setNote] = useState('');
  const [bar, setBar] = useState<ReactNode>(null);
  const [grabbing, setGrabbing] = useState(false);
  /** 拡大しない層（動画の操作の帯）。中身がここへ portal で置く */
  const [over, setOver] = useState<HTMLDivElement | null>(null);

  const items = useSyncExternalStore(inkWatch, () => inkGet(scope, file.id, view));
  const shownItems = draft ? items.map((item, index) => index === draft.index ? draft.item : item) : items;
  const marks = items.length;
  const selected = sel !== undefined && sel < items.length ? sel : undefined;
  useEffect(() => { if (!marks) setInkOff(false); }, [marks]);
  useEffect(() => { setSel(undefined); setDraft(undefined); setLive(undefined); }, [file.id, view]);

  const say = useCallback((text: string) => setToast(previous => ({ text, n:(previous?.n ?? 0) + 1 })), []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(undefined), TOAST_TIME);
    return () => clearTimeout(timer);
  }, [toast]);

  // ---- 表示面 ----
  const apply = useCallback((animate = false) => {
    const g = geometry.current;
    const node = world.current;
    if (!node) return;
    node.classList.toggle('anim', animate);
    node.style.transform = `translate(${g.px}px, ${g.py}px) scale(${g.z})`;
    node.style.setProperty('--z', String(g.z));
    setZoomShown(previous => previous.z === g.z && previous.fit === g.fit ? previous : { z:g.z, fit:g.fit });
    if (pdf) {
      const stride = (pdf.pageH + pdf.gap) * g.z;
      setPage(Math.min(pdf.count, Math.max(1, Math.floor((g.H / 3 - g.py) / stride) + 1)));
    }
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => {
      const now = geometry.current;
      setVisible({ y0:-now.py / now.z, y1:(now.H - now.py) / now.z, z:now.z });
      onViewState?.({ z:now.z, px:now.px, py:now.py, fit:now.fit });
    }, animate ? ANIM_TIME : SETTLE_TIME);
  }, [pdf, onViewState]);
  useEffect(() => () => clearTimeout(settleTimer.current), []);

  const set = useCallback((next: Geometry, animate = false) => {
    geometry.current = { ...geometry.current, ...clampPan(next, picture, video) };
    apply(animate);
  }, [apply, picture, video]);
  const fit = useCallback((animate = false) => {
    geometry.current = { ...geometry.current, ...fitted(geometry.current, picture, image, video) };
    apply(animate);
  }, [apply, picture, image, video]);

  /** 面か中身の大きさが変わった: 全体表示のままなら合わせ直し、ほかは端で止める */
  const relayout = useCallback(() => {
    const g = geometry.current;
    const node = stage.current, doc = docRef.current;
    if (!node || !doc) return;
    g.W = node.clientWidth;
    g.H = node.clientHeight;
    world.current?.style.setProperty('--pv-avail', `${Math.max(280, g.W - PAD * 2)}px`);
    world.current?.style.setProperty('--pv-availh', `${Math.max(200, g.H - PAD * 2)}px`);
    g.dw = doc.offsetWidth;
    g.dh = doc.offsetHeight;
    if (!g.dw || !g.dh) return;
    if (!g.ready) {
      g.ready = true;
      const start = first.current;
      first.current = undefined;
      if (start && !start.fit) set({ ...g, ...start }); else fit();
      world.current?.classList.add('ready');
      return;
    }
    if (g.fit) fit(); else set(g);
  }, [fit, set]);
  useLayoutEffect(() => {
    geometry.current.ready = false;
    world.current?.classList.remove('ready');
    const observer = new ResizeObserver(relayout);
    if (stage.current) observer.observe(stage.current);
    if (docRef.current) observer.observe(docRef.current);
    relayout();
    return () => observer.disconnect();
  }, [relayout, file.id, view]);

  const zoom = useCallback((action: ZoomAction) => {
    const g = geometry.current;
    const [cx, cy] = [g.W / 2, g.H / 2];
    if (action === 'fit') { fit(true); return; }
    const z = action === 'one' ? 1 : action === 'in' ? stepZ(g.z, 1) : action === 'out' ? stepZ(g.z, -1) : action;
    set(zoomAt(g, z, cx, cy), true);
  }, [fit, set]);
  const goPage = useCallback((number: number) => {
    if (!pdf) return;
    const g = geometry.current;
    const target = Math.min(pdf.count, Math.max(1, number));
    set({ ...g, py:PAD - (target - 1) * (pdf.pageH + pdf.gap) * g.z, fit:false }, true);
  }, [pdf, set]);
  /** 行へ（コード・ソースの行番号の指定）。行の高さは preview.css の .doc-code と同じ */
  useEffect(() => {
    if (!file.line || !(file.kind === 'code' || view === 'source')) return;
    const timer = setTimeout(() => {
      const g = geometry.current;
      if (!g.ready) return;
      const total = (file.text ?? '').split(/\r?\n/).length;
      const line = Math.max(1, Math.min(file.line ?? 1, total));
      const start = Math.max(0, Math.min(total - 5000, line - 2500));
      set({ ...g, py:g.H / 3 - (14 + (line - 1 - start) * 22) * g.z, fit:false });
    }, SETTLE_TIME);
    return () => clearTimeout(timer);
  }, [file, view, set]);

  // ---- 道具・色・目 ----
  const setTool = useCallback((next: Tool) => {
    setToolState(next);
    setSel(undefined);
    if (next !== 'select' && next !== 'hand' && inkOff) { setInkOff(false); say(t('preview.toast.inkShown')); }
  }, [inkOff, say]);
  const write = (next: InkItem[]) => inkSet(scope, file.id, view, next);
  const pickColor = (next: InkColor) => {
    if (tool === 'select' && selected !== undefined) write(items.map((item, index) => index === selected ? { ...item, c:next } : item));
    else setColorState(next);
  };
  const remove = () => {
    if (selected === undefined) return false;
    write(items.filter((_, index) => index !== selected));
    setSel(undefined);
    return true;
  };

  // ---- 書き出し ----
  const visibleInk = inkOff ? [] : items;
  const what = file.kind === 'pdf' ? t('preview.what.page') : video ? t('preview.what.frame') : t('preview.what.image');
  const pictureBlob = async () => {
    const shot = await pictureOf.current?.(page);
    const element = docRef.current;
    if (!shot || !element) throw new Error('unavailable');
    const inCrop = visibleInk.filter(item => {
      const box = inkBox(item);
      return box.x + box.w >= shot.crop.x && box.x <= shot.crop.x + shot.crop.w && box.y + box.h >= shot.crop.y && box.y <= shot.crop.y + shot.crop.h;
    });
    return { blob:await snapshot({ ...shot, items:inCrop, element }), ink:inCrop.length > 0 };
  };
  const flash = () => { setCopied(true); setTimeout(() => setCopied(false), COPIED_TIME); };
  const copyImage = async () => {
    try {
      let withInk = false;
      await copyPng(pictureBlob().then(result => { withInk = result.ink; return result.blob; }));
      flash();
      say(withInk ? t('preview.toast.copiedInk', { what }) : t('preview.toast.copied', { what }));
    } catch { say(t('preview.toast.failed')); }
  };
  const copyText = async (text: string, done: string) => {
    try { await navigator.clipboard.writeText(text); flash(); say(done); } catch { say(t('preview.toast.failed')); }
  };
  const copy = () => {
    if (none) return;
    // 動画は今のコマを PNG に（保存は元のファイル）
    if (snapKind || video) void copyImage();
    else void copyText(file.text ?? '', t('preview.toast.sourceCopied'));
  };
  const download = (href: string, name: string) => {
    const link = save.current;
    if (!link) return;
    link.href = href;
    link.download = name;
    link.click();
  };
  // 描き直した PNG の保存。ダウンロードが始まるまで blob を持つ（保存の窓が開くのを待つ間も切れないように長めに）
  const saveImage = async () => {
    try {
      const { blob, ink } = await pictureBlob();
      const url = URL.createObjectURL(blob);
      download(url, snapshotName(file.name, file.kind === 'pdf' ? page : undefined, ink, t('preview.inkWord')));
      setTimeout(() => URL.revokeObjectURL(url), BLOB_RELEASE_TIME);
      say(ink ? t('preview.toast.savedInk', { what }) : t('preview.toast.saved', { what }));
    } catch { say(t('preview.toast.failed')); }
  };
  // 書き込みが無いときは元のファイルをそのまま保存する（PNG に描き直さない）。書き込みがあるときだけ描き直す
  const keepsOriginal = !!host.download && visibleInk.length === 0;
  const saveFile = () => {
    if (snapKind && !keepsOriginal) { void saveImage(); return; }
    if (!host.download) return;
    download(host.download, file.name);
    // 元のファイルのままなので、コマ・ページ・画像ではなくファイルの名前で知らせる
    say(t('preview.toast.saved', { what:file.name }));
  };
  const copyOriginal = async () => {
    try {
      const shot = await pictureOf.current?.(page);
      const element = docRef.current;
      if (!shot || !element) throw new Error('unavailable');
      await copyPng(snapshot({ ...shot, items:[], element }));
      say(t('preview.toast.fileCopied'));
    } catch { say(t('preview.toast.failed')); }
  };

  const copyTitle = textKind ? t('preview.copy.source') : file.kind === 'pdf' ? t('preview.copy.page')
    : video ? t('preview.copy.frame') : t('preview.copy.image');
  const more = (fold: number): MenuItem[] => {
    const rows: MenuItem[] = [];
    if (fold >= 2 && pdf) rows.push(
      { label:t('filePreview.pdf.prev'), disabled:page <= 1, onClick:() => goPage(page - 1) },
      { label:t('filePreview.pdf.next'), disabled:page >= pdf.count, onClick:() => goPage(page + 1) }, { sep:true });
    if (fold >= 2 && views.length > 1) rows.push(...views.map(value => ({ label:viewLabel(file.kind, value), checked:value === view,
      radio:true, onClick:() => setView(value) })), { sep:true });
    if (fold >= 2 && !none) rows.push({ label:copyTitle, hint:'Ctrl+C', onClick:copy });
    if (fold >= 3 && where === 'modal') {
      if (win?.toPanel) rows.push({ label:t('preview.win.panel'), onClick:win.toPanel });
      if (win?.max) rows.push({ label:win.max.on ? t('preview.win.restore') : t('preview.win.max'), onClick:win.max.toggle });
    }
    if (fold >= 3 && where === 'panel' && win?.popout) rows.push({ label:t('preview.win.popout'), onClick:win.popout });
    if (fold >= 3) rows.push({ label:inkOff ? t('preview.ink.show') : t('preview.ink.hide'), disabled:!marks && !inkOff,
      onClick:() => setInkOff(value => !value) });
    if (rows.length && !(rows.at(-1) as { sep?: boolean }).sep) rows.push({ sep:true });
    if ((file.kind === 'svg' || file.kind === 'mermaid') && view !== 'source') rows.push({ label:t('preview.menu.copyImage'), onClick:() => void copyImage() });
    if (snapKind) rows.push(
      { label:t('preview.menu.saveImage'), hint:visibleInk.length ? t('preview.menu.withInk') : undefined, onClick:saveFile },
      ...(file.kind === 'image' ? [{ label:t('preview.menu.copyFile'), onClick:() => void copyOriginal() }] : []));
    if (file.path) rows.push({ label:t('files.menu.copyPath'), onClick:() => void copyText(file.path ?? '', t('preview.toast.pathCopied')) });
    if (!snapKind && host.download) rows.push({ label:t('files.menu.save'), hint:'Ctrl+S', onClick:saveFile });
    if (host.reveal) rows.push({ label:t('files.menu.revealFile'), onClick:host.reveal });
    if (host.openDefault) rows.push({ label:t('files.menu.openDefault'), onClick:host.openDefault });
    if (host.openBrowser && file.kind === 'html') rows.push({ label:t('preview.menu.openBrowser'), onClick:host.openBrowser });
    if (host.fileMenu) rows.push({ sep:true }, { label:t('preview.menu.fileMenu'), onClick:() => {
      const box = root.current?.getBoundingClientRect();
      host.fileMenu?.((box?.right ?? 0) - 8, (box?.top ?? 0) + 44);
    } });
    return rows;
  };

  // ---- 指の操作 ----
  const docPoint = (x: number, y: number) => {
    const node = stage.current;
    const g = geometry.current;
    if (!node) return [0, 0];
    const [sx, sy] = pointIn(node, x, y);
    return [(sx - g.px) / g.z, (sy - g.py) / g.z];
  };
  const drawing = tool === 'pencil' || tool === 'rect';
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (none || event.button > 1) return;
    const node = stage.current;
    if (!node) return;
    pointers.current.set(event.pointerId, [event.clientX, event.clientY]);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.keys()];
      const [p, q] = [pointers.current.get(a) ?? [0, 0], pointers.current.get(b) ?? [0, 0]];
      if (drag.current?.mode === 'line' || drag.current?.mode === 'rect') setLive(undefined);
      drag.current = { mode:'pinch', a, b, distance:Math.hypot(p[0] - q[0], p[1] - q[1]) || 1, z:geometry.current.z };
      return;
    }
    if (pointers.current.size > 2) return;
    const target = event.target as Element;
    const insideDoc = Boolean(docRef.current?.contains(target));
    const handle = target.closest<SVGElement>('[data-corner]');
    const mark = target.closest<SVGElement>('[data-mark]');
    if (tool === 'select' && !space && event.button === 0 && handle && selected !== undefined && items[selected]?.t === 'rect') {
      drag.current = { mode:'resize', id:event.pointerId, index:selected, corner:handle.dataset.corner as Corner, item:items[selected] as InkRect };
    } else if (tool === 'select' && !space && event.button === 0 && mark) {
      const index = Number(mark.dataset.mark);
      setSel(index);
      drag.current = { mode:'move', id:event.pointerId, index, from:docPoint(event.clientX, event.clientY), item:items[index], moved:false };
    } else if (event.button === 1 || space || tool === 'hand' || (tool === 'select' && (picture || !insideDoc))) {
      if (tool === 'select') setSel(undefined);
      const g = geometry.current;
      // 動画を選択の道具で押して動かさずに離したら、再生と一時停止を切り替える
      const tap = video && tool === 'select' && !space && event.button === 0;
      drag.current = { mode:'pan', id:event.pointerId, x:event.clientX, y:event.clientY, px:g.px, py:g.py, moved:false, tap };
      setGrabbing(true);
      event.preventDefault();
    } else if (drawing && event.button === 0) {
      const point = docPoint(event.clientX, event.clientY);
      if (inkOff) setInkOff(false);
      media.current?.pause();
      drag.current = tool === 'pencil' ? { mode:'line', id:event.pointerId, pts:[point] } : { mode:'rect', id:event.pointerId, from:point, to:point };
      setLive(tool === 'pencil' ? { t:'line', c:color, pts:[point] } : { t:'rect', c:color, ...rectOf(point, point) });
      event.preventDefault();
    } else {
      if (tool === 'select') setSel(undefined);
      return;
    }
    node.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (pointers.current.has(event.pointerId)) pointers.current.set(event.pointerId, [event.clientX, event.clientY]);
    const current = drag.current;
    if (!current) return;
    if (current.mode === 'pinch') {
      const p = pointers.current.get(current.a), q = pointers.current.get(current.b);
      const node = stage.current;
      if (!p || !q || !node) return;
      const [sx, sy] = pointIn(node, (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
      set(zoomAt(geometry.current, current.z * Math.hypot(p[0] - q[0], p[1] - q[1]) / current.distance, sx, sy));
      return;
    }
    if (current.id !== event.pointerId) return;
    if (current.mode === 'pan') {
      const dx = event.clientX - current.x, dy = event.clientY - current.y;
      if (!current.moved && Math.hypot(dx, dy) < DRAG_START) return;
      current.moved = true;
      set({ ...geometry.current, px:current.px + dx, py:current.py + dy, fit:false });
    } else if (current.mode === 'line') {
      current.pts.push(docPoint(event.clientX, event.clientY));
      setLive({ t:'line', c:color, pts:[...current.pts] });
    } else if (current.mode === 'rect') {
      current.to = docPoint(event.clientX, event.clientY);
      setLive({ t:'rect', c:color, ...rectOf(current.from, current.to) });
    } else if (current.mode === 'move') {
      const [x, y] = docPoint(event.clientX, event.clientY);
      const dx = x - current.from[0], dy = y - current.from[1];
      if (!current.moved && Math.hypot(dx, dy) * geometry.current.z < DRAG_START) return;
      current.moved = true;
      setDraft({ index:current.index, item:inkMove(current.item, dx, dy) });
    } else if (current.mode === 'resize') {
      const [x, y] = docPoint(event.clientX, event.clientY);
      setDraft({ index:current.index, item:inkResize(current.item, current.corner, x, y) });
    }
  };
  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>, cancel = false) => {
    pointers.current.delete(event.pointerId);
    const current = drag.current;
    if (!current) return;
    if (current.mode === 'pinch') {
      if (pointers.current.size < 2) drag.current = undefined;
      return;
    }
    if (current.id !== event.pointerId) return;
    drag.current = undefined;
    setGrabbing(false);
    if (cancel) { setLive(undefined); setDraft(undefined); return; }
    if (current.mode === 'pan' && current.tap && !current.moved) media.current?.toggle();
    if (current.mode === 'line') {
      setLive(undefined);
      if (current.pts.length > 1) write([...items, { t:'line', c:color, pts:current.pts }]);
    } else if (current.mode === 'rect') {
      setLive(undefined);
      const box = rectOf(current.from, current.to);
      if (box.w >= RECT_MIN && box.h >= RECT_MIN) write([...items, { t:'rect', c:color, ...box }]);
    } else if ((current.mode === 'move' && current.moved) || current.mode === 'resize') {
      const next = draft?.item;
      setDraft(undefined);
      if (next && (next.t !== 'rect' || (next.w >= RECT_MIN && next.h >= RECT_MIN))) write(items.map((item, index) => index === current.index ? next : item));
    }
  };

  // 回す: Ctrl（とピンチ）は拡大、ほかは移動（Shift で横）。動けたときだけ止める
  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    function wheel(event: WheelEvent) {
      const g = geometry.current;
      if (!g.ready || (event.target as Element).closest?.('.pv-over')) return;
      const unit = event.deltaMode === 1 ? WHEEL_LINE : 1;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const [sx, sy] = pointIn(node as Element, event.clientX, event.clientY);
        set(zoomAt(g, g.z * Math.exp(-event.deltaY * unit * WHEEL_ZOOM), sx, sy));
        return;
      }
      const dx = (event.shiftKey ? event.deltaY : event.deltaX) * unit, dy = (event.shiftKey ? 0 : event.deltaY) * unit;
      const next = clampPan({ ...g, px:g.px - dx, py:g.py - dy }, picture, video);
      if (Math.abs(next.px - g.px) < .5 && Math.abs(next.py - g.py) < .5) return;
      event.preventDefault();
      set({ ...next, fit:g.fit && next.px === g.px && next.py === g.py });
    }
    node.addEventListener('wheel', wheel, { passive:false });
    return () => node.removeEventListener('wheel', wheel);
  }, [set, picture, video]);

  // ---- キー ----
  const escape = useCallback(() => {
    if (drag.current && drag.current.mode !== 'pinch' && drag.current.mode !== 'pan') {
      drag.current = undefined;
      setLive(undefined);
      setDraft(undefined);
      return true;
    }
    if (selected !== undefined) { setSel(undefined); return true; }
    if (tool !== 'select') { setToolState('select'); return true; }
    return false;
  }, [selected, tool]);
  useImperativeHandle(handle, () => ({ escape }), [escape]);
  const keys = useRef<(event: KeyboardEvent) => void>(() => {});
  keys.current = (event: KeyboardEvent) => {
    const node = root.current;
    const active = document.activeElement;
    if (!node || !(node.contains(active) || (where === 'panel' && (active instanceof HTMLBodyElement || !active)))) return;
    if (typing(event.target) || event.altKey) return;
    const ctrl = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (ctrl && key === 'c') {
      if (String(globalThis.getSelection?.() ?? '')) return;
      event.preventDefault();
      copy();
      return;
    }
    if (ctrl && key === 's') { event.preventDefault(); saveFile(); return; }
    if (ctrl && ['=', '+', ';'].includes(event.key)) { event.preventDefault(); zoom('in'); return; }
    if (ctrl && ['-', '_'].includes(event.key)) { event.preventDefault(); zoom('out'); return; }
    if (ctrl && key === '0') { event.preventDefault(); zoom('one'); return; }
    if (ctrl) return;
    if (event.shiftKey && event.code === 'Digit1') { event.preventDefault(); zoom('fit'); return; }
    if (event.shiftKey && event.code === 'Digit0') { event.preventDefault(); zoom('one'); return; }
    if (['+', '=', ';'].includes(event.key)) { event.preventDefault(); zoom('in'); return; }
    if (['-', '_'].includes(event.key)) { event.preventDefault(); zoom('out'); return; }
    if (event.key === ' ' && !none) { event.preventDefault(); if (!event.repeat) setSpace(true); return; }
    if ((event.key === 'Delete' || event.key === 'Backspace') && remove()) { event.preventDefault(); return; }
    if (event.key === 'Escape' && where === 'panel') { if (escape()) event.preventDefault(); return; }
    if (pdf && (event.key === 'PageDown' || event.key === 'PageUp')) { event.preventDefault(); goPage(page + (event.key === 'PageDown' ? 1 : -1)); return; }
    if (key === 'k' && video && !event.shiftKey) { event.preventDefault(); media.current?.toggle(); return; }
    const letter = { v:'select', h:'hand', p:'pencil', r:'rect' }[key] as Tool | undefined;
    if (letter && !event.shiftKey && !none) { event.preventDefault(); setTool(letter); }
  };
  useEffect(() => {
    const down = (event: KeyboardEvent) => keys.current(event);
    const up = (event: KeyboardEvent) => { if (event.key === ' ') setSpace(false); };
    const blur = () => setSpace(false);
    document.addEventListener('keydown', down);
    document.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => { document.removeEventListener('keydown', down); document.removeEventListener('keyup', up); window.removeEventListener('blur', blur); };
  }, []);

  const ready = useCallback((error?: unknown) => { host.ready?.(error); }, [host]);
  useEffect(() => { if (!waitsForBody(file.kind, view) || none) host.ready?.(); }, [file.kind, view, none, host]);
  const onPdf = useCallback((info: PdfInfo) => setPdf(info), []);
  const onNote = useCallback((value: string) => setNote(value), []);
  const onBar = useCallback((value: ReactNode) => setBar(value), []);

  const selItem = selected !== undefined ? shownItems[selected] : undefined;
  const headColor = tool === 'select' && selItem ? selItem.c : color;
  const temporary = space && tool !== 'hand';
  const shownTool: Tool = space ? 'hand' : tool;
  return <div ref={root} className={`pv${grabbing ? ' grabbing' : ''}`} data-where={where} data-kind={file.kind}>
    <Head kind={file.kind} name={file.name} path={file.path} meta={file.meta ?? ''} where={where} view={view} views={views}
      onView={setView} tool={shownTool} temporary={temporary} onTool={setTool} color={headColor} onColor={pickColor}
      marks={marks} inkOff={inkOff} onInk={() => setInkOff(value => !value)} comments={comments}
      zoom={zoomShown} onZoom={zoom} page={pdf ? { current:page, count:pdf.count, go:delta => goPage(page + delta) } : undefined}
      copyTitle={copyTitle} copied={copied} onCopy={copy} more={more} win={win} />
    {bar}
    {note && <p className="limit-note pv-note">{note}</p>}
    <div ref={stage} className={`pv-stage${space ? ' space' : ''}${grabbing ? ' grabbing' : ''}${inkOff ? ' ink-off' : ''}`}
      data-tool={shownTool} tabIndex={-1} role="region" aria-label={t('preview.stage', { name:file.name })}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={event => finishDrag(event)}
      onPointerCancel={event => finishDrag(event, true)}
      onScroll={event => { event.currentTarget.scrollTop = 0; event.currentTarget.scrollLeft = 0; }}>
      {none ? <div className="pv-none">
        <p>{file.note}</p>
        {host.download && <a className="download" href={host.download} download={file.name}>{t('files.menu.save')}</a>}
      </div>
        : <div ref={world} className="pv-world">
          <div ref={docRef} className={`pv-doc ${docClass(file.kind, view)}`}>
            <Body key={`${file.id}:${view}`} file={file} view={view} host={host} visible={visible} onReady={ready}
              onNote={onNote} onBar={onBar} onPdf={onPdf} picture={pictureOf} over={over} media={media} />
            <Ink items={shownItems} live={live} selected={selected} tool={tool} />
          </div>
        </div>}
      <div ref={setOver} className="pv-over" />
      <p className={`toast${toast ? ' show' : ''}`} role="status" aria-live="polite">{toast?.text}</p>
    </div>
    {footer}
    <a ref={save} className="pv-dl" aria-hidden="true" tabIndex={-1} />
  </div>;
}

/** 書き込みの層。doc の座標（viewBox なし・1 単位 = doc の 1px）。線の太さは拡大しても変えない */
function Ink({ items, live, selected, tool }: { items: readonly InkItem[]; live?: InkItem; selected?: number; tool: Tool }) {
  const shape = (item: InkItem, className: string) => item.t === 'rect'
    ? <rect className={className} x={item.x} y={item.y} width={item.w} height={item.h} rx={3} />
    : <path className={className} d={lineD(item.pts)} />;
  const box = selected !== undefined && items[selected] ? inkBox(items[selected]) : undefined;
  const item = selected !== undefined ? items[selected] : undefined;
  return <svg className="pv-ink" aria-hidden="true">
    {items.map((value, index) => <g key={index} className="it" style={{ color:inkVar(value.c) }}>
      {shape(value, 'under')}{shape(value, 'over')}
      <g data-mark={index}>{shape(value, 'hit')}</g>
    </g>)}
    {live && <g className="it" style={{ color:inkVar(live.c) }}>{shape(live, 'under')}{shape(live, 'over')}</g>}
    {box && tool === 'select' && <>
      <rect className="selbox" x={box.x - 4} y={box.y - 4} width={box.w + 8} height={box.h + 8} />
      {item?.t === 'rect' && (['nw', 'ne', 'sw', 'se'] as const).map(corner => <rect key={corner} className={`hd hd-${corner}`}
        data-corner={corner} x={(corner.includes('w') ? box.x : box.x + box.w) - 4} y={(corner.includes('n') ? box.y : box.y + box.h) - 4}
        width={8} height={8} />)}
    </>}
  </svg>;
}
