import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { formatTokens, parseTokens } from '../../controls/tokens.mjs';
import { Input } from './Input';

/**
 * 範囲の欄。整数の範囲を「棒」と「右の字（押すとその場で打てる）」の両方で選ぶ。見た目は web/controls/range-field.css。
 * 棒はつまみを持たず、塗りの端で値を示す（エフォートの棒と同じ並び・寸法）。
 *
 * value は「選んだ値」（整数）か null（選んでいない。既定・自動に従う）。既定の値を選ぶと null に戻す。
 * 押す・なぞる間は塗るだけで、離したときに決める（目盛り・既定の点へは 6px 以内で吸い付く）。キーは押すたびに決める。
 * 右の字は Enter か外へ出たときに決め、Esc で打つ前に戻す。範囲の外は近い端に丸めて 1 行で知らせ、数でない字は決めずに戻す。
 */
export type RangeFieldProps = {
  label: string;                                  // 棒の名前（role=slider の aria-label）
  numLabel?: string;                              // 右の字の名前（省けば label）
  min: number;
  max: number;
  value?: number | null;                          // 選んだ値。null は選んでいない
  defaultValue?: number | null;                   // 既定の値（棒の下の点）。選ぶと null に戻る
  ticks?: number[];                               // 目盛り（吸い付く先・PageUp/Down の先）。min と max の間だけ使う。max は常に目盛りに入る
  startValue?: number;                            // 選んでいないとき、キーで動かし始める値
  emptyText?: string;                             // 選んでいないときの読み上げ
  emptyHint?: string;                             // 選んでいないときの右の字の薄い字
  scale?: 'log' | 'lin';
  disabled?: boolean;
  format?: (n: number) => string;
  parse?: (s: string) => number;
  defaultMark?: string;                           // 既定の値の読み上げに足す字
  message?: string;                               // 最初に出す一言（直前に丸めた注意など）
  messages?: {
    invalid?: (range: { min: string; max: string }) => string;
    clamped?: (range: { min: string; max: string; value: string }) => string;
  };
  dataKey?: string;                               // 面の中で行の間を移るキーが棒を見つけるための data-key
  onCommit?: (value: number | null, info: { note: string }) => void;
};

const isInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

