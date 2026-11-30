import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { inMobileShell } from '../../../remote-badge.mjs';
import { paintInto, focusRemoteControl } from '../../../remote-parts.mjs';
import { billingText, plansLink, managementLink, billingContracts, contractRows, offerRows } from '../../../plus-billing.mjs';
import { resetDateText } from '../../../plus-key-row.mjs';
import { renderInbox } from '../../../plus-inbox.mjs';
import { renderSync } from '../../../plus-sync.mjs';
import { fmt } from '../../../i18n.mjs';
import { Button } from '../../components/Button';
import type { createPlusSettings } from '../../../plus-settings-source.mjs';
import type { Translate } from '../types';

type Source = ReturnType<typeof createPlusSettings>;
type Billing = Parameters<typeof billingContracts>[0];
type Account = {
  email?: string; provider?: string; status?: string; plan?: { id?: string; name?: string }; billing?: Billing;
  usage?: { credits?: number; resetAt?: string }; limits?: { creditsPerMonth?: number };
};
type Status = {
  account?: Account; reachable?: boolean; signedIn?: boolean; needsUpdate?: boolean; state?: string; email?: string;
  login?: { phase?: string }; error?: { code?: string }; host?: { state?: string; notice?: string };
  urls?: { account?: string; profile?: string }; billingConfig?: { plan?: Parameters<typeof offerRows>[0] };
};

export type PlusSettingsOptions = { source: Source; openExternal: (url: string) => void };

function AccountRow({ account, t }: { account: Account; t: Translate }) {
  return <div className="rm-row">
    <span className="rm-av">{account.email?.trim().charAt(0).toUpperCase() || '?'}</span>
    <span className="rm-rt"><span className="rm-nm rm-strong">{account.email}</span>
      {account.provider === 'google.com' && <span className="rm-sub">{t('settings.plus.providerGoogle')}</span>}
    </span>
  </div>;
}

function PlusSync({ view }: { view: ReturnType<Source['getSnapshot']>['sync'] }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) paintInto(ref.current, JSON.stringify(view), () => renderSync(view));
  }, [view]);
  return <div ref={ref} id="plusSyncSection" />;
}

function PlusInbox({ view, onBack }: { view: NonNullable<ReturnType<Source['getSnapshot']>['inbox']>; onBack: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) paintInto(ref.current, JSON.stringify(view), () => renderInbox({ ...view, onBack }));
  }, [view, onBack]);
  return <div ref={ref} />;
}

