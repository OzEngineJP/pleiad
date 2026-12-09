import { Fragment, type ReactNode } from 'react';
import { handoffMark, handoffSummary, reasonLabel } from '../../browser-handoff-card.mjs';
import { waitedMinutes, waitState } from '../../chrome-wait-card.mjs';
import { Button } from '../components/Button';
import { ApprovalHeading, CardResult, RunMark, type CardStatus } from './HistoryCard';
import { MarkdownBody } from './MessageBody';
import { t } from './history-text';

const address = 'chrome://inspect/#remote-debugging';
// i18n-dynamic: ui:chat.browserHandoff.
const K = 'chat.browserHandoff.';
const C = 'chat.browserHandoff.connect.';
const permissionNotes: Record<string, string> = {
  'screen-permission': 'macScreenPermission', 'accessibility-permission': 'macAccessibilityPermission',
  'chrome-data-permission': 'macChromeDataPermission',
};

interface BrowserHandoff {
  reason: string;
  state: string;
  agent?: string;
  assist?: string;
  message?: string;
  enable?: boolean;
  auto?: boolean;
  dialog?: boolean;
  setupReason?: string;
  waitingTasks?: { current?: boolean; title?: string; taskId?: string }[];
  windowTitle?: string;
}

type BrowserChoice = 'decline' | 'takeOver' | 'operateHere' | 'resume' | 'openScreen' | 'enable' | 'consent' | 'connect' | 'raiseDialog';

function ConnectQuestion({ question, explain }: { question: string; explain: string }) {
  return <div className="cu-ap bh-ask">
    <div className="ln"><span className="lbl">{t('chat.computerApproval.label')}</span>
      <span className="q"><span className="qt">{question}</span></span></div>
    <div className="expl">{explain}</div>
  </div>;
}

type BrowserHandoffProps = {
  handoff: BrowserHandoff; agent?: string; status?: CardStatus; busy?: boolean; copied?: boolean; settled?: string;
  remote?: boolean; canOpenScreen?: boolean; onHostScreen?: boolean; details?: ReactNode;
  choose: (action: BrowserChoice) => void; copy: (address: string) => void;
};

export function BrowserHandoffCard(props: BrowserHandoffProps) {
  const done = props.settled !== undefined;
  return <div className={done ? 'm card done' : 'm card'}><div className={done ? 'card done' : 'card'}>
    <BrowserHandoffContents {...props} />
  </div></div>;
}

