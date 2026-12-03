import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { Button } from '../components/Button';
import { DelayedWait } from '../components/DelayedWait';

type Post = { id: string; at: number };
// parts: 使用量の上限の知らせの文（地の文と、ロゴつきの値）。logo はエージェントのロゴの要素を作る関数（web/side.mjs の agentLogo）。
// trace: チャットの設定の跡と同じ小さい行（時刻は右端）
type SystemPart = string | { logo?: string; value: string };
type SystemPost = { text: string; time?: string; parts?: SystemPart[]; logo?: (id: string) => HTMLElement; trace?: boolean };
type Rows<P extends Post> = {
  posts?: P[];
  older?: string;
  empty?: string;
  dayLabel?: (at: number) => string;
  loading?: string;
  loadingKind?: 'thread';
  error?: { message: string; retryLabel: string; retry: () => void };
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

function PostBody<P extends Post>({ post, nodes, paint, system }: {
  post: P; nodes: Map<string, HTMLDivElement>;
  paint: (node: HTMLDivElement, post: P) => void; system?: SystemPost;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current!;
    nodes.set(post.id, node);
    return () => { nodes.delete(post.id); };
  }, [nodes, post.id]);
  useLayoutEffect(() => {
    if (!system) paint(ref.current!, post);
  }, [post, paint, system]);
  if (system?.trace) return <div ref={ref} className="th-sys th-sys-trace" data-post-id={post.id}>
    <SystemText system={system} />
    {system.time && <span className="th-sys-when">{system.time}</span>}
  </div>;
  if (system) return <div ref={ref} className="th-sys" data-post-id={post.id}>
    {system.time ? <span className="th-sys-sq" /> : <span className="th-sys-mark">–</span>}
    <SystemText system={system} />
    {system.time && <span className="th-sys-when">· {system.time}</span>}
  </div>;
  // Plus B owns the contents of this row, including the inline message controls.
  return <div ref={ref} tabIndex={-1} />;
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
  paint: (node: HTMLDivElement, post: P) => void, describeSystem?: (post: P) => SystemPost | undefined) {
  const root = createRoot(element);
  const nodes = new Map<string, HTMLDivElement>();
  return {
    nodes,
    show({ posts = [], older, empty, dayLabel, loading, loadingKind, error, activity }: Rows<P> = {}) {
      let day: string | undefined;
      const rows: ReactNode[] = [];
      for (const post of posts) {
        if (dayLabel) {
          const next = new Date(post.at).toDateString();
          if (next !== day) rows.push(<div key={`day:${post.id}`} className="ch-day" data-day={next}><span>{dayLabel(post.at)}</span></div>);
          day = next;
        }
        rows.push(<PostBody key={post.id} post={post} nodes={nodes} paint={paint}
          system={describeSystem?.(post)} />);
      }
      flushSync(() => root.render(<>
        {loading && <DelayedWait label={loading}>{loadingKind === 'thread' ? <ThreadWait /> : <p className="ch-loading">{loading}</p>}</DelayedWait>}
        {error && <div className="ch-failed"><p>{error.message}</p>
          <Button className="btn" onClick={error.retry}>{error.retryLabel}</Button>
        </div>}
        {older && <div className="ch-older">{older}</div>}
        {rows}
        {empty && <p className="ch-empty-feed">{empty}</p>}
        {activity && <div ref={node => { if (node) activity(node); }} />}
      </>));
    },
  };
}
