import type { ReactNode } from 'react';
import { t } from '../../../i18n.mjs';
import { megaBytes, pcName, pcNames, syncCodeText, syncStatusLine, syncTimeText } from '../../../plus-sync.mjs';
import { Button } from '../../components/Button';
import { Switch } from '../../components/Switch';
import type { createPlusSettings } from '../../../plus-settings-source.mjs';

type SyncView = ReturnType<ReturnType<typeof createPlusSettings>['getSnapshot']>['sync'];
type Wait = { kind?: string; approvers?: string[]; code?: string; deniedAt?: string; keyId?: string; byName?: string; relogin?: boolean };
type DeviceTime = { name?: string; at?: string };

function ApprovalLines({ wait }: { wait: Wait }) {
  const names = Array.isArray(wait.approvers) ? wait.approvers : [];
  if (wait.deniedAt) return <><p className="rm-warn">{t('settings.plus.syncJoinDenied')}</p><p className="rm-sub">{t('settings.plus.syncJoinDeniedHint')}</p></>;
  if (wait.code) {
    const code = syncCodeText(wait.code);
    return <>
      <p className="rm-sub">{names.length > 1 ? t('settings.plus.syncApproveOnAny', { names: pcNames(names) })
        : t('settings.plus.syncApproveOn', { name: pcName(names[0]) })}</p>
      <p className="rm-ccode sync-code" aria-label={`${t('settings.plus.syncCode')} ${code}`}>{code}</p>
    </>;
  }
  return names.length ? <p className="rm-sub">{t('settings.plus.syncWaitApprovalHint', { names: pcNames(names) })}</p> : null;
}

export function RemoteSpinner() {
  return <svg className="rm-spin" viewBox="0 0 16 16" aria-hidden="true">
    <circle className="rm-spin-track" cx="8" cy="8" r="6" />
    <path className="rm-spin-arc" d="M8 2a6 6 0 0 1 6 6" />
  </svg>;
}

export function PlusSyncInboxRow({ count, open }: { count: number; open?: () => void }) {
  return <Button className="rm-row" data-fk="syncInbox" onClick={open}>
    <span className="card-kind">◆</span><span className="rm-rt"><span className="rm-nm">{t('settings.plus.syncInbox', { count })}</span></span>
    <span className="rm-end"><svg className="i" viewBox="0 0 16 16" aria-hidden="true"><path d="m6.5 4 4 4-4 4" /></svg></span>
  </Button>;
}

function syncState(view: Partial<SyncView>, now: Date) {
  const { sync: s = {}, onNow, busy, onAskReset, onAcceptRestart, onLogin } = view;
  const sync = s ?? {};
  const alert = sync.state !== 'disabled' && sync.recoveryAlert;
  const syncNow = <Button className="btn" data-fk="syncNow" disabled={busy} onClick={onNow}>{t('settings.plus.syncNow')}</Button>;
  let message: ReactNode;
  let action: ReactNode;
  switch (sync.state) {
    case 'disabled':
    case 'syncing':
      break;
    case 'idle':
      action = syncNow;
      break;
    case 'waiting_key': {
      const wait: Wait | null = sync.wait ?? null;
      if (wait?.kind === 'approval') message = <ApprovalLines wait={wait} />;
      else if (wait?.kind === 'restarted') {
        const name = pcName(wait.byName);
        message = <><p className="rm-warn">{t('settings.plus.syncRestarted', { name })}</p><p className="rm-sub">{t('settings.plus.syncRestartedHint')}</p></>;
        action = <Button className="btn" data-fk="syncAcceptRestart" disabled={busy}
          onClick={() => onAcceptRestart?.(wait.keyId)}>{t('settings.plus.syncAcceptRestart', { name })}</Button>;
      } else if (wait?.kind === 'preparing' && wait.relogin) {
        message = <p className="rm-sub">{t('settings.plus.syncPreparingRelogin')}</p>;
        if (onLogin) action = <Button className="btn btn-primary" data-fk="syncRelogin" disabled={busy} onClick={onLogin}>{t('settings.plus.syncRelogin')}</Button>;
      }
      break;
    }
    case 'unregistered':
      if (!alert) message = <><p className="rm-weak">{t('settings.plus.syncUnregistered')}</p><p className="rm-sub">{t('settings.plus.syncUnregisteredHint')}</p></>;
      break;
    case 'update_required':
      message = <><p className="rm-err">{t('settings.plus.syncUpdateRequired')}</p><p className="rm-sub">{t('settings.plus.syncUpdateRequiredHint')}</p></>;
      break;
    case 'quota':
      message = <>
        <p className="rm-err">{t('settings.plus.syncQuota')}</p>
        <p className="rm-sub">{t('settings.plus.syncQuotaUsage', { used: megaBytes(sync.totalBytes), limit: megaBytes(sync.limitBytes) })}</p>
        <p className="rm-sub">{t('settings.plus.syncQuotaNote')}</p>
      </>;
      action = <Button className="btn btn-quiet" data-fk="syncReset" disabled={busy} onClick={onAskReset}>{t('settings.plus.syncReset')}</Button>;
      break;
    case 'stopped':
      message = <><p className="rm-weak">{t('settings.plus.syncStopped')}</p>
        <p className="rm-sub">{sync.error === 'not_plus' ? t('settings.plus.syncStoppedNotPlus') : t('settings.plus.syncStoppedDisabled')}</p></>;
      break;
    case 'error': {
      const code = sync.error;
      if (code === 'unavailable') {
        message = <><p className="rm-weak">{t('settings.plus.paused')}</p><p className="rm-sub">{t('settings.plus.syncPausedNote')}</p></>;
      } else {
        const detail = code === 'network' ? t('settings.plus.syncErrUnavailable') : code === 'rate_limited' ? t('settings.plus.syncErrRetry')
          : code === 'api_downgraded' ? t('settings.plus.syncErrServer') : t('settings.plus.syncErrOther');
        message = <><p className="rm-err">{t('settings.plus.syncFailed')}</p><p className="rm-sub">{detail}</p></>;
      }
      if (code !== 'api_downgraded') action = syncNow;
      break;
    }
    default:
      if (!alert) message = <p className="rm-weak">{t('settings.plus.syncOff')}</p>;
  }
  return {
    message, action, alert,
    line: alert ? null : syncStatusLine(sync, { now }),
    shared: !alert && (sync.state === 'idle' || sync.state === 'syncing') && Array.isArray(sync.sharedTo) ? sync.sharedTo as DeviceTime[] : [],
  };
}

