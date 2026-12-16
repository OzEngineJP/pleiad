import { fmt, t } from '../../../i18n.mjs';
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
  post?: (body: string, target: CommentTarget) => Promise<void>; resolve?: (id: string, resolved: boolean) => void;
}) {
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const thread = comments.find(comment => comment.id === target.threadId);
  const messages = thread ? [thread, ...comments.filter(comment => comment.threadId === thread.id)] : [];
  const title = thread ? t('workspacePages.comments.thread') : t('workspacePages.comments.add');
  function send(event?: FormEvent) {
    event?.preventDefault();
    if (!post || !body.trim() || sending) return;
    const sent = body;
    setSending(true);
    void post(sent, target).then(() => {
      setBody(current => current === sent ? '' : current);
      setSending(false);
    });
  }
  return <Popover anchor={target.anchor} role="dialog" label={title} className="wp-comment-pop" close={close}>
    <div className="wp-pop-heading"><strong>{thread ? t('workspacePages.comments.title') : title}</strong>
      <Button type="button" className="wp-icon-button" aria-label={t('workspacePages.actions.close')} onClick={close}><Icon name="close" /></Button>
    </div>
    {target.quote && <blockquote>{target.quote}</blockquote>}
    {messages.map(message => <div className="wp-comment-message" key={message.id}>
      <strong>{message.author}</strong><p>{message.body}</p>
    </div>)}
    {post && (thread?.resolvedAt ? <Button autoFocus type="button" onClick={() => resolve?.(thread.id, false)}>{t('workspacePages.comments.reopen')}</Button> :
      <form onSubmit={send}>
        <TextArea autoFocus spellCheck={false} rows={2} aria-label={thread ? t('workspacePages.comments.reply') : t('workspacePages.comments.title')}
          placeholder={thread ? t('workspacePages.comments.writeReply') : t('workspacePages.comments.writeComment')} value={body} onChange={event => setBody(event.target.value)}
          onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') send(event); }} />
        <div className="wp-comment-actions">
          {thread && <Button type="button" onClick={() => resolve?.(thread.id, true)}>{t('workspacePages.comments.resolve')}</Button>}
          <Button type="submit" className="wp-primary" disabled={sending || !body.trim()}>
            <Icon name="send" />{sending ? t('workspacePages.actions.pending') : thread ? t('workspacePages.comments.reply') : t('workspacePages.comments.post')}
          </Button>
        </div>
      </form>)}
  </Popover>;
}

export function CommentsPanel({ comments, excerpts, open, post, resolve, selected }: {
  comments: Comment[]; excerpts: ReadonlyMap<string, string>;
  open: (id: string, anchor: HTMLElement) => void;
  post?: (body: string) => Promise<void>;
  resolve?: (id: string, resolved: boolean) => void;
  selected?: string;
}) {
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const threads = comments.filter(comment => !comment.threadId);
  function send(event?: FormEvent) {
    event?.preventDefault();
    if (!post || !body.trim() || sending) return;
    const sent = body;
    setSending(true);
    void post(sent).then(() => {
      setBody(current => current === sent ? '' : current);
      setSending(false);
    });
  }
  const message = (comment: Comment, resolved = false) => <div className="wp-comment-message" key={comment.id}>
    <span className="wp-avatar" aria-hidden="true">{[...comment.author].slice(0, 2).join('')}</span>
    <span className="wp-comment-who"><strong>{comment.author}</strong><small>{fmt.dateTime(comment.createdAt, { month: 'long', day: 'numeric' })}{resolved && t('workspacePages.comments.resolvedSuffix')}</small></span>
    <p>{comment.body}</p>
  </div>;
  return <div className="wp-comments-panel-body">
    {threads.length > 0 && <div className="wp-thread-list">
      {threads.map(thread => {
        const replies = comments.filter(comment => comment.threadId === thread.id);
        return <section className="wp-thread" data-selected={selected === thread.id || undefined} key={thread.id}>
          {excerpts.get(thread.id) && <blockquote>{excerpts.get(thread.id)}</blockquote>}
          {message(thread, Boolean(thread.resolvedAt))}
          {replies.map(reply => message(reply))}
          <div className="wp-comment-thread-actions">
            <Button type="button" onClick={event => open(thread.id, event.currentTarget)}>{t('workspacePages.comments.reply')}</Button>
            {resolve && <Button type="button" onClick={() => resolve(thread.id, !thread.resolvedAt)}>
              {thread.resolvedAt ? t('workspacePages.comments.reopen') : t('workspacePages.comments.resolve')}
            </Button>}
          </div>
        </section>;
      })}
    </div>}
    {post && <form className="wp-comment-page-form" onSubmit={send}>
      <TextArea autoFocus={threads.length === 0} spellCheck={false} rows={3} aria-label={t('workspacePages.comments.addToPage')}
        placeholder={t('workspacePages.comments.addToPage')} value={body} onChange={event => setBody(event.target.value)}
        onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') send(event); }} />
      <Button type="submit" className="wp-primary" disabled={sending || !body.trim()}>
        {sending ? t('workspacePages.actions.pending') : t('workspacePages.comments.post')}
      </Button>
    </form>}
  </div>;
}