export function BrowserHandoffContents({ handoff: h, agent, status, busy, copied, settled, remote, canOpenScreen, onHostScreen = true, details, choose, copy }: BrowserHandoffProps) {
  const button = (label: string, action: BrowserChoice, className = 'btn') => <Button key={action}
    className={className} disabled={busy} onClick={() => choose(action)}>{label}</Button>;
  const decline = (label = t(K + 'decline')) => button(label, 'decline', 'btn btn-quiet');
  const primary = (label: string, action: BrowserChoice) => button(label, action, 'btn btn-primary');
  const note = (text: string) => <p className="browser-setting-note">{text}</p>;
  const working = (text: string) => <div className="bh-working"><RunMark /><span className="visually-hidden">{text}</span></div>;
  const steps = <ol className="bh-steps">
    <li><span className="n">1</span><span>{t(C + 'step1')}<span className="bh-addr">
      <code>{address}</code><Button className="btn btn-quiet bh-copy" onClick={() => copy(address)}>
        {copied ? t('settings.browser.agentBrowser.setup.copied') : t(C + 'copy')}</Button></span></span></li>
    <li><span className="n">2</span><span>{t(C + 'step2')}</span></li>
  </ol>;
  let body: ReactNode;
  let actions: ReactNode = decline();
  if (h.reason !== 'connect') {
    const operating = h.state === 'operating';
    body = <>
      {operating && <div className="bh-lead">{t(K + 'operating')}</div>}
      {h.message && <MarkdownBody className="body bh-message" text={h.message} />}
      {operating && note(t(K + 'returnHint'))}
      {h.waitingTasks && h.waitingTasks.length > 1 && <ul className="bh-waiting-tasks">{h.waitingTasks.map((task, index) =>
        <li key={task.taskId ?? index} className={task.current ? 'current' : undefined}>{task.title || task.taskId || ''}
          {task.current && <small className="bh-current">{' · ' + t(K + 'waitingCurrent')}</small>}</li>)}</ul>}
      {h.windowTitle && <small className="bh-window">{h.windowTitle}</small>}
    </>;
    actions = operating ? <>
      {canOpenScreen && button(t('control:openScreen'), 'openScreen', 'btn btn-quiet')}
      {primary(t('tabs:display.resume'), 'resume')}
    </> : <>
      {decline()}
      {remote ? <>{button(t(K + 'operateOnPc'), 'takeOver')}{primary(t(K + 'operateHere'), 'operateHere')}</>
        : primary(t(K + 'operate'), 'takeOver')}
    </>;
  } else if (h.state === 'setup') {
    const failed = h.assist === 'enable-failed';
    if (h.assist === 'enabling') body = working(t(C + 'enabling'));
    else if (h.enable && !failed) {
      body = <><ConnectQuestion question={t(C + 'enableQuestion')} explain={t(C + 'enableExplain')} />
        <details className="bh-manual"><summary>{t(C + 'manual')}</summary>{steps}{note(t(C + 'auto'))}{!onHostScreen && note(t(C + 'hostScreenOnly'))}</details></>;
      actions = <>{h.auto && <span className="bh-left">{t(C + 'enableAlways')}</span>}
        {decline(t('chat.approval.deny'))}{primary(t(C + 'enableAllow'), 'enable')}</>;
    } else {
      const permissionNote = permissionNotes[h.setupReason ?? ''];
      body = <><div className="bh-lead">{failed ? t(C + 'enableFailed') : t('settings.browser.agentBrowser.setup.status')}</div>
        {note(t(C + (failed ? 'enableFailedNote' : 'auto')))}{steps}{!onHostScreen && note(t(C + 'hostScreenOnly'))}{permissionNote && note(t(C + permissionNote))}</>;
      actions = <>{decline()}{h.enable && failed && primary(t('settings.browser.agentBrowser.denied.retry'), 'enable')}</>;
    }
  } else if (h.state === 'consent') {
    body = <ConnectQuestion question={t(C + 'question', { agent: h.agent || t('chat.computerApproval.agent') })} explain={t(C + 'explain')} />;
    actions = <><span className="bh-left">{t(C + 'blocking')}</span>{decline(t('chat.approval.deny'))}{primary(t('chat.approval.allow'), 'consent')}</>;
  } else if (h.state === 'denied') {
    body = <><div className="bh-lead">{t('settings.browser.agentBrowser.denied.status')}</div>
      {!onHostScreen && note(t(C + 'hostScreenOnly'))}</>;
    actions = <>{decline()}{onHostScreen && primary(t('settings.browser.agentBrowser.denied.retry'), 'connect')}</>;
  } else if (h.assist === 'allowing') body = working(t(C + 'allowing'));
  else {
    body = <><div className="bh-lead">{t('settings.browser.agentBrowser.permission.status')}</div>
      {note(h.assist === 'allow-failed' ? t(C + 'allowFailedNote') : t('settings.browser.agentBrowser.permission.note'))}
      {!onHostScreen && note(t(C + 'hostScreenOnly'))}</>;
    actions = <>{decline()}{onHostScreen && h.dialog && primary(t('settings.browser.agentBrowser.permission.raise'), 'raiseDialog')}</>;
  }
  const done = settled !== undefined;
  const mark = handoffMark(t, h);
  return <>
    <div className="card-head">
      {done ? <span className="card-kind">{t('chat.approval.done')}</span> : <ApprovalHeading mark={mark} />}
      <span className="desc">{handoffSummary(t, h, agent)}</span>
      {done && <span className="res">{settled}</span>}
    </div>
    {!done && <><div className="bh-body">{body}</div>
      <div className="card-actions"><CardResult status={status} />{details}{actions}</div></>}
  </>;
}

