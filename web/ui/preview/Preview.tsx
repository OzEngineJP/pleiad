// 共通のプレビュー部品（モック 02）。右パネルのページとモーダルが同じものを使う。
// 見出し（Head）・表示面（拡大・移動）・書き込み（えんぴつ・四角）・書き出し（コピー・保存）を持ち、種類ごとの中身は bodies.tsx。
// 表示面: world を translate(px, py) scale(z) で動かす。幾何は stage.ts、書き込みは doc の座標で ink.ts に持つ。
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type Ref } from 'react';
import { whereDetail } from '../../comment-text.mjs';
import { notify } from '../../file-actions.mjs';
import { writeClipboard } from '../../clipboard.mjs';
import { sourceWindow } from '../../file-preview-content.mjs';
import { lang, t } from '../../i18n.mjs';
import { isMac } from '../../keyboard.mjs';
import type { MenuItem } from '../components/Menu';
import { Button } from '../components/Button';
import { Body, docClass, waitsForBody, type Media, type PdfInfo, type Picture, type PreviewFile, type PreviewHost, type Visible } from './bodies';
import { CODE_PAD, commentBox, CommentList, CommentMarks, lineAt, LINE_H, placeOf, VIDEO_NEAR, VideoMarks,
  type CommentBox, type CommentFrame, type CommentRow, type Ghost, type InkRow } from './CommentLayer';
import { COMMENT_MAX, commentFocusTake, commentsGet, commentsWatch, commentUpdate, type PvComment } from './comments';
import { commentMark, inkKey, inkMark, useEdits, type Step } from './edits';
import { SelBar, selGap } from './EditParts';
import { Head, viewLabel, type PreviewWindow, type Tool, type ZoomAction } from './Head';
import { paperGet, paperKeep, paperWatch } from './html-paper';
import { PvIcon } from './icons';
import { AREA_MIN, inkBox, inkClear, inkFocusPeek, inkFocusTake, inkGet, inkMetaSet, inkMove, inkResize, inkVar, inkWatch, lineD, RECT_MIN, rectOf,
  type Box, type Corner, type InkColor, type InkItem, type InkRect } from './ink';
import { domShot } from '../../preview-dom-shot.mjs';
import { fileKey, isLines, isPicture, SNAP_KINDS, TEXT_KINDS, viewsOf } from './kinds';
import { registerShot } from './shot';
import { copyPng, marksIn, snapshot, snapshotName, thumbnail, type SnapMark } from './snapshot';
import { clampPan, fitted, padBottom, PAD, stepZ, zoomAt, type Geometry } from './stage';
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
  /** コメントの道具を出すか（既定は出す。コメントの束がある会話のプレビューだけで出す） */
  comments?: boolean;
  view?: string;
  onPart?: (part: 'head' | 'tail') => void;
  onView?: (view: string) => void;
  host: PreviewHost;
  win?: PreviewWindow;
  /** 最初の倍率と位置（無ければ全体を表示）。読むのは開いたときだけ */
  initial?: PreviewViewState;
  onViewState?: (state: PreviewViewState) => void;
  footer?: ReactNode;
  handle?: Ref<PreviewHandle>;
  /** 開いたときに選んでおく道具（会話の中のホバーのコメントの入口は 'comment'） */
  initialTool?: Tool;
  /** 文書全体がこのプレビューか（別窓・右パネルの FilePage）。body にフォーカスがあるときもツールのキーを受ける */
  page?: boolean;
};

type Drag =
  | { mode: 'pan'; id: number; x: number; y: number; px: number; py: number; moved: boolean; tap?: boolean }
  | { mode: 'line'; id: number; pts: number[][] }
  | { mode: 'rect'; id: number; from: number[]; to: number[] }
  | { mode: 'move'; id: number; index: number; from: number[]; item: InkItem; moved: boolean }
  | { mode: 'resize'; id: number; index: number; corner: Corner; item: InkRect }
  | { mode: 'pinch'; a: number; b: number; distance: number; z: number }
  | { mode: 'comment'; id: number; from: number[]; to: number[] }
  | { mode: 'cmove'; id: number; cid: string; from: number[]; item: PvComment; moved: boolean; pin: boolean }
  | { mode: 'cresize'; id: number; cid: string; corner: Corner; item: PvComment };

const DRAG_START = 4;
const TOAST_TIME = 1800;
const BLOB_RELEASE_TIME = 60_000;
const COPIED_TIME = 1200;
const SETTLE_TIME = 120;
/** HTML の書いたときの紙の大きさを覚えるまでの待ち（ほかの文書が先に覚えた大きさを受け取る間） */
const PAPER_WAIT = 300;
const WHEEL_ZOOM = .0025;
const WHEEL_LINE = 16;
/** 矢印キーで動かす量（面の px。3 行ほど） */
const KEY_ARROW = 40;
const ANIM_TIME = 400;
/** 札の横の欄の幅（preview.css の .pv-cnote）と札からの間。右に収まらなければ左に置く */
const NOTE_ROOM = 300;
const NOTE_GAP = 20;
const NOTE_W = 268;
const NOTE_EDGE = 8;
const NOTE_BACK = NOTE_W + 28;
/** 一覧から選んだ札が端からこれより外なら真ん中へ動かす（横・縦） */
const REVEAL_X = 40;
const REVEAL_Y = 60;
/** 狭い幅の一覧のシートが面の下を覆う割合（preview.css の .pv-clist.pv-sheet の高さと同じ） */
const SHEET_COVER = .5;
/** 消した後の「元に戻す」の知らせを出しておく時間（発言を消したときと同じ） */
const UNDO_MS = 6000;
/** 矢印で書き込みを動かす量（画面の px。Shift で大きく） */
const NUDGE = 1;
const NUDGE_BIG = 10;

const pointIn = (element: Element, x: number, y: number) => {
  const box = element.getBoundingClientRect();
  return [x - box.left, y - box.top];
};
const typing = (target: EventTarget | null) => target instanceof HTMLElement
  && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/** スマホ（狭い幅・タッチ）の境目。提示の全画面（PresentCard の mobilePreview）と同じ */
const PHONE_QUERIES = ['(max-width:700px)', '(hover:none) and (pointer:coarse)'];
const phoneNow = () => typeof matchMedia === 'function' && PHONE_QUERIES.some(query => matchMedia(query).matches);
/** スマホか。モーダルは全画面にし、下の帯（表示/ソース・えんぴつ・コメント・コピー・共有）を出す */
export function usePhone() {
  const [phone, setPhone] = useState(phoneNow);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const lists = PHONE_QUERIES.map(query => matchMedia(query));
    const update = () => setPhone(lists.some(list => list.matches));
    update();
    for (const list of lists) list.addEventListener?.('change', update);
    return () => { for (const list of lists) list.removeEventListener?.('change', update); };
  }, []);
  return phone;
}

