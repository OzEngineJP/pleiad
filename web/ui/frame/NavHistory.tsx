import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { t } from '../../i18n.mjs';
import { show } from '../../motion.mjs';
import { Button } from '../components/Button';
import { OverlayPortal, Popover } from '../components/Popover';
import { Shown, ShownButton } from '../components/Shown';
import { useNavHistory, type NavGroup, type NavHistoryStore, type NavSnapshot } from './nav-history-hub';

// 画面の戻る・進む・履歴の部品。記録・キー・マウスの戻るボタン・読み位置は web/frame-nav-history.mjs が持ち、ここは描くだけ。
// 一覧は共通の Popover（メニューの土台）に、下からのシートは Menu の sheet と同じ形（Popover・つまみ・下に付ける CSS）に載せる。
// Menu そのものを使わないのは、行が 2 行（題と種類・時刻）・種類の絵・今の場所の印・日ごとのまとまりを持ち、Menu の行（.li）では描けないため

const LONG_PRESS_MS = 450;

type Ctx = { nav: NavHistoryStore; snap: NavSnapshot };

function Icon({ path }: { path: string }) {
  return <svg className="i" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>;
}

const BACK = 'm14 5-7 7 7 7';
const FORWARD = 'm10 5 7 7-7 7';
const HISTORY = 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M12 7v5l4 2';
const TICK = 'm5 12.5 4.5 4.5L19 7';
const KIND_PATHS: Record<string, string> = {
  chat: 'M4 5h16v11H8l-4 3z',
  thread: 'M20 12a8 8 0 0 1-11.6 7.1L4 20l.9-4.4A8 8 0 1 1 20 12z',
  page: 'M7 3h6l6 6v12H7zM13 3v6h6',
  settings: 'm9.5 3-.5 2a8 8 0 0 0-1.5.9l-2-.6-2.5 4.4 1.5 1.4a8 8 0 0 0 0 1.8L3 14.3l2.5 4.4 2-.6A8 8 0 0 0 9 19l.5 2h5l.5-2a8 8 0 0 0 1.5-.9l2 .6 2.5-4.4-1.5-1.4a8 8 0 0 0 0-1.8L21 9.7l-2.5-4.4-2 .6A8 8 0 0 0 15 5l-.5-2z',
};

function KindIcon({ kind }: { kind: string }) {
  if (kind === 'channel') return <span aria-hidden="true" className="fnh-hash">#</span>;
  return <Icon path={KIND_PATHS[kind] ?? KIND_PATHS.chat} />;
}

/** 行のボタンを並びの順に返す。上下の矢印・Home・End で、端から反対の端へ回る */
type Items = RefObject<Map<string, HTMLButtonElement>>;
const ordered = (groups: NavGroup[], items: Items) => groups.flatMap(group => group.rows.map(row => items.current.get(row.hash)))
  .filter((node): node is HTMLButtonElement => Boolean(node));
const firstFocus = (groups: NavGroup[], items: Items) => ({
  get current() { const all = ordered(groups, items); return all[1] ?? all[0] ?? null; },
});

function moveFocus(event: KeyboardEvent<HTMLDivElement>, order: HTMLButtonElement[], onTab?: () => void) {
  const at = order.indexOf(event.target as HTMLButtonElement);
  if (at < 0) return;
  const move = (next: number) => { event.preventDefault(); order[(next + order.length) % order.length]?.focus(); };
  if (event.key === 'ArrowDown') move(at + 1);
  else if (event.key === 'ArrowUp') move(at - 1);
  else if (event.key === 'Home') move(0);
  else if (event.key === 'End') move(order.length - 1);
  else if (event.key === 'Tab' && onTab) { event.preventDefault(); onTab(); }
}

