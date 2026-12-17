// プレビューの種類ごとの中身（その 2）: JSON の木・差分・Mermaid の図・動画。
// どれも bodies.tsx の Body から呼ばれ、doc の中に自然な大きさで置くだけ（拡大・移動は Preview）。
// 読めない・描けないときは fallback（ソースの表示）に戻し、理由を知らせる。
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../i18n.mjs';
import { mermaidImage } from '../../md-mermaid.mjs';
import { Button } from '../components/Button';
import { Menu, type MenuItem } from '../components/Menu';
import { sourceTruncated } from '../../file-preview-content.mjs';
import type { BodyProps } from './bodies';
import { PvIcon } from './icons';
import type { OverlayAnchor } from '../components/Popover';

type WithFallback = BodyProps & { fallback: ReactNode };

// ---------- JSON の木 ----------
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
/** 開いた入れ子で一度に描く子の数（あとは「あと N 件」で足す） */
const JSON_CHUNK = 500;
/** 最初に開く子の数の上限（これより多い根は根だけ開く） */
const JSON_FIRST = 40;

const isBranch = (value: Json): value is Json[] | { [key: string]: Json } => value !== null && typeof value === 'object';
const entriesOf = (value: Json[] | { [key: string]: Json }): [string | number, Json][] =>
  Array.isArray(value) ? value.map((item, index) => [index, item]) : Object.entries(value);
const childPath = (path: string, key: string | number) => `${path}/${encodeURIComponent(String(key))}`;

/** 最初の開き方: 根と、根の直下の入れ子 */
function firstOpen(value: Json | undefined): ReadonlySet<string> {
  const open = new Set<string>();
  if (value === undefined || !isBranch(value)) return open;
  open.add('$');
  const rows = entriesOf(value);
  if (rows.length <= JSON_FIRST) for (const [key, child] of rows) if (isBranch(child)) open.add(childPath('$', key));
  return open;
}

export function JsonBody({ file, onReady, onNote, fallback }: WithFallback) {
  const parsed = useMemo(() => {
    try { return { value: JSON.parse(file.text ?? '') as Json }; } catch { return undefined; }
  }, [file.text]);
  const truncated = useMemo(() => sourceTruncated(file.text ?? ''), [file.text]);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => firstOpen(parsed?.value));
  const toggle = useCallback((path: string) => setOpen(previous => {
    const next = new Set(previous);
    if (!next.delete(path)) next.add(path);
    return next;
  }), []);
  useEffect(() => {
    // 原文が 5000 行で切り出されているときは、原文の表示（Source）が出す切り出しの注意をそのまま残す
    if (!parsed && !truncated) onNote(t('preview.json.invalid'));
    onReady();
  }, [parsed, truncated, onReady, onNote]);
  if (!parsed) return <div className="doc-code">{fallback}</div>;
  return <div className="jtree"><JsonNode value={parsed.value} path="$" open={open} toggle={toggle} /></div>;
}

function JsonNode({ name, value, path, open, toggle }: {
  name?: string | number; value: Json; path: string; open: ReadonlySet<string>; toggle: (path: string) => void;
}) {
  const key = name === undefined ? null : <><span className="jk">{typeof name === 'number' ? name : JSON.stringify(name)}</span>: </>;
  if (!isBranch(value)) {
    return <div className="jn leaf">{key}<span className={typeof value === 'string' ? 'js' : 'jv'}>{JSON.stringify(value)}</span></div>;
  }
  const array = Array.isArray(value);
  const [head, tail] = array ? ['[', ']'] : ['{', '}'];
  const rows = entriesOf(value);
  if (!rows.length) return <div className="jn leaf">{key}<span className="jb">{head}{tail}</span></div>;
  const isOpen = open.has(path);
  const all = open.has(`${path}#all`);
  const shown = isOpen ? all ? rows : rows.slice(0, JSON_CHUNK) : [];
  return <div className="jn">
    <Button className="jt" aria-expanded={isOpen} aria-label={t('preview.json.toggle', { name: String(name ?? '$') })}
      onClick={() => toggle(path)}><PvIcon name={isOpen ? 'down' : 'right'} /></Button>
    {key}<span className="jb">{head}</span>
    {isOpen ? <>
      <div className="jkids">
        {shown.map(([childKey, child]) => <JsonNode key={childKey} name={childKey} value={child} path={childPath(path, childKey)}
          open={open} toggle={toggle} />)}
        {shown.length < rows.length && <div className="jn leaf">
          <Button className="jmore" onClick={() => toggle(`${path}#all`)}>{t('preview.json.more', { count: rows.length - shown.length })}</Button>
        </div>}
      </div>
      <span className="jb">{tail}</span>
    </> : <>
      <span className="jc">{array ? t('preview.json.items', { count: rows.length }) : t('preview.json.keys', { count: rows.length })}</span>
      <span className="jb">{tail}</span>
    </>}
  </div>;
}

