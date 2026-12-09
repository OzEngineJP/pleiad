import { useCallback, type ReactNode } from 'react';
import { mountRenderedMarkdown } from '../../render.mjs';
import { renderMarkdown } from '../../md-render.mjs';
import { withoutVisualizeReferences } from '../../visualize-reference.mjs';
import { attachmentListItem, paintUserBody } from '../../user-message.mjs';
import { paintMessageRefs } from '../../message-refs.mjs';
import { Button } from '../components/Button';
import { t } from './history-text';

type Attachment = Parameters<typeof attachmentListItem>[0];
type References = Parameters<typeof withoutVisualizeReferences>[1];

export function MarkdownBody({ text, references, className = 'body', raw }: {
  text: string; references?: References; className?: string; raw?: boolean;
}) {
  const html = renderMarkdown(raw ? withoutVisualizeReferences(text, references) : text, { t });
  const mount = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    mountRenderedMarkdown(node, html);
    paintMessageRefs(node);
  }, [html]);
  return <div className={`${className} md-content`} data-raw={raw ? text : undefined} ref={mount} />;
}

export function UserMessageBody({ text, attachments, markdown = true, onMounted }: {
  text: string; attachments?: Attachment[]; markdown?: boolean; onMounted?: () => void;
}) {
  const mount = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    paintUserBody(node, text, attachments, { markdown });
    node.classList.toggle('md-content', markdown);
    onMounted?.();
  }, [text, attachments, markdown, onMounted]);
  return <div className="body" ref={mount} />;
}

export function ThinkingContents({ label, text }: { label: string; text: string }) {
  return <><summary>{label}</summary><div className="think-body">{text}</div></>;
}

export function AttachmentListControl({ attachments, openList }: {
  attachments: Attachment[];
  openList: (anchor: HTMLButtonElement, items: ReturnType<typeof attachmentListItem>[]) => void;
}) {
  const count = attachments.length;
  if (!count) return null;
  const label = t('chat.attachList.openList', { count, n: count });
  return <Button className="msg-tool msg-tool-atts" aria-haspopup="dialog"
    aria-label={label} title={label} onClick={event => openList(event.currentTarget, attachments.map(attachmentListItem))}>
    <svg viewBox="0 0 24 24" className="i"><path d="M21.4 11.05l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.9-9.9a4 4 0 0 1 5.66 5.66l-9.9 9.9a2 2 0 0 1-2.83-2.83l9.2-9.2" /></svg>
    <span className="msg-tool-n" aria-hidden="true">{count}</span><span className="msg-tool-caret" aria-hidden="true">▾</span>
  </Button>;
}

export function HistoryMessage({ role, at, uuid, hitUuid, className, heading, children }: {
  role: 'user' | 'assistant'; at?: string; uuid?: string; hitUuid?: string; className?: string;
  heading?: ReactNode; children: ReactNode;
}) {
  const type = role === 'user' ? 'user' : 'ai';
  return <div className={['m', type, className].filter(Boolean).join(' ')} data-role={role}
    data-at={at || undefined} data-uuid={uuid} data-hit-uuid={hitUuid}>{heading}{children}</div>;
}
