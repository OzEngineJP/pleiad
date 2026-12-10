/**
 * 範囲の欄。整数の範囲を「棒」と「右の字（押すとその場で打てる）」の両方で選ぶ。
 * 棒はつまみを持たず、塗りの端で値を示す（エフォートの棒と同じ並び・寸法。web/controls/range-field.css）。
 *
 * 値は「選んだ値」（整数）か null（選んでいない。既定・自動に従う）。既定の値を選ぶと null に戻す。
 * 押す・なぞる間は塗るだけで、離したときに決める（目盛り・既定の点へは 6px 以内で吸い付く）。キーは押すたびに決める。
 * 右の字は Enter か外へ出たときに決め、Esc で打つ前に戻す。範囲の外は近い端に丸めて 1 行で知らせ、数でない字は決めずに戻す。
 *
 * @param {{
 *   document?: Document,
 *   label: string,                    棒の名前（role=slider の aria-label）。右の字の名前は numLabel（省けば label）
 *   numLabel?: string,
 *   min: number, max: number,
 *   value?: number|null,              選んだ値。null は選んでいない
 *   defaultValue?: number|null,       既定の値（棒の下の点）。選ぶと null に戻る
 *   ticks?: number[],                 目盛り（吸い付く先・PageUp/Down の先）。min と max の間だけ使う。max は常に目盛りに入る
 *   startValue?: number,              選んでいないとき、キーで動かし始める値
 *   emptyText?: string,               選んでいないときの読み上げ（「自動」「既定」）
 *   emptyHint?: string,               選んでいないときの右の字の薄い字
 *   scale?: 'log'|'lin',
 *   disabled?: boolean,
 *   format?: (n:number) => string,    既定は formatTokens
 *   parse?: (s:string) => number,     既定は parseTokens（数でなければ NaN）
 *   defaultMark?: string,             既定の値の読み上げに足す字（「（既定）」）
 *   messages?: { invalid?: (r:{min:string,max:string}) => string, clamped?: (r:{min:string,max:string,value:string}) => string },
 *   onCommit?: (value:number|null, info:{ note:string }) => void,
 * }} options
 * @returns {{ el: HTMLElement, set(value:number|null): void, setRange(min:number, max:number, ticks?:number[]): void,
 *   setMessage(text:string): void, value(): number|null }}
 */
