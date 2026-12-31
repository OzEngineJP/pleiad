// 入力欄の上の「あなた待ち」（承認済みのモック temporary/mockups/waiting-for-you）。
// - 帯: 入力欄の上の段（.context-strip）の左の札「◆ あなた待ちが N 件あります ⌄」。N は今開いている会話・スレッドの待ちだけ。
//   この場所に待ちが無ければ札ごと出さない（段は足さない）。ほかの場所の待ちは左のメニューの「通知」の ◆ と通知の画面の「あなた待ち」で見る
// - 一覧: 札を押すと、@ の候補と同じ浮く層（body）・同じ面に開く。この場所の待ちだけで、見出しは付けない。行は通知の画面の行と同じ題・場所・時刻
//   行を押す … 文字の質問は PC ではこの入力欄へリンクを入れ、スマホでは詳細を開く。承認・フォームはカードへ移る
//   右の「詳細を見る」（文字の質問）／「回答する」（承認・フォーム）
//   開いている間に決着した行は ◇ と決着の言葉を出してから畳む。@ の候補・/ の候補とは同時に開かない（モックの s06）
// - 詳細: PC は入力欄の右上に浮く小窓、スマホは上から下りるシート。✕（か Esc）を押すまで消えない。
//   「答えずに外す」・「返信を書く」（リンクがもう入っていれば出さない）・「OK と返す」。決着したら ◇ 決着の言葉を出してから閉じる
// 操作と元のデータは web/ui/composer/waits-hub.mjs（元はサーバーの開いた待ちの一覧 uiStore.openWaits）。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';
import type { MountRoot } from '../entry';
import { flushSync } from 'react-dom';
import { t } from '../../i18n.mjs';
import { notify } from '../../file-actions.mjs';
import { relTime } from '../../dom.mjs';
import { whenText } from '../../message-refs.mjs';
import { describeNotification } from '../../notification-inbox.mjs';
import { OverlayPortal } from '../components/Popover';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';
import { DialogPanel } from '../components/Dialog';
import { plainHost } from '../channels/ChannelComposer';
import { useShownMotion, useShownMotionOf } from '../components/useShownMotion';
import { RefAvatar, RefFullText, useMessageRef } from '../history/MessageRefs';
import {
  readWaitTodo,
  answer, closeDetail, deferDismiss, dismiss, UNDO_MS, quickReply, goCard, linkedIn, openDetail, registerWaitsHost, subscribeWaits, titleOf, waitsAt, waitsSnapshot,
} from './waits-hub.mjs';
import './waits.css';

type Row = Record<string, any> & { id: string; at: number; wait: { ask: 'approval' | 'form' | 'text'; place: { kind: string; id: string }; askedIn?: string } };
type Host = { place: () => string | null; input: HTMLTextAreaElement; form: HTMLElement; visible: () => boolean };
type Snapshot = { pending: Set<string>; sending: Set<string>; items: Row[]; outcomes: Record<string, string>; loaded: boolean; detail: null | { id: string | null; host: Host; row: Row | null; href: string | null; todoRev?: number } };

const CHEV_UP = '<path d="M6 15l6-6 6 6"/>';
const GO = '<path d="M7 17L17 7M8 7h9v9"/>';
const X_PATH = '<path d="M6 6l12 12M18 6L6 18"/>';

/** 一覧の幅の上限（モックの min(440px, 帯の幅)） */
const LIST_MAX_W = 440;
/** 一覧・候補と帯の間 */
const LIST_GAP = 6;
/** 詳細の小窓の幅の上限（モックの min(520px, …)） */
const DETAIL_MAX_W = 520;
/** 詳細の小窓と入力欄の間 */
const DETAIL_GAP = 4;
/** 詳細の小窓の上に空けておく高さ（会話の頭が隠れきらないように） */
const DETAIL_TOP_ROOM = 64;
/** スマホのシートの下と入力欄の間 */
const SHEET_GAP = 12;
/** スマホ（上から下りるシート）にする幅 */
const PHONE = '(max-width:480px)';
/** 決着した行に ◇ と決着の言葉を出しておく時間（モックの 900ms） */
const LEAVE_SHOW_MS = 900;
/** 行を畳む動き（--dur と同じ長さ。畳みは CSS の grid-template-rows） */
const LEAVE_FOLD_MS = 260;
/** 詳細に ◇ 決着の言葉を出してから閉じるまで（モックの 1100ms） */
const DETAIL_DONE_MS = 1100;

