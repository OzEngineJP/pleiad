// チャンネルのボード。スレッドを状態ごとの列、または縦に重ねた節に並べる。
// 中身は web/channels/board-model.mjs の boardGroups（channels.threads の行だけ。本文は読まない）。メニューと書き込みは呼ぶ側（web/channels/feed.mjs）。
// 掴んで別の状態へ置くと状態が変わる: マウスは 4px 動かすと持ち上がり、指は 350ms 押したままで持ち上がる（その前に 8px 動けばスクロール）。
//   掴んでいる間、元のカードは場所を残したまま消え、行き先には置く場所が開く。置くと元の場所が --dur で閉じる。Esc で取りやめる。
//   列・節の端 56px に寄せると、その向きへ流れる。
// アーカイブはいつも畳んで始め、覚えない。縦の一覧の節の開閉は呼ぶ側が名前で覚える（fold）。
// 列の頭のアイコン（状態だけ。列で並べた広い画面だけ）を押すと、その状態のアイコンの窓（呼ぶ側）。
// 頭の ＋ でその状態に新しいスレッドを書く。入力欄はボードの下（呼ぶ側）で、ここは行き先の先頭に置き場（draft）と送ったカード（pending）を出すだけ。
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { t } from '../../i18n.mjs';
import { archiveIcon, chevRightIcon, moreIcon, plusIcon, TERMINAL_PATHS } from '../../icons.mjs';
import { reducedMotion, switchTiming } from '../../motion.mjs';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';
import { Existing, StatusIcon } from './ThreadFoot';

/**
 * カード・畳んだ節の見出しの印。脇のスレッドの行・チャンネルの行と同じ DOM の部品（web/side.mjs の threadMarkNodes・groupMarkNodes）を
 * 呼ぶ側が作って渡す（あなた待ちの ◆・弧・衛星・注意の三角・青い丸）。同じ状態の間は同じ節を渡す（弧の動きを描き直しで始め直さない）
 */
export type BoardCard = { threadId: string; title: string; cwd: string; count: number; unread: boolean; marks: Element[]; at: number };
export type BoardGroup = { id: string; name: string; icon?: string; kind: 'none' | 'status' | 'archive'; total: number; hasMore?: boolean; page?: number; cards: BoardCard[]; marks: Element[] };
export type ChannelBoardProps = {
  groups: BoardGroup[];
  layout: 'cols' | 'list';
  narrow: boolean;
  /** 開いているスレッド（選んだ面にする） */
  selected: string | null;
  /** 縦の一覧で畳んでいる節の名前（'' は状態なし） */
  fold: string[];
  writable: boolean;
  when: (at: number) => string;
  onOpen: (threadId: string) => void;
  onCardMenu: (threadId: string, button: HTMLElement) => void;
  onGroupMenu: (group: BoardGroup, button: HTMLElement) => void;
  /** 列の頭のアイコン: その状態のアイコンの窓を開く（呼ぶ側。開いている間は button の aria-expanded を true にする） */
  onIcon: (group: BoardGroup, button: HTMLElement) => void;
  onAdd: (button: HTMLElement) => void;
  onMove: (threadId: string, statusId: string) => void;
  onFold: (name: string, folded: boolean) => void;
  /** 頭の ＋: その状態に新しいスレッドを書く（入力欄はボードの下。呼ぶ側が開く） */
  onNew: (group: BoardGroup, button: HTMLElement) => void;
  /** 列・節の末尾が見えた。続きがあれば呼ぶ側がその状態の次の頁を読む */
  onNeedMore?: (group: BoardGroup) => void;
  /** 書いている行き先（列・節の id）と、入力欄の 1 行目。送るたびに seq が進む。送った後の空の置き場は出さず、書き始めると開く。閉じていれば null */
  draft: BoardDraft | null;
  /** 送ってまだ行が届いていないスレッド。行き先の先頭に、時刻の代わりに回る印を付けて出す */
  pending: BoardPending[];
  /** 閉じたときにフォーカスを戻す ＋（列・節の id）。seq が進むたびに 1 度だけ戻す */
  focusNew?: { group: string; seq: number } | null;
};
export type BoardDraft = { group: string; text: string; seq: number };
export type BoardPending = { key: string; group: string; title: string };