export function RangeField({
  label, numLabel = label, min, max, defaultValue = null, startValue, emptyText = '', emptyHint = '', scale = 'log',
  disabled = false, format = formatTokens, parse = parseTokens, defaultMark = '', messages = {}, dataKey, onCommit, ...rest
}: RangeFieldProps) {
  const ticks = rest.ticks ?? [];
  const [value, setValue] = useState<number | null>(isInt(rest.value) ? rest.value : null);
  const [drag, setDrag] = useState<number | null>(null);
  const [note, setNote] = useState(rest.message ?? '');
  const [text, setText] = useState<string | null>(null);   // 打っている間の字（null は打っていない）
  const rail = useRef<HTMLSpanElement>(null);
  const track = useRef<HTMLSpanElement>(null);
  const dragging = useRef<{ id: number; v: number } | null>(null);
  const selectOnUp = useRef(false);
  const cancel = useRef(false);

  useEffect(() => { setValue(isInt(rest.value) ? rest.value : null); }, [rest.value]);
  useEffect(() => { setNote(rest.message ?? ''); }, [rest.message]);

  const pct = (v: number) => Math.max(0, Math.min(1, scale === 'lin' ? (v - min) / (max - min) : Math.log(v / min) / Math.log(max / min))) * 100;
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  const marks = () => [...ticks.filter(t => t > min && t < max), max];
  const chosen = value ?? defaultValue;
  const shown = chosen == null ? null : clamp(chosen);
  const painted = drag ?? shown;
  const bounds = () => ({ min: format(min), max: format(max) });
  const at = (v: number) => ({ '--at': `${pct(v).toFixed(2)}%` }) as CSSProperties;

  const commit = (v: number | null, why = '') => {   // v: 範囲の中の整数、null は「選んでいない」。why: 丸めたときの一言（描き直しで消えないよう呼び出し側へも渡す）
    const next = v != null && v === defaultValue ? null : v;
    const changed = next !== value;
    setValue(next);
    if (changed) onCommit?.(next, { note: why });
  };

  const valueAt = (x: number) => {
    const r = rail.current!.getBoundingClientRect();
    const q = r.width > 0 ? Math.max(0, Math.min(1, (x - r.left) / r.width)) : 0;
    let v = scale === 'lin' ? min + (max - min) * q : min * Math.pow(max / min, q);
    v = clamp(Math.round(v / 1000) * 1000);
    for (const t of defaultValue != null ? [...marks(), defaultValue] : marks()) {
      if (Math.abs(r.left + (r.width * pct(t)) / 100 - x) <= 6) { v = t; break; }
    }
    return v;
  };

  const onTrackKey = (e: KeyboardEvent) => {
    if (disabled) return;
    const cur = shown ?? startValue ?? max, step = e.shiftKey ? 10000 : 1000, all = marks();
    const next = ({
      // ↑↓ は押さない（面の中で行の間を移るキー）
      ArrowRight: () => (Math.floor(cur / step) + 1) * step,
      ArrowLeft: () => (Math.ceil(cur / step) - 1) * step,
      PageUp: () => all.find(t => t > cur) ?? max,
      PageDown: () => [min, ...all].reverse().find(t => t < cur) ?? min,
      Home: () => min,
      End: () => max,
    } as Record<string, (() => number) | undefined>)[e.key];
    if (!next) return;
    e.preventDefault();
    setNote('');
    commit(clamp(next()));
  };
  const onPointerDown = (e: PointerEvent<HTMLSpanElement>) => {
    if (disabled || e.button !== 0) return;
    const el = e.currentTarget;
    // Tab で輪が出ている棒をポインターで押したときは、一度外してポインターのフォーカスとして付け直させる（輪は Tab のときだけ）
    if (document.activeElement === el && el.matches(':focus-visible')) el.blur();
    dragging.current = { id: e.pointerId, v: valueAt(e.clientX) };
    setDrag(dragging.current.v);
    setNote('');
    try { el.setPointerCapture(e.pointerId); } catch { /* 取れなくても押した値は塗れている */ }
  };
  const onPointerMove = (e: PointerEvent<HTMLSpanElement>) => {
    const d = dragging.current;
    if (!d || e.pointerId !== d.id) return;
    const v = valueAt(e.clientX);
    if (v !== d.v) { d.v = v; setDrag(v); }
  };
  const onPointerUp = (e: PointerEvent<HTMLSpanElement>) => {
    const d = dragging.current;
    if (!d || e.pointerId !== d.id) return;
    dragging.current = null;
    setDrag(null);
    commit(d.v);
  };
  const onPointerCancel = () => { dragging.current = null; setDrag(null); };

  const onNumBlur = (raw: string) => {
    setText(null);
    if (cancel.current) { cancel.current = false; setNote(''); return; }   // Esc: 打つ前に戻し、前の一言も消す
    const s = raw.trim();
    if (s === '') { setNote(''); commit(null); return; }                      // 空 → 選んでいない形（既定・自動）
    const n = parse(s);
    if (!Number.isFinite(n)) { setNote(messages.invalid?.(bounds()) ?? ''); return; }   // 数でない → 決めずに戻す
    const v = clamp(n);
    const why = v !== n ? messages.clamped?.({ ...bounds(), value: format(v) }) ?? '' : '';
    setNote(why);
    commit(v, why);
  };

  const classes = ['ui-range', painted == null ? 'is-empty' : '', drag != null ? 'is-drag' : '', disabled ? 'is-disabled' : ''].filter(Boolean).join(' ');
  const showDef = defaultValue != null && defaultValue >= min && defaultValue <= max;
  return (
    <span className={classes}>
      <span ref={track} className="ui-range-track" role="slider" aria-label={label} aria-valuemin={min} aria-valuemax={max}
        aria-valuenow={painted ?? startValue ?? defaultValue ?? max}
        aria-valuetext={painted == null ? emptyText : `${format(painted)}${painted === defaultValue && value == null ? defaultMark : ''}`}
        aria-disabled={disabled ? true : undefined} tabIndex={disabled ? undefined : 0} data-key={dataKey}
        onKeyDown={onTrackKey} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}>
        <span ref={rail} className="ui-range-rail">
          <span className="ui-range-fill" style={painted == null ? undefined : at(painted)} />
          {marks().slice(0, -1).map(t => <i key={t} className="ui-range-tick" style={at(t)} />)}
          {showDef && <i className="ui-range-def" style={at(defaultValue)} />}
        </span>
      </span>
      <Input className="ui-range-num" type="text" inputMode="numeric" autoComplete="off" spellCheck={false}
        aria-label={numLabel} placeholder={emptyHint} disabled={disabled}
        value={text ?? (painted == null ? '' : format(painted))}
        onPointerDown={e => { selectOnUp.current = document.activeElement !== e.currentTarget; }}
        onMouseUp={e => { if (selectOnUp.current) { e.preventDefault(); selectOnUp.current = false; } }}
        onFocus={e => { setText(e.currentTarget.value); e.currentTarget.select(); }}   // 字は短い書き方のまま動かさず、全体を選ぶ（そのまま打てば置き換わる）
        onChange={e => setText(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel.current = true; e.currentTarget.blur(); }
        }}
        onBlur={e => onNumBlur(e.currentTarget.value)} />
      <span className="ui-range-msg" role="status">{note}</span>
    </span>
  );
}