function Rows({ nav, groups, items }: { nav: NavHistoryStore; groups: NavGroup[]; items: Items }) {
  return <div className="fnh-listbox">{groups.map((group, index) =>
    <div key={`${index}-${group.label}`} className="fnh-group" role="group" aria-label={group.label}>
      <div className="fnh-day" aria-hidden="true">{group.label}</div>
      {group.rows.map(row => <Button key={row.hash} className="fnh-item" role="menuitem" tabIndex={-1} data-hash={row.hash}
        aria-current={row.current ? 'page' : undefined}
        ref={node => { if (node) items.current.set(row.hash, node); else items.current.delete(row.hash); }}
        onClick={event => { event.preventDefault(); nav.choose(row.hash); }}>
        <span className="fnh-kind"><KindIcon kind={row.kind} /></span>
        <span className="fnh-text"><span className="fnh-title">{row.title}</span><span className="fnh-sub">{row.kindLabel} · {row.age}</span></span>
        <span className="fnh-tick"><Icon path={TICK} /></span>
      </Button>)}
    </div>)}</div>;
}

/** 出たときに、共通の出し方（web/motion.mjs の show）で浮かび上がらせる */
function useEnter(ref: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => { void show(ref.current); }, [ref]);
}

function HistoryPop({ nav, snap, x, pop }: Ctx & { x: number; pop: RefObject<HTMLDivElement | null> }) {
  const items: Items = useRef(new Map());
  useEnter(pop);
  return <Popover ref={pop} role="menu" className="pop fnh-pop" label={t('app.nav.history')} anchor={{ x, y: 38 }}
    opener={() => null} dismissOutside={false} focusOnOpen={snap.popFocus} initialFocus={firstFocus(snap.groups, items)}
    onClose={() => nav.closePop(true)}
    onKeyDown={event => moveFocus(event, ordered(snap.groups, items), () => nav.closePop(true))}>
    <Rows nav={nav} groups={snap.groups} items={items} />
  </Popover>;
}

/** PC の上の帯: 紙の左端の上に「戻る」「進む」「履歴」 */
function NavBar({ nav, snap }: Ctx) {
  const bar = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [x, setX] = useState(8);
  const seen = useRef(snap.focusList);
  useLayoutEffect(() => {
    if (seen.current === snap.focusList) return;
    seen.current = snap.focusList;
    list.current?.focus();
  }, [snap.focusList]);
  // 一覧の外を押したら閉じる。押したものはそのまま働く（共通の外押しは最初の押しを閉じるだけに使うので、ここは使わない）
  useEffect(() => {
    const doc = bar.current?.ownerDocument;
    if (!snap.popOpen || !doc) return;
    const down = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (bar.current?.contains(target) || pop.current?.contains(target)) return;
      nav.closePop(false);
    };
    doc.addEventListener('pointerdown', down);
    return () => doc.removeEventListener('pointerdown', down);
  }, [nav, snap.popOpen]);
  // 一覧の左端を履歴のボタンの左端にそろえる（ほかのポップオーバーと同じ）。画面の左端からははみ出さない
  const place = () => setX(Math.max(8, list.current?.getBoundingClientRect().left ?? 8));
  return <OverlayPortal><div id="frameNavHistory">
    <div ref={bar} className="fnh-bar" role="group" aria-label={t('app.nav.group')}>
      <Button className="btn btn-icon fnh-btn fnh-back" aria-label={t('app.nav.back')} aria-keyshortcuts="Alt+ArrowLeft"
        title={t('app.nav.backTitle')} aria-disabled={!snap.canBack} onClick={() => nav.back()}><Icon path={BACK} /></Button>
      <Button className="btn btn-icon fnh-btn fnh-fwd" aria-label={t('app.nav.forward')} aria-keyshortcuts="Alt+ArrowRight"
        title={t('app.nav.forwardTitle')} aria-disabled={!snap.canForward} onClick={() => nav.forward()}><Icon path={FORWARD} /></Button>
      <Button ref={list} className="btn btn-icon fnh-btn fnh-list" aria-label={t('app.nav.history')} aria-haspopup="menu"
        aria-expanded={snap.popOpen} title={t('app.nav.history')}
        onClick={event => { place(); nav.togglePop(event.detail === 0); }}
        onKeyDown={event => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          place();
          nav.openPop(true);
        }}><Icon path={HISTORY} /></Button>
    </div>
    {snap.popOpen && <HistoryPop nav={nav} snap={snap} x={x} pop={pop} />}
  </div></OverlayPortal>;
}