const tr = (key: string, params?: Record<string, unknown>) => String(t(key, params));
// i18n-dynamic: inbox.waits.outcome.
const outcomeText = (outcome: string | undefined) => tr(`inbox.waits.outcome.${outcome && ['answered', 'approved', 'rejected', 'dismissed', 'cancelled'].includes(outcome) ? outcome : 'answered'}`);

function describe(row: Row) {
  const d = describeNotification(row as any, tr, titleOf);
  return { line: d.line || '', place: d.place || '' };
}

function useWaits() {
  return useSyncExternalStore(subscribeWaits, waitsSnapshot) as Snapshot;
}

/** 浮く面の位置（fixed）。anchor の大きさ・画面の大きさ・巻き取りが変わったら測り直す */
function useFrame(anchor: HTMLElement | null, open: boolean, measure: (r: DOMRect) => CSSProperties) {
  const [frame, setFrame] = useState<CSSProperties>({});
  const latest = useRef(measure);
  latest.current = measure;
  useLayoutEffect(() => {
    if (!open || !anchor) return;
    const update = () => setFrame((prev) => {
      const next = latest.current(anchor.getBoundingClientRect());
      return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
    });
    update();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    observer?.observe(anchor);
    window.addEventListener('resize', update);
    document.addEventListener('scroll', update, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
      document.removeEventListener('scroll', update, true);
    };
  }, [anchor, open]);
  return frame;
}

function usePhone() {
  const query = useMemo(() => window.matchMedia?.(PHONE) ?? null, []);
  return useSyncExternalStore(
    (fn) => { query?.addEventListener('change', fn); return () => query?.removeEventListener('change', fn); },
    () => Boolean(query?.matches),
  );
}

// ---------------------------------------------------------------- 帯の札

function Chip({ count, open, listId, onToggle, onOpenFirst, chipRef }: {
  count: number; open: boolean; listId: string; onToggle: () => void; onOpenFirst: () => void; chipRef: RefObject<HTMLButtonElement | null>;
}) {
  // 数が変わったら古い数を上へ送り、新しい数を下から出す。増えたら ◆ を 1 回弾ませる
  const prev = useRef(count);
  const [roll, setRoll] = useState<{ from: number; to: number; grew: boolean; n: number } | null>(null);
  useLayoutEffect(() => {
    if (prev.current !== count && prev.current > 0 && count > 0) setRoll((r) => ({ from: prev.current, to: count, grew: count > prev.current, n: (r?.n ?? 0) + 1 }));
    prev.current = count;
  }, [count]);
  const text = String(t('inbox.waits.chip', { count }));
  const at = text.indexOf(String(count));
  const before = at >= 0 ? text.slice(0, at) : text;
  const after = at >= 0 ? text.slice(at + String(count).length) : '';
  const rolling = roll && roll.to === count;
  return <Button ref={chipRef} className="strip-chip wbar" aria-haspopup="dialog" aria-expanded={open} aria-controls={listId}
    onClick={onToggle}
    onKeyDown={(e) => { if (e.key === 'ArrowUp' && !open) { e.preventDefault(); onOpenFirst(); } }}>
    <span key={rolling && roll.grew ? `p${roll.n}` : 'mk'} className={`mk${rolling && roll.grew ? ' mk-pop' : ''}`} aria-hidden="true">◆</span>
    <span className="wbar-t">{before}{at >= 0 ? <span className="wn">{rolling
      ? <><span key={`o${roll.n}`} className="old" aria-hidden="true">{roll.from}</span><span key={`n${roll.n}`} className="new">{count}</span></>
      : <span>{count}</span>}</span> : null}{after}</span>
    <Glyph markup={CHEV_UP} className="cv" />
  </Button>;
}

// ---------------------------------------------------------------- 一覧

type Leaving = { row: Row; outcome: string; gone: boolean };

const TRASH = '<path d="M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>';
const failed = () => notify(String(t('inbox.waits.failed')));