// ---------- 差分 ----------
export type DiffRow = { t: 'meta' | 'hunk' | 'ctx' | 'del' | 'add'; a?: number; b?: number; s: string };

/** 統一形式（unified diff）を行に分ける。見出し（diff・index・---・+++）と @@ の行は meta・hunk、本文は ctx・del・add */
export function parseDiff(text: string): DiffRow[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  const rows: DiffRow[] = [];
  let a = 0, b = 0, remA = 0, remB = 0;
  for (const line of lines) {
    if (remA > 0 || remB > 0) {
      const sign = line[0];
      if (sign === '\\') { rows.push({ t: 'meta', s: line }); continue; }
      if (sign === '-') { rows.push({ t: 'del', a: a++, s: line.slice(1) }); remA--; continue; }
      if (sign === '+') { rows.push({ t: 'add', b: b++, s: line.slice(1) }); remB--; continue; }
      rows.push({ t: 'ctx', a: a++, b: b++, s: sign === ' ' ? line.slice(1) : line });
      remA--; remB--;
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      a = Number(hunk[1]); b = Number(hunk[3]);
      remA = hunk[2] === undefined ? 1 : Number(hunk[2]);
      remB = hunk[4] === undefined ? 1 : Number(hunk[4]);
      rows.push({ t: 'hunk', s: line });
    } else rows.push({ t: 'meta', s: line });
  }
  return rows;
}

type Pair = { span: DiffRow } | { left?: DiffRow; right?: DiffRow };
/** 左右に並べる: 消した行と足した行の塊を上から順に組にする */
function pairRows(rows: DiffRow[]): Pair[] {
  const pairs: Pair[] = [];
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (row.t === 'meta' || row.t === 'hunk') pairs.push({ span: row });
    else if (row.t === 'ctx') pairs.push({ left: row, right: row });
    else {
      const dels: DiffRow[] = [], adds: DiffRow[] = [];
      while (rows[index]?.t === 'del') dels.push(rows[index++]);
      while (rows[index]?.t === 'add') adds.push(rows[index++]);
      index--;
      for (let k = 0; k < Math.max(dels.length, adds.length); k++) pairs.push({ left: dels[k], right: adds[k] });
    }
  }
  return pairs;
}

const SIGN = { ctx: '', del: '−', add: '+' } as const;

export function DiffBody({ file, view, onReady, onNote }: BodyProps) {
  const rows = useMemo(() => parseDiff(file.text ?? ''), [file.text]);
  const body = rows.some(row => row.t !== 'meta' && row.t !== 'hunk');
  useEffect(() => {
    if (!body) onNote(t('preview.diff.empty'));
    onReady();
  }, [body, onReady, onNote]);
  if (view === 'split') {
    return <>{pairRows(rows).map((pair, index) => 'span' in pair
      ? <div key={index} className={`dr ${pair.span.t}`}><span>{pair.span.s || ' '}</span></div>
      : <DiffSides key={index} left={pair.left} right={pair.right} />)}</>;
  }
  return <>{rows.map((row, index) => row.t === 'meta' || row.t === 'hunk'
    ? <div key={index} className={`dr ${row.t}`}><span>{row.s || ' '}</span></div>
    : <div key={index} className={`dr ${row.t}`}>
      <i>{row.a ?? ''}</i><i>{row.b ?? ''}</i><b>{SIGN[row.t]}</b><span>{row.s || ' '}</span>
    </div>)}</>;
}

