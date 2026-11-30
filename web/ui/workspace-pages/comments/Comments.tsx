import { Button, TextArea } from '../../components/Controls';
import { useState, type FormEvent } from 'react';
import { Icon } from '../Icon';
import type { Comment, Selection } from '../model';
import { Popover } from '../editor/Popover';

export type CommentTarget = {
  anchor: DOMRect | HTMLElement; quote?: string; range?: Selection; threadId?: string; blockId?: string;
};

export function CommentPopover({ target, comments, close, post, resolve }: {
  target: CommentTarget; comments: Comment[]; close: () => void;
  post: (body: string, target: CommentTarget) => Promise<void>; resolve: (id: string, resolved: boolean) => void;
}) {
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const thread = comments.find(comment => comment.id === target.threadId);
  const messages = thread ? [thread, ...comments.filter(comment => comment.threadId === thread.id)] : [];
  const title = thread ? 'コメントのスレッド' : 'コメントを追加';
  function send(event?: FormEvent) {
    event?.preventDefault();
    if (!body.trim() || sending) return;
    const sent = body;
    setSending(true);
    void post(sent, target).then(() => {
      setBody(current => current === sent ? '' : current);
      setSending(false);
    });
  }
  return <Popover anchor={target.anchor} role="dialog" label={title} className="wp-comment-pop" close={close}>
    <div className="wp-pop-heading"><strong>{thread ? 'コメント' : title}</strong>
      <Button type="button" className="wp-icon-button" aria-label="閉じる" onClick={close}><Icon name="close" /></Button>
    </div>
    {target.quote && <blockquote>{target.quote}</blockquote>}
    {messages.map(message => <div className="wp-comment-message" key={message.id}>
      <strong>{message.author}</strong><p>{message.body}</p>
    </div>)}
    {thread?.resolvedAt ? <Button autoFocus type="button" onClick={() => resolve(thread.id, false)}>再開</Button> :
      <form onSubmit={send}>
        <TextArea autoFocus spellCheck={false} rows={2} aria-label={thread ? '返信' : 'コメント'}
          placeholder={thread ? '返信を書く' : 'コメントを書く'} value={body} onChange={event => setBody(event.target.value)}
          onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') send(event); }} />
        <div className="wp-comment-actions">
          {thread && <Button type="button" onClick={() => resolve(thread.id, true)}>解決</Button>}
          <Button type="submit" className="wp-primary" disabled={sending || !body.trim()}>
            <Icon name="send" />{sending ? '送信待ち' : thread ? '返信' : '投稿'}
          </Button>
        </div>
      </form>}
  </Popover>;
}

export function CommentsPanel({ comments, close, open, add }: {
  comments: Comment[]; close: () => void; open: (id: string, anchor: HTMLElement) => void; add: (anchor: HTMLElement) => void;
}) {
  const threads = comments.filter(comment => !comment.threadId);
  return <aside aria-label="すべてのコメント" className="wp-comments-panel">
    <div className="wp-pop-heading"><strong>コメント</strong>
      <Button autoFocus type="button" className="wp-icon-button" aria-label="コメントを閉じる" onClick={close}><Icon name="close" /></Button>
    </div>
    <div className="wp-thread-list">
      {threads.length ? threads.map(thread => <Button type="button" key={thread.id}
        onClick={event => open(thread.id, event.currentTarget)}>
        <Icon name="comment" /><span><strong>{thread.author}{thread.resolvedAt && ' · 解決済み'}</strong>
          <small>{thread.body}</small></span>
      </Button>) : <p>コメントはありません</p>}
      <Button type="button" onClick={event => add(event.currentTarget)}><Icon name="plus" />ページにコメント</Button>
    </div>
  </aside>;
}
