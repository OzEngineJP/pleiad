import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { Button } from '../components/Button';
import { DelayedWait } from '../components/DelayedWait';

type Post = { id: string; at: number };
type SystemPost = { text: string; time?: string };
type Rows<P extends Post> = {
  posts?: P[];
  older?: string;
  empty?: string;
  dayLabel?: (at: number) => string;
  loading?: string;
  error?: { message: string; retryLabel: string; retry: () => void };
  activity?: (node: HTMLDivElement) => void;
};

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
  if (system) return <div ref={ref} className="th-sys" data-post-id={post.id}>
    {system.time ? <span className="th-sys-sq" /> : <span className="th-sys-mark">–</span>}
    <span>{system.text}</span>
    {system.time && <span className="th-sys-when">· {system.time}</span>}
  </div>;
  // Plus B owns the contents of this row, including the inline message controls.
  return <div ref={ref} tabIndex={-1} />;
}

export function createChannelPosts<P extends Post>(createRoot: MountRoot, element: HTMLElement,
  paint: (node: HTMLDivElement, post: P) => void, describeSystem?: (post: P) => SystemPost | undefined) {
  const root = createRoot(element);
  const nodes = new Map<string, HTMLDivElement>();
  return {
    nodes,
    show({ posts = [], older, empty, dayLabel, loading, error, activity }: Rows<P> = {}) {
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
        {loading && <DelayedWait label={loading}><p className="ch-loading">{loading}</p></DelayedWait>}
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
