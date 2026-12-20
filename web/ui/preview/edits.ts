// プレビューの書き込みとコメントを変える操作の履歴（元に戻す・やり直し）と、一覧で隠したもの。
// 履歴はこの窓（Preview）で開いている間だけ持ち、ファイルか表示を替えたら捨てる。
// 元に戻せるのは、書き込みを描く・動かす・大きさを変える・色を変える・消す・隠すと、コメントを付ける・動かす・消す・隠す。
// ひとことの書き直し・道具・倍率は履歴に入れない。隠すのは見え方だけ（送る文には入る。画像の保存とコピーには入れない）。
import { useEffect, useRef, useState } from 'react';
import { commentsGet, commentsSet, type PvComment } from './comments';
import { inkGet, inkKey, inkSet, type InkItem } from './ink';
export { inkKey } from './ink';

const commentKey = (c: PvComment) => c.id;

export type Hidden = { ink: ReadonlySet<string>; cm: ReadonlySet<string> };
export const NO_HIDDEN: Hidden = { ink:new Set(), cm:new Set() };
type Snap = { ink: readonly InkItem[]; cm: readonly PvComment[]; hid: Hidden };
export type Step = { before: Snap; after: Snap; tag?: string };
/** 消える・戻る動き（preview.css の .out・.in）の印。書き込みは 'i:' と inkKey、コメントは 'c:' と id */
export const inkMark = (item: InkItem) => `i:${inkKey(item)}`;
export const commentMark = (id: string) => `c:${id}`;

/** 覚えておく段の数 */
const HISTORY_MAX = 100;
const EMPTY = new Set<string>();

/**
 * from → to の変化だけを今の並びに当てる（ほかの窓で足した・直した物は残す）。
 * 消えた物は外し、増えた物は to の位置に差し込む。merge は両方にある物を to に直すとき（コメントのひとことは今のまま残す）
 */
export function rebase<T>(current: readonly T[], from: readonly T[], to: readonly T[], key: (value: T) => string,
  merge?: (now: T, next: T) => T): T[] {
  const fromKeys = new Map(from.map(value => [key(value), value]));
  const toKeys = new Map(to.map(value => [key(value), value]));
  const out = current.filter(value => { const k = key(value); return !(fromKeys.has(k) && !toKeys.has(k)); })
    .map(value => {
      const k = key(value), next = toKeys.get(k);
      return next && merge && fromKeys.has(k) && fromKeys.get(k) !== next ? merge(value, next) : value;
    });
  const have = new Set(out.map(key));
  to.forEach((value, index) => {
    const k = key(value);
    if (fromKeys.has(k) || have.has(k)) return;
    out.splice(Math.min(index, out.length), 0, value);
    have.add(k);
  });
  return out;
}
const keepText = (now: PvComment, next: PvComment) => ({ ...next, text:now.text, ...(now.thumb ? { thumb:now.thumb } : {}) });

/** 消える・戻る動きの長さ（tokens.css の --dur-collapse。動きを減らす設定では 0） */
function collapseMs(element: Element | null) {
  if (!element || typeof getComputedStyle !== 'function') return 0;
  return parseFloat(getComputedStyle(element).getPropertyValue('--dur-collapse')) || 0;
}