const LIFT_PX = 4;
const TOUCH_SLOP_PX = 8;
const LONG_PRESS_MS = 350;
const EDGE_PX = 56;
const EDGE_STEP_PX = 14;
const REVEAL_TOP_PX = 4;
const REVEAL_SIDE_PX = 20;
const TERMINAL = TERMINAL_PATHS.map((d) => `<path d="${d}"/>`).join('');

type Drag = { threadId: string; from: string; index: number; at: number; width: number; height: number; dx: number; dy: number; card: BoardCard };
type Closing = { group: string; index: number; height: number; key: number };

const baseName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
const groupName = (g: BoardGroup) => g.kind === 'none' ? t('session.status.none') : g.kind === 'archive' ? t('channels:board.archive') : g.name;

function keep(map: Map<string, HTMLElement>, id: string, node: HTMLElement | null): void {
  if (node) map.set(id, node); else map.delete(id);
}

function Marks({ marks }: { marks: Element[] }) {
  if (!marks?.length) return null;
  return <span className="bd-mk">{marks.map((node, i) => <Existing key={i} node={node} />)}</span>;
}

function GroupIcon({ group }: { group: BoardGroup }) {
  if (group.kind === 'archive') return <Glyph markup={archiveIcon} className="bd-ic" />;
  if (group.kind === 'none') return null;
  return <StatusIcon icon={group.icon} />;
}

/** ghost: 掴んで動かしている写し。印の節はカードの側に 1 つしか無いので出さない */
function CardBody({ card, when, ghost = false }: { card: BoardCard; when: (at: number) => string; ghost?: boolean }) {
  return <>
    <div className="bd-t">{card.title}</div>
    <div className="bd-meta">
      {card.cwd && <span className="bd-cwd" title={card.cwd}><Glyph markup={TERMINAL} />{baseName(card.cwd)}</span>}
      <span className="bd-grow" />
      {card.count > 0 && <span className="bd-n" title={t('channels:feed.replies', { count: card.count })}>💬 {card.count}</span>}
      {!ghost && <Marks marks={card.marks} />}
      <span className="bd-when">{when(card.at)}</span>
    </div>
  </>;
}

/** 行き先の置く場所。掴んだときから高さ 0 で置いておき、重なると開く（開く動きを CSS の移り変わりで見せるため） */
function OpenSlot({ open, height }: { open: boolean; height: number }) {
  return <div className={open ? 'bd-slot open' : 'bd-slot'} style={{ height: open ? height : 0 }} aria-hidden="true" />;
}

