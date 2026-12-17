// プレビューのコメントの見た目（モック 03）: 中身の上の札・範囲・行、札の横のひとことの欄、右の一覧、動画の帯の札。
// 押す・引くの扱いは Preview.tsx（ほかの道具と同じ面の pointer で受ける）。ここは位置の計算と描くことだけ。
// 位置は割合で持つので、描くときも %（PDF はページの上端、行は行の高さから px）。拡大しても札と欄の大きさは変えない（--z で割る）。
import { Fragment, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { clock, whereShort } from '../../comment-text.mjs';
import { lang, t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import type { PdfInfo } from './bodies';
import { COMMENT_TEXT_MAX, type PvComment } from './comments';
import { commentMark, inkKey, inkMark, type Hidden } from './edits';
import { deleteKey, InkGlyph } from './EditParts';
import { PvIcon } from './icons';
import type { InkItem } from './ink';

/** コード・ソースの行の高さと上の余白（preview.css の .doc-code と同じ） */
export const LINE_H = 22;
export const CODE_PAD = 14;
/** 長いソースは選んだ行のまわりだけ描く（FilePreviewContent と同じ幅） */
const LINE_WINDOW = 5000;
/** 行の札は行の右端の少し内側・上端の少し下に立てる */
const LINE_PIN_INSET = 18;
const LINE_PIN_DROP = 6;
/** 札の横の欄は札の上端の高さにそろえ、札の下に出すときは指す点の少し下に置く */
const NOTE_RISE = 52;
const NOTE_DROP = 12;
/** 動画で今の時刻の前後これだけの札を見せる（秒） */
export const VIDEO_NEAR = 1.5;
/** 引いたとみなす長さ（px） */
const DRAG_START = 4;

export const lineStart = (total: number, line?: number | null) => Math.max(0, Math.min(total - LINE_WINDOW, (line || 1) - LINE_WINDOW / 2));

/** 中身の大きさ（doc の px）と、行・ページの組み立て */
export type CommentFrame = { dw: number; dh: number; pdf?: PdfInfo; start: number; total: number };
export type CommentBox = { x: number; y: number; w: number; h: number; ax: number; ay: number };
type Place = Pick<PvComment, 'x' | 'y' | 'w' | 'h' | 'page'>;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export const lineAt = (y: number, frame: CommentFrame) =>
  clamp(frame.start + 1 + Math.floor((y - CODE_PAD) / LINE_H), 1, Math.max(1, frame.total));

/** doc の px の箱（コメントを動かす・書き出す・欄を置くときに使う） */
export function commentBox(c: PvComment, frame: CommentFrame): CommentBox {
  if (c.kind === 'lines') {
    const l1 = c.l1 ?? 1, l2 = c.l2 ?? l1;
    const top = CODE_PAD + (l1 - 1 - frame.start) * LINE_H;
    return { x:0, y:top, w:frame.dw, h:(l2 - l1 + 1) * LINE_H, ax:frame.dw - LINE_PIN_INSET, ay:top + LINE_PIN_DROP };
  }
  const pdf = frame.pdf;
  const top = pdf && c.page ? (c.page - 1) * (pdf.pageH + pdf.gap) : 0;
  const W = pdf ? pdf.pageW : frame.dw, H = pdf ? pdf.pageH : frame.dh;
  const x = c.x * W, y = top + c.y * H;
  return { x, y, w:c.w * W, h:c.h * H, ax:x, ay:y };
}

/** doc の px の箱を割合へ（PDF は上端のあるページの中。ページをはみ出す分は切る） */
export function placeOf(x: number, y: number, w: number, h: number, frame: CommentFrame): Place {
  const pdf = frame.pdf;
  if (pdf) {
    const stride = pdf.pageH + pdf.gap;
    const index = clamp(Math.floor(y / stride), 0, pdf.count - 1);
    const inner = clamp(y - index * stride, 0, pdf.pageH);
    const left = clamp(x, 0, pdf.pageW);
    return { page:index + 1, x:left / pdf.pageW, y:inner / pdf.pageH,
      w:Math.min(w, pdf.pageW - left) / pdf.pageW, h:Math.min(h, pdf.pageH - inner) / pdf.pageH };
  }
  const left = clamp(x, 0, frame.dw), top = clamp(y, 0, frame.dh);
  return { x:left / frame.dw, y:top / frame.dh, w:Math.min(w, frame.dw - left) / frame.dw, h:Math.min(h, frame.dh - top) / frame.dh };
}

const pct = (value: number) => `${value * 100}%`;
/** 描く位置（割合は %、行と PDF のページの上端は px） */
function styleOf(c: PvComment, frame: CommentFrame) {
  if (c.kind === 'lines') {
    const box = commentBox(c, frame);
    return { box:{ top:box.y, height:box.h } as CSSProperties, left:`calc(100% - ${LINE_PIN_INSET}px)`, top:`${box.ay}px` };
  }
  const pdf = frame.pdf;
  const top = pdf && c.page ? `${(c.page - 1) * (pdf.pageH + pdf.gap) + c.y * pdf.pageH}px` : pct(c.y);
  const height = pdf ? `${c.h * pdf.pageH}px` : pct(c.h);
  return { box:{ left:pct(c.x), top, width:pct(c.w), height } as CSSProperties, left:pct(c.x), top };
}

export type CommentRow = { c: PvComment; n: number };
const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

/** 消える・戻る動きの印（edits.ts の commentMark）と、一覧の行に載っている札 */
export type MarkMotion = { out: ReadonlySet<string>; back: ReadonlySet<string>; hov?: string };
const motionClass = (id: string, motion?: MarkMotion) =>
  `${motion?.out.has(commentMark(id)) ? ' out' : ''}${motion?.back.has(commentMark(id)) ? ' in' : ''}`;

/** 中身の上の層（.pv-doc の中）。札は Button（data-cid）、選んだ範囲の角（data-chdl）は Preview が引いて動かす */
export function CommentMarks({ rows, act, drop, frame, live, note, motion, pins, onOpen }: {
  rows: readonly CommentRow[]; act?: string; drop?: string; frame: CommentFrame;
  live?: { lines: boolean; box: CommentBox };
  note?: { row: CommentRow; at: NoteAt; mac: boolean; onText: (text: string) => void; onDone: () => void; onRemove: () => void };
  motion?: MarkMotion;
  /** 札のボタン（id → 要素）。欄を閉じた後に札へフォーカスを返すのに使う */
  pins?: { current: Map<string, HTMLElement> };
  onOpen: (id: string) => void;
}) {
  const [hover, setHover] = useState<string>();
  return <div className="pv-marks">
    {rows.map(({ c, n }) => {
      const style = styleOf(c, frame);
      const on = act === c.id;
      // 行の帯は字の下に敷き（字を隠さない）、選んでいる帯だけ引く口（.lines-grab）を字の上に重ねる
      if (c.kind === 'lines') return <Fragment key={`b-${c.id}`}>
        <div className="pv-lines-sel" style={style.box} />
        {on && <div className="pv-lines-grab" style={style.box} data-cid={c.id} />}
      </Fragment>;
      return c.kind === 'point' ? null : <div key={`b-${c.id}`} className={`pv-area${on ? ' act' : ''}${motionClass(c.id, motion)}`}
        style={style.box} data-cid={on ? c.id : undefined}>
        {on && (['nw', 'ne', 'sw', 'se'] as const).map(corner => <span key={corner} className="pv-hdl" data-h={corner} data-chdl={corner} />)}
      </div>;
    })}
    {live && (live.lines
      ? <div className="pv-lines-sel" style={{ top:live.box.y, height:live.box.h }} />
      : <div className="pv-area live" style={{ left:live.box.x, top:live.box.y, width:live.box.w, height:live.box.h }} />)}
    {rows.map(({ c, n }) => {
      const style = styleOf(c, frame);
      return <div key={`p-${c.id}`} className={`pv-pin${act === c.id ? ' act' : ''}${drop === c.id ? ' drop' : ''}${motion?.hov === c.id ? ' hov' : ''}${motionClass(c.id, motion)}`}
        style={{ left:style.left, top:style.top }}>
        {/* 押す・引くは面の pointer で受ける（引いた後に開かないように）。Enter・Space だけここで開く */}
        <Button ref={element => { if (element) pins?.current.set(c.id, element); else pins?.current.delete(c.id); }}
          className="pv-pin-b" data-cid={c.id} aria-label={t('preview.comment.label', { n })}
          onClick={event => { if (!event.detail) onOpen(c.id); }}
          onPointerEnter={() => setHover(c.id)} onPointerLeave={() => setHover(value => value === c.id ? undefined : value)}>
          <b>{n}</b>
        </Button>
        {hover === c.id && note?.row.c.id !== c.id && <span className="pv-pin-tip">{c.text || whereShort(c, lang)}</span>}
      </div>;
    })}
    {note && <CommentNote {...note} anchor={styleOf(note.row.c, frame)} />}
  </div>;
}

/** 欄の置き場: 指す点からの横のずれ（画面の px）と、札の下に出すか */
export type NoteAt = { dx: number; below: boolean };

function CommentNote({ row: { c, n }, anchor, at, mac, onText, onDone, onRemove }: {
  row: CommentRow; anchor: { left: string; top: string }; at: NoteAt; mac: boolean;
  onText: (text: string) => void; onDone: () => void; onRemove: () => void;
}) {
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
    event.preventDefault();
    // Esc はシートを閉じるのにも使うので止めない（広い幅では Preview 側が入力欄の中で何もしない）
    if (event.key !== 'Escape') event.stopPropagation();
    onDone();
  };
  const style = { left:`calc(${anchor.left} + ${at.dx}px / var(--z))`, top:`calc(${anchor.top} + ${at.below ? NOTE_DROP : -NOTE_RISE}px / var(--z))` };
  return <div className="pv-cnote" role="group" aria-label={t('preview.comment.label', { n })} style={style}
    onPointerDown={stop} onDoubleClick={stop}>
    <span className="pv-tag">{n}</span>
    <Input type="text" autoFocus value={c.text} maxLength={COMMENT_TEXT_MAX} placeholder={t('preview.comment.placeholder')}
      aria-label={t('preview.comment.text', { n })} onChange={event => onText(event.target.value)} onKeyDown={onKey} />
    <span className="pv-where">{whereShort(c, lang)}</span>
    <Button className="btn btn-icon" title={t('preview.withKey', { label:t('preview.comment.delete'), key:deleteKey(mac) })}
      aria-label={t('preview.comment.delete')} onClick={onRemove}>
      <PvIcon name="trash" />
    </Button>
  </div>;
}

/** 一覧の書き込みの行（index は書き込みの並びの何番目か。where は位置の言葉） */
export type InkRow = { item: InkItem; index: number; where: string };
/** 一覧の行に載っている物（面の上に印を出す） */
export type Ghost = { c?: string; ink?: number };
type ListProps = {
  rows: readonly CommentRow[]; inks: readonly InkRow[]; act?: string; sel?: number; offs: Hidden; motion: MarkMotion; sheet?: boolean;
  onGo: (c: PvComment) => void; onGoInk: (index: number) => void; onText: (id: string, text: string) => void;
  onRemove: (ids: string[]) => void; onRemoveInk: (indexes: number[]) => void;
  onHide: (id: string) => void; onHideInk: (index: number) => void; onGhost: (ghost?: Ghost) => void; onClose: () => void;
};

// i18n-dynamic: preview.list.
/** 右の一覧（💬 n）: コメント → 書き込みのまとまり。押すとそこへ移って選ぶ・その場で書き直す・目で隠す・ごみ箱で消す。sheet は狭い幅で面の下から出す形 */
export function CommentList({ rows, inks, act, sel, offs, motion, sheet, onGo, onGoInk, onText, onRemove, onRemoveInk, onHide, onHideInk,
  onGhost, onClose }: ListProps) {
  const rowClass = (on: boolean, off: boolean, mark: string, ink = false) => `pv-cl-row${ink ? ' ink' : ''}${on ? ' act' : ''}${off ? ' off' : ''}`
    + `${motion.out.has(mark) ? ' out' : ''}${motion.back.has(mark) ? ' in' : ''}`;
  const acts = (kind: 'comment' | 'line' | 'rect', off: boolean, words: Record<string, string | number>, hide: () => void, remove: () => void) =>
    <span className="pv-cl-acts">
      <Button className="btn btn-icon eye" aria-pressed={off} title={off ? t('preview.list.show') : t('preview.list.hide')}
        aria-label={t(`preview.list.${off ? 'showItem' : 'hideItem'}.${kind}`, words)} onClick={hide}>
        <PvIcon name={off ? 'eye-off' : 'eye'} />
      </Button>
      <Button className="btn btn-icon del" title={t('preview.edit.delete')} aria-label={t(`preview.list.deleteItem.${kind}`, words)} onClick={remove}>
        <PvIcon name="trash" />
      </Button>
    </span>;
  const group = (kind: 'comment' | 'ink', count: number, remove: () => void) => <div className="pv-cl-grp">
    <span>{t(`preview.list.group.${kind}`)}</span><span className="n">{count}</span><span className="pv-cl-gap" />
    <Button className="btn btn-icon" title={t(`preview.list.deleteAll.${kind}`)} aria-label={t(`preview.list.deleteAll.${kind}`)} onClick={remove}>
      <PvIcon name="trash" />
    </Button>
  </div>;
  return <aside className={`pv-clist${sheet ? ' pv-sheet' : ''}`} aria-label={t('preview.comment.list')}>
    <div className="pv-cl-hd">
      <span>{t('preview.list.title')}</span>
      <span className="pv-cl-gap" />
      <Button className="btn btn-icon" title={t('preview.comments.close')} aria-label={t('preview.comments.close')} onClick={onClose}>
        <PvIcon name="close" />
      </Button>
    </div>
    <div className="pv-cl-bd" onPointerLeave={() => onGhost(undefined)}>
      {!rows.length && !inks.length && <p className="pv-cl-empty">{t('preview.comment.empty')}</p>}
      {rows.length > 0 && group('comment', rows.length, () => onRemove(rows.map(row => row.c.id)))}
      {rows.map(({ c, n }) => {
        const off = offs.cm.has(c.id), where = whereShort(c, lang);
        return <div key={c.id} className={rowClass(act === c.id, off, commentMark(c.id))} onPointerEnter={() => onGhost({ c:c.id })}>
          <Button className="pv-cl-go" onClick={() => onGo(c)}><span className="pv-tag">{n}</span><span className="pv-wh">{where}</span></Button>
          {acts('comment', off, { n, where }, () => onHide(c.id), () => onRemove([c.id]))}
          <Input type="text" value={c.text} maxLength={COMMENT_TEXT_MAX} placeholder={t('preview.comment.placeholder')}
            aria-label={t('preview.comment.text', { n })} onChange={event => onText(c.id, event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.blur(); } }} />
        </div>;
      })}
      {inks.length > 0 && group('ink', inks.length, () => onRemoveInk(inks.map(row => row.index)))}
      {inks.map(({ item, index, where }) => {
        const off = offs.ink.has(inkKey(item)), kind = item.t === 'rect' ? 'rect' : 'line';
        return <div key={index} className={rowClass(sel === index, off, inkMark(item), true)} onPointerEnter={() => onGhost({ ink:index })}>
          <Button className="pv-cl-go" onClick={() => onGoInk(index)}>
            <InkGlyph item={item} /><span className="pv-kd">{kind === 'rect' ? t('preview.tool.rect') : t('preview.edit.line')}</span>
            <span className="pv-wh">{where}</span>
          </Button>
          {acts(kind, off, { where }, () => onHideInk(index), () => onRemoveInk([index]))}
        </div>;
      })}
    </div>
  </aside>;
}

