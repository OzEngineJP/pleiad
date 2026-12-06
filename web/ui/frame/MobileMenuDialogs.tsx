import { useEffect, useId, useState } from 'react';
import { fmt } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { Dialog, DialogClose } from '../components/Dialog';
import { SettingRow } from '../patterns/SettingRow';
import type { Translate } from './types';

export interface MobilePlusState {
  plus?: string;
  login?: string;
  uid?: string | null;
  email?: string | null;
  displayName?: string | null;
  provider?: string | null;
  status?: string | null;
  billing?: any;
  plan?: any;
  limits?: Record<string, number> | null;
  price?: { currency?: string; interval?: string; taxIncluded?: boolean; amount?: number } | null;
  storeConfigured?: boolean;
  billingSupport?: boolean;
  profileAvailable?: boolean;
  error?: string | null;
}

export interface MobileNotifyState {
  enabled?: boolean;
  permission?: string;
  settings?: Record<string, boolean>;
}

export interface MobileRemoteBridge {
  shell?: string;
  account?: {
    state: () => Promise<MobilePlusState | null>;
    onState: (fn: (s: MobilePlusState) => void) => () => void;
    login: () => Promise<unknown>;
    logout: () => Promise<unknown>;
    openAccount: () => Promise<unknown>;
    billingAction: (action: 'purchase' | 'restore' | 'refresh') => Promise<{ result?: string } | null>;
    openBilling: (index?: number) => Promise<unknown>;
  };
  notify?: {
    state: () => Promise<MobileNotifyState | null>;
    enable: () => Promise<{ ok?: boolean; state?: MobileNotifyState } | null>;
    update?: (patch: Record<string, boolean>) => Promise<MobileNotifyState | null>;
    openSettings?: () => void;
  };
  openPair?: () => Promise<unknown>;
}

export function getMobileRemote(): MobileRemoteBridge | undefined {
  const remote = typeof window !== 'undefined' ? (window as Window & { plyRemote?: MobileRemoteBridge }).plyRemote : undefined;
  return remote?.shell === 'mobile' ? remote : undefined;
}

export function hasMobilePlan(s?: MobilePlusState | null): boolean {
  return Boolean(s && s.plus === 'on' && s.status !== 'disabled' && (s.billing || s.plan?.id === 'internal'));
}

const CONTRACT_STATES = new Set(['active', 'canceling', 'past_due']);
const DATE_KEYS: Record<string, string> = { active: 'renewsAt', canceling: 'endsAt', past_due: 'graceEndsAt' };

