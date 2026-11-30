import { t } from '../../../i18n.mjs';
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

export function CommentsPanel({ comments, excerpts, close, open, add }: {
  comments: Comment[]; excerpts: ReadonlyMap<string, string>; close: () => void;
  open: (id: string, anchor: HTMLElement) => void; add?: (anchor: HTMLElement) => void;
}) {
  const threads = comments.filter(comment => !comment.threadId);
  const latestReplies = new Map(comments.filter(comment => comment.threadId).map(comment => [comment.threadId, comment.body]));
  return <aside aria-label={t('workspacePages.comments.all')} className="wp-comments-panel">
    <div className="wp-pop-heading"><strong>{t('workspacePages.comments.title')}</strong>
      <Button autoFocus type="button" className="wp-icon-button" aria-label={t('workspacePages.comments.close')} onClick={close}><Icon name="close" /></Button>
    </div>
    <div className="wp-thread-list">
      {threads.length ? threads.map(thread => <Button type="button" key={thread.id}
        onClick={event => open(thread.id, event.currentTarget)}>
        <Icon name="comment" /><span><strong>{excerpts.get(thread.id) ?? thread.author}{thread.resolvedAt && t('workspacePages.comments.resolvedSuffix')}</strong>
          <small>{latestReplies.get(thread.id) ?? thread.body}</small></span>
      </Button>) : <p>{t('workspacePages.comments.empty')}</p>}
      {add && <Button type="button" onClick={event => add(event.currentTarget)}><Icon name="plus" />{t('workspacePages.comments.addToPage')}</Button>}
    </div>
  </aside>;
}
