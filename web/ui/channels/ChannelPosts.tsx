import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { CallLine, type HistoryLine } from './ConversationCall';
import { Button } from '../components/Button';
import { DelayedWait } from '../components/DelayedWait';
import { ThreadReplyQuote, type ReplyQuote } from './ThreadReply';

type Post = { id: string; at: number };
type QuotePlacement = { before: HTMLElement; quote: ReplyQuote };
type PaintPost<P> = (node: HTMLDivElement, post: P) => QuotePlacement | HTMLElement | void;
// parts: 使用量の上限の知らせの文（地の文と、ロゴつきの値）。logo はエージェントのロゴの要素を作る関数（web/side.mjs の agentLogo）。
// trace: チャットの設定の跡と同じ小さい行（時刻は右端）
type SystemPart = string | { logo?: string; value: string };
// saved: 通話の終わりの行の下の「開く」の行（自分の PC に写したページ。web/call/pages.mjs）
type SavedPage = { title: string; where: string; openLabel: string; open: () => void };
type SystemPost = { call?: HistoryLine; text: string; time?: string; parts?: SystemPart[]; logo?: (id: string) => HTMLElement; trace?: boolean; saved?: SavedPage };
// retryLabel が無ければボタンを出さない（PC の許可の返事待ちなど、押すものが無い間）
type LoadErrorProps = { message?: string; retryLabel?: string; retry?: () => void; className?: string };

export function LoadError({ message, retryLabel, retry, className = 'ch-failed' }: LoadErrorProps) {
  return <div className={className}>
    {message && <p>{message}</p>}
    {retryLabel && <Button className="btn" onClick={retry}>{retryLabel}</Button>}
  </div>;
}

type Rows<P extends Post> = {
  posts?: P[];
  older?: string;
  empty?: string;
  dayLabel?: (at: number) => string;
  loading?: string;
  loadingKind?: 'thread';
  error?: LoadErrorProps;
  activity?: (node: HTMLDivElement) => void;
};

/** 既存の DOM のロゴ（agentLogo が返す要素）をそのまま入れる。React は中身を触らない */
function Logo({ id, make }: { id: string; make: (id: string) => HTMLElement }) {
  return <span className="th-sys-logo" ref={(node) => { if (node && !node.firstChild) node.append(make(id)); }} />;
}

function SystemText({ system }: { system: SystemPost }) {
  if (!system.parts) return <span className={system.trace ? 'th-sys-text' : undefined}>{system.text}</span>;
  return <span className="th-sys-text">{system.parts.map((part, i) => typeof part === 'string' ? part
    : <b key={`${i}:${part.logo ?? ''}`} className="st-v">{part.logo && system.logo && <Logo id={part.logo} make={system.logo} />}{part.value}</b>)}</span>;
}

function SavedRow({ saved }: { saved: SavedPage }) {
  return <div className="th-saved">
    <span className="th-saved-pg"><svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h10l6 6v10H4zM14 4v6h6" /></svg></span>
    <span className="th-saved-t"><b>{saved.title}</b><span>{saved.where}</span></span>
    <Button className="btn btn-primary" onClick={saved.open}>{saved.openLabel}</Button>
  </div>;
}