function AccountSettings({ source, t, openExternal, state }: PlusSettingsOptions & {
  t: Translate; state: ReturnType<Source['getSnapshot']>;
}) {
  const status: Status = state.status ?? {};
  const account = status.account;
  const signOut = <Button className="btn" data-fk="logout" onClick={() => source.send('plusLogout')}>{t('settings.plus.signOut')}</Button>;
  const heading = <div className="rm-gh">{t('settings.plus.account')}</div>;
  const phase = status.login?.phase;
  const warning = status.reachable === false && (account || !status.signedIn) && <p className="rm-warn">{t('settings.remote.failed')}</p>;
  if (status.needsUpdate) return <>{warning}<p className="rm-warn">{t('settings.plus.needsUpdate')}</p></>;
  if (status.state === 'maintenance') return <>{warning}<p className="rm-warn">{t('settings.plus.maintenance')}</p>
    {status.signedIn && account && <>{heading}<AccountRow account={account} t={t} /></>}</>;
  if (phase === 'waiting' || phase === 'finishing') return <>{warning}<p className="rm-wait" role="status">
    <svg className="rm-spin" viewBox="0 0 16 16" aria-hidden="true"><circle className="rm-spin-track" cx="8" cy="8" r="6" />
      <path className="rm-spin-arc" d="M8 2a6 6 0 0 1 6 6" /></svg><span>{t('settings.plus.signingIn')}</span></p>
    <div className="rm-acts"><Button className="btn" data-fk="cancel" onClick={() => source.send('plusLoginCancel')}>{t('settings.plus.cancel')}</Button></div></>;
  if (phase === 'failed') return <>{warning}<p className="rm-err" role="alert">{t('settings.plus.signInFailed')}</p>
    <div className="rm-acts"><Button className="btn btn-primary" data-fk="retry" onClick={() => source.send('plusLogin')}>{t('settings.plus.tryAgain')}</Button></div></>;
  if (status.error?.code === 'locked') return <>{warning}<p className="rm-warn">{t('mcp.state.locked')}</p></>;
  if (!status.signedIn) return <>{warning}{heading}<div className="rm-mrow">
    <span className="rm-lbl rm-plain">{t(status.error?.code === 'relogin' ? 'settings.plus.relogin' : 'settings.plus.signedOut')}</span>
    <ExternalButton className="btn btn-primary" focusKey="login" onClick={() => source.send('plusLogin')}>{t('settings.plus.signIn')}</ExternalButton>
  </div></>;
  const mobile = inMobileShell();
  const billing = account?.billing ?? (account?.plan?.id === 'internal' ? { state: 'invited' } : null);
  const billingActions = !mobile && <BillingActions status={status} billing={billing} source={source} t={t} />;
  const manageUrl = mobile ? status.urls?.profile : status.urls?.account;
  const summary = <>{warning}{heading}{(account || status.email) && <AccountRow account={account ?? { email: status.email }} t={t} />}
    {(account?.status !== 'disabled' || billing) && <Plan state={state} retry={source.retryPlan} t={t} billing={mobile ? null : billing} />}</>;
  if (account?.status === 'disabled') return <>{summary}
    <p className="rm-warn">{t('settings.plus.disabled')}</p><div className="rm-acts">{billingActions}{signOut}</div></>;
  return <>{summary}
    {account?.status === 'plus' && <>
      {account.usage && account.limits && <>
        <p className="rm-weak">{t('settings.plus.usage', {
          used: fmt.number(account.usage.credits ?? 0), limit: fmt.number(account.limits.creditsPerMonth ?? 0),
          date: resetDateText(account.usage.resetAt),
        })}</p>
        {(account.usage.credits ?? 0) >= (account.limits.creditsPerMonth ?? Infinity) && <p className="rm-warn">{t('settings.plus.limitReached')}</p>}
      </>}
      <PlusSync view={state.sync} />
    </>}
    <HostState host={status.host} confirming={state.confirming} source={source} t={t} />
    <div className="rm-acts">
      {billingActions}
      {manageUrl && <ExternalButton className="btn btn-quiet" focusKey="manage" onClick={() => openExternal(manageUrl)}>{t('settings.plus.manage')}</ExternalButton>}
      {signOut}
    </div>
  </>;
}

function ExternalButton({ children, className, focusKey, onClick }: { children: string; className: string; focusKey: string; onClick: () => void }) {
  return <Button className={className} data-fk={focusKey} onClick={onClick}>{children}
    <svg className="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M7 3.5H4.5c-.6 0-1 .4-1 1v7c0 .6.4 1 1 1h7c.6 0 1-.4 1-1V9M9.5 3h3.5v3.5M13 3 8 8" /></svg>
  </Button>;
}

function BillingActions({ status, billing, source, t }: { status: Status; billing: Billing; source: Source; t: Translate }) {
  const plans = plansLink(status);
  const contracts = billingContracts(billing);
  return <>
    {plans && <ExternalButton className="btn btn-primary" focusKey="getPlus" onClick={() => source.openBilling(plans)}>{t('settings.plus.getPlus')}</ExternalButton>}
    {billing?.state === 'pending' && <Button className="btn btn-quiet" data-fk="billingRefresh"
      onClick={() => source.billingRefresh(true)}>{billingText('confirm')}</Button>}
    {contracts.map(contract => {
      const url = managementLink(status, contract);
      if (!url) return null;
      const failed = contract.state === 'past_due';
      const label = failed
        ? (contract.source === 'web' ? 'paymentWeb' : 'paymentStore')
        : (contracts.length > 1 && contract.source !== 'web' ? 'manageStore' : 'manage');
      return <ExternalButton key={contract.source} className={failed ? 'btn btn-primary' : 'btn btn-quiet'}
        focusKey={`billingManage:${contract.source}`} onClick={() => source.openBilling(url)}>
        {billingText(label, { store: billingText(contract.source ?? '') })}
      </ExternalButton>;
    })}
  </>;
}

function BillingRows({ rows }: { rows: [string, string][] }) {
  return rows.map(([label, value]) => <div key={label} style={{ display: 'contents' }}><dt>{label}</dt><dd>{value}</dd></div>);
}