export function PlusSync({ view, now = new Date() }: { view: Partial<SyncView>; now?: Date }) {
  const { enabled = true, sync, confirming, busy, onToggle, onCancelReset, onReset, onOpenConflicts, onOpenInbox, recoveryNote, onRecoveryStop } = view;
  const { message, action, alert, line, shared } = syncState(view, now);
  const switchLabel = t('settings.plus.syncSwitch');
  const reset = confirming && sync?.state === 'quota';
  const inbox = sync?.state !== 'disabled' && Number.isInteger(sync?.inbox) ? sync.inbox : 0;
  // i18n-dynamic: settings.plus.syncRecoveryNote.
  return <div id="plusSyncSection">
    <div className="rm-gh">{t('settings.plus.sync')}</div>
    <div className="rm-mrow sync-row"><div className="rm-rt">
      <span className="rm-lbl">{switchLabel}</span>
      {enabled && line && <span className={`sync-st${line.kind === 'wait' ? ' is-wait' : ''}`} role="status" data-state={line.kind}>
        {line.kind === 'spin' ? <RemoteSpinner /> : <i className={`rm-dot ${line.kind === 'ok' ? 'rm-dot-ok' : 'rm-dot-off'}`} />}<span>{line.text}</span>
      </span>}
    </div><Switch aria-label={switchLabel} checked={enabled === true} disabled={busy}
      data-fk="syncToggle" onClick={() => onToggle?.(!enabled)} /></div>
    <details className="sync-what"><summary>{t('settings.plus.syncWhat')}</summary><div className="sync-what-body"><ul className="sync-what-list">
      <li>{t('settings.plus.syncWhatItem.settings')}</li><li>~/.claude/skills</li><li>~/.agents/skills</li>
      <li>{t('settings.plus.syncWhatItem.pleiadSkills')}</li><li>{t('settings.plus.syncWhatItem.instructions')}</li>
    </ul></div></details>
    {view.message && <p className="rm-err">{view.message}</p>}
    {enabled && <>
      <div className="sync-live" aria-live="polite">
        {message}
        {alert && <><p className="rm-warn">{t('settings.plus.syncRecoveryAlert', { name: pcName(alert.requestedByName) })}</p>
          <p className="rm-sub">{t('settings.plus.syncRecoveryAlertHint', { time: syncTimeText(alert.readyAt, { now }) })}</p></>}
        {recoveryNote && <p className={recoveryNote === 'stopped' ? 'rm-sub' : 'rm-warn'}>{t(`settings.plus.syncRecoveryNote.${recoveryNote}`)}</p>}
        {shared.map((to, index) => <p className="rm-sub" key={index}>{t('settings.plus.syncSharedTo', { name: pcName(to.name), time: syncTimeText(to.at, { now }) })}</p>)}
        {(sync?.conflicts ?? 0) >= 1 && <div className="rm-mrow"><span className="rm-rt">
          <span className="rm-nm">{t('settings.plus.syncConflicts', { n: sync.conflicts })}</span>
          <span className="rm-sub">{t('settings.plus.syncConflictDays')}</span></span>
          <Button className="btn btn-quiet" data-fk="syncOpenConflicts" onClick={onOpenConflicts}>{t('settings.plus.syncOpenFolder')}</Button>
        </div>}
      </div>
      {reset ? <div className="rm-confirm">
        <p className="sync-confirm-title">{t('settings.plus.syncResetTitle')}</p><p>{t('settings.plus.syncResetBody')}</p>
        <div className="rm-acts"><Button className="btn btn-quiet" data-fk="syncResetNo" disabled={busy} onClick={onCancelReset}>{t('settings.plus.cancel')}</Button>
          <Button className="btn rm-danger" data-fk="syncResetYes" disabled={busy} onClick={onReset}>{t('settings.plus.syncResetYes')}</Button></div>
      </div> : (action || alert) && <div className="rm-acts">{action}
        {alert && <Button className="btn" data-fk="syncRecoveryStop" disabled={busy} onClick={onRecoveryStop}>{t('settings.plus.syncRecoveryStop')}</Button>}
      </div>}
      {inbox > 0 && <PlusSyncInboxRow count={inbox} open={onOpenInbox} />}
    </>}
  </div>;
}