function DiffSides({ left, right }: { left?: DiffRow; right?: DiffRow }) {
  const cell = (row: DiffRow | undefined, number: number | undefined) => row
    ? <div className={`dr ${row.t}`}><i>{number ?? ''}</i><span>{row.s || ' '}</span></div>
    : <div className="dr empty" />;
  return <>{cell(left, left?.a)}{cell(right, right?.b)}</>;
}

// ---------- Mermaid の図 ----------
export type MermaidResult = { svg: string; width: number; height: number } | { reason: string };
/** 図を描き始めてから原文を出すまでの待ち。すぐ描ける図で原文を一瞬見せてちらつかせない（web/ui/channels/SendingRow.tsx の SENDING_ROW_DELAY と同じ 400ms） */
export const MERMAID_SOURCE_DELAY_MS = 400;

function mermaidWords(reason: string) {
  if (reason === 'invalid') return t('timeline.md.mermaid.invalid');
  if (reason === 'config') return t('timeline.md.mermaid.config');
  return t('timeline.md.mermaid.unavailable');
}

export function MermaidBody({ file, host, onReady, onNote, picture, fallback }: WithFallback) {
  const [result, setResult] = useState<MermaidResult>();
  // 描き始めてから MERMAID_SOURCE_DELAY_MS たっても描き終わらないときだけ原文を出す
  const [slow, setSlow] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    let active = true;
    setResult(undefined);
    setSlow(false);
    const run = host.mermaid?.(file.text ?? '');
    if (!run) { setResult({ reason: 'unavailable' }); return; }
    const timer = setTimeout(() => { if (active) setSlow(true); }, MERMAID_SOURCE_DELAY_MS);
    run.then(value => { if (active) { clearTimeout(timer); setResult(value); } },
      () => { if (active) { clearTimeout(timer); setResult({ reason: 'unavailable' }); } });
    return () => { active = false; clearTimeout(timer); };
  }, [file.text, host]);
  const picked = result && 'svg' in result ? result : undefined;
  const reason = result && 'reason' in result ? result.reason : undefined;
  useEffect(() => {
    if (!reason) return;
    onNote(mermaidWords(reason));
    onReady();
  }, [reason, onNote, onReady]);
  useEffect(() => {
    if (!picked) return;
    picture.current = async () => image.current ? { source: image.current, crop: { x: 0, y: 0, w: picked.width, h: picked.height } } : undefined;
    return () => { picture.current = undefined; };
  }, [picked, picture]);
  // すぐ描ける図では何も出さずに図へ替える。待ちが長引いたとき（最大 20 秒）と描けないと分かったときは原文を見せる
  if (!picked) return reason || slow || !host.mermaid ? <div className="doc-code">{fallback}</div> : null;
  const { src, width, height } = mermaidImage(picked);
  return <img ref={image} className="pv-img" alt={file.name} src={src} draggable={false} style={{ width, height }}
    onLoad={() => onReady()} onError={() => setResult({ reason: 'unavailable' })} />;
}