function WaitRow({ row, phone, remove, leaving, onAnswer, onAct, mainRef }: {
  row: Row; phone: boolean; remove: () => void; leaving?: Leaving; onAnswer: (row: Row) => void; onAct: (row: Row) => void; mainRef: (el: HTMLButtonElement | null) => void;
}) {
  const { line, place } = describe(row);
  const text = row.wait.ask === 'text';
  return <div className={`wrow${leaving ? ' leaving' : ''}${leaving?.gone ? ' gone' : ''}`} data-id={row.id}>
    <div className="wr">
      <Button ref={mainRef} className="wmain" tabIndex={leaving ? -1 : 0} onClick={() => { if (!leaving) onAnswer(row); }}>
        <span className="nk" aria-hidden="true">{leaving ? '◇' : '◆'}</span>
        <span className="nb"><span className="nt">{line}</span><span className="nm">{[place, relTime(row.at)].filter(Boolean).join(' · ')}</span></span>
      </Button>
      {leaving
        ? <span className="ns">{outcomeText(leaving.outcome)}</span>
        : <>
        {phone && text ? null : <Button className="btn wact" onClick={() => onAct(row)}>
          {text ? String(t('inbox.waits.details')) : <>{String(t('inbox.waits.answer'))}<Glyph markup={GO} /></>}
        </Button>}
        {text ? <Button className="btn btn-icon wdel" title={String(t('inbox.waits.dismiss'))} aria-label={String(t('inbox.waits.dismiss'))} onClick={remove}>
          <Glyph markup={TRASH} />
        </Button> : phone ? null : <span className="wsp" />}
        </>}
    </div>
  </div>;
}

/** 開いている間に一覧から消えた行を、◇ 決着の言葉を出してから畳む */
function useLeaving(items: Row[], outcomes: Record<string, string>, open: boolean) {
  const [leaving, setLeaving] = useState<Map<string, Leaving>>(new Map());
  const { pending } = useWaits();
  const prev = useRef<Row[]>(items);
  useEffect(() => {
    const before = prev.current;
    prev.current = items.filter(row => !pending.has(row.id));
    if (!open) { setLeaving((m) => (m.size ? new Map() : m)); return; }
    const now = new Set(items.map((r) => r.id));
    const gone = before.filter((r) => !now.has(r.id));
    if (!gone.length) return;
    setLeaving((m) => {
      const next = new Map(m);
      for (const row of gone) next.set(row.id, { row, outcome: outcomes[row.id] ?? 'answered', gone: false });
      return next;
    });
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (const row of gone) {
      timers.push(setTimeout(() => {
        setLeaving((m) => { const l = m.get(row.id); if (!l) return m; const next = new Map(m); next.set(row.id, { ...l, gone: true }); return next; });
        timers.push(setTimeout(() => setLeaving((m) => { if (!m.has(row.id)) return m; const next = new Map(m); next.delete(row.id); return next; }), LEAVE_FOLD_MS));
      }, LEAVE_SHOW_MS));
    }
    // 次の変化で消さない（閉じたときだけ外す）。タイマーは閉じたら止まらなくても、外した行を探して何もしない
  }, [items, open, pending]);
  return leaving;
}

