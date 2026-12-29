import type { ReactNode } from 'react';
import { t } from '../../../i18n.mjs';
import { megaBytes, pcName, pcNames, syncCodeText, syncStatusLine, syncTimeText } from '../../../plus-sync.mjs';
import { Button } from '../../components/Button';
import { RemoteSpinner } from '../../components/RemoteSpinner';
import { Switch } from '../../components/Switch';
import { SettingRow } from '../../patterns/SettingRow';
import { SettingSection } from '../../patterns/SettingSection';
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

function syncState(view: Partial<SyncView>, now: Date) {
  const { sync: s = {}, onNow, busy, onAcceptRestart, onLogin } = view;
  const sync = s ?? {};
  const alert = sync.state !== 'disabled' && sync.recoveryAlert;
  const syncNow = <Button className={sync.state === 'error' ? 'btn btn-quiet' : 'btn'} data-fk="syncNow" disabled={busy} onClick={onNow}>{sync.state === 'error' ? t('settings.plus.tryAgain') : t('settings.plus.syncNow')}</Button>;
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
  const { enabled = true, busy, onToggle, recoveryNote, onRecoveryStop } = view;
  const { message, action, alert, line, shared } = syncState(view, now);
  const switchLabel = t('settings.plus.syncSwitch');
  // i18n-dynamic: settings.plus.syncRecoveryNote.
  return <SettingSection title={t('settings.plus.syncTitle')}>
    <div id="plusSyncSection">
      <SettingRow item="dataLocation" className="sync-row" label={t('settings.plus.syncSwitch')} help={t('settings.plus.syncHelp')}
        wide={enabled && view.sync?.state === 'waiting_key' && Boolean(action)}
        description={!enabled ? t('settings.plus.syncOff') : line && <span className={`sync-st${line.kind === 'wait' ? ' is-wait' : ''}`} role="status" data-state={line.kind}>
          {line.kind === 'spin' ? <RemoteSpinner /> : <i className={`rm-dot ${line.kind === 'ok' ? 'rm-dot-ok' : 'rm-dot-off'}`} />}<span>{line.text}</span>
        </span>}>
        {enabled && action}
        <Switch aria-label={switchLabel} checked={enabled === true} disabled={busy}
          data-fk="syncToggle" onClick={() => onToggle?.(!enabled)} />
      </SettingRow>
      {view.message && <p className="rm-err">{view.message}</p>}
      {enabled && <>
        <div className="sync-live" aria-live="polite">
          {message}
          {alert && <><p className="rm-warn">{t('settings.plus.syncRecoveryAlert', { name: pcName(alert.requestedByName) })}</p>
            <p className="rm-sub">{t('settings.plus.syncRecoveryAlertHint', { time: syncTimeText(alert.readyAt, { now }) })}</p></>}
          {recoveryNote && <p className={recoveryNote === 'stopped' ? 'rm-sub' : 'rm-warn'}>{t(`settings.plus.syncRecoveryNote.${recoveryNote}`)}</p>}
          {shared.map((to, index) => <p className="rm-sub" key={index}>{t('settings.plus.syncSharedTo', { name: pcName(to.name), time: syncTimeText(to.at, { now }) })}</p>)}
        </div>
        {alert && <div className="rm-acts">
          <Button className="btn" data-fk="syncRecoveryStop" disabled={busy} onClick={onRecoveryStop}>{t('settings.plus.syncRecoveryStop')}</Button>
        </div>}
      </>}
    </div>
  </SettingSection>;
}
