import { createPortal, flushSync } from 'react-dom';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { AttachmentListControl, MarkdownBody, ThinkingContents, UserMessageBody } from './MessageBody';
import { CommandContents, ShellHeading, TerminalContents } from './TerminalOutput';
import { InterruptionContents, SystemMessage, TaskResult } from './SystemMessage';
import { BranchRow, type BranchRowProps } from './BranchRow';
import { paintTerminalPreservingScroll } from '../../terminal.mjs';
import { hide } from '../../motion.mjs';
import { CompactionBoundaryContents, RebuildBoundaryContents } from './ContextUsage';
import { OriginFacts } from './OriginFacts';
import { AuthFailureContents, AuthResentContents } from './AuthFailure';
import { ConnectorsFailure, type ConnectorsFailureProps } from './ConnectorsFailure';
import { SecretRequestContents } from './SecretRequestCard';
import { TimelineEvent, type TimelineEventData } from './TimelineEvent';
import { QuestionCardContents } from './QuestionCard';
import { ActionApprovalContents, ComputerApprovalBody, HostApprovalNotice, InlinePermissionContents, OthersApprovalNotice, PermissionCardContents, SettingApprovalBody } from './PermissionCard';
import { BrowserHandoffContents, ChromeWaitContents } from './BrowserHandoffCard';
import { ComputerWait, ToolComputerActions, ToolInput, ToolInputDetails, ToolInputJson, ToolLoadNote, ToolResultContents,
  ToolResultFiles, ToolResultImage, ToolResultReason } from './ToolLog';
import { PresentContents, presentKind, type PresentEvent } from './PresentCard';
import { HistoryIcon, ToolHeading, ToolStatus, ToolTiming } from './ToolHeading';
import { ToolBundle } from './ToolBundle';
import { DelegateDetails, DelegateOpen, DelegateRouting, DelegateRouteLine, type DelegateCardData } from './DelegateCard';
import { OlderHistory } from './HistoryWait';
import { MessageHeader } from './MessageHeader';
import { DeliveryFailure } from './DeliveryFailure';
import { UnsentMessage, type UnsentMessageProps } from './UnsentMessage';
import { RunningToolControls } from './RunningToolControls';
import { Tabs } from '../components/Tabs';
import { Button } from '../components/Button';
import { RunningMark } from '../components/RunningMark';
import { t } from './history-text';

interface Placement {
  key: number;
  target: Element;
  content: ReactNode;
  afterCommit?: (root: HistoryRoot) => void;
}

interface HistoryRoot {
  render: (children: ReactNode) => void;
  unmount: () => void;
}

function CloudStoppedAction({ label, onStart }: { label: string; onStart: () => void }) {
  const [started, setStarted] = useState(false);
  return <Button className="btn" disabled={started} onClick={() => {
    setStarted(true);
    Promise.resolve(onStart()).catch(() => {});
  }}>{label}</Button>;
}