function WaitsList({ id, open, place, strip, items, outcomes, listRef, mains, onClose, onPick, onDetail }: {
  id: string; open: boolean; place: string | null; strip: HTMLElement; items: Row[]; outcomes: Record<string, string>;
  listRef: RefObject<HTMLDivElement | null>; mains: Map<string, HTMLButtonElement>; onClose: (focusChip: boolean) => void; onPick: (row: Row) => void; onDetail: (row: Row) => void;
}) {
  useShownMotion(open, { kind: 'fast', ref: listRef });
  const frame = useFrame(strip, open, (r) => ({ left: r.left, bottom: window.innerHeight - r.top + LIST_GAP, width: Math.min(LIST_MAX_W, r.width) }));
  // 決着して消えた行は、全部の待ち（items）から消えたものだけ（場所を移って見えなくなった行は決着ではない）
  const leaving = useLeaving(items, outcomes, open);
  const phone = usePhone();
  const { pending, sending } = useWaits();
  const all = items.filter(r => !pending.has(r.id));
  for (const [rid, l] of leaving) if (!items.some((r) => r.id === rid)) all.push(l.row);
  all.sort((a, b) => b.at - a.at);
  const here = waitsAt(all, place) as Row[];
  const remove = (row: Row) => {
    if (row.wait.ask !== 'text' || sending.has(row.id)) return;
    const removal = deferDismiss(row.id, failed);
    if (!removal) return;
    const i = here.indexOf(row);
    const next = here[i + 1] ?? here[i - 1];
    if (next) mains.get(next.id)?.focus({ preventScroll: true });
    notify(String(t('inbox.waits.removed')), { label: String(t('channels:feed.undo')), onClick: removal.undo }, { ms: UNDO_MS, onClose: removal.onClose });
  };
  const rows = (list: Row[]) => list.map((row) => <WaitRow key={row.id} phone={phone} remove={() => remove(row)} row={row} leaving={leaving.get(row.id)}
    mainRef={(el) => { if (el) mains.set(row.id, el); else mains.delete(row.id); }}
    onAnswer={phone && row.wait.ask === 'text' ? onDetail : onPick} onAct={(r) => (r.wait.ask === 'text' ? onDetail(r) : (onClose(false), goCard(r.id)))} />);
  const keydown = (e: ReactKeyboardEvent) => {
    // 見えている順の、決着していない行
    const buttons = here.filter((r) => !leaving.has(r.id)).map((r) => mains.get(r.id)).filter((b): b is HTMLButtonElement => Boolean(b));
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i >= 0 && (e.key === 'Delete' || e.key === 'Backspace')) {
      e.preventDefault();
      const row = here.find(r => mains.get(r.id) === buttons[i]);
      if (row && !e.repeat) remove(row);
    } else if (e.key === 'ArrowDown') { e.preventDefault(); (buttons[i + 1] ?? buttons[0])?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); (buttons[i - 1] ?? buttons[buttons.length - 1])?.focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(true); }
  };
  return <OverlayPortal><DialogPanel id={id} ref={listRef} className="waits-list" aria-label={String(t('inbox.waits.label'))} style={frame} onKeyDown={keydown}>
    <div className="wl-in">{rows(here)}</div>
  </DialogPanel></OverlayPortal>;
}

// ---------------------------------------------------------------- 詳細

function DetailBody({ href, row, outcome, host, onClose }: { href: string | null; row: Row | null; outcome: string | null; host: Host; onClose: () => void }) {
  const { ref, value, failed: refFailed } = useMessageRef(href);
  const bodySessionId = ref?.sessionId ?? row?.target?.sessionId ?? null;
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (document.activeElement?.closest('.waits-list')) closeButton.current?.focus({ preventScroll: true });
  }, []);
  const { sending, detail, items } = useWaits();
  const busy = sending.has(row?.id ?? '');
  const fallback = row && detail?.row === row && host.place() === row.wait.place.id && (!ref || refFailed)
    && items.some(it => it.id === row.id && it.hostId === row.hostId) ? row : null;
  const said = row ? describe(row) : null;
  const who = value?.name ?? row?.actor?.name ?? '';
  const src = row ? [said?.place, relTime(row.at)].filter(Boolean).join(' · ') : [value?.place, value?.at ? whenText(value.at) : ''].filter(Boolean).join(' · ');
  // 「返信を書く」は、この場所の入力欄にリンクがもう入っていれば出さない。打つたびに見直す
  const [linked, setLinked] = useState(() => Boolean(row && linkedIn(host.input, row)));
  useEffect(() => {
    if (!row) return;
    const sync = () => setLinked(Boolean(host.place() === row.wait.place.id && linkedIn(host.input, row)));
    sync();
    host.input.addEventListener('input', sync);
    return () => host.input.removeEventListener('input', sync);
  }, [host, row]);
  return <>
    <div className="wd-h">
      {value ? <RefAvatar value={value} /> : null}
      {who ? <span className="wd-who">{who}</span> : null}
      <span className="wd-src">{src}</span>
      <Button ref={closeButton} className="btn btn-icon wd-x" aria-label={String(t('inbox.waits.close'))} title={String(t('inbox.waits.closeEsc'))} onClick={onClose}>
        <Glyph markup={X_PATH} />
      </Button>
    </div>
    {said ? <div className="wd-t"><span className="mk" aria-hidden="true">{outcome ? '◇' : '◆'}</span><span>{said.line}</span></div> : null}
    <div className="wd-b">{value ? <RefFullText value={value} sessionId={bodySessionId} />
      : fallback ? <WaitTodoBody key={detail?.todoRev} row={fallback} /> : null}</div>
    {row ? <div className="wd-f">
      {outcome
        ? <span className="ns">◇ {outcomeText(outcome)}</span>
        : <>
          <Button className="btn wd-dismiss" disabled={busy} onClick={() => { void dismiss(row.id).catch(failed); }}>{String(t('inbox.waits.dismiss'))}</Button>
          <span className="grow" />
          {linked ? null : <Button className="btn btn-quiet wd-answer" onClick={() => { void answer(row.id); }}>{String(t('inbox.waits.reply'))}</Button>}
          {row.wait.ask === 'text' ? <Button className="btn btn-primary wd-ok" disabled={busy} onClick={() => {
            void quickReply(row.id, String(t('inbox.waits.okText'))).catch(failed);
          }}>{String(t('inbox.waits.ok'))}</Button> : null}
        </>}
    </div> : null}
  </>;
}