export function Preview({ file, where, scope, comments = true, initialTool, view: viewProp, onView, onPart, host, win, initial, onViewState, footer, handle, page: wholePage = false }: Props) {
  /** 原文の無いもの（バイナリ）はソースの表示を持たない。大きい HTML は案内だけのソースを持つ */
  const views = file.partial ? [] : typeof file.text === 'string' || file.sourceLimited ? viewsOf(file.kind) : [];
  const [localView, setLocalView] = useState(views[0] ?? 'render');
  const view = viewProp && views.includes(viewProp) ? viewProp : views.length ? localView : 'render';
  const setView = (next: string) => { if (onView) onView(next); else setLocalView(next); };
  const picture = isPicture(file.kind, view);
  const image = picture && file.kind === 'image';
  const snapKind = SNAP_KINDS.includes(file.kind) && view !== 'source';
  const textKind = TEXT_KINDS.includes(file.kind) || view === 'source';
  const none = file.kind === 'none';
  const tail = file.partial === 'tail';
  const editable = !none && !tail;
  const video = file.kind === 'video';
  const phone = usePhone();

  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const docRef = useRef<HTMLDivElement>(null);
  const save = useRef<HTMLAnchorElement>(null);
  const pictureOf = useRef<{ current?: (page: number, crop?: Box) => Promise<Picture | undefined> }>({}).current;
  const media = useRef<{ current?: Media }>({}).current;
  const geometry = useRef<Geometry & { ready: boolean }>({ z:1, px:0, py:0, fit:true, W:0, H:0, dw:0, dh:0, ready:false });
  const first = useRef(initial);
  const pointers = useRef(new Map<number, number[]>());
  const drag = useRef<Drag | undefined>(undefined);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const [chosenTool, setToolState] = useState<Tool>(initialTool === 'comment' && !(comments && scope && file.kind !== 'none') ? 'select' : initialTool ?? 'select');
  /** 右パネルとモーダルで、区切り（/ と \）の違うパスでも同じ書き込み・コメントを指す */
  const fid = fileKey(file.id);
  const [space, setSpace] = useState(false);
  const tool = tail && chosenTool !== 'hand' ? 'select' : chosenTool;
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

  const stored = useSyncExternalStore(inkWatch, () => tail ? null : inkGet(scope, fid, view));
  const items = stored ?? [];
  const shownItems = draft ? items.map((item, index) => index === draft.index ? draft.item : item) : items;
  // 書き込みとコメントを変える操作の履歴（元に戻す・やり直し）と、一覧で隠したもの（edits.ts）
  const edits = useEdits(scope, fid, view, root);
  const hidden = edits.hidden;
  const mac = isMac();
  const selected = sel !== undefined && sel < items.length && !hidden.ink.has(inkKey(items[sel])) ? sel : undefined;
  /** 一覧の行に載っている物（面の上に印を出す） */
  const [ghost, setGhost] = useState<Ghost>();
  const [keysOpen, setKeysOpen] = useState(false);
  /** 札のボタン（コメントの id → 要素） */
  const pins = useRef(new Map<string, HTMLElement>());

  // ---- コメント（モック 03）。番号は会話の下書き全体の並び順 ----
  const allComments = useSyncExternalStore(commentsWatch, () => commentsGet(scope));
  const commentable = editable && comments && !!scope;
  const lines = isLines(file.kind, view);
  const { lines:textLines, start:lineStart, selectedLine } = useMemo(
    () => sourceWindow(lines ? file.text ?? '' : '', lines ? file.line : undefined, file.partial, true),
    [lines, file.text, file.line, file.partial]);
  const lineTop = selectedLine ? CODE_PAD + (selectedLine - 1 - lineStart) * LINE_H : undefined;
  const initialLineTop = file.partial ? lineTop : undefined;
  const [now, setNow] = useState(0);
  const [act, setAct] = useState<string>();
  const [drop, setDrop] = useState<string>();
  const [listOpen, setListOpen] = useState(false);
  /** 見出しの畳みの段（0〜3）。段 3 と同じ境目で一覧を下のシートにする */
  const [fold, setFold] = useState(0);
  const [reveal, setReveal] = useState<string>();
  const [cdraft, setCdraft] = useState<{ id: string; patch: Partial<PvComment> }>();
  const [liveC, setLiveC] = useState<{ lines: boolean; box: CommentBox }>();
  const sheet = fold >= 3;
  const sheetOpen = sheet && listOpen && commentable;
  /** シートが面の下を覆う割合。送りと札の見え方の計算に使う */
  const cover = useRef(0);
  cover.current = sheetOpen ? SHEET_COVER : 0;
  const mineRows: CommentRow[] = tail ? [] : allComments.map((c, index) => ({ c, n:index + 1 })).filter(row => row.c.file === fid);
  const viewRows = mineRows.filter(row => row.c.view === view)
    .map(row => cdraft?.id === row.c.id ? { ...row, c:{ ...row.c, ...cdraft.patch } } : row);
  // 一覧で隠したコメントは面に出さない（送る文には入る）
  const shownRows = (video ? viewRows.filter(row => Math.abs((row.c.t ?? 0) - now) <= VIDEO_NEAR) : viewRows).filter(row => !hidden.cm.has(row.c.id));
  const actRow = act ? shownRows.find(row => row.c.id === act) : undefined;
  const frameOf = (): CommentFrame => ({ dw:geometry.current.dw, dh:geometry.current.dh, pdf,
    start:lineStart, total:textLines.length });
  const marks = items.length + viewRows.length;
  useEffect(() => { if (!marks) setInkOff(false); }, [marks]);
  // HTML は 1 枚の紙（html-paper.ts）。全体を表示は PDF と同じく幅に合わせ、書き込み・コメントがある間は書いたときの紙の大きさで組む
  const paper = file.kind === 'html' && view !== 'source';
  const kept = useSyncExternalStore(paperWatch, () => paper ? paperGet(scope, fid) : null);
  useEffect(() => {
    if (!paper || !marks || kept) return;
    // 少し待ってから覚える: 後から開いた文書は、先に書いた文書が覚えた大きさを受け取る
    const timer = setTimeout(() => { const g = geometry.current; if (g.dw && g.dh) paperKeep(scope, fid, g.dw, g.dh); }, PAPER_WAIT);
    return () => clearTimeout(timer);
  }, [paper, marks, kept, scope, fid]);
  const paperStyle = paper && marks && kept ? { '--pv-paper-w':`${kept.w}px`, '--pv-paper-h':`${kept.h}px` } as CSSProperties : undefined;
  // 書き込みのファイルの情報（名前・種類・中身の大きさ）。束・送る文・PNG の添付が位置の割合を出せるように覚える
  useEffect(() => {
    if (!commentable) return;
    const g = geometry.current;
    if (!g.ready || !g.dw || !g.dh) return;
    inkMetaSet(scope, fid, view, {
      ...(file.path !== undefined ? { path: file.path } : {}), name: file.name, fileKind: file.kind,
      ...(file.ref ? { ref: file.ref } : {}), dw: g.dw, dh: g.dh, ...(pdf ? { pdf } : {}),
    });
  }, [commentable, scope, fid, view, file.path, file.name, file.kind, file.ref, pdf, kept, zoomShown, visible]);
  useEffect(() => { setSel(undefined); setDraft(undefined); setLive(undefined); setAct(undefined); setDrop(undefined); setLiveC(undefined); setCdraft(undefined); setGhost(undefined); }, [fid, view]);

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
    geometry.current = { ...geometry.current, ...clampPan(next, picture, video, next.H * cover.current) };
    apply(animate);
  }, [apply, picture, video]);
  const fit = useCallback((animate = false) => {
    geometry.current = { ...geometry.current, ...fitted(geometry.current, picture, !!pdf || paper, image, video, geometry.current.H * cover.current) };
    apply(animate);
  }, [apply, picture, pdf, paper, image, video]);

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
      if (file.partial === 'tail') set({ ...g, z:1, px:PAD, py:-g.dh, fit:false });
      else if (initialLineTop !== undefined) set({ ...g, z:1, px:PAD, py:g.H / 2 - initialLineTop, fit:false });
      else if (start && !start.fit) set({ ...g, ...start }); else fit();
      world.current?.classList.add('ready');
      return;
    }
    if (g.fit) fit(); else set(g);
  }, [fit, set, file.partial, initialLineTop]);
  useLayoutEffect(() => {
    geometry.current.ready = false;
    world.current?.classList.remove('ready');
    const observer = new ResizeObserver(relayout);
    if (stage.current) observer.observe(stage.current);
    if (docRef.current) observer.observe(docRef.current);
    relayout();
    return () => observer.disconnect();
  }, [relayout, fid, view]);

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
    if (lineTop === undefined) return;
    const timer = setTimeout(() => {
      const g = geometry.current;
      if (!g.ready) return;
      set({ ...g, py:g.H / 3 - lineTop * g.z, fit:false });
    }, SETTLE_TIME);
    return () => clearTimeout(timer);
  }, [file, view, set, lineTop]);

  // ---- 道具・色・目 ----
  const setTool = useCallback((next: Tool) => {
    setToolState(next);
    setSel(undefined);
    if (next !== 'select' && next !== 'hand' && inkOff) { setInkOff(false); say(t('preview.toast.inkShown')); }
  }, [inkOff, say]);
  /** 書き込みを変える（元に戻せる）。tag が同じ操作が続いたら 1 つにまとめる */
  const write = (next: InkItem[], tag?: string) => edits.commit({ ink:next }, tag);
  const pickColor = (next: InkColor) => {
    if (tool === 'select' && selected !== undefined) write(items.map((item, index) => index === selected ? { ...item, c:next } : item));
    else setColorState(next);
  };

  // ---- 消す（消える動きの後に消し、「元に戻す」の知らせを 6 秒出す。発言を消したときと同じ） ----
  const undoToast = (text: string, step: Step) =>
    notify(text, { label:t('preview.edit.undo'), onClick:() => { edits.revert(step); stage.current?.focus({ preventScroll:true }); } }, { ms:UNDO_MS });
  const removeInk = (indexes: readonly number[]) => {
    const targets = indexes.map(index => items[index]).filter(Boolean);
    if (!targets.length) return false;
    const text = targets.length > 1 ? t('preview.edit.removedInk', { count:targets.length })
      : targets[0].t === 'rect' ? t('preview.edit.removedRect') : t('preview.edit.removedLine');
    const gone = new Set(targets.map(inkKey));
    setSel(undefined);
    setDraft(undefined);
    edits.fadeOut(targets.map(inkMark), () => {
      undoToast(text, write(inkGet(scope, fid, view).filter(item => !gone.has(inkKey(item)))));
      stage.current?.focus({ preventScroll:true });
    });
    return true;
  };
  const removeComments = (ids: readonly string[]) => {
    if (!ids.length) return;
    const n = allComments.findIndex(c => c.id === ids[0]) + 1;
    const text = ids.length > 1 ? t('preview.edit.removedComments', { count:ids.length }) : t('preview.edit.removedComment', { n });
    const gone = new Set(ids);
    if (act && gone.has(act)) setAct(undefined);
    edits.fadeOut(ids.map(commentMark), () => {
      undoToast(text, edits.commit({ cm:commentsGet(scope).filter(c => !gone.has(c.id)) }));
      stage.current?.focus({ preventScroll:true });
    });
  };
  /** 一覧の目: その物だけを隠す・出す（見え方だけ。元に戻せる） */
  const toggleHidden = (kind: 'ink' | 'cm', key: string) => {
    const set = new Set(hidden[kind]);
    if (set.has(key)) set.delete(key); else set.add(key);
    edits.commit({ hid:{ ...hidden, [kind]:set } });
    if (kind === 'cm' && act === key) setAct(undefined);
    if (kind === 'ink') setSel(undefined);
  };
  /** 選んだ書き込みを矢印で動かす（画面の px。続けて動かした分は 1 つの段にまとめる） */
  const nudge = (dx: number, dy: number) => {
    if (selected === undefined || tool !== 'select' || inkOff) return false;
    const z = geometry.current.z;
    write(items.map((item, index) => index === selected ? inkMove(item, dx / z, dy / z) : item), `nudge:${selected}`);
    return true;
  };

  // ---- 書き出し（隠したものは入れない） ----
  const visibleInk = inkOff ? [] : items.filter(item => !hidden.ink.has(inkKey(item)));
  /** 書き出しに載せる札（見えている点・範囲。行は絵にならない） */
  const visibleMarks: SnapMark[] = inkOff ? [] : shownRows.flatMap(({ c, n }) => {
    if (c.kind === 'lines') return [];
    const box = commentBox(c, frameOf());
    return [{ n, kind:c.kind, x:box.x, y:box.y, w:box.w, h:box.h }];
  });
  const what = file.kind === 'pdf' ? t('preview.what.page') : video ? t('preview.what.frame') : t('preview.what.image');
  const pictureBlob = async () => {
    const shot = await pictureOf.current?.(page);
    const element = docRef.current;
    if (!shot || !element) throw new Error('unavailable');
    const inCrop = visibleInk.filter(item => {
      const box = inkBox(item);
      return box.x + box.w >= shot.crop.x && box.x <= shot.crop.x + shot.crop.w && box.y + box.h >= shot.crop.y && box.y <= shot.crop.y + shot.crop.h;
    });
    const marksInCrop = marksIn(visibleMarks, shot.crop);
    return { blob:await snapshot({ ...shot, items:inCrop, element, marks:marksInCrop }), ink:inCrop.length + marksInCrop.length > 0 };
  };
  const clampBox = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
  /** 見えている範囲（doc の px）。面の px と倍率・位置から出す */
  const visibleCrop = (): Box | undefined => {
    const g = geometry.current;
    if (!g.dw || !g.dh || !g.z) return undefined;
    const x = clampBox(-g.px / g.z, 0, g.dw), y = clampBox(-g.py / g.z, 0, g.dh);
    const w = Math.min(g.dw - x, g.W / g.z), h = Math.min(g.dh - y, g.H / g.z);
    return w > 0 && h > 0 ? { x, y, w, h } : undefined;
  };
  /**
   * 送るときに添える PNG: そのファイルの表示に、書き込み（線・四角）とコメントの札を重ねる。
   * 画像・PDF・動画・図はその絵（PDF は今のページ）、HTML と文字の種類は見えている範囲
   */
  const captureForSend = async (sent: InkItem[]): Promise<{ blob: Blob; width: number; height: number } | null> => {
    const element = docRef.current;
    if (!element) return null;
    const allMarks: SnapMark[] = viewRows.flatMap(({ c, n }) => {
      if (c.kind === 'lines') return [];
      const box = commentBox(c, frameOf());
      return [{ n, kind:c.kind, x:box.x, y:box.y, w:box.w, h:box.h }];
    });
    const pictureKind = file.kind === 'image' || file.kind === 'svg' || file.kind === 'pdf' || file.kind === 'video' || file.kind === 'mermaid';
    let shot: Picture | undefined;
    if (file.kind === 'html') {
      const crop = visibleCrop();
      if (!crop) return null;
      shot = await pictureOf.current?.(page, crop);
    } else if (pictureKind) {
      shot = await pictureOf.current?.(page);
    } else {
      const crop = visibleCrop();
      if (!crop) return null;
      shot = await domShot(element, crop);
    }
    if (!shot) return null;
    const crop = shot.crop;
    const inCrop = sent.filter(item => {
      const box = inkBox(item);
      return box.x + box.w >= crop.x && box.x <= crop.x + crop.w && box.y + box.h >= crop.y && box.y <= crop.y + crop.h;
    });
    const blob = await snapshot({ ...shot, items:inCrop, element, marks:marksIn(allMarks, crop) });
    try {
      const bitmap = await createImageBitmap(blob);
      return { blob, width:bitmap.width, height:bitmap.height };
    } catch {
      return { blob, width:0, height:0 };
    }
  };
  const shotRef = useRef({ view, run: captureForSend });
  shotRef.current = { view, run: captureForSend };
  useEffect(() => {
    if (!commentable) return;
    return registerShot(scope, fid, ask => shotRef.current.view === ask.view ? shotRef.current.run(ask.items) : Promise.resolve(null));
  }, [commentable, scope, fid]);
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
    if (await writeClipboard(text)) { flash(); say(done); } else say(t('preview.toast.failed'));
  };
  const copy = () => {
    if (none) return;
    // 動画は今のコマを PNG に（保存は元のファイル）
    if (snapKind || video) void copyImage();
    else void copyText(file.text ?? '', t('preview.toast.sourceCopied'));
  };
  /** 共有（スマホの帯）。中身だけを渡す（手元の URL やパスは外に出ない）。共有の口が無い・ファイルを渡せない読み手ではコピーと同じ */
  const share = () => {
    if (none) return;
    // 利用者が自分で閉じた（AbortError）ときだけ何も出さない。押した操作の有効期限が切れるなどで断られたらコピーに戻す
    const open = (asked: Promise<void>) => {
      void asked.catch((error: unknown) => {
        if ((error as { name?: string } | null)?.name === 'AbortError') return;
        copy();
      });
    };
    // 絵の種類（画像・PDF のページ・動画のこま）は、コピーと同じ書き出しの PNG をファイルとして渡す
    if (snapKind || video) {
      void pictureBlob()
        .then(({ blob, ink }) => {
          const files = [new File([blob], snapshotName(file.name, file.kind === 'pdf' ? page : undefined, ink, t('preview.inkWord')), { type:'image/png' })];
          if (typeof navigator.share === 'function' && typeof navigator.canShare === 'function' && navigator.canShare({ files })) {
            open(navigator.share({ files, title:file.name }));
          } else copy();
        })
        .catch(() => copy());
      return;
    }
    // 文字の種類は原文をそのまま渡す
    if (typeof navigator.share === 'function') open(navigator.share({ title:file.name, text:file.text ?? '' }));
    else copy();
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
  const inked = visibleInk.length > 0 || visibleMarks.length > 0;
  const keepsOriginal = !!host.download && !inked;
  // 保存の名前は、保存するものに合わせる（元のファイルのまま・書き込みごとの画像・元が無く描いた画像）
  const saveLabel = snapKind ? keepsOriginal ? t('files.menu.save') : inked ? t('preview.menu.saveWithInk') : t('preview.menu.saveImage')
    : host.download ? t('files.menu.save') : undefined;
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

  const copyTitle = file.sourceLimited || file.partial ? '' : textKind ? t('preview.copy.source') : file.kind === 'pdf' ? t('preview.copy.page')
    : video ? t('preview.copy.frame') : t('preview.copy.image');
  const more = (fold: number): MenuItem[] => {
    const rows: MenuItem[] = [];
    // 頭は元に戻す・やり直し（スマホはキーの名前を出さない）
    if (editable) rows.push(
      { label:t('preview.edit.undo'), hint:phone ? undefined : mac ? '⌘Z' : 'Ctrl+Z', disabled:!edits.canUndo, onClick:undo },
      { label:t('preview.edit.redo'), hint:phone ? undefined : mac ? '⌘⇧Z' : 'Ctrl+Shift+Z', disabled:!edits.canRedo, onClick:redo }, { sep:true });
    if (fold >= 2 && pdf) rows.push(
      { label:t('filePreview.pdf.prev'), disabled:page <= 1, onClick:() => goPage(page - 1) },
      { label:t('filePreview.pdf.next'), disabled:page >= pdf.count, onClick:() => goPage(page + 1) }, { sep:true });
    if (fold >= 2 && views.length > 1) rows.push(...views.map(value => ({ label:viewLabel(file.kind, value), checked:value === view,
      radio:true, onClick:() => setView(value) })), { sep:true });
    if (fold >= 2 && !none && copyTitle) rows.push({ label:copyTitle, onClick:copy });
    if (fold >= 3 && where === 'modal') {
      if (win?.toPanel) rows.push({ label:t('preview.win.panel'), onClick:win.toPanel });
      if (win?.max && !phone) rows.push({ label:win.max.on ? t('preview.win.restore') : t('preview.win.max'), onClick:win.max.toggle });
    }
    if (fold >= 3 && where === 'panel' && win?.popout) rows.push({ label:t('preview.win.popout'), onClick:win.popout });
    // 畳み 3 では、書き込みがあるときは目を頭に残す（Head）。⋮ には切り替えるものが有るときだけ出す（何も無いのに押せない行を出さない）
    if (fold >= 3 && (marks > 0 || inkOff)) rows.push({ label:inkOff ? t('preview.ink.show') : t('preview.ink.hide'),
      onClick:() => setInkOff(value => !value) });
    if (rows.length && !(rows.at(-1) as { sep?: boolean }).sep) rows.push({ sep:true });
    if ((file.kind === 'svg' || file.kind === 'mermaid') && view !== 'source') rows.push({ label:t('preview.menu.copyImage'), onClick:() => void copyImage() });
    // モーダルでは保存を頭に出す。畳んで頭から消えたときだけ ⋮ に入れる
    const saveRow: MenuItem[] = saveLabel && (where === 'panel' || fold >= 3) ? [{ label:saveLabel, onClick:saveFile }] : [];
    if (snapKind) rows.push(...saveRow, ...(file.kind === 'image' ? [{ label:t('preview.menu.copyFile'), onClick:() => void copyOriginal() }] : []));
    if (file.path) rows.push({ label:t('files.menu.copyPath'), onClick:() => void copyText(file.path ?? '', t('preview.toast.pathCopied')) });
    if (!snapKind) rows.push(...saveRow);
    if (host.reveal) rows.push({ label:t('files.menu.revealFile'), onClick:host.reveal });
    if (host.openDefault) rows.push({ label:t('files.menu.openDefault'), onClick:host.openDefault });
    if (host.openBrowser && file.kind === 'html') rows.push({ label:t('preview.menu.openBrowser'), onClick:host.openBrowser });
    if (host.fileMenu) rows.push({ sep:true }, { label:t('preview.menu.fileMenu'), onClick:() => {
      const box = root.current?.getBoundingClientRect();
      host.fileMenu?.((box?.right ?? 0) - 8, (box?.top ?? 0) + 44);
    } });
    // 終わりはキーボードショートカットの一覧（キーボードの無いスマホには出さない）
    if (editable && !phone) {
      if (!(rows.at(-1) as { sep?: boolean } | undefined)?.sep) rows.push({ sep:true });
      rows.push({ label:t('preview.edit.keys'), hint:'?', onClick:() => setKeysOpen(true) });
    }
    return rows;
  };
  /** 元に戻す・やり直し。書き込みの数が変わったら選択を外し（並びがずれるので）、無くなったコメントの欄は閉じる */
  const history = (run: () => boolean) => {
    const count = items.length;
    if (!run()) return false;
    if (inkGet(scope, fid, view).length !== count) setSel(undefined);
    if (act && !commentsGet(scope).some(c => c.id === act)) setAct(undefined);
    return true;
  };
  const undo = () => history(edits.undo);
  const redo = () => history(edits.redo);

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
    const target = event.target as Element;
    // 押した面にフォーカスを移す（押した後の矢印・PageUp/PageDown・Home/End・Space がプレビューに届く）。欄やボタンはそのまま
    if (!target.closest?.('input, textarea, select, button, a[href], [role=slider], [contenteditable="true"]')) node.focus({ preventScroll:true });
    pointers.current.set(event.pointerId, [event.clientX, event.clientY]);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.keys()];
      const [p, q] = [pointers.current.get(a) ?? [0, 0], pointers.current.get(b) ?? [0, 0]];
      if (drag.current?.mode === 'line' || drag.current?.mode === 'rect') setLive(undefined);
      drag.current = { mode:'pinch', a, b, distance:Math.hypot(p[0] - q[0], p[1] - q[1]) || 1, z:geometry.current.z };
      return;
    }
    if (pointers.current.size > 2) return;
    const insideDoc = Boolean(docRef.current?.contains(target));
    const handle = target.closest<SVGElement>('[data-corner]');
    const mark = target.closest<SVGElement>('[data-mark]');
    // 札・選んだ範囲は、選択とコメントの道具で引いて動かせる（範囲は角で大きさも）
    const movable = (tool === 'select' || tool === 'comment') && !space && event.button === 0;
    const cHandle = target.closest<HTMLElement>('[data-chdl]');
    const cMark = target.closest<HTMLElement>('[data-cid]');
    const cItem = cMark ? shownRows.find(row => row.c.id === cMark.dataset.cid)?.c : undefined;
    if (movable && cHandle && actRow?.c.kind === 'area') {
      drag.current = { mode:'cresize', id:event.pointerId, cid:actRow.c.id, corner:cHandle.dataset.chdl as Corner, item:actRow.c };
      event.preventDefault();
    } else if (movable && cMark && cItem) {
      drag.current = { mode:'cmove', id:event.pointerId, cid:cItem.id, from:docPoint(event.clientX, event.clientY), item:cItem,
        moved:false, pin:cMark.classList.contains('pv-pin-b') };
      event.preventDefault();
    } else if (tool === 'select' && !space && event.button === 0 && handle && selected !== undefined && items[selected]?.t === 'rect') {
      drag.current = { mode:'resize', id:event.pointerId, index:selected, corner:handle.dataset.corner as Corner, item:items[selected] as InkRect };
    } else if (tool === 'select' && !space && event.button === 0 && mark) {
      const index = Number(mark.dataset.mark);
      setSel(index);
      drag.current = { mode:'move', id:event.pointerId, index, from:docPoint(event.clientX, event.clientY), item:items[index], moved:false };
    } else if (event.button === 1 || space || tool === 'hand' || (tool === 'select' && (picture || !insideDoc || event.pointerType === 'touch'))) {
      if (tool === 'select') setSel(undefined);
      const g = geometry.current;
      // 動画を選択の道具で押して動かさずに離したら、再生と一時停止を切り替える
      const tap = video && tool === 'select' && !space && event.button === 0;
      drag.current = { mode:'pan', id:event.pointerId, x:event.clientX, y:event.clientY, px:g.px, py:g.py, moved:false, tap };
      setGrabbing(true);
      event.preventDefault();
    } else if (tool === 'comment' && event.button === 0) {
      // 中身の外を押したら欄を閉じるだけ
      setAct(undefined);
      if (!insideDoc || !commentable) return;
      media.current?.pause();
      const point = docPoint(event.clientX, event.clientY);
      drag.current = { mode:'comment', id:event.pointerId, from:point, to:point };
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
      setAct(undefined);
      return;
    }
    try { node.setPointerCapture?.(event.pointerId); } catch {}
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
    } else if (current.mode === 'comment') {
      current.to = docPoint(event.clientX, event.clientY);
      if (lines) {
        const [l1, l2] = linesOf(current.from[1], current.to[1]);
        setLiveC({ lines:true, box:commentBox({ kind:'lines', l1, l2 } as PvComment, frameOf()) });
      } else {
        const box = rectOf(current.from, current.to);
        setLiveC(box.w >= AREA_MIN && box.h >= AREA_MIN ? { lines:false, box:{ ...box, ax:box.x, ay:box.y } } : undefined);
      }
    } else if (current.mode === 'cmove') {
      const [x, y] = docPoint(event.clientX, event.clientY);
      const dx = x - current.from[0], dy = y - current.from[1];
      if (!current.moved && Math.hypot(dx, dy) * geometry.current.z < DRAG_START) return;
      current.moved = true;
      setCdraft({ id:current.cid, patch:movedPatch(current.item, dx, dy) });
    } else if (current.mode === 'cresize') {
      const box = commentBox(current.item, frameOf());
      const fixed = [current.corner.includes('w') ? box.x + box.w : box.x, current.corner.includes('n') ? box.y + box.h : box.y];
      const next = rectOf(fixed, docPoint(event.clientX, event.clientY));
      if (next.w >= AREA_MIN && next.h >= AREA_MIN) setCdraft({ id:current.cid, patch:placeOf(next.x, next.y, next.w, next.h, frameOf()) });
    }
  };
  /** 引いた縦の範囲の行（上から下へ） */
  const linesOf = (y0: number, y1: number) => {
    const frame = frameOf();
    const [a, b] = [lineAt(y0, frame), lineAt(y1, frame)];
    return [Math.min(a, b), Math.max(a, b)];
  };
  /** 札・範囲・行を動かした後の位置（行は行の高さごと、ほかは中身の中に収める） */
  const movedPatch = (c: PvComment, dx: number, dy: number): Partial<PvComment> => {
    const frame = frameOf();
    if (c.kind === 'lines') {
      const l1 = c.l1 ?? 1, l2 = c.l2 ?? l1, total = Math.max(1, textLines.length);
      const from = Math.min(Math.max(1, l1 + Math.round(dy / LINE_H)), Math.max(1, total - (l2 - l1)));
      const to = from + (l2 - l1);
      return { l1:from, l2:to, y:(from - 1) / total, h:(to - from + 1) / total, clip:textLines[from - 1] ?? '' };
    }
    const box = commentBox(c, frame);
    const W = frame.pdf ? frame.pdf.pageW : frame.dw;
    const H = frame.pdf ? frame.pdf.count * (frame.pdf.pageH + frame.pdf.gap) - frame.pdf.gap : frame.dh;
    const x = Math.min(Math.max(0, box.x + dx), Math.max(0, W - box.w)), y = Math.min(Math.max(0, box.y + dy), Math.max(0, H - box.h));
    return placeOf(x, y, box.w, box.h, frame);
  };
  /** コメントを作る（点・範囲・行）。上限なら知らせるだけ */
  const addComment = (from: number[], to: number[]) => {
    const frame = frameOf();
    const box = rectOf(from, to);
    const base = { id:crypto.randomUUID(), file:fid, path:file.path ?? '', name:file.name, fileKind:file.kind, view, text:'',
    ...(file.ref ? { ref:file.ref } : {}),
      ...(video ? { t:now } : {}) };
    let comment: PvComment;
    if (lines) {
      const [l1, l2] = linesOf(from[1], to[1]);
      const total = Math.max(1, textLines.length);
      comment = { ...base, kind:'lines', x:0, w:1, y:(l1 - 1) / total, h:(l2 - l1 + 1) / total, l1, l2, clip:textLines[l1 - 1] ?? '', lines:total };
    } else if (box.w >= AREA_MIN && box.h >= AREA_MIN) {
      comment = { ...base, kind:'area', ...placeOf(box.x, box.y, box.w, box.h, frame) };
    } else {
      comment = { ...base, kind:'point', ...placeOf(from[0], from[1], 0, 0, frame) };
    }
    if (commentsGet(scope).length >= COMMENT_MAX) { say(t('preview.comment.limit', { max:COMMENT_MAX })); return; }
    edits.commit({ cm:[...commentsGet(scope), comment] });
    setAct(comment.id);
    setDrop(comment.id);
    // 入力欄の上の束に出す小さな絵（絵になる種類だけ）。PDF はそのページ
    void pictureOf.current?.(comment.page ?? page)
      .then(shot => shot ? thumbnail(shot.source, shot.crop) : undefined)
      .then(thumb => { if (thumb) commentUpdate(scope, comment.id, { thumb }); })
      .catch(() => {});
  };
  /** コメントを動かす・大きさや時刻を変える（元に戻せる。ひとことの書き直しは履歴に入れない） */
  const moveComment = (id: string, patch: Partial<PvComment>) =>
    edits.commit({ cm:commentsGet(scope).map(c => c.id === id ? { ...c, ...patch } : c) });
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
    if (cancel) { setLive(undefined); setDraft(undefined); setLiveC(undefined); setCdraft(undefined); return; }
    if (current.mode === 'pan' && !current.moved) setAct(undefined);
    if (current.mode === 'pan' && current.tap && !current.moved) media.current?.toggle();
    if (current.mode === 'comment') {
      setLiveC(undefined);
      addComment(current.from, current.to);
      return;
    }
    if (current.mode === 'cmove' || current.mode === 'cresize') {
      const patch = cdraft?.id === current.cid ? cdraft.patch : undefined;
      setCdraft(undefined);
      if (patch && (current.mode === 'cresize' || current.moved)) moveComment(current.cid, patch);
      else if (current.mode === 'cmove' && current.pin) setAct(current.cid);
      return;
    }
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
      if (!g.ready || (event.target as Element).closest?.('.pv-over, .pv-cnote')) return;
      const unit = event.deltaMode === 1 ? WHEEL_LINE : 1;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const [sx, sy] = pointIn(node as Element, event.clientX, event.clientY);
        set(zoomAt(g, g.z * Math.exp(-event.deltaY * unit * WHEEL_ZOOM), sx, sy));
        return;
      }
      const dx = (event.shiftKey ? event.deltaY : event.deltaX) * unit, dy = (event.shiftKey ? 0 : event.deltaY) * unit;
      const next = clampPan({ ...g, px:g.px - dx, py:g.py - dy }, picture, video, g.H * cover.current);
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
      setLiveC(undefined);
      setCdraft(undefined);
      return true;
    }
    if (sheetOpen) { setListOpen(false); return true; }
    if (act) { setAct(undefined); return true; }
    if (selected !== undefined) { setSel(undefined); return true; }
    if (tool !== 'select') { setToolState('select'); return true; }
    return false;
  }, [act, selected, tool, sheetOpen]);
  useImperativeHandle(handle, () => ({ escape }), [escape]);
  /** 文書の表示（テキストと PDF）はキーでスクロールする。画像・図・動画は Space を一時的な手の道具にする */
  const docScroll = !none && !picture;
  /** 倍率を持つ表示（画像・図・動画・PDF）だけ Ctrl+±/0 をプレビューの倍率にする（テキストはブラウザーの既定に任せる） */
  const zoomable = picture || !!pdf;
  /** 文書をキーで動かす（矢印・PageUp/PageDown・Home/End）。動かせる表示なら true */
  const scrollKeys = (key: string): boolean => {
    const g = geometry.current;
    if (!g.ready) return false;
    const inset = g.H * cover.current;
    const go = (target: Partial<Geometry>) => {
      const next = clampPan({ ...g, ...target }, picture, video, inset);
      set({ ...next, fit:g.fit && next.px === g.px && next.py === g.py });
    };
    const pan = (dx: number, dy: number) => go({ px:g.px - dx, py:g.py - dy });
    const page = Math.max(KEY_ARROW, g.H - inset - PAD - padBottom(video));
    switch (key) {
      case 'ArrowUp': pan(0, -KEY_ARROW); return true;
      case 'ArrowDown': pan(0, KEY_ARROW); return true;
      case 'ArrowLeft': pan(-KEY_ARROW, 0); return true;
      case 'ArrowRight': pan(KEY_ARROW, 0); return true;
      case 'PageDown': pan(0, page); return true;
      case 'PageUp': pan(0, -page); return true;
      case 'Home': go({ py:1e6 }); return true;
      case 'End': go({ py:-1e6 }); return true;
      default: return false;
    }
  };
  const keys = useRef<(event: KeyboardEvent) => void>(() => {});
  keys.current = (event: KeyboardEvent) => {
    const node = root.current;
    const active = document.activeElement;
    // プレビューの中にフォーカスがあるか。panel または文書全体がプレビューのページ（FilePage）で body にフォーカスがあるときは、
    // ツールのキーを受ける（本体の画面に重ねる modal は会話の欄のキーを奪わない）。スクロールのキーと Space は中にフォーカスがあるときだけ
    const inside = Boolean(node && active && node.contains(active));
    if (!node || !(inside || ((where === 'panel' || wholePage) && (active instanceof HTMLBodyElement || !active)))) return;
    // シートは一覧のひとことを書いている間も Esc で閉じられる（× と同じ）
    if (event.key === 'Escape' && where === 'panel' && sheetOpen) { event.preventDefault(); escape(); return; }
    if (typing(event.target) || event.altKey) return;
    const ctrl = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (ctrl) {
      // 元に戻す（Ctrl/⌘+Z）・やり直し（Ctrl/⌘+Shift+Z、Ctrl+Y）。戻すものが無ければブラウザーの既定に任せる
      if (editable && key === 'z' && !event.shiftKey) { if (undo()) event.preventDefault(); return; }
      if (editable && ((key === 'z' && event.shiftKey) || (key === 'y' && event.ctrlKey && !event.metaKey))) { if (redo()) event.preventDefault(); return; }
      // 倍率を持つ表示だけプレビューの倍率。Ctrl+C（選択のコピー）・Ctrl+S・テキストの Ctrl+±/0 はブラウザーの既定に任せる
      if (zoomable && ['=', '+', ';'].includes(event.key)) { event.preventDefault(); zoom('in'); return; }
      if (zoomable && ['-', '_'].includes(event.key)) { event.preventDefault(); zoom('out'); return; }
      if (zoomable && key === '0') { event.preventDefault(); zoom('one'); return; }
      return;
    }
    if (event.key === '?' && editable) { event.preventDefault(); setKeysOpen(value => !value); return; }
    if (event.shiftKey && event.code === 'Digit1') { event.preventDefault(); zoom('fit'); return; }
    if (event.shiftKey && event.code === 'Digit0') { event.preventDefault(); zoom('one'); return; }
    if (['+', '=', ';'].includes(event.key)) { event.preventDefault(); zoom('in'); return; }
    if (['-', '_'].includes(event.key)) { event.preventDefault(); zoom('out'); return; }
    if (event.key === ' ') {
      if (none || !inside) return;
      // フォーカスのあるボタンは Space で押せる（そのまま返す）
      if (active instanceof Element && active.closest('button, [role=button]')) return;
      event.preventDefault();
      if (video) { if (!event.repeat) media.current?.toggle(); return; }
      if (docScroll) { scrollKeys(event.shiftKey ? 'PageUp' : 'PageDown'); return; }
      if (!event.repeat) setSpace(true);
      return;
    }
    // 選んだ書き込みは矢印で少し（Shift で大きく）動かす。選んでいなければ文書を送る
    const arrow = ({ ArrowLeft:[-1, 0], ArrowRight:[1, 0], ArrowUp:[0, -1], ArrowDown:[0, 1] } as Record<string, number[]>)[event.key];
    const step = event.shiftKey ? NUDGE_BIG : NUDGE;
    if (arrow && inside && nudge(arrow[0] * step, arrow[1] * step)) { event.preventDefault(); return; }
    if (docScroll && inside) {
      if (pdf && (event.key === 'PageDown' || event.key === 'PageUp')) { event.preventDefault(); goPage(page + (event.key === 'PageDown' ? 1 : -1)); return; }
      if (scrollKeys(event.key)) { event.preventDefault(); return; }
    }
    // 消す（Delete。Mac は ⌫）: フォーカスのある札のコメント、なければ選んだ書き込み
    if (event.key === 'Delete' || event.key === 'Backspace') {
      const pin = active instanceof Element ? active.closest<HTMLElement>('.pv-pin-b[data-cid]') : null;
      if (pin?.dataset.cid) { event.preventDefault(); removeComments([pin.dataset.cid]); return; }
      if (selected !== undefined && removeInk([selected])) { event.preventDefault(); return; }
    }
    if (event.key === 'Escape' && where === 'panel') { if (escape()) event.preventDefault(); return; }
    if (key === 'k' && video && !event.shiftKey) { event.preventDefault(); media.current?.toggle(); return; }
    const letter = { v:'select', h:'hand', ...(editable ? { p:'pencil', r:'rect' } : {}), ...(commentable ? { c:'comment' } : {}) }[key] as Tool | undefined;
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
  const onTime = useCallback((value: number) => setNow(value), []);

  /** そのコメントへ（一覧・帯の印・入力欄の上の行から）。見え方と時刻を合わせ、置けたら札を真ん中へ寄せて欄を開く */
  const go = (c: PvComment) => {
    if (c.view !== view) setView(c.view);
    if (video && typeof c.t === 'number') { media.current?.pause(); media.current?.seek(c.t); setNow(c.t); }
    setReveal(c.id);
  };
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    if (tail) return;
    const take = () => { const c = commentFocusTake(scope, fid); if (c) goRef.current(c); };
    take();
    return commentsWatch(take);
  }, [scope, fid, tail]);
  /** 束の書き込みの行から: その表示に替えて選び、見えていなければ寄せる */
  useEffect(() => {
    if (tail) return;
    const take = () => {
      const peek = inkFocusPeek(scope, fid);
      if (peek && peek.view !== view) { setView(peek.view); return; }
      const key = inkFocusTake(scope, fid, view);
      if (!key) return;
      const index = items.findIndex(item => inkKey(item) === key);
      if (index < 0) return;
      if (tool !== 'select') setToolState('select');
      setAct(undefined);
      setSel(index);
      const box = inkBox(items[index]);
      const g = geometry.current;
      if (g.ready) {
        const shown = g.H * (1 - cover.current);
        const x0 = g.px + box.x * g.z, y0 = g.py + box.y * g.z, x1 = x0 + box.w * g.z, y1 = y0 + box.h * g.z;
        if (x1 < REVEAL_X || x0 > g.W - REVEAL_X || y1 < REVEAL_Y || y0 > shown - REVEAL_Y)
          set({ ...g, px:g.W / 2 - (box.x + box.w / 2) * g.z, py:shown / 2 - (box.y + box.h / 2) * g.z, fit:false }, true);
      }
    };
    take();
    return inkWatch(take);
  }, [scope, fid, view, items, tail]);
  // 開き終えて（visible が止まった後）から位置を見る。見えていなければ真ん中へ。位置が決まったら一度だけ
  useEffect(() => {
    if (!reveal) return;
    const g = geometry.current;
    const c = commentsGet(scope).find(value => value.id === reveal);
    if (!c) { setReveal(undefined); return; }
    if (!g.ready || c.view !== view) return;
    if (video && typeof c.t === 'number') media.current?.seek(c.t);
    const box = commentBox(c, frameOf());
    const sx = g.px + box.ax * g.z, sy = g.py + box.ay * g.z;
    // シートが開いているときは、シートの上に出ている所（面の上側）を真ん中にする
    const shown = g.H * (1 - cover.current);
    if (sx < REVEAL_X || sx > g.W - REVEAL_X || sy < REVEAL_Y || sy > shown - REVEAL_Y)
      set({ ...g, px:g.W / 2 - box.ax * g.z, py:shown / 2 - box.ay * g.z, fit:false }, true);
    setAct(c.id);
    setReveal(undefined);
  }, [reveal, visible, view]);
  // シートを閉じたら、覆いを外した端で止め直す
  useEffect(() => {
    if (!sheetOpen && geometry.current.ready) set(geometry.current);
  }, [sheetOpen, set]);
  /** 欄を閉じたら札にフォーカスを返す（続けて Delete で消せる）。札が無ければ面へ */
  const closeNote = () => {
    const pin = act ? pins.current.get(act) : undefined;
    setAct(undefined);
    (pin ?? stage.current)?.focus({ preventScroll:true });
  };
  /** 箱（doc の px）が見えていなければ真ん中へ寄せる（シートが開いていればシートの上の所） */
  const showBox = (box: Box) => {
    const g = geometry.current;
    if (!g.ready) return;
    const shown = g.H * (1 - cover.current);
    const x0 = g.px + box.x * g.z, y0 = g.py + box.y * g.z, x1 = x0 + box.w * g.z, y1 = y0 + box.h * g.z;
    if (x1 < REVEAL_X || x0 > g.W - REVEAL_X || y1 < REVEAL_Y || y0 > shown - REVEAL_Y)
      set({ ...g, px:g.W / 2 - (box.x + box.w / 2) * g.z, py:shown / 2 - (box.y + box.h / 2) * g.z, fit:false }, true);
  };
  /** 一覧から書き込みへ: 選択の道具にして選び、見えていなければ寄せる */
  const goInk = (index: number) => {
    const item = items[index];
    if (!item) return;
    if (tool !== 'select') setToolState('select');
    setAct(undefined);
    setSel(index);
    showBox(inkBox(item));
  };
  /** 書き込みの短い情報（PDF はページ。場所の言葉は人に見せない） */
  const inkDetail = (item: InkItem) => {
    const box = inkBox(item);
    return whereDetail({ kind:'area', fileKind:file.kind, ...placeOf(box.x, box.y, box.w, box.h, frameOf()) }, lang);
  };
  const inkRows: InkRow[] = items.map((item, index) => ({ item, index, detail:inkDetail(item) }));
  // 欄は札の右、入らなければ左、どちらにも入らない狭い画面では札の下に画面の中へ収めて出す（画面の px）
  const noteAt = (() => {
    if (!actRow) return { dx:NOTE_GAP, below:false };
    const g = geometry.current;
    const sx = g.px + commentBox(actRow.c, frameOf()).ax * g.z;
    if (sx + NOTE_ROOM < g.W) return { dx:NOTE_GAP, below:false };
    if (sx - NOTE_BACK >= NOTE_EDGE) return { dx:-NOTE_BACK, below:false };
    const left = Math.max(NOTE_EDGE, Math.min(g.W - NOTE_W - NOTE_EDGE, sx - NOTE_W / 2));
    return { dx:left - sx, below:true };
  })();

  const selItem = selected !== undefined ? shownItems[selected] : undefined;
  const headColor = tool === 'select' && selItem ? selItem.c : color;
  const temporary = space && tool !== 'hand';
  const shownTool: Tool = space ? 'hand' : tool;
  // スマホのモーダルの下の帯（モック 03 の .ph-strip）。見出しの道具と同じ状態・同じコメントと線を切り替える
  const strip = where === 'modal' && phone ? <div className="pv-strip" role="toolbar" aria-label={t('preview.tools')}>
    {views.length > 1 && <div className="seg txt pv-strip-views" role="group" aria-label={t('preview.view.label')}>
      {views.map(value => <Button key={value} className={value === view ? 'on' : ''} aria-pressed={value === view}
        onClick={() => setView(value)}>{viewLabel(file.kind, value)}</Button>)}
    </div>}
    {commentable && <>
      <Button className={`btn btn-icon pv-strip-tool${tool === 'pencil' ? ' on' : ''}`} aria-pressed={tool === 'pencil'}
        title={t('preview.tool.pencil')} aria-label={t('preview.tool.pencil')} onClick={() => setTool(tool === 'pencil' ? 'select' : 'pencil')}>
        <PvIcon name="pencil" />
      </Button>
      <Button className={`btn btn-icon pv-strip-tool${tool === 'comment' ? ' on' : ''}`} aria-pressed={tool === 'comment'}
        title={t('preview.tool.comment')} aria-label={t('preview.tool.comment')} onClick={() => setTool(tool === 'comment' ? 'select' : 'comment')}>
        <PvIcon name="comment" />
      </Button>
    </>}
    {!file.sourceLimited && !file.partial && <>
      {(views.length > 1 || commentable) && <span className="sep" />}
      <Button className={`btn btn-icon pv-copy${copied ? ' done' : ''}`} title={copied ? t('preview.copied') : copyTitle}
        aria-label={copied ? t('preview.copied') : copyTitle} onClick={copy}>
        <PvIcon name="copy" /><PvIcon name="check" className="ok" />
      </Button>
      <Button className="btn btn-icon pv-share" title={t('preview.share')} aria-label={t('preview.share')} onClick={share}>
        <PvIcon name="share" />
      </Button>
    </>}
  </div> : null;
  return <div ref={root} className={`pv${grabbing ? ' grabbing' : ''}`} data-where={where} data-kind={file.kind}>
    <Head kind={file.kind} name={file.name} path={file.path} meta={file.meta ?? ''} where={where} view={view} views={views}
      onView={setView} readOnly={tail} tool={shownTool} temporary={temporary} onTool={setTool} color={headColor} onColor={pickColor}
      marks={marks} inkOff={inkOff} onInk={() => setInkOff(value => !value)}
      comments={{ count:mineRows.length + items.length, open:listOpen && commentable, enabled:commentable, toggle:() => setListOpen(value => !value) }}
      keys={{ open:keysOpen, mac, onClose:() => setKeysOpen(false) }}
      zoom={zoomShown} onZoom={zoom} page={pdf ? { current:page, count:pdf.count, go:delta => goPage(page + delta) } : undefined}
      copyTitle={copyTitle} copied={copied} onCopy={copy} save={where === 'modal' && saveLabel ? { label:saveLabel, onClick:saveFile } : undefined}
      more={more} win={win} onFold={setFold} />
    {bar}
    {file.partial && <div className="limit-note pv-note">
      {!none && (file.partial === 'head' ? t('preview.headOnly') : t('preview.tailOnly'))}{' '}
      <Button className="btn" onClick={() => onPart?.(file.partial === 'head' ? 'tail' : 'head')}>
        {file.partial === 'head' ? t('preview.showTail') : t('preview.showHead')}
      </Button>
    </div>}
    {note && <p className="limit-note pv-note">{note}</p>}
    <div className="pv-row">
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
          <div ref={docRef} className={`pv-doc ${docClass(file.kind, view)}`} style={paperStyle}>
            <Body key={`${fid}:${view}`} file={file} view={view} host={host} visible={visible} onReady={ready}
              onNote={onNote} onBar={onBar} onPdf={onPdf} picture={pictureOf} over={over} media={media} onTime={onTime}
              track={video && commentable ? length => <VideoMarks rows={mineRows} act={act} total={length} onGo={go}
                onTime={(id, at) => commentUpdate(scope, id, { t:at })} /> : undefined} />
            {!tail && <Ink items={shownItems} live={live} selected={selected} tool={tool} offs={hidden.ink} motion={edits}
              ghost={ghost?.ink} z={zoomShown.z} onFocusMark={index => { setSel(index); showBox(inkBox(items[index])); }} />}
            {selected !== undefined && selItem && tool === 'select' && !inkOff && !draft && !space
              && <SelBar key={selected} item={selItem} view={geometry.current} phone={phone} mac={mac} onRemove={() => removeInk([selected])} />}
            {commentable && <CommentMarks rows={shownRows} act={act} drop={drop} frame={frameOf()} live={liveC} onOpen={setAct}
              motion={{ out:edits.out, back:edits.back, hov:ghost?.c }} pins={pins}
              note={actRow && { row:actRow, at:noteAt, mac, onText:text => commentUpdate(scope, actRow.c.id, { text }), onDone:closeNote,
                onRemove:() => removeComments([actRow.c.id]) }} />}
          </div>
        </div>}
      <div ref={setOver} className="pv-over" />
      <p className={`toast${toast ? ' show' : ''}`} role="status" aria-live="polite">{toast?.text}</p>
    </div>
    {listOpen && commentable && <CommentList sheet={sheet} rows={mineRows} inks={inkRows} act={act} sel={selected} offs={hidden}
      motion={{ out:edits.out, back:edits.back }} onGo={go} onGoInk={goInk} onText={(id, text) => commentUpdate(scope, id, { text })}
      onRemove={removeComments} onRemoveInk={removeInk} onHide={id => toggleHidden('cm', id)} onHideInk={index => toggleHidden('ink', inkKey(items[index]))}
      onGhost={setGhost} onClose={() => setListOpen(false)} />}
    </div>
    {strip}
    {footer}
    <a ref={save} className="pv-dl" aria-hidden="true" tabIndex={-1} />
  </div>;
}

