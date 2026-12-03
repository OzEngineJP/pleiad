import { REPLY_PATH } from '../../icons.mjs';
import { Button } from '../components/Button';

export type ReplyTarget = { label: string; clearLabel: string; clear: () => void };

export function ThreadReplyTarget({ label, clearLabel, clear }: ReplyTarget) {
  return <div className="th-answer-wrap">
    <div className="th-reply-target">
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={REPLY_PATH} /></svg>
      <span className="target-text">{label}</span>
      <Button className="th-target-clear" title={clearLabel} aria-label={clearLabel} onClick={clear}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
      </Button>
    </div>
  </div>;
}

export type ReplyQuote = { deleted: string } |
  { name: string; excerpt: string; image: boolean; jumpLabel: string; jump: () => void };

export function ThreadReplyQuote({ quote, before }: { quote: ReplyQuote; before: HTMLElement }) {
  // The portal and the post body share a parent. Move the quote ahead of the legacy body.
  const place = (node: HTMLElement | null) => { if (node) before.before(node); };
  if ('deleted' in quote) return <div className="quote gone" ref={place}>{quote.deleted}</div>;
  return <Button className="quote" ref={place} aria-label={quote.jumpLabel} onClick={quote.jump}>
    {quote.image && <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h18v16H3zM3 17l6-6 4 4 3-3 5 5M16 8h.01" /></svg>}
    <span className="author">{quote.name}</span><span className="quote-text">{quote.excerpt}</span>
  </Button>;
}