/** 動画の帯の札（時刻の印）。押すとその時刻へ、引くと時刻を変える */
export function VideoMarks({ rows, act, total, onGo, onTime }: {
  rows: readonly CommentRow[]; act?: string; total: number; onGo: (c: PvComment) => void; onTime: (id: string, t: number) => void;
}) {
  const [moving, setMoving] = useState<{ id: string; t: number; x: number; moved: boolean }>();
  if (!total) return null;
  const timeAt = (event: ReactPointerEvent<HTMLElement>) => {
    const box = event.currentTarget.parentElement?.getBoundingClientRect();
    return box && box.width ? clamp((event.clientX - box.left) / box.width, 0, 1) * total : 0;
  };
  return <>{rows.map(({ c, n }) => {
    if (typeof c.t !== 'number') return null;
    const at = moving?.id === c.id ? moving.t : c.t;
    return <Button key={c.id} className={`pv-vm${act === c.id ? ' act' : ''}`} style={{ left:pct(at / total) }}
      aria-label={t('preview.comment.at', { n, time:clock(c.t) })} title={t('preview.comment.drag')}
      onPointerDown={event => {
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setMoving({ id:c.id, t:c.t ?? 0, x:event.clientX, moved:false });
      }}
      onPointerMove={event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId) || moving?.id !== c.id) return;
        const moved = moving.moved || Math.abs(event.clientX - moving.x) >= DRAG_START;
        if (moved) setMoving({ ...moving, t:timeAt(event), moved });
      }}
      onPointerUp={event => {
        event.currentTarget.releasePointerCapture(event.pointerId);
        if (moving?.id === c.id && moving.moved) onTime(c.id, moving.t); else onGo(c);
        setMoving(undefined);
      }}
      onPointerCancel={() => setMoving(undefined)}
      onClick={event => { if (!event.detail) onGo(c); }}>{n}</Button>;
  })}</>;
}