function WaitTodoBody({ row }: { row: Row }) {
  const [body, setBody] = useState('');
  useEffect(() => {
    let live = true;
    void readWaitTodo(row).then(text => { if (live) setBody(text); }).catch(() => {});
    return () => { live = false; };
  }, [row]);
  return body ? <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{body}</div> : null;
}

function Detail({ snap, host, strip }: { snap: Snapshot; host: Host; strip: HTMLElement }) {
  const detail = snap.detail && snap.detail.host === host ? snap.detail : null;
  const phone = usePhone();
  const box = useRef<HTMLDivElement>(null);
  useShownMotion(Boolean(detail), { ref: box });
  // 決着したら ◇ 決着の言葉を出し、少し置いてから閉じる
  const [done, setDone] = useState<{ id: string; outcome: string } | null>(null);
  const id = detail?.id ?? null;
  const open = Boolean(id && snap.items.some((r) => r.id === id));
  useEffect(() => {
    if (!id || open || !detail?.row) return;
    setDone({ id, outcome: snap.outcomes[id] ?? 'answered' });
    const timer = setTimeout(() => { if (waitsSnapshot().detail?.id === id) closeDetail(); }, DETAIL_DONE_MS);
    return () => clearTimeout(timer);
  }, [id, open]);
  useEffect(() => { if (!id) setDone(null); }, [id]);
  const frame = useFrame(strip, Boolean(detail), (r) => (phone
    ? { left: 0, right: 0, top: 0, maxHeight: Math.max(0, r.top - SHEET_GAP) }
    : { right: Math.max(0, window.innerWidth - r.right), bottom: window.innerHeight - r.top + DETAIL_GAP, width: Math.min(DETAIL_MAX_W, r.width), maxHeight: Math.max(0, r.top - DETAIL_TOP_ROOM) }));
  // 今見えている詳細の中身（閉じる動きの間も前の中身を出す）
  const last = useRef(detail);
  if (detail) last.current = detail;
  const shown = detail ?? last.current;
  const close = () => { closeDetail(); host.input.focus?.({ preventScroll: true }); };
  const outcome = shown && done?.id === shown.id ? done.outcome : null;
  const label = shown?.row ? describe(shown.row).line : String(t('inbox.waits.details'));
  return <OverlayPortal><DialogPanel ref={box} className={`wd ${phone ? 'top' : 'pop'}${outcome ? ' done' : ''}`} aria-label={label} style={frame}
    onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }}>
    {shown ? <DetailBody key={`${shown.id ?? ''}\n${shown.href ?? ''}`} href={shown.href} row={shown.row} outcome={outcome} host={host} onClose={close} /> : null}
  </DialogPanel></OverlayPortal>;
}

// ---------------------------------------------------------------- まとめ

