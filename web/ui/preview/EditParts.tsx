// 書き込み・コメントの編集の小さな部品: 選んだ書き込みの上の消すバー、キーボードショートカットの一覧、一覧の行の書き込みの形。
import { Fragment, type PointerEvent as ReactPointerEvent } from 'react';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { Popover, type OverlayAnchor } from '../components/Popover';
import { PvIcon } from './icons';
import { inkBox, inkVar, lineD, type Box, type InkItem } from './ink';

/** 選んだ物の枠（preview.css の .selbox）の外側の幅と、バーと枠の間（画面の px） */
const SEL_PAD = 4;
const BAR_GAP = 8;
/** バーの高さ（広い幅・スマホ）と、上に入らないとみなす端からの余り（画面の px） */
const BAR_H = 36;
const BAR_H_PHONE = 50;
const BAR_EDGE = 6;
/** バーの真ん中を面の左右の端からこれより内に置く（画面の px） */
const BAR_SIDE = 30;

export const deleteKey = (mac: boolean) => mac ? '⌫' : 'Delete';
/** 選択の枠と書き込みの間（doc の px）。縮めて見ていても四角の線に重ならないよう、画面で SEL_PAD 以上にする */
export const selGap = (z: number) => Math.max(SEL_PAD, SEL_PAD / z);
const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

/**
 * 選んだ書き込みの上に出す小さなバー（消すだけ）。上に入らなければ下に出す。
 * 中身の層に置いて倍率で割る（拡大しても大きさは変わらない。札の横の欄と同じ）ので、動かしている間も遅れずについてくる
 */
export function SelBar({ item, view, phone, mac, onRemove }: {
  item: InkItem; view: { z: number; px: number; py: number; W: number }; phone: boolean; mac: boolean; onRemove: () => void;
}) {
  const box = inkBox(item);
  const { z, px, py, W } = view;
  const sx = Math.max(BAR_SIDE, Math.min(W - BAR_SIDE, px + (box.x + box.w / 2) * z));
  const gap = selGap(z);
  const below = py + (box.y - gap) * z - BAR_GAP - (phone ? BAR_H_PHONE : BAR_H) < BAR_EDGE;
  const top = below ? `calc(${box.y + box.h + gap}px + ${BAR_GAP}px / var(--z))` : `calc(${box.y - gap}px - ${BAR_GAP}px / var(--z))`;
  const label = t('preview.edit.delete');
  return <div className={`pv-selbar${below ? ' below' : ''}`} role="toolbar" aria-label={item.t === 'rect' ? t('preview.tool.rect') : t('preview.edit.line')}
    style={{ left:(sx - px) / z, top }} onPointerDown={stop as (event: ReactPointerEvent) => void} onDoubleClick={stop}>
    <Button className="btn btn-icon" title={t('preview.withKey', { label, key:deleteKey(mac) })} aria-label={label} onClick={onRemove}>
      <PvIcon name="trash" />
    </Button>
  </div>;
}

/** キーボードショートカットの一覧の中身（見出しと、名前・キーの行） */
export function keyGroups(mac: boolean): [string, [string, string][]][] {
  return [
    [t('preview.keys.tools'), [[t('preview.tool.select'), 'V'], [t('preview.keys.hand'), 'Space'], [t('preview.tool.pencil'), 'P'],
      [t('preview.tool.rect'), 'R'], [t('preview.tool.comment'), 'C']]],
    [t('preview.keys.view'), [[t('preview.keys.zoom'), '+ / −'], [t('preview.zoom.fitItem'), mac ? '⇧1' : 'Shift+1'],
      [t('preview.keys.actual'), mac ? '⇧0' : 'Shift+0']]],
    [t('preview.keys.edit'), [[t('preview.edit.undo'), mac ? '⌘Z' : 'Ctrl+Z'], [t('preview.edit.redo'), mac ? '⌘⇧Z' : 'Ctrl+Shift+Z'],
      [t('preview.edit.delete'), deleteKey(mac)], [t('preview.keys.nudge'), '← ↑ → ↓'],
      [t('preview.keys.nudgeMore'), mac ? t('preview.keys.shiftArrowsMac') : t('preview.keys.shiftArrows')],
      [t('preview.keys.next'), 'Tab'], [t('preview.keys.deselect'), 'Esc']]],
  ];
}

/** キーボードショートカットの一覧（? か ⋮ の「キーボードショートカット」）。⋮ の下に右をそろえて出す */
export function KeyList({ anchor, opener, mac, onClose }: { anchor: OverlayAnchor; opener?: HTMLElement; mac: boolean; onClose: () => void }) {
  return <Popover label={t('preview.edit.keys')} anchor={anchor} opener={opener} onClose={onClose} role="dialog" className="pop pv-keys"
    onKeyDown={event => { if (event.key === '?') { event.preventDefault(); onClose(); } }}>
    {keyGroups(mac).map(([head, rows]) => <Fragment key={head}>
      <div className="head">{head}</div>
      {rows.map(([label, key]) => <div key={label} className="kr"><span className="lbl">{label}</span><span className="hint">{key}</span></div>)}
    </Fragment>)}
  </Popover>;
}

/** 一覧の行の書き込みの形（その色で、形の大きさに合わせて縮める） */
const GLYPH_TALL = 1.4;
const GLYPH_PAD = .12;
const GLYPH_PAD_MIN = 4;
export function InkGlyph({ item }: { item: InkItem }) {
  const b: Box = inkBox(item);
  const pad = Math.max(b.w, b.h * GLYPH_TALL) * GLYPH_PAD + GLYPH_PAD_MIN;
  return <svg className="pv-cl-glyph" viewBox={`${b.x - pad} ${b.y - pad} ${b.w + pad * 2} ${b.h + pad * 2}`} aria-hidden="true"
    style={{ color:inkVar(item.c) }}>
    {item.t === 'rect' ? <rect x={item.x} y={item.y} width={item.w} height={item.h} rx={3} /> : <path d={lineD(item.pts)} />}
  </svg>;
}