// i18n-dynamic: ui:chat.chromeWait.
const W = 'chat.chromeWait.';

type ChromeWaitProps = {
  wait: Pick<BrowserHandoff, 'reason' | 'state' | 'message'> & { since?: string }; host: string; online: boolean;
  title?: string; now: number; busy?: boolean; settled?: string; status?: CardStatus; details?: ReactNode; skip: () => void;
  ownSettlement?: boolean;
  openDetail?: () => void;
};

export function ChromeWaitCard(props: ChromeWaitProps) {
  const { online, settled, title = '' } = props;
  const done = settled !== undefined;
  const mark = t('chat.browserHandoff.headingMark');
  return <div className={done ? 'm card done' : 'm card'}>
    <div className={['card cw-card', done && 'done', !online && 'relay-offline'].filter(Boolean).join(' ')}
      role="group" aria-label={`${mark} ${title}`.trim()}>
      <ChromeWaitContents {...props} />
    </div>
  </div>;
}

export function ChromeWaitContents({ wait, host, online, title = '', now, busy, settled, status, details, skip, ownSettlement, openDetail }: ChromeWaitProps) {
  const state = waitState(wait);
  const minutes = waitedMinutes(wait.since, now);
  const duration = minutes === null ? '' : t(W + 'waited', { minutes });
  const waiting = state !== 'setup' ? duration : minutes === null ? t(W + 'setup.auto') : t(W + 'setup.auto') + t(W + 'join') + duration;
  const rich = (key: string, vars?: Record<string, unknown>) => t(W + key, { host: '\uE001', address: '\uE002', ...vars })
    .split(/([\uE001\uE002])/).map((piece, index) => <Fragment key={index}>{piece === '\uE001'
      ? <b className="cw-host">{host}</b> : piece === '\uE002' ? <code className="cw-addr">{address}</code> : piece}</Fragment>);
  const mark = t('chat.browserHandoff.headingMark');
  const note = (key: string) => <p className="cw-note">{t(W + key, { host })}</p>;
  const done = settled !== undefined;
  if (ownSettlement) return <div className="card-head"><span className="card-kind">{settled}</span></div>;
  return <>
      <div className="card-head">
        {done ? <span className="card-kind">{mark}</span> : <ApprovalHeading mark={mark} />}
        <span className="desc">{title}</span><span className="relay-host">{t('chat.approval.relay.host', { host })}</span>
        {done && <span className="res">{settled}</span>}
      </div>
      {!done && <>
        <div className="cw-body" aria-live="polite">
          <div className="cw-lead">{rich(state + '.lead', state === 'asked' ? { reason: reasonLabel(t, wait.reason) } : undefined)}</div>
          {state === 'setup' && <ol className="cw-steps"><li><span className="n">1</span><span>{rich('setup.step1')}</span></li>
            <li><span className="n">2</span><span>{t(W + 'setup.step2')}</span></li></ol>}
          {state === 'denied' && note('denied.note')}
          {(state === 'asked' || state === 'operating') && wait.message && <MarkdownBody className="body cw-message" text={wait.message} />}
          {!online && note('offline')}
        </div>
        <div className="card-actions">
          <CardResult liveClass="cw-live" status={status}>{online && <><RunMark />{waiting}</>}</CardResult>{details}
          {openDetail && <Button className="btn btn-quiet" onClick={openDetail}>{t('chat.approval.relay.viewDetail')}</Button>}
          <Button className="btn" disabled={busy || !online} onClick={() => skip()}>{t(W + 'skip')}</Button>
        </div>
      </>}
  </>;
}