function WaitsBar({ slot, strip, host, idPrefix, closeSuggest, onShownChange }: {
  slot: HTMLElement; strip: HTMLElement; host: Host; idPrefix: string; closeSuggest: () => void; onShownChange: () => void;
}) {
  const snap = useWaits();
  // 札と一覧は、今開いている会話・スレッドの待ちだけ（場所が替わると hub が描き直させる）
  const place = host.place();
  const items = useMemo(() => (waitsAt(snap.items, place) as Row[]).filter(r => !snap.pending.has(r.id)), [snap.items, snap.pending, place]);
  const count = items.length;
  const [open, setOpen] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const mains = useMemo(() => new Map<string, HTMLButtonElement>(), []);
  const listId = `${idPrefix}-waits`;
  const shown = count > 0;
  useShownMotionOf(slot, shown, { kind: 'fast' });
  useLayoutEffect(() => {
    strip.dataset.waits = shown ? '1' : '';
    onShownChange();
  }, [shown]);
  // 待ちが無くなった・別の会話へ移ったら一覧は閉じる
  useEffect(() => { if (!shown) setOpen(false); }, [shown]);
  useEffect(() => { setOpen(false); }, [place]);

  const close = (focusChip = false) => { setOpen(false); if (focusChip) chip.current?.focus(); };
  const openList = (focusFirst = false) => {
    if (!count) return;
    closeSuggest();
    flushSync(() => setOpen(true));
    if (focusFirst) {
      const first = [...items].sort((a, b) => b.at - a.at)[0];
      if (first) mains.get(first.id)?.focus({ preventScroll: true });
    }
  };
  // 打つと閉じる（@・/ の候補と同じ所に開くので、同時には開かない。候補を閉じても自動では開き直さない）。面の外を押しても閉じる
  useEffect(() => {
    if (!open) return;
    const onInput = () => setOpen(false);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) setOpen(false); };
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (list.current?.contains(target) || chip.current?.contains(target) || (target instanceof Element && target.closest('.file-toast')))) return;
      setOpen(false);
    };
    host.input.addEventListener('input', onInput);
    host.input.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      host.input.removeEventListener('input', onInput);
      host.input.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [open, host]);

  return <>
    <Chip count={count} open={open} listId={listId} chipRef={chip} onToggle={() => (open ? close() : openList())} onOpenFirst={() => openList(true)} />
    <WaitsList id={listId} open={open} place={place} strip={strip} items={snap.items as Row[]} outcomes={snap.outcomes} listRef={list} mains={mains}
      onClose={close} onPick={(row) => { close(); void answer(row.id); }} onDetail={(row) => { close(); openDetail(row.id, host); }} />
    <Detail snap={snap} host={host} strip={strip} />
  </>;
}

export type WaitsBarOptions = {
  /** 入力欄の上の段（.context-strip）。札はその左に入れる */
  strip: HTMLElement;
  /** 入力欄（textarea か、同じ窓口の編集欄 web/md-editor.mjs） */
  input: HTMLTextAreaElement;
  /** 入力欄の form（札の「詳細を見る」が自分の入力欄を探す） */
  form: HTMLElement;
  /** この入力欄の場所（`s/<会話>`・`c/<チャンネル>/<スレッド>`。投稿の入力欄は `c/<チャンネル>/`）。無ければ null */
  place: () => string | null;
  /** 今見えているか（ほかの場所へ移って入力欄を待つとき、見えている入力欄を選ぶ） */
  visible?: () => boolean;
  /** 要素の id の頭（同じ画面に入力欄が並ぶので、重ならないようにする） */
  idPrefix: string;
  /** @・/ の候補を閉じる（一覧を開くとき） */
  closeSuggest?: () => void;
  /** 札が出た・消えた（段ごと出すかを決め直す） */
  onShownChange?: () => void;
};

/** 帯の左に札を入れ、一覧と詳細を浮く層に描く。外すときは destroy */
export function mountWaitsBar(createRoot: MountRoot, { strip, input, form, place, visible, idPrefix, closeSuggest = () => {}, onShownChange = () => {} }: WaitsBarOptions) {
  const slot = plainHost();
  slot.className = 'wbar-slot';
  strip.prepend(slot);
  const host: Host = { place, input, form, visible: visible ?? (() => Boolean(form.isConnected && form.getClientRects().length)) };
  const unregister = registerWaitsHost(host);
  const root = createRoot(slot);
  flushSync(() => root.render(<WaitsBar slot={slot} strip={strip} host={host} idPrefix={idPrefix} closeSuggest={closeSuggest} onShownChange={onShownChange} />));
  return {
    destroy() {
      unregister();
      root.unmount();
      slot.remove();
      delete strip.dataset.waits;
    },
  };
}