export function MobileAccountDialog({ state, remote, t, onOpenPlan, onClose }: {
  state: MobilePlusState;
  remote: MobileRemoteBridge;
  t: Translate;
  onOpenPlan?: () => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const initial = Array.from((state.displayName || state.email || '?').trim())[0]?.toUpperCase() || '?';
  const providerLabel = state.provider === 'google.com'
    ? t('settings.plus.providerGoogle')
    : state.provider === 'apple.com' ? t('settings.plus.providerApple') : '';
  return <Dialog className="confirm-dialog" label={t('app.frame.account')} labelledBy={titleId} onClose={onClose}>
    <header className="hs-dialog-head"><h2 id={titleId}>{t('app.frame.account')}</h2><DialogClose onClose={onClose} /></header>
    <div className="hs-dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: '12px', alignItems: 'center', textAlign: 'center' }}>
      <span className="side-av" style={{ width: '48px', height: '48px', fontSize: '20px' }} aria-hidden="true">{initial}</span>
      <div>
        {state.displayName && <div style={{ fontWeight: 600 }}>{state.displayName}</div>}
        <div className="rm-weak">{state.email || ''}</div>
        {providerLabel && <div className="rm-weak">{providerLabel}</div>}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%' }}>
        {onOpenPlan && hasMobilePlan(state) && <Button className="btn btn-primary" onClick={() => { onClose(); onOpenPlan(); }}>Pleiad Plus</Button>}
        {state.profileAvailable !== false && (
          <Button className="btn" onClick={() => { void remote.account?.openAccount(); onClose(); }}>{t('settings.plus.manage')}</Button>
        )}
        <Button className="btn" onClick={() => { void remote.account?.logout(); onClose(); }}>{t('settings.plus.signOut')}</Button>
      </div>
    </div>
  </Dialog>;
}

export function MobilePlanDialog({ state, remote, t, onClose }: {
  state: MobilePlusState;
  remote: MobileRemoteBridge;
  t: Translate;
  onClose: () => void;
}) {
  const titleId = useId();
  const [busy, setBusy] = useState<'purchase' | 'restore' | 'refresh' | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);

  const billing = state.billing;
  const invited = billing?.state === 'invited' || state.plan?.id === 'internal';
  const planState = invited ? 'invited' : billing?.state;
  const storeSource = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/i.test(navigator.userAgent) ? 'ios' : 'android';
  const storeName = t(`settings.plus.billing.${storeSource}`);
  const price = state.price;

  async function run(action: 'purchase' | 'restore' | 'refresh') {
    if (!remote.account || busy) return;
    setFeedback(null);
    setBusy(action);
    try {
      const res = await remote.account.billingAction(action);
      const result = res?.result;
      if (result === 'waiting') setWaiting(!CONTRACT_STATES.has(billing?.state) && billing?.state !== 'pending');
      else if (result && ['restored', 'noPurchase', 'other', 'failed'].includes(result)) setFeedback(result);
    } catch {
      setFeedback('failed');
    } finally {
      setBusy(null);
    }
  }

  return <Dialog className="confirm-dialog" label="Pleiad Plus" labelledBy={titleId} onClose={onClose}>
    <header className="hs-dialog-head"><h2 id={titleId}>{invited ? t('settings.plus.billing.invitedPlan') : 'Pleiad Plus'}</h2><DialogClose onClose={onClose} /></header>
    <div className="hs-dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      {state.email && <p className="rm-weak" style={{ margin: 0 }}>{state.email}</p>}
      {(invited || (price?.currency === 'JPY' && price.interval === 'month' && price.taxIncluded && Number.isFinite(price.amount))) && (
        <strong style={{ fontSize: '16px' }}>
          {invited ? t('settings.plus.billing.free') : t('settings.plus.billing.monthly', { amount: fmt.number(price?.amount ?? 0) })}
        </strong>
      )}
      {planState && ['none', 'pending', 'active', 'canceling', 'past_due', 'invited'].includes(planState) && (
        <p className={planState === 'past_due' ? 'rm-warn' : 'rm-weak'} role="status" style={{ margin: 0 }}>
          {t(`settings.plus.billing.${planState}`)}
        </p>
      )}
      {!invited && feedback && (
        <p className={['other', 'failed'].includes(feedback) ? 'rm-warn' : 'rm-weak'} role="status" style={{ margin: 0 }}>
          {t(`settings.plus.billing.${feedback}`)}
        </p>
      )}
      {!invited && (planState === 'pending' || waiting) && <>
        <p className="rm-weak" style={{ margin: 0 }}>{t('settings.plus.billing.confirmHint')}</p>
        <Button className="btn" disabled={busy !== null} onClick={() => void run('refresh')}>{t('settings.plus.billing.confirm')}</Button>
      </>}
      {!invited && !waiting && ['none', 'pending'].includes(planState) && state.storeConfigured && <>
        {feedback === 'other' ? <>
          <p className="rm-weak" style={{ margin: 0 }}>{t('settings.plus.billing.otherHint')}</p>
          {state.billingSupport && <Button className="btn" onClick={() => void remote.account?.openBilling()}>{t('settings.plus.billing.support')}</Button>}
        </> : (!busy && billing?.canPurchase?.store === true) && <>
          <p className="rm-weak" style={{ margin: 0 }}>{t('settings.plus.billing.renewal', { store: storeName })}</p>
          <Button className="btn btn-primary" disabled={busy !== null} onClick={() => void run('purchase')}>
            {t('settings.plus.billing.buyStore', { store: storeName })}
          </Button>
        </>}
        <Button className="btn" disabled={busy !== null} onClick={() => void run('restore')}>
          {t(busy === 'restore' ? 'settings.plus.billing.restoring' : 'settings.plus.billing.restore')}
        </Button>
      </>}
      {!invited && Array.isArray(billing?.contracts) && billing.contracts.map((contract: any, index: number) => {
        if (!['pending', 'active', 'canceling', 'past_due'].includes(contract?.state)) return null;
        if (!['web', 'ios', 'android'].includes(contract?.source)) return null;
        const sourceLabel = t(`settings.plus.billing.${contract.source}`);
        const dateKey = DATE_KEYS[contract.state];
        const rawDate = dateKey ? contract[dateKey] : undefined;
        const label = contract.source === 'web'
          ? t('settings.plus.billing.manageWeb')
          : t(contract.state === 'past_due' ? 'settings.plus.billing.paymentStore' : 'settings.plus.billing.manageStore', { store: sourceLabel });
        return <div key={index} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <dl className="hs-detail" style={{ margin: 0 }}>
            <div><dt>{t('settings.plus.billing.source')}</dt><dd>{sourceLabel}</dd></div>
            {rawDate && <div><dt>{t(`settings.plus.billing.${dateKey}`)}</dt><dd>{fmt.dateTime(rawDate, { year: 'numeric', month: 'long', day: 'numeric' })}</dd></div>}
          </dl>
          {contract.manage && <Button className="btn btn-primary" onClick={() => void remote.account?.openBilling(index)}>{label}</Button>}
        </div>;
      })}
      {state.limits && <dl className="hs-detail" style={{ margin: '4px 0 0' }}>
        {(['hosts', 'devicesPerHost', 'creditsPerMonth', 'syncBytes'] as const).map(key => {
          const v = state.limits?.[key];
          if (!Number.isFinite(v)) return null;
          const n = fmt.number(v as number);
          const formatted = key === 'hosts' ? t('settings.plus.billing.hostsValue', { count: n })
            : key === 'devicesPerHost' ? t('settings.plus.billing.devicesValue', { count: n })
              : key === 'syncBytes' ? `${fmt.number((v as number) / 1048576)} MiB` : n;
          return <div key={key}><dt>{t(`settings.plus.billing.${key}`)}</dt><dd>{formatted}</dd></div>;
        })}
      </dl>}
    </div>
  </Dialog>;
}