/** 置いた後の元の場所。測った高さで描いてから 0 へ閉じ、閉じ終えたら消す */
function ClosingSlot({ height, onDone }: { height: number; onDone: () => void }) {
  const node = useRef<HTMLDivElement>(null);
  const [shut, setShut] = useState(false);
  useLayoutEffect(() => {
    void node.current?.offsetHeight;   // 閉じる前の高さを一度確定させる（でないと移り変わりが起きない）
    const frame = requestAnimationFrame(() => setShut(true));
    const timer = setTimeout(onDone, switchTiming('dur').duration);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, []);
  return <div ref={node} className={shut ? 'bd-slot closing shut' : 'bd-slot closing'} style={{ height: shut ? 0 : height }} aria-hidden="true" />;
}

/** 書いている間の置き場。高さ 0 で描いてから次の描画で開き（開く動きを CSS の移り変わりで見せるため）、1 行目を弱い字で出す */
function DraftSlot({ text, row }: { text: string; row: boolean }) {
  const node = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    void node.current?.offsetHeight;   // 開く前の高さ 0 を一度確定させる
    const frame = requestAnimationFrame(() => setOpen(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return <div ref={node} className={['bd-draft', open ? 'open' : '', text ? 'filled' : ''].filter(Boolean).join(' ')} aria-hidden="true">
    <div className="bd-draft-in"><div className={row ? 'bd-card ghost row' : 'bd-card ghost'}><div className="bd-t">{text}</div></div></div>
  </div>;
}

/** 閉じた置き場（× ・Esc・別の行き先）。開いた形で描いてから 0 へ閉じ、閉じ終えたら消す */
function LeavingSlot({ text, row, onDone }: { text: string; row: boolean; onDone: () => void }) {
  const node = useRef<HTMLDivElement>(null);
  const [shut, setShut] = useState(false);
  useLayoutEffect(() => {
    void node.current?.offsetHeight;
    const frame = requestAnimationFrame(() => setShut(true));
    const timer = setTimeout(onDone, switchTiming('dur').duration);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, []);
  return <div ref={node} className={['bd-draft', shut ? '' : 'open', text ? 'filled' : ''].filter(Boolean).join(' ')} aria-hidden="true">
    <div className="bd-draft-in"><div className={row ? 'bd-card ghost row' : 'bd-card ghost'}><div className="bd-t">{text}</div></div></div>
  </div>;
}

/** 送ったスレッド。行が届くまで、時刻の場所に回る印（150ms 後に出す。すぐ届けば出ない） */
function PendingCard({ title, row }: { title: string; row: boolean }) {
  return <div className="bd-draft open done"><div className="bd-draft-in">
    <div className={row ? 'bd-card pend row' : 'bd-card pend'} aria-busy="true">
      <div className="bd-t">{title}</div>
      <div className="bd-meta"><span className="bd-grow" /><span className="bd-pend" role="img" aria-label={t('chat.delivery.sending')}>
        <svg className="arc" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2a6 6 0 1 1-6 6" /></svg></span></div>
    </div>
  </div></div>;
}

export function ChannelBoard(props: ChannelBoardProps) {
  const { groups, layout, narrow, selected, fold, writable, when, draft, pending } = props;
  const latest = useRef(props);
  latest.current = props;
  const wrap = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const blockClick = useRef(false);
  const stop = useRef<(() => void) | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [closing, setClosing] = useState<Closing | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [leaving, setLeaving] = useState<(BoardDraft & { key: number }) | null>(null);
  const lastDraft = useRef<BoardDraft | null>(draft);
  // 行き先の列・節とその中身（置き場を見せるときに流す先）
  const groupEls = useRef(new Map<string, HTMLElement>());
  const bodyEls = useRef(new Map<string, HTMLElement>());
  const newEls = useRef(new Map<string, HTMLElement>());

  useEffect(() => () => stop.current?.(), []);
  // 置き場を閉じた・別の行き先へ移した: 元の置き場を閉じる動きで消す（送った後は送ったカードが場所を継ぐので閉じない）
  const draftGroup = draft?.group ?? null;
  useLayoutEffect(() => {
    const was = lastDraft.current;
    lastDraft.current = draft;
    if (!was || was.group === draftGroup || reducedMotion()) return;
    setLeaving({ ...was, key: performance.now() });
  });
  // 行き先を見せる: 縦の一覧は節の頭を上に、列はその列の先頭へ戻し、横に隠れていれば 20px の余白を付けて見せる
  useLayoutEffect(() => {
    const box = pane.current;
    const sec = draftGroup === null ? null : groupEls.current.get(draftGroup);
    if (!box || !sec || draftGroup === null) return;
    const behavior: ScrollBehavior = reducedMotion() ? 'auto' : 'smooth';
    const pr = box.getBoundingClientRect(), sr = sec.getBoundingClientRect();
    if (layout === 'list') { box.scrollTo({ top: Math.max(0, box.scrollTop + sr.top - pr.top - REVEAL_TOP_PX), behavior }); return; }
    bodyEls.current.get(draftGroup)?.scrollTo({ top: 0, behavior });
    if (sr.left - REVEAL_SIDE_PX < pr.left) box.scrollTo({ left: box.scrollLeft + sr.left - pr.left - REVEAL_SIDE_PX, behavior });
    else if (sr.right + REVEAL_SIDE_PX > pr.right) box.scrollTo({ left: box.scrollLeft + sr.right - pr.right + REVEAL_SIDE_PX, behavior });
  }, [draftGroup, draft?.seq, layout]);
  // 閉じた（× ・Esc）: 行き先の ＋ へフォーカスを戻す
  const focusNew = props.focusNew;
  useLayoutEffect(() => {
    if (focusNew) newEls.current.get(focusNew.group)?.focus({ preventScroll: true });
  }, [focusNew?.seq]);
  // 影は畳む・置く場所を測る深さの外（.bd-wrap の中の絶対位置）。デッキが container-type を持つので fixed は使わない
  const placeGhost = () => {
    const box = wrap.current?.getBoundingClientRect();
    if (!ghost.current || !box || !drag) return;
    ghost.current.style.transform = `translate(${pointer.current.x - box.left - drag.dx}px, ${pointer.current.y - box.top - drag.dy}px)`;
  };
  useLayoutEffect(placeGhost, [drag]);

  const groupAt = (x: number, y: number) => {
    const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-board-group]');
    return hit && wrap.current?.contains(hit) ? hit.dataset.boardGroup ?? null : null;
  };

  function press(event: ReactPointerEvent<HTMLDivElement>, card: BoardCard, group: BoardGroup, index: number) {
    if (!writable || event.button !== 0 || (event.target as Element).closest('.bd-more')) return;
    stop.current?.();
    const node = event.currentTarget;
    const pid = event.pointerId;
    const startX = event.clientX, startY = event.clientY;
    const touch = event.pointerType === 'touch';
    pointer.current = { x: startX, y: startY };
    let held: Drag | null = null;
    let target: string | null = null;
    let frame = 0;
    let timer = 0;

    const aim = () => {
      if (!held) return;
      const box = wrap.current?.getBoundingClientRect();
      if (ghost.current && box) ghost.current.style.transform = `translate(${pointer.current.x - box.left - held.dx}px, ${pointer.current.y - box.top - held.dy}px)`;
      const hit = groupAt(pointer.current.x, pointer.current.y);
      const next = hit === held.from ? null : hit;
      if (next !== target) { target = next; setOver(next); }
    };
    const edge = (box: HTMLElement) => {
      const r = box.getBoundingClientRect();
      const { x, y } = pointer.current;
      const step = (gap: number) => Math.ceil(EDGE_STEP_PX * (1 - Math.max(0, gap) / EDGE_PX));
      if (box.scrollWidth > box.clientWidth) {
        if (x < r.left + EDGE_PX) box.scrollLeft -= step(x - r.left);
        else if (x > r.right - EDGE_PX) box.scrollLeft += step(r.right - x);
      }
      if (box.scrollHeight > box.clientHeight) {
        if (y < r.top + EDGE_PX) box.scrollTop -= step(y - r.top);
        else if (y > r.bottom - EDGE_PX) box.scrollTop += step(r.bottom - y);
      }
    };
    const flow = () => {
      if (pane.current) edge(pane.current);
      const body = document.elementFromPoint(pointer.current.x, pointer.current.y)?.closest<HTMLElement>('.bd-col-body');
      if (body && wrap.current?.contains(body)) edge(body);
      aim();
      frame = requestAnimationFrame(flow);
    };
    const lift = () => {
      timer = 0;
      const r = node.getBoundingClientRect();
      held = { threadId: card.threadId, from: group.id, index, at: card.at, width: r.width, height: r.height, dx: startX - r.left, dy: startY - r.top, card };
      blockClick.current = true;
      setDrag(held);
      frame = requestAnimationFrame(flow);
    };
    const end = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('touchmove', still);
      window.removeEventListener('contextmenu', quiet, true);
      stop.current = null;
      if (held) {
        held = null;
        setDrag(null);
        setOver(null);
        setTimeout(() => { blockClick.current = false; });
      }
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pid) return;
      pointer.current = { x: e.clientX, y: e.clientY };
      if (held) return;
      const moved = Math.hypot(e.clientX - startX, e.clientY - startY);
      if (touch) { if (moved > TOUCH_SLOP_PX) end(); return; }
      if (moved > LIFT_PX) lift();
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pid) return;
      const was = held;
      const to = was ? groupAt(e.clientX, e.clientY) : null;
      end();
      if (!was || to === null || to === was.from) return;
      if (!reducedMotion()) setClosing({ group: was.from, index: was.index, height: was.height, key: performance.now() });
      latest.current.onMove(was.threadId, to);
    };
    const key = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape' && held) { e.preventDefault(); e.stopPropagation(); end(); } };
    // 持ち上げた指でページが流れないように（持ち上げる前は流れてよい）
    const still = (e: TouchEvent) => { if (held && e.cancelable) e.preventDefault(); };
    const quiet = (e: Event) => { if (held || timer) e.preventDefault(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', end);
    window.addEventListener('keydown', key, true);
    window.addEventListener('touchmove', still, { passive: false });
    window.addEventListener('contextmenu', quiet, true);
    if (touch) timer = window.setTimeout(lift, LONG_PRESS_MS);
    stop.current = end;
  }

  const open = (threadId: string) => { if (!blockClick.current) latest.current.onOpen(threadId); };
  const openKey = (event: KeyboardEvent<HTMLDivElement>, threadId: string) => {
    if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    latest.current.onOpen(threadId);
  };

  function cards(group: BoardGroup) {
    const list = group.cards.map((card, index) => <div key={card.threadId} data-thread={card.threadId} tabIndex={0} aria-label={card.title}
      className={['bd-card', layout === 'list' ? 'row' : '', card.unread ? 'unread' : '', card.threadId === selected ? 'sel' : '',
        drag?.threadId === card.threadId ? 'lifted' : ''].filter(Boolean).join(' ')}
      onClick={() => open(card.threadId)} onKeyDown={(e) => openKey(e, card.threadId)}
      onPointerDown={(e) => press(e, card, group, index)}>
      <CardBody card={card} when={when} />
      <Button className="bd-more" aria-label={t('channels:feed.more')} title={t('channels:feed.more')} aria-haspopup="menu" aria-expanded="false"
        onClick={(e) => { e.stopPropagation(); latest.current.onCardMenu(card.threadId, e.currentTarget); }}><Glyph markup={moreIcon} /></Button>
    </div>);
    if (closing?.group === group.id) {
      list.splice(Math.min(closing.index, list.length), 0, <ClosingSlot key={`closing-${closing.key}`} height={closing.height} onDone={() => setClosing(null)} />);
    }
    if (drag && drag.from !== group.id) {
      const at = group.cards.findIndex((c) => c.at < drag.at);
      list.splice(at < 0 ? list.length : at, 0, <OpenSlot key="slot" open={over === group.id} height={drag.height} />);
    }
    // 先頭: 書いている置き場、その下に送ってまだ届いていないスレッド（新しい順）
    const row = layout === 'list';
    const head = pending.filter((p) => p.group === group.id).reverse()
      .map((p) => <PendingCard key={`pend-${p.key}`} title={p.title} row={row} />);
    const draftHere = draft && draft.group === group.id && (draft.text || draft.seq === 0) ? draft : null;
    if (draftHere) head.unshift(<DraftSlot key={`draft-${draftHere.seq}`} text={draftHere.text} row={row} />);
    if (leaving?.group === group.id) {
      head.unshift(<LeavingSlot key={`leaving-${leaving.key}`} text={leaving.text} row={row} onDone={() => setLeaving(null)} />);
    }
    return [...head, ...list];
  }

  const menuButton = (group: BoardGroup) => writable && group.kind === 'status'
    ? <Button className="bd-ib" aria-label={t('channels:board.groupMenu', { name: group.name })} title={t('channels:board.groupMenu', { name: group.name })}
      aria-haspopup="menu" aria-expanded="false" onClick={(e) => { e.stopPropagation(); latest.current.onGroupMenu(group, e.currentTarget); }}><Glyph markup={moreIcon} /></Button>
    : null;
  // 頭の右端の ＋（いつも出す）。行き先になっている間は押した形（aria-expanded）
  const newButton = (group: BoardGroup) => writable && group.kind !== 'archive'
    ? <Button ref={(n) => keep(newEls.current, group.id, n)} className="bd-ib bd-new" aria-label={t('channels:board.newThread', { name: groupName(group) })} title={t('channels:board.newThreadTitle')}
      aria-controls="chFeedComposer" aria-expanded={draft?.group === group.id ? 'true' : 'false'}
      onClick={(e) => { e.stopPropagation(); latest.current.onNew(group, e.currentTarget); }}><Glyph markup={plusIcon} /></Button>
    : null;
  const countOf = (group: BoardGroup) => (group.total ?? group.cards.length) + pending.filter((p) => p.group === group.id).length;
  /** 末尾が見えている列・節の続きを読む。描き直しのたびに見るので、短くてスクロールできない列でも続きへ進む */
  function checkMore() {
    const current = latest.current;
    const box = pane.current;
    if (!box || !current.onNeedMore) return;
    const pr = box.getBoundingClientRect();
    for (const group of current.groups) {
      if (!group.hasMore) continue;
      const folded = current.layout === 'list'
        ? (group.kind === 'archive' ? !archiveOpen : current.fold.includes(group.name))
        : group.kind === 'archive' && !archiveOpen;
      if (folded) continue;
      const body = bodyEls.current.get(group.id);
      if (!body) continue;
      if (current.layout === 'list') {
        if (body.getBoundingClientRect().bottom <= pr.bottom + 80) current.onNeedMore(group);
      } else if (body.scrollHeight - body.scrollTop - body.clientHeight < 80) current.onNeedMore(group);
    }
  }
  useLayoutEffect(checkMore);
  const acts = (group: BoardGroup) => writable && group.kind !== 'archive'
    ? <span className="bd-acts">{menuButton(group)}{newButton(group)}</span> : null;

  // 列の頭のアイコン（状態だけ）。押すとアイコンの窓。縦の一覧と狭い画面ではアイコンが畳む印を兼ねるので押せず、⋮ から開く
  const iconOf = (group: BoardGroup) => writable && group.kind === 'status' && !narrow
    ? <Button className="bd-icb" aria-label={t('channels:board.changeIconOf', { name: group.name })} title={t('channels:board.changeIcon')}
      aria-haspopup="dialog" aria-expanded="false" onClick={(e) => { e.stopPropagation(); latest.current.onIcon(group, e.currentTarget); }}>
      <GroupIcon group={group} /></Button>
    : <GroupIcon group={group} />;

  function column(group: BoardGroup) {
    const folded = group.kind === 'archive' && !archiveOpen;
    const name = groupName(group);
    const cls = ['bd-col', group.kind, folded ? 'folded' : '', over === group.id ? 'over' : ''].filter(Boolean).join(' ');
    return <section key={group.id || 'none'} ref={(n) => keep(groupEls.current, group.id, n)} className={cls} data-board-group={group.id} aria-label={name}>
      {group.kind === 'archive'
        ? <Button className="bd-col-head" aria-expanded={!folded} onClick={() => setArchiveOpen(!archiveOpen)}>
          <GroupIcon group={group} /><span className="bd-nm">{name}</span><span className="bd-count">{countOf(group)}</span></Button>
        : <div className="bd-col-head">
          {iconOf(group)}<span className={group.kind === 'none' ? 'bd-nm none' : 'bd-nm'}>{name}</span>
          <span className="bd-count">{countOf(group)}</span><span className="bd-grow" />{acts(group)}
        </div>}
      {!folded && <div className="bd-col-body" ref={(n) => keep(bodyEls.current, group.id, n)} onScroll={checkMore}>{cards(group)}</div>}
    </section>;
  }

  function section(group: BoardGroup) {
    const folded = group.kind === 'archive' ? !archiveOpen : fold.includes(group.name);
    const name = groupName(group);
    const toggle = () => group.kind === 'archive' ? setArchiveOpen(!archiveOpen) : latest.current.onFold(group.name, !folded);
    const cls = ['bd-sec', group.kind, over === group.id ? 'over' : ''].filter(Boolean).join(' ');
    return <section key={group.id || 'none'} ref={(n) => keep(groupEls.current, group.id, n)} className={cls} data-board-group={group.id} aria-label={name}>
      <div className="bd-sec-head">
        <Button className="bd-disc" aria-expanded={!folded} onClick={toggle}>
          <span className="bd-disc-mark"><span className="bd-glyph"><GroupIcon group={group} /></span><Glyph markup={chevRightIcon} className="bd-chev" /></span>
          <span className={group.kind === 'status' ? 'bd-nm' : 'bd-nm none'}>{name}</span>
          <span className="bd-count">{countOf(group)}</span>
          {folded && <Marks marks={group.marks} />}
        </Button>
        {acts(group)}
      </div>
      {!folded && <div className="bd-sec-body" ref={(n) => keep(bodyEls.current, group.id, n)}>{cards(group)}</div>}
    </section>;
  }

  const addLabel = t('channels:board.addStatus');
  return <div ref={wrap} className={['bd-wrap', drag ? 'dragging' : ''].filter(Boolean).join(' ')}>
    <div ref={pane} className={layout === 'list' ? 'bd-list' : 'bd-cols'} data-narrow={narrow ? 'true' : undefined} aria-label={t('channels:board.label')} role="region" onScroll={checkMore}>
      {groups.map((g) => layout === 'list' ? section(g) : column(g))}
      {writable && (layout === 'list'
        ? <Button className="bd-add" onClick={(e) => latest.current.onAdd(e.currentTarget)}><Glyph markup={plusIcon} />{addLabel}</Button>
        : <div className="bd-col add"><Button className="bd-add" aria-label={addLabel} title={addLabel}
          onClick={(e) => latest.current.onAdd(e.currentTarget)}><Glyph markup={plusIcon} /></Button></div>)}
    </div>
    {drag && <div ref={ghost} className={layout === 'list' && !narrow ? 'bd-card bd-ghost row' : 'bd-card bd-ghost'} style={{ width: drag.width }} aria-hidden="true">
      <CardBody card={drag.card} when={when} ghost />
    </div>}
  </div>;
}