function PostBody<P extends Post>({ post, nodes, paint, repaints, unpainted, system }: {
  post: P; nodes: Map<string, HTMLDivElement>;
  paint: PaintPost<P>; repaints: Map<string, (post: P) => void>; unpainted: Map<string, P>; system?: SystemPost;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<QuotePlacement>();
  useLayoutEffect(() => {
    const node = ref.current!;
    nodes.set(post.id, node);
    return () => { nodes.delete(post.id); };
  }, [nodes, post.id]);
  useLayoutEffect(() => {
    if (system) return;
    const repaint = (next: P) => {
      const result = paint(ref.current!, next);
      setPlacement(result && 'quote' in result ? result : undefined);
    };
    repaints.set(post.id, repaint);
    // paint は React のコミットの中では呼ばない。paint が作る部品（作業ログの束など）は別の React の根へ flushSync で描くが、
    // コミットの中の flushSync は同期に描かれず、描かれる前提の参照（束の履歴欄など）が空のまま落ちて、返信の一覧ごと消えていた。
    // 描く印だけ付け、コミットが終わってから show が描く
    unpainted.set(post.id, post);
    return () => { repaints.delete(post.id); unpainted.delete(post.id); };
  }, [post, paint, repaints, unpainted, system]);
  if (system?.call) return <div ref={ref} data-post-id={post.id}><CallLine line={system.call} /></div>;
  if (system?.trace) return <div ref={ref} className="th-sys th-sys-trace" data-post-id={post.id}>
    <SystemText system={system} />
    {system.time && <span className="th-sys-when">{system.time}</span>}
  </div>;
  const line = <>
    {system?.time ? <span className="th-sys-sq" /> : <span className="th-sys-mark">–</span>}
    {system && <SystemText system={system} />}
    {system?.time && <span className="th-sys-when">· {system.time}</span>}
  </>;
  if (system?.saved) return <div ref={ref} className="th-sys-call" data-post-id={post.id}>
    <div className="th-sys">{line}</div>
    <SavedRow saved={system.saved} />
  </div>;
  if (system) return <div ref={ref} className="th-sys" data-post-id={post.id}>{line}</div>;
  // Plus B owns the contents of this row, including the inline message controls.
  return <div ref={ref} tabIndex={-1}>
    {placement && createPortal(<ThreadReplyQuote {...placement} />, placement.before.parentElement!)}
  </div>;
}

function ThreadWait() {
  const post = (key: string, wide: string, narrow: string) => <div key={key} className="post th-wait-post">
    <span className="post-av th-wait-avatar"><span className="history-line" /></span>
    <div className="post-main">
      <div className="post-head"><span className="history-line th-wait-name" /></div>
      <div className="post-body"><span className="history-line" style={{ width: wide }} /><span className="history-line" style={{ width: narrow }} /></div>
    </div>
  </div>;
  return <div aria-hidden="true" className="th-wait-skeleton">
    {post('root', '78%', '46%')}
    <div className="th-rdiv th-wait-replies"><span className="history-line" /></div>
    {post('reply', '64%', '38%')}
  </div>;
}

export function createChannelPosts<P extends Post>(createRoot: MountRoot, element: HTMLElement,
  paint: PaintPost<P>, describeSystem?: (post: P) => SystemPost | undefined) {
  const root = createRoot(element);
  const nodes = new Map<string, HTMLDivElement>();
  const repaints = new Map<string, (post: P) => void>();
  const unpainted = new Map<string, P>();
  /** 1 行の描き直し。1 件が落ちても（paint の例外）、ほかの行と一覧は残す */
  const repaintRow = (post: P) => {
    try { flushSync(() => repaints.get(post.id)?.(post)); }
    catch (error) { console.error('channel post paint failed', post.id, error); }
  };
  return {
    nodes,
    repaint: repaintRow,
    show({ posts = [], older, empty, dayLabel, loading, loadingKind, error, activity }: Rows<P> = {}) {
      let day: string | undefined;
      const rows: ReactNode[] = [];
      for (const post of posts) {
        if (dayLabel) {
          const next = new Date(post.at).toDateString();
          if (next !== day) rows.push(<div key={`day:${post.id}`} className="ch-day" data-day={next}><span>{dayLabel(post.at)}</span></div>);
          day = next;
        }
        rows.push(<PostBody key={post.id} post={post} nodes={nodes} paint={paint} repaints={repaints} unpainted={unpainted}
          system={describeSystem?.(post)} />);
      }
      flushSync(() => root.render(<>
        {loading && <DelayedWait label={loading}>{loadingKind === 'thread' ? <ThreadWait /> : <p className="ch-loading">{loading}</p>}</DelayedWait>}
        {error && <LoadError {...error} />}
        {older && <div className="ch-older">{older}</div>}
        {rows}
        {empty && <p className="ch-empty-feed">{empty}</p>}
        {activity && <div ref={node => { if (node) activity(node); }} />}
      </>));
      // 新しく並んだ行・中身の変わった行を、コミットが終わってから 1 回の同期描画にまとめて描く。
      // 1 件ずつ flushSync すると、51 件なら同期のコミットが 52 回続き、その間ずっと画面が固まる（#468）
      if (unpainted.size) {
        const pending = [...unpainted];
        unpainted.clear();
        flushSync(() => {
          for (const [id, post] of pending) {
            try { repaints.get(id)?.(post); }
            catch (error) { console.error('channel post paint failed', id, error); }
          }
        });
      }
    },
  };
}