function Plan({ state, retry, t, billing }: { state: ReturnType<Source['getSnapshot']>; retry: () => void; t: Translate; billing: Billing }) {
  const status: Status = state.status ?? {};
  const account = status.account;
  let value;
  if (account?.status === 'plus') value = account.plan?.name || 'Pleiad Plus';
  else if (account?.status === 'free') value = t('settings.plus.free');
  else if (account?.status) value = account.plan?.name;
  else if (status.reachable === false && !state.retrying) value = <span className="rm-plan-failed">
    <span className="rm-strong">{t('settings.plus.loadFailed')}</span>
    <Button className="btn btn-quiet" data-fk="planRetry" onClick={retry}>{t('settings.plus.retry')}</Button>
  </span>;
  else value = <span className="rm-skel" role="img" aria-label={t('settings.plus.loading')} />;
  const contracts = billingContracts(billing);
  const rows = billing ? contractRows(billing) : [];
  if (billing?.state === 'none') rows.push(...offerRows(status.billingConfig?.plan));
  return <>
    <dl className="rm-kv">{value && <><dt>{t('settings.plus.plan')}</dt><dd>{value}</dd></>}<BillingRows rows={rows} /></dl>
    {contracts.length > 1 && contracts.map(contract => <dl key={contract.source} className="rm-kv"><BillingRows rows={contractRows(contract)} /></dl>)}
    {billing?.state === 'pending' && <p className="rm-weak">{billingText('confirmHint')}</p>}
  </>;
}

function HostState({ host, confirming, source, t }: { host: Status['host']; confirming: boolean; source: Source; t: Translate }) {
  switch (host?.state) {
    case 'taken': return <><p className="rm-warn">{t('settings.plus.hostTaken')}</p>
      {confirming ? <div className="rm-confirm"><p>{t('settings.plus.rebindConfirm')}</p><div className="rm-acts">
        <Button className="btn btn-quiet" data-fk="rebindNo" onClick={source.cancelRebind}>{t('settings.plus.cancel')}</Button>
        <Button className="btn btn-primary" data-fk="rebindYes" onClick={() => source.send('plusHostRebind')}>{t('settings.plus.rebindYes')}</Button>
      </div></div> : <div className="rm-acts"><Button className="btn btn-quiet" data-fk="rebind" onClick={source.askRebind}>{t('settings.plus.rebind')}</Button></div>}
    </>;
    case 'limit': return <p className="rm-warn">{t('settings.plus.hostLimit')}</p>;
    case 'update': return <p className="rm-warn">{t('settings.plus.needsUpdate')}</p>;
    case 'removed': return <><p className="rm-warn">{t('settings.plus.hostRemoved')}</p><div className="rm-acts">
      <Button className="btn" data-fk="hostReregister" onClick={source.hostReregister}>{t('settings.plus.hostReregister')}</Button></div></>;
    default: return host?.notice === 'reregistered' && <p className="rm-weak">{t('settings.plus.hostReregistered')}</p>;
  }
}

export function PlusSettings({ source, openExternal, t, inbox, navigate }: PlusSettingsOptions & {
  t: Translate; inbox: boolean; navigate: (path: readonly string[]) => void;
}) {
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const root = useRef<HTMLDivElement>(null);
  const lastFocus = useRef(state.focusRequest);
  useEffect(() => { void source.refresh(); }, [source]);
  useEffect(() => { if (inbox) source.openInbox(); else source.openMain(); }, [source, inbox]);
  useLayoutEffect(() => {
    const request = state.focusRequest;
    if (!root.current || !request || request === lastFocus.current) return;
    lastFocus.current = request;
    focusRemoteControl(root.current, request);
  }, [state.focusRequest]);
  return <div ref={root} style={{ display: 'contents' }}>
    {state.inbox ? <PlusInbox view={state.inbox} onBack={() => { source.closeInbox(); if (inbox) navigate([]); }} /> : <>
      {state.autoNotice && <div className="mp-card"><div className="mp-row">
        <div className="mp-card-info"><small>{t('settings.plus.autoNotice')}</small></div>
        <div className="mp-card-actions"><Button className="btn btn-quiet" onClick={source.dismissAutoNotice}>{t('voice.note.close')}</Button></div>
      </div></div>}
      <AccountSettings {...{ source, openExternal, state, t }} />
      {state.message && <p className="rm-err" role="alert">{state.message}</p>}
    </>}
  </div>;
}
