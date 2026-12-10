// チャンネルのボード（docs/design-system.md「チャンネルのボード」）。スレッドを状態ごとの列、または縦に重ねた節に並べる。
// 中身は web/channels/board-model.mjs の boardGroups（channels.threads の行だけ。本文は読まない）。メニューと書き込みは呼ぶ側（web/channels/feed.mjs）。
// 掴んで別の状態へ置くと状態が変わる: マウスは 4px 動かすと持ち上がり、指は 350ms 押したままで持ち上がる（その前に 8px 動けばスクロール）。
//   掴んでいる間、元のカードは場所を残したまま消え、行き先には置く場所が開く。置くと元の場所が --dur で閉じる。Esc で取りやめる。
//   列・節の端 56px に寄せると、その向きへ流れる。
// アーカイブはいつも畳んで始め、覚えない。縦の一覧の節の開閉は呼ぶ側が名前で覚える（fold）。
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { t } from '../../i18n.mjs';
import { archiveIcon, chevRightIcon, moreIcon, plusIcon, TERMINAL_PATHS } from '../../icons.mjs';
import { reducedMotion, switchTiming } from '../../motion.mjs';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';
import { RunningMark } from '../components/RunningMark';
import { StatusIcon } from './ThreadFoot';

export type BoardMark = '' | 'unread' | 'working' | 'waiting';
export type BoardCard = { threadId: string; title: string; cwd: string; count: number; files: number; unread: boolean; mark: BoardMark; at: number };
export type BoardGroup = { id: string; name: string; icon?: string; kind: 'none' | 'status' | 'archive'; cards: BoardCard[]; mark: BoardMark };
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
  onAdd: (button: HTMLElement) => void;
  onMove: (threadId: string, statusId: string) => void;
  onFold: (name: string, folded: boolean) => void;
};

const LIFT_PX = 4;
const TOUCH_SLOP_PX = 8;
const LONG_PRESS_MS = 350;
const EDGE_PX = 56;
const EDGE_STEP_PX = 14;
const TERMINAL = TERMINAL_PATHS.map((d) => `<path d="${d}"/>`).join('');

type Drag = { threadId: string; from: string; index: number; at: number; width: number; height: number; dx: number; dy: number; card: BoardCard };
type Closing = { group: string; index: number; height: number; key: number };

const baseName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
const groupName = (g: BoardGroup) => g.kind === 'none' ? t('session.status.none') : g.kind === 'archive' ? t('channels:board.archive') : g.name;

function Mark({ mark }: { mark: BoardMark }) {
  if (mark === 'waiting') return <span className="bd-mk waiting" title={t('channels:feed.state.waiting')}>◆</span>;
  if (mark === 'working') return <span className="bd-mk"><RunningMark title={t('channels:feed.state.working')} /></span>;
  if (mark === 'unread') return <span className="bd-mk"><svg viewBox="0 0 14 14" className="unread-mark" role="img" aria-label={t('sidebar.unread')}>
    <title>{t('sidebar.unread')}</title><circle cx="7" cy="7" r="4.5" fill="currentColor" /></svg></span>;
  return null;
}

function GroupIcon({ group }: { group: BoardGroup }) {
  if (group.kind === 'archive') return <Glyph markup={archiveIcon} className="bd-ic" />;
  if (group.kind === 'none') return null;
  return <StatusIcon icon={group.icon} />;
}