export function MobileNotifyDialog({ remote, t, onClose }: {
  remote: MobileRemoteBridge;
  t: Translate;
  onClose: () => void;
}) {
  const titleId = useId();
  const [state, setState] = useState<MobileNotifyState | null>(null);
  const [deniedOnce, setDeniedOnce] = useState(false);

  useEffect(() => {
    void remote.notify?.state().then(s => { if (s) setState(s); }).catch(() => {});
  }, [remote]);

  const settings = state?.settings ?? {};
  const granted = state?.permission === 'granted';
  const master = settings.enabled === true && granted;

  async function toggle(key: string) {
    if (!remote.notify || !state) return;
    const on = key === 'enabled' ? state.enabled === true : settings[key] === true;
    try {
      if (key === 'enabled' && !on) {
        const res = await remote.notify.enable();
        setDeniedOnce(res?.ok !== true);
        if (res?.state) setState(res.state);
      } else if (remote.notify.update) {
        const next = await remote.notify.update({ [key]: !on });
        if (next) setState(next);
      }
    } catch { /* 殻側で無視または再試行 */ }
  }

  return <Dialog className="confirm-dialog" label={t('notify.mobile.title')} labelledBy={titleId} onClose={onClose}>
    <header className="hs-dialog-head"><h2 id={titleId}>{t('notify.mobile.title')}</h2><DialogClose onClose={onClose} /></header>
    <div className="hs-dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <SettingRow label={t('notify.mobile.master')} toggle={{ checked: master, disabled: !state, onChange: () => void toggle('enabled') }} />
      {(!granted && (settings.enabled === true || deniedOnce)) && <p className="rm-warn" role="status" style={{ margin: 0 }}>
        {t('notify.mobile.denied')}{' '}
        {remote.notify?.openSettings && (
          <Button className="btn btn-quiet" onClick={() => remote.notify?.openSettings?.()}>{t('notify.mobile.openSettings')}</Button>
        )}
      </p>}
      <SettingRow label={t('notify.mobile.reply')} locked={!master} toggle={{ checked: settings.reply === true, disabled: !master, onChange: () => void toggle('reply') }} />
      <SettingRow label={t('notify.mobile.failed')} locked={!master} toggle={{ checked: settings.failed === true, disabled: !master, onChange: () => void toggle('failed') }} />
      <SettingRow label={t('notify.mobile.done')} description={t('notify.mobile.doneSub')} locked={!master}
        toggle={{ checked: settings.done === true, disabled: !master, onChange: () => void toggle('done') }} />
      <SettingRow label={t('notify.mobile.lockNames')} locked={!master} toggle={{ checked: settings.lockNames === true, disabled: !master, onChange: () => void toggle('lockNames') }} />
      <SettingRow label={t('notify.mobile.skipPc')} locked={!master} toggle={{ checked: settings.skipPc === true, disabled: !master, onChange: () => void toggle('skipPc') }} />
      <p className="rm-weak" style={{ margin: '4px 0 0' }}>{t('notify.mobile.foot')}</p>
    </div>
  </Dialog>;
}