export function createRangeField(options) {
  const {
    document = globalThis.document, label, numLabel = label,
    defaultValue = null, emptyText = '', emptyHint = '', scale = 'log', disabled = false,
    format = formatTokens, parse = parseTokens, defaultMark = '', messages = {}, onCommit,
  } = options;
  let { min, max, ticks = [], startValue } = options;
  let value = isInt(options.value) ? options.value : null;

  const root = document.createElement('span');
  root.className = 'ui-range';
  const track = document.createElement('span');
  track.className = 'ui-range-track';
  track.setAttribute('role', 'slider');
  track.setAttribute('aria-label', label);
  const rail = document.createElement('span');
  rail.className = 'ui-range-rail';
  const fill = document.createElement('span');
  fill.className = 'ui-range-fill';
  rail.append(fill);
  track.append(rail);
  const num = document.createElement('input');
  num.className = 'ui-range-num';
  num.type = 'text';
  num.inputMode = 'numeric';
  num.autocomplete = 'off';
  num.spellcheck = false;
  num.setAttribute('aria-label', numLabel);
  num.placeholder = emptyHint;
  const msg = document.createElement('span');
  msg.className = 'ui-range-msg';
  msg.setAttribute('role', 'status');
  root.append(track, num, msg);

  const pct = v => Math.max(0, Math.min(1, scale === 'lin' ? (v - min) / (max - min) : Math.log(v / min) / Math.log(max / min))) * 100;
  const clamp = v => Math.min(max, Math.max(min, v));
  const marks = () => [...ticks.filter(t => t > min && t < max), max];
  const shown = () => { const v = value ?? defaultValue; return v == null ? null : clamp(v); };
  const say = text => { msg.textContent = text; };
  const bounds = () => ({ min: format(min), max: format(max) });

  const build = () => {
    for (const old of rail.querySelectorAll('.ui-range-tick, .ui-range-def')) old.remove();
    for (const t of marks().slice(0, -1)) {
      const i = document.createElement('i');
      i.className = 'ui-range-tick';
      i.style.setProperty('--at', `${pct(t).toFixed(2)}%`);
      rail.append(i);
    }
    if (defaultValue != null && defaultValue >= min && defaultValue <= max) {
      const dot = document.createElement('i');
      dot.className = 'ui-range-def';
      dot.style.setProperty('--at', `${pct(defaultValue).toFixed(2)}%`);
      rail.append(dot);
    }
    track.setAttribute('aria-valuemin', String(min));
    track.setAttribute('aria-valuemax', String(max));
  };
  const paint = v => {
    root.classList.toggle('is-empty', v == null);
    if (v != null) fill.style.setProperty('--at', `${pct(v).toFixed(2)}%`);
    track.setAttribute('aria-valuenow', String(v ?? startValue ?? defaultValue ?? max));
    track.setAttribute('aria-valuetext', v == null ? emptyText : `${format(v)}${v === defaultValue && value == null ? defaultMark : ''}`);
    if (document.activeElement !== num) num.value = v == null ? '' : format(v);
  };
  const commit = (v, note = '') => {           // v: 範囲の中の整数、null は「選んでいない」。note: 丸めたときの一言（描き直しで消えないよう呼び出し側へも渡す）
    const next = v != null && v === defaultValue ? null : v;
    const changed = next !== value;
    value = next;
    paint(shown());
    if (changed) onCommit?.(value, { note });
  };
  build();
  paint(shown());
  if (disabled) {
    root.classList.add('is-disabled');
    track.setAttribute('aria-disabled', 'true');
    num.disabled = true;
  } else {
    track.tabIndex = 0;
  }

  const valueAt = x => {
    const r = rail.getBoundingClientRect();
    const q = r.width > 0 ? Math.max(0, Math.min(1, (x - r.left) / r.width)) : 0;
    let v = scale === 'lin' ? min + (max - min) * q : min * Math.pow(max / min, q);
    v = clamp(Math.round(v / 1000) * 1000);
    for (const t of defaultValue != null ? [...marks(), defaultValue] : marks()) {
      if (Math.abs(r.left + (r.width * pct(t)) / 100 - x) <= 6) { v = t; break; }
    }
    return v;
  };

  track.addEventListener('keydown', e => {
    if (disabled) return;
    const cur = shown() ?? startValue ?? max, step = e.shiftKey ? 10000 : 1000, all = marks();
    const next = {
      // ↑↓ は押さない（面の中で行の間を移るキー）
      ArrowRight: () => (Math.floor(cur / step) + 1) * step,
      ArrowLeft: () => (Math.ceil(cur / step) - 1) * step,
      PageUp: () => all.find(t => t > cur) ?? max, PageDown: () => [min, ...all].reverse().find(t => t < cur) ?? min,
      Home: () => min, End: () => max,
    }[e.key];
    if (!next) return;
    e.preventDefault();
    say('');
    commit(clamp(next()));
  });
  let drag = null;
  track.addEventListener('pointerdown', e => {
    if (disabled || e.button !== 0) return;
    // Tab で輪が出ている棒をポインターで押したときは、一度外してポインターのフォーカスとして付け直させる（輪は Tab のときだけ）
    if (document.activeElement === track && track.matches(':focus-visible')) track.blur();
    drag = { id: e.pointerId, v: valueAt(e.clientX) };
    root.classList.add('is-drag');
    say('');
    paint(drag.v);
    try { track.setPointerCapture(e.pointerId); } catch { /* 取れなくても押した値は塗れている */ }
  });
  track.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const v = valueAt(e.clientX);
    if (v !== drag.v) { drag.v = v; paint(v); }
  });
  track.addEventListener('pointerup', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const v = drag.v;
    drag = null;
    root.classList.remove('is-drag');
    commit(v);
  });
  track.addEventListener('pointercancel', () => { drag = null; root.classList.remove('is-drag'); paint(shown()); });

  // 右の字を押すと、その場で打てる形になる。字は短い書き方のまま動かさず、全体を選ぶ（そのまま打てば置き換わる）
  let selectOnUp = false;
  num.addEventListener('pointerdown', () => { selectOnUp = document.activeElement !== num; });
  num.addEventListener('mouseup', e => { if (selectOnUp) { e.preventDefault(); selectOnUp = false; } });
  num.addEventListener('focus', () => num.select());
  num.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); num.blur(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); num.dataset.cancel = '1'; num.blur(); }
  });
  num.addEventListener('blur', () => {
    if (num.dataset.cancel) { delete num.dataset.cancel; say(''); paint(shown()); return; }   // Esc: 打つ前に戻し、前の一言も消す
    const raw = num.value.trim();
    if (raw === '') { say(''); commit(null); return; }                      // 空 → 選んでいない形（既定・自動）
    const n = parse(raw);
    if (!Number.isFinite(n)) { say(messages.invalid?.(bounds()) ?? ''); paint(shown()); return; }   // 数でない → 決めずに戻す
    const v = clamp(n);
    const note = v !== n ? messages.clamped?.({ ...bounds(), value: format(v) }) ?? '' : '';
    say(note);
    commit(v, note);
  });

  return {
    el: root,
    set(next) { value = isInt(next) ? next : null; say(''); paint(shown()); },
    setRange(nextMin, nextMax, nextTicks = ticks, nextStart = startValue) {
      min = nextMin; max = nextMax; ticks = nextTicks; startValue = nextStart;
      build();
      paint(shown());
    },
    setMessage: say,
    value: () => value,
  };
}

const isInt = v => Number.isInteger(v) && v > 0;

/** 5000 → 5k、1000000 → 1M、187500 → 187.5k、それ以外の端数は 3 桁区切り */
export function formatTokens(n) {
  if (n >= 1e6 && n % 1e5 === 0) return `${n / 1e6}M`;
  if (n % 1000 === 0) return `${n / 1000}k`;
  if (n % 100 === 0) return `${(n / 1000).toFixed(1)}k`;
  return n.toLocaleString('en-US');
}

/** 200000・200,000・200k・0.2M を整数にする（, _ 空白は無視）。整数にならなければ NaN */
export function parseTokens(text) {
  const m = /^(\d+(?:\.\d+)?)([kKmM]?)$/.exec(String(text).replace(/[,_\s]/g, ''));
  if (!m) return NaN;
  const n = Number(m[1]) * (m[2] ? (/k/i.test(m[2]) ? 1e3 : 1e6) : 1), r = Math.round(n);
  return Math.abs(n - r) < 1e-6 ? r : NaN;
}