// ---------- 動画 ----------
const clock = (seconds: number) => {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const s = String(total % 60).padStart(2, '0');
  const m = Math.floor(total / 60);
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${s}` : `${m}:${s}`;
};
const RATES = [0.5, 1, 1.5, 2];
const SEEK_STEP = 5;
const stopEvent = (event: { stopPropagation: () => void }) => event.stopPropagation();

export function VideoBody({ file, over, media, picture, onReady, onTime, track }: BodyProps) {
  const video = useRef<HTMLVideoElement>(null);
  const [size, setSize] = useState<[number, number]>();
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [rate, setRate] = useState(1);
  const toggle = useCallback(() => {
    const node = video.current;
    if (!node) return;
    if (node.paused) void node.play().catch(() => {}); else node.pause();
  }, []);
  const pause = useCallback(() => video.current?.pause(), []);
  const seek = useCallback((value: number) => {
    const node = video.current;
    if (!node) return;
    node.currentTime = Math.min(Math.max(0, value), node.duration || 0);
    setTime(node.currentTime);
    onTime?.(node.currentTime);
  }, [onTime]);
  const speed = useCallback((value: number) => {
    setRate(value);
    if (video.current) video.current.playbackRate = value;
  }, []);
  useEffect(() => {
    media.current = { toggle, pause, seek };
    return () => { media.current = undefined; };
  }, [media, toggle, pause, seek]);
  useEffect(() => {
    if (!size) return;
    picture.current = async () => video.current ? { source: video.current, crop: { x: 0, y: 0, w: size[0], h: size[1] } } : undefined;
    return () => { picture.current = undefined; };
  }, [size, picture]);
  if (failed) return <p className="pv-fail" role="alert">{t('preview.video.failed')}</p>;
  return <>
    <video ref={video} className="pv-video" src={file.src} preload="metadata" playsInline aria-label={file.name}
      style={size ? { width: size[0], height: size[1] } : undefined}
      onLoadedMetadata={event => {
        const node = event.currentTarget;
        setSize([node.videoWidth || 640, node.videoHeight || 360]);
        setDuration(node.duration || 0);
        onReady();
      }}
      onDurationChange={event => setDuration(event.currentTarget.duration || 0)}
      onTimeUpdate={event => { setTime(event.currentTarget.currentTime); onTime?.(event.currentTarget.currentTime); }}
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
      onError={() => { setFailed(true); onReady(); }} />
    {over && createPortal(<VideoBar playing={playing} time={time} total={duration} rate={rate}
      onToggle={toggle} onSeek={seek} onRate={speed}>{track?.(duration)}</VideoBar>, over)}
  </>;
}

function VideoBar({ playing, time, total, rate, onToggle, onSeek, onRate, children }: {
  playing: boolean; time: number; total: number; rate: number;
  onToggle: () => void; onSeek: (seconds: number) => void; onRate: (rate: number) => void; children?: ReactNode;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ anchor: OverlayAnchor; opener: HTMLElement }>();
  const percent = total ? Math.min(100, Math.max(0, time / total * 100)) : 0;
  const at = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = track.current?.getBoundingClientRect();
    return box && box.width ? Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * total : 0;
  };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const to = event.key === 'ArrowLeft' ? time - SEEK_STEP : event.key === 'ArrowRight' ? time + SEEK_STEP
      : event.key === 'Home' ? 0 : event.key === 'End' ? total : undefined;
    if (to === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    onSeek(to);
  };
  const label = playing ? t('preview.video.pause') : t('preview.video.play');
  const items: MenuItem[] = RATES.map(value => ({ label: `${value}×`, checked: value === rate, radio: true, onClick: () => onRate(value) }));
  // 帯の上の操作は面の移動・書き込みにしない（面の pointerdown に届かせない）
  return <div className="pv-vbar" onPointerDown={stopEvent} onDoubleClick={stopEvent}>
    <Button className="btn btn-icon" aria-label={label} title={t('preview.withKey', { label, key: 'K' })} onClick={onToggle}>
      <PvIcon name={playing ? 'pause' : 'play'} />
    </Button>
    <span className="pv-vt">{clock(time)} / {clock(total)}</span>
    <div ref={track} className="pv-vtrack" role="slider" tabIndex={0} aria-label={t('preview.video.position')}
      aria-valuemin={0} aria-valuemax={Math.round(total)} aria-valuenow={Math.round(time)}
      aria-valuetext={`${clock(time)} / ${clock(total)}`} onKeyDown={onKey}
      onPointerDown={event => {
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        onSeek(at(event));
      }}
      onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) onSeek(at(event)); }}
      onPointerUp={event => event.currentTarget.releasePointerCapture(event.pointerId)}>
      <span className="pv-vfill" style={{ width: `${percent}%` }} />
      <span className="pv-vhead" style={{ left: `${percent}%` }} />
      {children}
    </div>
    <Button className="btn pv-rate" title={t('preview.video.rate')} aria-label={`${t('preview.video.rate')}: ${rate}×`}
      onClick={event => {
        const button = event.currentTarget;
        if (menu) { setMenu(undefined); return; }
        const box = button.getBoundingClientRect();
        setMenu({ opener: button, anchor: { x: box.right, y: box.top - 4, alignRight: true } });
      }}>{rate}×</Button>
    {menu && <Menu label={t('preview.video.rate')} items={items} anchor={menu.anchor} opener={menu.opener}
      onClose={() => setMenu(undefined)} className="pop pv-menu" />}
  </div>;
}