function HistorySheet({ nav, snap }: Ctx) {
  const items: Items = useRef(new Map());
  const panel = useRef<HTMLDivElement>(null);
  useEnter(panel);
  return <Popover ref={panel} role="menu" className="fnh-sheet" label={t('app.nav.history')} anchor={{ x: 0, y: 0 }}
    opener={() => null} dismissOutside={false} focusOnOpen initialFocus={firstFocus(snap.groups, items)}
    onClose={() => nav.closeSheet(true)} onKeyDown={event => moveFocus(event, ordered(snap.groups, items))}>
    <div className="sheet-grab" aria-hidden="true" />
    <Rows nav={nav} groups={snap.groups} items={items} />
  </Popover>;
}

/** 狭い画面: ‹ を長押し（右クリック）で出る、下からの履歴のシートと後ろの幕 */
function NavSheet({ nav, snap }: Ctx) {
  return <>
    <OverlayPortal><Shown className="fnh-veil" shown={snap.sheetOpen} onClick={() => nav.closeSheet(true)} /></OverlayPortal>
    {snap.sheetOpen && <HistorySheet nav={nav} snap={snap} />}
  </>;
}

/** 画面枠に 1 つだけ置く: PC の上の帯と履歴の一覧、狭い画面の履歴のシート */
export function NavHistoryOverlays() {
  const ctx = useNavHistory();
  if (!ctx) return null;
  return <>
    {ctx.snap.desktop && <NavBar {...ctx} />}
    {ctx.snap.buttonsVisible && <NavSheet {...ctx} />}
  </>;
}

function MobileBackButton({ nav, snap }: Ctx) {
  const token = useId();
  const button = useRef<HTMLButtonElement>(null);
  const press = useRef<{ timer?: ReturnType<typeof setTimeout>; suppress: boolean }>({ suppress: false });
  const seen = useRef(snap.focusBack.n);
  // シートを閉じたら、開いた ‹ へフォーカスを戻す（‹ が出直したあと。出し隠しは子の ShownButton が先に済ませる）
  useLayoutEffect(() => {
    if (seen.current === snap.focusBack.n) return;
    seen.current = snap.focusBack.n;
    const node = button.current;
    if (snap.focusBack.target === token && node && !node.hidden) node.focus({ preventScroll: true });
  }, [snap.focusBack, token]);
  useEffect(() => () => clearTimeout(press.current.timer), []);
  const clear = () => clearTimeout(press.current.timer);
  return <ShownButton ref={button} className="btn btn-icon fnh-mobile-back" shown={snap.canBack && !snap.sheetOpen}
    aria-label={t('app.nav.back')} title={t('app.nav.back')}
    onClick={() => { if (!press.current.suppress) nav.back(); press.current.suppress = false; }}
    onPointerDown={() => {
      clear();
      press.current.timer = setTimeout(() => { press.current.suppress = true; nav.openSheet(token); }, LONG_PRESS_MS);
    }}
    onPointerUp={clear} onPointerCancel={clear} onPointerLeave={clear}
    onContextMenu={event => { event.preventDefault(); clear(); press.current.suppress = true; nav.openSheet(token); }}>
    <Icon path={BACK} />
  </ShownButton>;
}

/** 狭い画面の ‹。それぞれの頭の行の ≡ の隣に置く。戻れるときだけ出る（広い画面では CSS で隠す） */
export function MobileBack() {
  const ctx = useNavHistory();
  if (!ctx || !ctx.snap.buttonsVisible) return null;
  return <MobileBackButton {...ctx} />;
}