function CardBody({ card, when }: { card: BoardCard; when: (at: number) => string }) {
  return <>
    <div className="bd-t">{card.title}</div>
    <div className="bd-meta">
      {card.cwd && <span className="bd-cwd" title={card.cwd}><Glyph markup={TERMINAL} />{baseName(card.cwd)}</span>}
      <span className="bd-grow" />
      {card.count > 0 && <span className="bd-n" title={t('channels:feed.replies', { count: card.count })}>💬 {card.count}</span>}
      {card.files > 0 && <span className="bd-n" title={t('channels:feed.files', { count: card.files })}>📎 {card.files}</span>}
      <Mark mark={card.mark} />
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

export function ChannelBoard(props: ChannelBoardProps) {
  const { groups, layout, narrow, selected, fold, writable, when } = props;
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

  useEffect(() => () => stop.current?.(), []);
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
    return list;
  }

  const menuButton = (group: BoardGroup) => writable && group.kind === 'status'
    ? <Button className="bd-ib" aria-label={t('channels:board.groupMenu', { name: group.name })} title={t('channels:board.groupMenu', { name: group.name })}
      aria-haspopup="menu" aria-expanded="false" onClick={(e) => { e.stopPropagation(); latest.current.onGroupMenu(group, e.currentTarget); }}><Glyph markup={moreIcon} /></Button>
    : null;

  function column(group: BoardGroup) {
    const folded = group.kind === 'archive' && !archiveOpen;
    const name = groupName(group);
    const cls = ['bd-col', group.kind, folded ? 'folded' : '', over === group.id ? 'over' : ''].filter(Boolean).join(' ');
    return <section key={group.id || 'none'} className={cls} data-board-group={group.id} aria-label={name}>
      {group.kind === 'archive'
        ? <Button className="bd-col-head" aria-expanded={!folded} onClick={() => setArchiveOpen(!archiveOpen)}>
          <GroupIcon group={group} /><span className="bd-nm">{name}</span><span className="bd-count">{group.cards.length}</span></Button>
        : <div className="bd-col-head">
          <GroupIcon group={group} /><span className={group.kind === 'none' ? 'bd-nm none' : 'bd-nm'}>{name}</span>
          <span className="bd-count">{group.cards.length}</span><span className="bd-grow" />{menuButton(group)}
        </div>}
      {!folded && <div className="bd-col-body">{cards(group)}</div>}
    </section>;
  }

  function section(group: BoardGroup) {
    const folded = group.kind === 'archive' ? !archiveOpen : fold.includes(group.name);
    const name = groupName(group);
    const toggle = () => group.kind === 'archive' ? setArchiveOpen(!archiveOpen) : latest.current.onFold(group.name, !folded);
    const cls = ['bd-sec', group.kind, over === group.id ? 'over' : ''].filter(Boolean).join(' ');
    return <section key={group.id || 'none'} className={cls} data-board-group={group.id} aria-label={name}>
      <div className="bd-sec-head">
        <Button className="bd-disc" aria-expanded={!folded} onClick={toggle}>
          <span className="bd-disc-mark"><span className="bd-glyph"><GroupIcon group={group} /></span><Glyph markup={chevRightIcon} className="bd-chev" /></span>
          <span className={group.kind === 'status' ? 'bd-nm' : 'bd-nm none'}>{name}</span>
          <span className="bd-count">{group.cards.length}</span>
          {folded && <Mark mark={group.mark} />}
        </Button>
        {menuButton(group)}
      </div>
      {!folded && <div className="bd-sec-body">{cards(group)}</div>}
    </section>;
  }

  const addLabel = t('channels:board.addStatus');
  return <div ref={wrap} className={['bd-wrap', drag ? 'dragging' : ''].filter(Boolean).join(' ')}>
    <div ref={pane} className={layout === 'list' ? 'bd-list' : 'bd-cols'} data-narrow={narrow ? 'true' : undefined} aria-label={t('channels:board.label')} role="region">
      {groups.map((g) => layout === 'list' ? section(g) : column(g))}
      {writable && (layout === 'list'
        ? <Button className="bd-add" onClick={(e) => latest.current.onAdd(e.currentTarget)}><Glyph markup={plusIcon} />{addLabel}</Button>
        : <div className="bd-col add"><Button className="bd-add" aria-label={addLabel} title={addLabel}
          onClick={(e) => latest.current.onAdd(e.currentTarget)}><Glyph markup={plusIcon} /></Button></div>)}
    </div>
    {drag && <div ref={ghost} className={layout === 'list' && !narrow ? 'bd-card bd-ghost row' : 'bd-card bd-ghost'} style={{ width: drag.width }} aria-hidden="true">
      <CardBody card={drag.card} when={when} />
    </div>}
  </div>;
}