/**
 * 書き込みの層。doc の座標（viewBox なし・1 単位 = doc の 1px）。線の太さは拡大しても変えない。
 * 選択の道具のときは、書き込みを Tab で選べる（フォーカスしたら選ぶ）。隠した物は描かない
 */
function Ink({ items, live, selected, tool, offs, motion, ghost, z, onFocusMark }: {
  items: readonly InkItem[]; live?: InkItem; selected?: number; tool: Tool; offs: ReadonlySet<string>;
  motion: { out: ReadonlySet<string>; back: ReadonlySet<string> }; ghost?: number; z: number; onFocusMark: (index: number) => void;
}) {
  const shape = (item: InkItem, className: string) => item.t === 'rect'
    ? <rect className={className} x={item.x} y={item.y} width={item.w} height={item.h} rx={3} />
    : <path className={className} d={lineD(item.pts)} />;
  const box = selected !== undefined && items[selected] ? inkBox(items[selected]) : undefined;
  const item = selected !== undefined ? items[selected] : undefined;
  const ghostBox = ghost !== undefined && ghost !== selected && items[ghost] && !offs.has(inkKey(items[ghost])) ? inkBox(items[ghost]) : undefined;
  // 選択の枠・一覧の行に載せたときの枠は、縮めて見ていても四角の線に重ならないよう画面で 4px 以上離す（角の取っ手も画面で 8px 以上）
  const gap = selGap(z);
  return <svg className="pv-ink">
    {items.map((value, index) => {
      const off = offs.has(inkKey(value)), mark = inkMark(value);
      const what = value.t === 'rect' ? t('preview.tool.rect') : t('preview.edit.line');
      return <g key={index} className={`it${off ? ' off' : ''}${motion.out.has(mark) ? ' out' : ''}${motion.back.has(mark) ? ' in' : ''}`}
        style={{ color:inkVar(value.c) }}>
        <g aria-hidden="true">{shape(value, 'under')}{shape(value, 'over')}</g>
        {!off && (tool === 'select'
          ? <g data-mark={index} tabIndex={0} role="button" aria-label={t('preview.edit.inkLabel', { what, n:index + 1 })}
            onFocus={() => { if (index !== selected) onFocusMark(index); }}>{shape(value, 'hit')}</g>
          : <g data-mark={index} aria-hidden="true">{shape(value, 'hit')}</g>)}
      </g>;
    })}
    {live && <g className="it" aria-hidden="true" style={{ color:inkVar(live.c) }}>{shape(live, 'under')}{shape(live, 'over')}</g>}
    {ghostBox && <rect className="selbox ghost" aria-hidden="true" x={ghostBox.x - gap} y={ghostBox.y - gap}
      width={ghostBox.w + gap * 2} height={ghostBox.h + gap * 2} />}
    {box && tool === 'select' && <>
      <rect className="selbox" aria-hidden="true" x={box.x - gap} y={box.y - gap} width={box.w + gap * 2} height={box.h + gap * 2} />
      {item?.t === 'rect' && (['nw', 'ne', 'sw', 'se'] as const).map(corner => <rect key={corner} className={`hd hd-${corner}`} aria-hidden="true"
        data-corner={corner} x={(corner.includes('w') ? box.x : box.x + box.w) - gap} y={(corner.includes('n') ? box.y : box.y + box.h) - gap}
        width={gap * 2} height={gap * 2} />)}
    </>}
  </svg>;
}