// History is already painted in chunks. Commit the bodies in each chunk
// together before scroll restoration, and keep retained rows mounted.
export function createHistoryBodies(thread: HTMLElement, makeRoot: () => HistoryRoot, workDialog?: HTMLElement) {
  const batches = new Map<HistoryRoot, Placement[]>();
  const attached = new WeakMap<Element, HistoryRoot>();
  const interruptions = new WeakMap<HTMLElement, (content: ReactNode) => void>();
  const deliveryStatuses = new WeakMap<HTMLElement, (content: ReactNode) => void>();
  const activeDeliveryStatuses = new WeakSet<HTMLElement>();
  const activeDeliveryFailures = new WeakSet<HTMLElement>();
  let pending: Placement[] = [];
  let liveTool: Placement[] | undefined;
  const spines = new WeakMap<Element, (content: ReactNode) => void>();
  let spineDraw = 0;
  let key = 0;
  let active = true;
  const render = (root: HistoryRoot, placements: Placement[]) => root.render(
    placements.map(({ key, target, content }) => createPortal(content, target, key)),
  );
  function mount(placements: Placement[]) {
    if (!active) return;
    const root = makeRoot();
    batches.set(root, placements);
    for (const { target } of placements) attached.set(target, root);
    flushSync(() => render(root, placements));
    for (const placement of placements) {
      placement.afterCommit?.(root);
      delete placement.afterCommit;
    }
  }
  function projector(target: Element) {
    let root: HistoryRoot | undefined;
    const id = key++;
    return (content: ReactNode) => {
      if (!active || (root && !batches.has(root))) return;
      const mounted = root ??= makeRoot();
      const placements = [{ key: id, target, content }];
      batches.set(mounted, placements);
      attached.set(target, mounted);
      flushSync(() => render(mounted, placements));
    };
  }
  function paintDeliveryStatus(target: HTMLElement, content: ReactNode) {
    let paint = deliveryStatuses.get(target);
    if (!paint) {
      paint = projector(target);
      deliveryStatuses.set(target, paint);
    }
    activeDeliveryStatuses.add(target);
    paint(content);
  }
  function bind(target: HTMLElement, deferred: boolean) {
    const queue = deferred ? pending : liveTool;
    if (!queue) return projector(target);
    const placement: Placement = { target, key: key++, content: null };
    queue.push(placement);
    let batch: HistoryRoot | undefined;
    placement.afterCommit = root => { batch = root; };
    return (content: ReactNode) => {
      placement.content = content;
      if (!batch) return;
      const placements = batches.get(batch);
      if (placements?.includes(placement)) flushSync(() => render(batch!, placements));
    };
  }
  // Rows that release() already took the bodies of; the observer must not walk them again.
  const released = new WeakSet<Node>();
  const observer = new MutationObserver(records => {
    const affected = new Set<HistoryRoot>();
    for (const record of records) {
      for (const removed of record.removedNodes) {
        // Elements of any namespace: the spine is an SVG element that holds a root of its own.
        if (removed.nodeType !== 1 || removed.isConnected || released.has(removed)) continue;
        const detached: Element[] = [removed as Element];
        while (detached.length) {
          const target = detached.pop()!;
          const root = attached.get(target);
          if (root) affected.add(root);
          for (const child of target.children) detached.push(child);
        }
      }
    }
    for (const root of affected) {
      const placements = batches.get(root);
      if (!placements) continue;
      const kept = placements.filter(({ target }) => target.isConnected);
      if (kept.length === placements.length) continue;
      for (const { target } of placements) {
        if (!target.isConnected && attached.get(target) === root) attached.delete(target);
      }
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
  if (workDialog) observer.observe(workDialog, { childList: true, subtree: true });

  return {
    deliveryFailure(target: HTMLElement, id: string, props: ComponentProps<typeof DeliveryFailure>) {
      activeDeliveryFailures.add(target);
      paintDeliveryStatus(target, <DeliveryFailure key={id} {...props} />);
    },
    unsentMessage(target: HTMLElement, props: UnsentMessageProps) {
      activeDeliveryFailures.delete(target);
      target.classList.remove('outbox-status-mark', 'outbox-fix', 'conn-fail');
      target.classList.add('outbox-status-failed');
      delete target.dataset.connectors;
      paintDeliveryStatus(target, <UnsentMessage key={props.kind} {...props} />);
    },
    deliveryProgress(target: HTMLElement, label: string, markTitle?: string) {
      activeDeliveryFailures.delete(target);
      paintDeliveryStatus(target, <>{markTitle && <RunningMark title={markTitle} />}{label}</>);
    },
    hasDeliveryFailure: (target: HTMLElement) => activeDeliveryFailures.has(target),
    clearDeliveryStatus(target: HTMLElement) {
      activeDeliveryFailures.delete(target);
      if (activeDeliveryStatuses.delete(target)) deliveryStatuses.get(target)?.(null);
    },
    computerWait(target: HTMLElement, props: ComponentProps<typeof ComputerWait>) {
      projector(target)(<ComputerWait {...props} />);
    },
    runningTools(target: HTMLElement) {
      // The activity node moves between rows as streaming text arrives and can be reused after detaching.
      const root = makeRoot();
      return (props: ComponentProps<typeof RunningToolControls>) => {
        flushSync(() => root.render(createPortal(<RunningToolControls {...props} />, target)));
      };
    },
    messageHeader(target: HTMLElement, deferred: boolean) {
      const paint = bind(target, deferred);
      return (props: ComponentProps<typeof MessageHeader>) => paint(<MessageHeader {...props} />);
    },
    older(target: HTMLElement, kind: ComponentProps<typeof OlderHistory>['kind'], onRetry: () => void) {
      projector(target)(<OlderHistory kind={kind} onRetry={onRetry} />);
    },
    branchRow(target: HTMLElement) {
      const paint = projector(target);
      return (props: BranchRowProps) => paint(<BranchRow {...props} />);
    },
    spine(target: SVGElement, segments: string[]) {
      let paint = spines.get(target);
      if (!paint || !attached.has(target)) spines.set(target, paint = projector(target));
      // New elements on every redraw: `.spine path` transitions stroke and width, which a redraw must not animate.
      const draw = spineDraw++;
      paint(segments.map((d, i) => <path key={`${draw}:${i}`} d={d} />));
    },
    isActive: () => active,
    interruption(target: HTMLElement, props: ComponentProps<typeof InterruptionContents>, deferred = false) {
      let paint = interruptions.get(target);
      if (!paint) {
        paint = bind(target, deferred);
        interruptions.set(target, paint);
      }
      paint(<InterruptionContents {...props} />);
    },
    taskResult(target: HTMLElement, props: ComponentProps<typeof TaskResult>, deferred: boolean) {
      bind(target, deferred)(<TaskResult {...props} />);
    },
    systemMessage(target: HTMLElement, props: ComponentProps<typeof SystemMessage>, deferred: boolean) {
      bind(target, deferred)(<SystemMessage {...props} />);
    },
    cloudStopped(target: HTMLElement, { label, onStart }: { label: string; onStart: () => void }, deferred = false) {
      bind(target, deferred)(<>{' '}<CloudStoppedAction label={label} onStart={onStart} /></>);
    },
    mountTool<T>(draw: () => T) {
      const previous = liveTool;
      const placements: Placement[] = [];
      liveTool = placements;
      try { return draw(); }
      finally {
        liveTool = previous;
        if (placements.length) mount(placements);
      }
    },
    delegateRouting(target: HTMLElement) {
      const paint = projector(target);
      return (props: ComponentProps<typeof DelegateRouting>) => paint(<DelegateRouting {...props} />);
    },
    delegateRouteLine(target: HTMLElement, props: ComponentProps<typeof DelegateRouteLine>) {
      projector(target)(<DelegateRouteLine {...props} />);
    },
    toolBundle(target: HTMLElement) {
      const paint = projector(target);
      return (props: ComponentProps<typeof ToolBundle>) => paint(<ToolBundle {...props} />);
    },
    fork(container: HTMLElement) {
      return createHistoryBodies(container, makeRoot);
    },
    toolHeading(target: HTMLElement, deferred: boolean) {
      const paint = bind(target, deferred);
      return (props: ComponentProps<typeof ToolHeading>) => paint(<ToolHeading {...props} />);
    },
    delegate(details: HTMLElement, action: HTMLElement) {
      const paintDetails = projector(details), paintAction = projector(action);
      return (data: DelegateCardData | null) => {
        paintDetails(data && <DelegateDetails key={data.taskId} data={data} />);
        paintAction(data && <DelegateOpen key={data.taskId} data={data} />);
      };
    },
    toolTiming(target: HTMLElement, deferred: boolean) {
      const paint = bind(target, deferred);
      return (time: string | undefined, parts: string[]) => paint(<ToolTiming time={time} parts={parts} />);
    },
    toolStatus(target: HTMLElement, deferred: boolean) {
      const paint = bind(target, deferred);
      return (props: ComponentProps<typeof ToolStatus>) => paint(<ToolStatus {...props} />);
    },
    toolTabs(target: HTMLElement, { main, input, label, icon, inputIcon, choose }: {
      main: HTMLElement; input: HTMLElement; label: string;
      icon: ComponentProps<typeof HistoryIcon>['paths']; inputIcon: ComponentProps<typeof HistoryIcon>['paths'];
      choose: (id: 'main' | 'input') => void;
    }, deferred: boolean) {
      const paint = bind(target, deferred);
      const items = [{ id: 'main', label: <><HistoryIcon paths={icon} />{label}</> },
        { id: 'input', label: <><HistoryIcon paths={inputIcon} />{t('timeline.tool.tab.input')}</> }];
      return (selected: 'main' | 'input') => paint(<Tabs label={t('timeline.tool.content')} items={items}
        selected={selected} onSelect={id => choose(id === 'input' ? 'input' : 'main')} className="seg tc-tabs">
        <div style={{ display: 'contents' }} ref={node => {
          if (node && main.parentNode !== node) node.append(main, input);
          main.classList.toggle('on', selected === 'main');
          input.classList.toggle('on', selected === 'input');
        }} />
      </Tabs>);
    },
    observe(container: HTMLElement) {
      observer.observe(container, { childList: true, subtree: true });
    },
    thinking(target: HTMLElement, deferred = false) {
      const paint = bind(target, deferred);
      return (label: string, text: string) => paint(<ThinkingContents label={label} text={text} />);
    },
    assistant(target: HTMLElement, text: string, references: ComponentProps<typeof MarkdownBody>['references']) {
      pending.push({ target, key: key++, content: <MarkdownBody text={text} references={references} raw /> });
    },
    user(target: HTMLElement, props: ComponentProps<typeof UserMessageBody>) {
      pending.push({ target, key: key++, content: <UserMessageBody {...props} /> });
    },
    attachmentControl(message: HTMLElement, body: Element | null, props: ComponentProps<typeof AttachmentListControl>, deferred: boolean) {
      if (!props.attachments.length) return;
      const target = document.createElement('div');
      target.className = 'msg-tools';
      if (body) body.after(target);
      else message.append(target);
      const placement = { target, key: key++, content: <AttachmentListControl {...props} /> };
      if (deferred) pending.push(placement);
      else mount([placement]);
    },
    timeline(event: TimelineEventData, deferred: boolean, options: Omit<ComponentProps<typeof TimelineEvent>, 'event' | 'logo'> & {
      makeLogo?: (id: string) => HTMLElement;
    } = {}) {
      const { makeLogo, ...props } = options;
      const changeAgent = event.kind === 'settingsChange' && event.settingsChange?.changes?.some(change => change?.field === 'backend');
      const target = document.createElement(changeAgent ? 'details' : 'div');
      if (event.kind === 'git') void hide(target);
      target.className = event.kind === 'worktree' ? 'wt-line'
        : event.kind === 'settingsChange' ? (changeAgent ? 'st-line st-line-more' : 'st-line')
          : event.kind === 'chromeClosed' ? 'cc-closed' : event.kind === 'git' ? '' : 'cc-line';
      const logo = makeLogo ? (id: string) => <span style={{ display: 'contents' }} ref={node => {
        if (node && !node.firstChild) node.append(makeLogo(id));
      }} /> : undefined;
      const content = (mode = props.worktreeMode) => <TimelineEvent {...props} event={event} contentsOnly worktreeMode={mode} logo={logo} />;
      const placement: Placement = { target, key: key++, content: event.kind === 'git' ? null : content() };
      if (event.kind === 'worktree' && event.worktree) {
        const row = Object.assign(target, {
          worktreeNote: event.worktree,
          projectWorktree(mode: ComponentProps<typeof TimelineEvent>['worktreeMode']) {
            target.dataset.mode = mode ?? 'here';
            placement.content = content(mode);
            if (root) {
              const placements = batches.get(root);
              if (placements?.includes(placement)) flushSync(() => render(root!, placements));
            }
          },
        });
        let root: HistoryRoot | undefined;
        row.dataset.worktreeId = event.worktree.id ?? '';
        row.dataset.mode = props.worktreeMode ?? 'here';
        placement.afterCommit = mounted => { root = mounted; };
      }
      if (deferred) pending.push(placement);
      else mount([placement]);
      return target;
    },
    command(target: HTMLElement, deferred: boolean) {
      const paint = bind(target, deferred);
      return (props: ComponentProps<typeof CommandContents>) => paint(<CommandContents {...props} />);
    },
    present(event: PresentEvent, deferred: boolean) {
      const target = document.createElement('figure');
      const kind = presentKind(event);
      const visualize = kind === 'visualization' && !event.truncated && !event.error;
      target.className = [`present present-${kind}`, visualize && 'visualize-seamless',
        visualize && event.mode === 'wide' && 'visualize-wide'].filter(Boolean).join(' ');
      const placement = { target, key: key++, content: <PresentContents event={event} card={target} /> };
      if (deferred) pending.push(placement);
      else mount([placement]);
      return target;
    },
    shellHeading(target: HTMLElement, deferred: boolean) {
      const paint = bind(target, deferred);
      return (props: ComponentProps<typeof ShellHeading>) => paint(<ShellHeading {...props} />);
    },
    terminal(target: HTMLElement, deferred: boolean) {
      const queue = deferred ? pending : liveTool;
      let paint = queue ? null : projector(target);
      const placement: Placement = { target, key: key++, content: null };
      if (queue) {
        queue.push(placement);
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
        const current = paint;
        if (!current) { placement.content = content; return; }
        paintTerminalPreservingScroll(target, () => current(content));
      };
    },
    toolInput(target: HTMLElement, outputSlot: HTMLElement, delegated: boolean, tabbed: boolean, deferred: boolean) {
      const paint = bind(target, deferred);
      return (input: Record<string, unknown>) => paint(tabbed ? <ToolInput input={input} delegated={delegated} outputSlot={outputSlot} />
        : <ToolInputJson input={input} outputSlot={outputSlot} />);
    },
    toolResult(target: HTMLElement, text: string, partial: boolean, deferred: boolean) {
      const placement = { target, key: key++, content: <ToolResultContents text={text} partial={partial} /> };
      if (deferred) pending.push(placement);
      else mount([placement]);
    },
    toolResultDetails(target: HTMLElement, { reason, actions }: {
      reason?: ComponentProps<typeof ToolResultReason>; actions?: ComponentProps<typeof ToolComputerActions>['actions'];
    }, deferred: boolean) {
      const content = reason ? <ToolResultReason {...reason} /> : actions && <ToolComputerActions actions={actions} />;
      const placement = { target, key: key++, content };
      if (deferred) pending.push(placement);
      else mount([placement]);
    },
    toolDetails(target: HTMLElement, deferred: boolean) {
      const paint = bind(target, deferred);
      return (detail: ComponentProps<typeof ToolInputDetails>['detail'] | null) => paint(detail && <ToolInputDetails detail={detail} />);
    },
    toolLoad(target: HTMLElement, deferred: boolean) {
      const paint = bind(target, deferred);
      return (props: ComponentProps<typeof ToolLoadNote> | null) => paint(props && <ToolLoadNote {...props} />);
    },
    toolFiles(target: HTMLElement, files: ComponentProps<typeof ToolResultFiles>['files'], deferred: boolean) {
      const placement = { target, key: key++, content: <ToolResultFiles files={files} /> };
      if (deferred) pending.push(placement);
      else mount([placement]);
    },
    toolImage(target: HTMLElement, props: ComponentProps<typeof ToolResultImage>, deferred: boolean) {
      const placement = { target, key: key++, content: <ToolResultImage {...props} /> };
      if (deferred) pending.push(placement);
      else mount([placement]);
    },
    compaction(target: HTMLElement, props: ComponentProps<typeof CompactionBoundaryContents>) {
      mount([{ key: key++, target, content: <CompactionBoundaryContents {...props} /> }]);
    },
    rebuild(target: HTMLElement, props: ComponentProps<typeof RebuildBoundaryContents>) {
      mount([{ key: key++, target, content: <RebuildBoundaryContents {...props} /> }]);
    },
    originFacts(target: HTMLElement, props: ComponentProps<typeof OriginFacts>) {
      mount([{ key: key++, target, content: <OriginFacts {...props} /> }]);
    },
    auth(target: HTMLElement) {
      const paint = projector(target);
      return (props: ComponentProps<typeof AuthFailureContents>) => paint(<AuthFailureContents {...props} />);
    },
    authResent(target: HTMLElement, props: ComponentProps<typeof AuthResentContents>) {
      mount([{ key: key++, target, content: <AuthResentContents {...props} /> }]);
    },
    connectorsFailure(target: HTMLElement) {
      const paint = projector(target);
      return (props: ConnectorsFailureProps) => paint(<ConnectorsFailure {...props} />);
    },
    secretRequest(target: HTMLElement) {
      const paint = projector(target);
      return (props: ComponentProps<typeof SecretRequestContents>) => paint(<SecretRequestContents {...props} />);
    },
    question(target: HTMLElement) {
      const paint = projector(target);
      return (props: ComponentProps<typeof QuestionCardContents>) => paint(<QuestionCardContents {...props} />);
    },
    permission(target: HTMLElement) {
      const paint = projector(target);
      return (props: ComponentProps<typeof PermissionCardContents>) => paint(<PermissionCardContents {...props} />);
    },
    inlinePermission(target: HTMLElement) {
      const paint = projector(target);
      return (props: ComponentProps<typeof InlinePermissionContents>) => paint(<InlinePermissionContents {...props} />);
    },
    hostApproval(target: HTMLElement) {
      const paint = projector(target);
      return (props: ComponentProps<typeof HostApprovalNotice>) => paint(<HostApprovalNotice {...props} />);
    },
    othersApproval(target: HTMLElement) {
      const paint = projector(target);
      return (props: ComponentProps<typeof OthersApprovalNotice>) => paint(<OthersApprovalNotice {...props} />);
    },
    actionApproval(target: HTMLElement) {
      const paint = projector(target);
      return (props: Omit<ComponentProps<typeof ActionApprovalContents>, 'body'> & {
        computer?: ComponentProps<typeof ComputerApprovalBody>; setting?: ComponentProps<typeof SettingApprovalBody>;
      }) => {
        const { computer, setting, ...view } = props;
        paint(<ActionApprovalContents {...view} body={computer ? <ComputerApprovalBody {...computer} />
          : setting && <SettingApprovalBody {...setting} />} />);
      };
    },
    browserHandoff(target: HTMLElement) {
      const paint = projector(target);
      return (props: ComponentProps<typeof BrowserHandoffContents>) => paint(<BrowserHandoffContents {...props} />);
    },
    chromeWait(target: HTMLElement) {
      const paint = projector(target);
      return (props: ComponentProps<typeof ChromeWaitContents>) => paint(<ChromeWaitContents {...props} />);
    },
    project(target: HTMLElement, content: ReactNode) { mount([{ key: key++, target, content }]); },
    commit() {
      if (!pending.length) return;
      const placements = pending;
      pending = [];
      mount(placements);
    },
    /**
     * The pane is about to drop every row in `container`. Take their bodies over now, so the observer does not
     * walk every dropped node, and unmount the emptied roots when idle: nothing can see their detached targets.
     */
    release(container: HTMLElement) {
      const emptied: HistoryRoot[] = [];
      for (const [root, placements] of batches) {
        const kept = placements.filter(({ target }) => !container.contains(target));
        if (kept.length === placements.length) continue;
        for (const { target } of placements) {
          if (container.contains(target) && attached.get(target) === root) attached.delete(target);
        }
        if (kept.length) {
          batches.set(root, kept);
          render(root, kept);
        } else {
          batches.delete(root);
          emptied.push(root);
        }
      }
      for (const row of container.children) released.add(row);
      if (!emptied.length) return;
      const unmount = () => { for (const root of emptied) root.unmount(); };
      if (typeof requestIdleCallback === 'function') requestIdleCallback(unmount, { timeout: 1000 });
      else setTimeout(unmount);
    },
    dispose() {
      if (!active) return;
      active = false;
      pending = [];
      observer.disconnect();
      for (const root of batches.keys()) root.unmount();
      batches.clear();
    },
  };
}