export function useEdits(scope: string, fid: string, view: string, root: { current: Element | null }) {
  const [hidden, setHiddenState] = useState<Hidden>(NO_HIDDEN);
  const hid = useRef(hidden);
  const past = useRef<Step[]>([]);
  const future = useRef<Step[]>([]);
  /** 元に戻した・やり直した後は、続けて動かしても前の段にまとめない */
  const chain = useRef(false);
  const [, setTick] = useState(0);
  const bump = () => setTick(n => n + 1);
  /** 消えていく（.out）・戻ってきた（.in）物の印 */
  const [out, setOut] = useState<ReadonlySet<string>>(EMPTY);
  const [back, setBack] = useState<ReadonlySet<string>>(EMPTY);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(() => { timers.current.delete(timer); run(); }, ms);
    timers.current.add(timer);
  };
  useEffect(() => () => { for (const timer of timers.current) clearTimeout(timer); }, []);
  const setHidden = (next: Hidden) => { hid.current = next; setHiddenState(next); };
  useEffect(() => {
    past.current = [];
    future.current = [];
    setHidden(NO_HIDDEN);
    setOut(EMPTY);
    setBack(EMPTY);
  }, [scope, fid, view]);

  /** コメントの縮み絵は付けた後で届くので、戻した・やり直した物に付け直せるよう覚えておく */
  const thumbs = useRef(new Map<string, string>());
  const withThumbs = (list: readonly PvComment[]) => list.some(c => !c.thumb && thumbs.current.has(c.id))
    ? list.map(c => !c.thumb && thumbs.current.has(c.id) ? { ...c, thumb:thumbs.current.get(c.id) } : c) : list;
  const now = (): Snap => {
    const cm = commentsGet(scope);
    for (const c of cm) if (c.thumb) thumbs.current.set(c.id, c.thumb);
    return { ink:inkGet(scope, fid, view), cm, hid:hid.current };
  };
  /** from の形から to の形へ。ほかの窓が変えていなければそのまま置き、変えていれば差分だけを当てる */
  const put = (from: Snap, to: Snap) => {
    const ink = inkGet(scope, fid, view), cm = commentsGet(scope);
    if (from.ink !== to.ink) inkSet(scope, fid, view, (ink === from.ink ? to.ink : rebase(ink, from.ink, to.ink, inkKey)) as InkItem[]);
    if (from.cm !== to.cm) commentsSet(scope, withThumbs(cm === from.cm ? to.cm : rebase(cm, from.cm, to.cm, commentKey, keepText)) as PvComment[]);
    if (from.hid !== to.hid) setHidden(to.hid);
  };
  /** 戻ってきた物（to にあって from に無い・隠していたのが見えた）に .in を付ける */
  const welcome = (from: Snap, to: Snap) => {
    const marks = new Set<string>();
    const fromInk = new Set(from.ink.map(inkKey)), fromCm = new Set(from.cm.map(commentKey));
    for (const item of to.ink) if (!fromInk.has(inkKey(item)) || (from.hid.ink.has(inkKey(item)) && !to.hid.ink.has(inkKey(item)))) marks.add(inkMark(item));
    for (const c of to.cm) if (!fromCm.has(c.id) || (from.hid.cm.has(c.id) && !to.hid.cm.has(c.id))) marks.add(commentMark(c.id));
    if (!marks.size) return;
    const ms = collapseMs(root.current);
    if (!ms) return;
    setBack(previous => new Set([...previous, ...marks]));
    later(ms, () => setBack(previous => { const next = new Set(previous); for (const mark of marks) next.delete(mark); return next; }));
  };

  /**
   * 変える（元に戻せる）。tag が同じ操作が続いたら 1 つの段にまとめる（矢印で少しずつ動かすとき）。
   * 返す段は notify の「元に戻す」が、その段だけを戻すのに使う
   */
  const commit = (change: Partial<Snap>, tag?: string): Step => {
    const before = now();
    const after: Snap = { ink:change.ink ?? before.ink, cm:change.cm ?? before.cm, hid:change.hid ?? before.hid };
    put(before, after);
    const last = past.current.at(-1);
    future.current = [];
    const joins = chain.current && !!tag && last?.tag === tag && last.after.ink === before.ink && last.after.cm === before.cm && last.after.hid === before.hid;
    chain.current = true;
    if (joins && last) {
      last.after = after;
      bump();
      return last;
    }
    const step = { before, after, tag };
    past.current.push(step);
    if (past.current.length > HISTORY_MAX) past.current.shift();
    bump();
    return step;
  };
  const undo = () => {
    const step = past.current.pop();
    if (!step) return false;
    chain.current = false;
    const current = now();
    // 追加を取り消す直前の本文を、やり直しで挿入する行に残す。
    if (step.after.cm !== step.before.cm && current.cm !== step.after.cm) {
      const before = new Set(step.before.cm.map(commentKey));
      const latest = new Map(current.cm.map(c => [c.id, c]));
      step.after = { ...step.after, cm:step.after.cm.map(c => before.has(c.id) ? c : latest.get(c.id) ?? c) };
    }
    put(step.after, step.before);
    welcome(current, now());
    future.current.push(step);
    bump();
    return true;
  };
  const redo = () => {
    const step = future.current.pop();
    if (!step) return false;
    chain.current = false;
    const current = now();
    put(step.before, step.after);
    welcome(current, now());
    past.current.push(step);
    bump();
    return true;
  };
  /** 知らせの「元に戻す」: その段がいちばん新しければ戻す。後に別の操作をしていたら、その段の変化だけを打ち消す新しい段を足す */
  const revert = (step: Step) => {
    if (past.current.at(-1) === step) { undo(); return; }
    if (!past.current.includes(step)) return;
    const current = now();
    commit({ ink:rebase(current.ink, step.after.ink, step.before.ink, inkKey), cm:rebase(current.cm, step.after.cm, step.before.cm, commentKey, keepText),
      hid:step.before.hid });
    welcome(current, now());
  };
  /** 消える動きを見せてから run する（動きを減らす設定ではすぐ） */
  const fadeOut = (marks: readonly string[], run: () => void) => {
    const ms = collapseMs(root.current);
    if (!ms) { run(); return; }
    setOut(previous => new Set([...previous, ...marks]));
    later(ms, () => {
      run();
      setOut(previous => { const next = new Set(previous); for (const mark of marks) next.delete(mark); return next; });
    });
  };
  const canUndo = past.current.length > 0, canRedo = future.current.length > 0;
  return { hidden, commit, undo, redo, revert, fadeOut, out, back, canUndo, canRedo };
}
