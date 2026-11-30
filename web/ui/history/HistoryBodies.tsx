import { createPortal, flushSync } from 'react-dom';
import type { ComponentProps, ReactNode } from 'react';
import { AttachmentListControl, MarkdownBody, UserMessageBody } from './MessageBody';
import { CommandContents, ShellSkipAction, TerminalContents } from './TerminalOutput';
import { CompactionBoundaryContents } from './ContextUsage';
import { AuthFailureContents } from './AuthFailure';
import { SecretRequestContents } from './SecretRequestCard';
import { ChromeActivityContents, type TimelineEventData } from './TimelineEvent';
import { QuestionCardContents } from './QuestionCard';
import { ToolInputPairs, toolInputEntries } from './ToolLog';

interface Placement {
  key: number;
  target: HTMLElement;
  content: ReactNode;
  afterCommit?: (root: HistoryRoot) => void;
}

interface HistoryRoot {
  render: (children: ReactNode) => void;
  unmount: () => void;
}

// History is already painted in chunks. Commit the bodies in each chunk
// together before scroll restoration, and keep retained rows mounted.
export function createHistoryBodies(thread: HTMLElement, makeRoot: () => HistoryRoot) {
  const batches = new Map<HistoryRoot, Placement[]>();
  const users = new WeakSet<HTMLElement>();
  let pending: Placement[] = [];
  let key = 0;
  const render = (root: HistoryRoot, placements: Placement[]) => root.render(
    placements.map(({ key, target, content }) => createPortal(content, target, key)),
  );
  function mount(placements: Placement[]) {
    const root = makeRoot();
    batches.set(root, placements);
    flushSync(() => render(root, placements));
    for (const placement of placements) {
      placement.afterCommit?.(root);
      delete placement.afterCommit;
    }
  }
  function projector(target: HTMLElement) {
    const root = makeRoot();
    const id = key++;
    return (content: ReactNode) => {
      const placements = [{ key: id, target, content }];
      batches.set(root, placements);
      flushSync(() => render(root, placements));
    };
  }
  const observer = new MutationObserver(records => {
    if (!records.some(record => record.removedNodes.length)) return;
    for (const [root, placements] of batches) {
      const kept = placements.filter(({ target }) => thread.contains(target));
      if (kept.length === placements.length) continue;
      if (kept.length) {
        batches.set(root, kept);
        render(root, kept);
      } else {
        batches.delete(root);
        root.unmount();
      }
    }
  });
  observer.observe(thread, { childList: true, subtree: true });

  return {
    assistant(target: HTMLElement, text: string, references: ComponentProps<typeof MarkdownBody>['references']) {
      pending.push({ target, key: key++, content: <MarkdownBody text={text} references={references} raw /> });
    },
    user(target: HTMLElement, props: ComponentProps<typeof UserMessageBody>) {
      users.add(target);
      pending.push({ target, key: key++, content: <UserMessageBody {...props} /> });
    },
    attachmentControl(message: HTMLElement, body: Element | null, props: ComponentProps<typeof AttachmentListControl>, deferred: boolean) {
      if (!users.has(message)) return false;
      if (!props.attachments.length) return true;
      const target = document.createElement('div');
      target.className = 'msg-tools';
      if (body) body.after(target);
      else message.append(target);
      const placement = { target, key: key++, content: <AttachmentListControl {...props} /> };
      if (deferred) pending.push(placement);
      else mount([placement]);
      return true;
    },
    chromeActivity(event: TimelineEventData, deferred: boolean) {
      if (event.kind !== 'chromeHandover' && event.kind !== 'chromeProfile' && event.kind !== 'chromeDownload') return null;
      const target = document.createElement('div');
      target.className = 'cc-line';
      const placement = { target, key: key++, content: <ChromeActivityContents event={event} /> };
      if (deferred) pending.push(placement);
      else mount([placement]);
      return target;
    },
    command(target: HTMLElement, props: ComponentProps<typeof CommandContents>, deferred: boolean) {
      const placement = { target, key: key++, content: <CommandContents {...props} /> };
      if (deferred) pending.push(placement);
      else mount([placement]);
    },
    shellSkip(target: HTMLElement, props: ComponentProps<typeof ShellSkipAction>, deferred: boolean) {
      const placement = { target, key: key++, content: <ShellSkipAction {...props} /> };
      if (deferred) pending.push(placement);
      else mount([placement]);
    },
    terminal(target: HTMLElement, deferred: boolean) {
      let paint = deferred ? null : projector(target);
      const placement: Placement = { target, key: key++, content: null };
      if (deferred) {
        pending.push(placement);
        placement.afterCommit = root => {
          target.scrollTop = target.scrollHeight;
          paint = content => {
            const placements = batches.get(root);
            if (!placements?.includes(placement)) return;
            placement.content = content;
            flushSync(() => render(root, placements));
          };
        };
      }
      return (props: ComponentProps<typeof TerminalContents>) => {
        const content = <TerminalContents {...props} />;
        if (!paint) { placement.content = content; return; }
        const position = target.scrollTop;
        const follow = target.scrollHeight - position - target.clientHeight < 30;
        paint(content);
        target.scrollTop = follow ? target.scrollHeight : position;
      };
    },
    toolInput(input: Record<string, unknown>, deferred: boolean) {
      const entries = toolInputEntries(input);
      if (!entries.length) return null;
      const target = document.createElement('div');
      target.className = 'tc-kv';
      const placement = { target, key: key++, content: <ToolInputPairs entries={entries} /> };
      if (deferred) pending.push(placement);
      else mount([placement]);
      return target;
    },
    compaction(target: HTMLElement, props: ComponentProps<typeof CompactionBoundaryContents>) {
      mount([{ key: key++, target, content: <CompactionBoundaryContents {...props} /> }]);
    },
    auth(target: HTMLElement) {
      const paint = projector(target);
      return (props: ComponentProps<typeof AuthFailureContents>) => paint(<AuthFailureContents {...props} />);
    },
    secretRequest(target: HTMLElement) {
      const paint = projector(target);
      return (props: ComponentProps<typeof SecretRequestContents>) => paint(<SecretRequestContents {...props} />);
    },
    closedQuestion(target: HTMLElement) {
      const paint = projector(target);
      return (props: ComponentProps<typeof QuestionCardContents>) => paint(<QuestionCardContents {...props} />);
    },
    project(target: HTMLElement, content: ReactNode) { mount([{ key: key++, target, content }]); },
    commit() {
      if (!pending.length) return;
      const placements = pending;
      pending = [];
      mount(placements);
    },
    dispose() {
      observer.disconnect();
      for (const root of batches.keys()) root.unmount();
      batches.clear();
    },
  };
}
