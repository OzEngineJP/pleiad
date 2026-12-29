import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { inMobileShell } from '../../../remote-shell.mjs';
import { focusRemoteControl } from '../../../remote-parts.mjs';
import { billingText, plansLink, managementLink, billingContracts, contractRows, offerRows } from '../../../plus-billing.mjs';
import { resetDateText } from '../../../plus-key-row.mjs';
import { RemoteSpinner } from '../../components/RemoteSpinner';
import { PlusSync } from './PlusSync';
import { fmt, t as translate } from '../../../i18n.mjs';
import { SettingRow } from '../../patterns/SettingRow';
import { SettingSection } from '../../patterns/SettingSection';
import { Button } from '../../components/Button';
import { CloseIcon } from '../icons';
import { ExternalMark, OpenButton, PlusAccountRow, PlusOperatorRow, PlusPageContext, PlusRemoteLink, PlusWorkspacePage } from './plus-page';
export { PlusPageContext };
import type { createPlusSettings } from '../../../plus-settings-source.mjs';
import type { Translate } from '../types';

type Source = ReturnType<typeof createPlusSettings>;
type Billing = Parameters<typeof billingContracts>[0];
type Account = {
  email?: string; displayName?: string; displayNameEditable?: boolean; provider?: string; avatarVersion?: number | null; googlePhoto?: boolean; status?: string; plan?: { id?: string; name?: string }; billing?: Billing;
  usage?: { credits?: number; resetAt?: string }; limits?: { creditsPerMonth?: number };
};
type Status = {
  uid?: string; account?: Account; reachable?: boolean; signedIn?: boolean; needsUpdate?: boolean; state?: string; email?: string;
  login?: { phase?: string }; error?: { code?: string }; host?: { state?: string; notice?: string };
  urls?: { account?: string; profile?: string }; billingConfig?: { plan?: Parameters<typeof offerRows>[0] };
};

export type PlusSettingsOptions = { source: Source; openExternal: (url: string) => void };

function AccountRow({ account, uid, avatar, profile, t }: { account: Account; uid?: string; avatar?: Source['avatar']; profile?: Source['profile']; t: Translate }) {
  // 画像の口は、Plus が版を返した（画像を持つ）ときだけ。名前の口は、Plus が名前を変えられると返したときだけ
  const image = avatar && uid && account.avatarVersion !== undefined
    ? { actions: avatar, uid, version: account.avatarVersion, googlePhoto: account.googlePhoto === true } : undefined;
  return <PlusAccountRow displayName={account.displayName} email={account.email} provider={account.provider} avatar={image}
    profile={account.displayNameEditable === true ? profile : undefined} t={t} />;
}

function loginProgress(source: Source, status: Status, t: Translate) {
  const phase = status.login?.phase;
  if (phase === 'waiting' || phase === 'finishing') return <><SettingRow item="plus.relays" unlisted label={t('settings.remote.groups.plus')} description={<span className="rm-wait" role="status">
    <RemoteSpinner /><span>{t('settings.plus.signingIn')}</span></span>}>
    <Button className="btn" data-fk="cancel" onClick={() => source.send('plusLoginCancel')}>{t('settings.plus.cancel')}</Button></SettingRow></>;
  if (phase === 'failed') return <><p className="setting-error" role="alert">{status.error?.code === 'save_failed' ? t('settings.plus.saveFailed') : t('settings.plus.signInFailed')}</p>
    <div className="rm-acts"><Button className="btn btn-primary" data-fk="retry" onClick={() => source.send('plusLogin')}>{t('settings.plus.tryAgain')}</Button></div></>;
  return null;
}

/** 設定 › アカウント。プロフィール・ログイン状態・ログアウト・この PC の接続だけを出す（使用量・ストレージはワークスペースへ移した）。 */
function AccountSettings({ source, t, openExternal, state }: PlusSettingsOptions & {
  t: Translate; state: ReturnType<Source['getSnapshot']>;
}) {
  const status: Status = state.status ?? {};
  const account = status.account;
  const signOut = <Button className="btn btn-quiet" data-fk="logout" onClick={() => source.send('plusLogout')}>{t('settings.plus.signOut')}</Button>;
  const warning = status.reachable === false && (account || !status.signedIn) && <p className="setting-error">{t('settings.remote.failed')}</p>;
  if (status.needsUpdate) return <>{warning}<p className="setting-error">{t('settings.plus.needsUpdate')}</p></>;
  if (status.state === 'maintenance') return <>{warning}<p className="setting-error">{t('settings.plus.maintenance')}</p>
    {status.signedIn && account && <AccountRow account={account} uid={status.uid} t={t} />}</>;
  const progress = loginProgress(source, status, t);
  if (progress) return <>{warning}{progress}</>;
  if (status.error?.code === 'locked') return <>{warning}<p className="setting-error">{t('mcp.state.locked')}</p></>;
  if (!status.signedIn) return <>{warning}<SettingRow item="plus.relays" label={t('settings.remote.groups.plus')}
    description={status.error?.code === 'undecryptable' ? t('settings.plus.undecryptable') : status.error?.code === 'relogin' ? t('settings.plus.relogin') : t('settings.plus.signedOut')}>
    <ExternalButton className="btn btn-primary" focusKey="login" onClick={() => source.send('plusLogin')}>{t('settings.plus.signIn')}</ExternalButton>
  </SettingRow></>;
  const mobile = inMobileShell();
  const manageUrl = mobile ? status.urls?.profile : status.urls?.account;
  const summary = <section className="setting-section" id="plusAccount">{warning}
    {(account || status.email) && <AccountRow account={account ?? { email: status.email }} uid={status.uid} avatar={source.avatar} profile={source.profile} t={t} />}
  </section>;
  if (account?.status === 'disabled') return <>{summary}
    <p className="setting-error">{t('settings.plus.disabled')}</p><div className="rm-acts">{signOut}</div><PlusOperatorRow t={t} /></>;
  return <>{summary}
    <section id="plusThisPc">
      <HostState host={status.host} confirming={state.confirming} source={source} t={t} />
      {!mobile && account?.plan?.name && <SettingRow item="plus.relays" wide label={t('settings.plus.plan')} description={account.plan.name}>
        {billingButtons({ status, billing: account.billing, source, t })}
      </SettingRow>}
      {manageUrl && <SettingRow item="plus.relays" pressable label={t('settings.plus.manage')}>
        <OpenButton name={t('settings.plus.manage')} data-fk="manage" onClick={() => openExternal(manageUrl)} />
      </SettingRow>}
      <PlusRemoteLink t={t} />
    </section>
    <PlusOperatorRow t={t} />
    <SettingSection>
      <SettingRow item="plus.relays" label={t('settings.plus.signOut')}>{signOut}</SettingRow>
    </SettingSection>
  </>;
}

function ExternalButton({ children, className, focusKey, onClick }: { children: string; className: string; focusKey: string; onClick: () => void }) {
  return <Button className={className} data-fk={focusKey} onClick={onClick}>{children}<ExternalMark /></Button>;
}

/** 請求のボタン（プランにする・購入状況を確認・契約の管理）。出すものが無ければ空の配列。 */
function billingButtons({ status, billing, source, t }: { status: Status; billing: Billing; source: Source; t: Translate }) {
  const plans = plansLink(status);
  const contracts = billingContracts(billing);
  const buttons = [];
  if (plans) buttons.push(<ExternalButton key="getPlus" className="btn btn-primary" focusKey="getPlus"
    onClick={() => source.openBilling(plans)}>{t('settings.plus.getPlus')}</ExternalButton>);
  if (billing?.state === 'pending') buttons.push(<Button key="billingRefresh" className="btn btn-quiet" data-fk="billingRefresh"
    onClick={() => source.billingRefresh(true)}>{billingText('confirm')}</Button>);
  for (const contract of contracts) {
    const url = managementLink(status, contract);
    if (!url) continue;
    const failed = contract.state === 'past_due';
    const label = failed
      ? (contract.source === 'web' ? 'paymentWeb' : 'paymentStore')
      : (contracts.length > 1 && contract.source !== 'web' ? 'manageStore' : 'manage');
    buttons.push(<ExternalButton key={contract.source} className={failed ? 'btn btn-primary' : 'btn btn-quiet'}
      focusKey={`billingManage:${contract.source}`} onClick={() => source.openBilling(url)}>
      {billingText(label, { store: billingText(contract.source ?? '') })}
    </ExternalButton>);
  }
  return buttons;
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
    case 'taken': return <>
      <SettingRow item="plus.relays" strong label={t('settings.plus.sectionPc')} description={t('settings.plus.hostTaken')}>
        {!confirming && <Button className="btn btn-quiet" data-fk="rebind" onClick={source.askRebind}>{t('settings.plus.rebind')}</Button>}
      </SettingRow>
      {confirming && <div className="rm-confirm"><p>{t('settings.plus.rebindConfirm')}</p><div className="rm-acts">
        <Button className="btn btn-quiet" data-fk="rebindNo" onClick={source.cancelRebind}>{t('settings.plus.cancel')}</Button>
        <Button className="btn btn-primary" data-fk="rebindYes" onClick={() => source.send('plusHostRebind')}>{t('settings.plus.rebindYes')}</Button>
      </div></div>}
    </>;
    case 'limit':
    case 'update': return <SettingRow item="plus.relays" strong label={t('settings.plus.sectionPc')}
      description={host.state === 'limit' ? t('settings.plus.hostLimit') : t('settings.plus.needsUpdate')} />;
    case 'removed': return <SettingRow item="plus.relays" strong label={t('settings.plus.sectionPc')} description={t('settings.plus.hostRemoved')}>
      <Button className="btn btn-quiet" data-fk="hostReregister" onClick={source.hostReregister}>{t('settings.plus.hostReregister')}</Button>
    </SettingRow>;
    default: return host?.notice === 'reregistered' && <p className="setting-note">{t('settings.plus.hostReregistered')}</p>;
  }
}

export function PlusSettings({ source, openExternal, t }: PlusSettingsOptions & { t: Translate }) {
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const root = useRef<HTMLDivElement>(null);
  const lastFocus = useRef(state.focusRequest);
  useEffect(() => { void source.refresh(); }, [source]);
  useLayoutEffect(() => {
    const request = state.focusRequest;
    if (!root.current || !request || request === lastFocus.current) return;
    lastFocus.current = request;
    focusRemoteControl(root.current, request);
  }, [state.focusRequest]);
  return <div ref={root} className="plus-page">
    {state.autoNotice && <div className="mp-card"><div className="mp-row">
      <div className="mp-card-info"><small>{t('settings.plus.autoNotice')}</small></div>
      <div className="mp-card-actions"><Button className="btn btn-icon" aria-label={t('voice.note.close')} onClick={source.dismissAutoNotice}><CloseIcon /></Button></div>
    </div></div>}
    <AccountSettings {...{ source, openExternal, state, t }} />
    {state.message && <p className="setting-error" role="alert">{state.message}</p>}
  </div>;
}

export function PlusDataSync({ source }: Pick<PlusSettingsOptions, 'source'>) {
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot);
  useEffect(() => { void source.refresh(); }, [source]);
  useEffect(() => { source.openMain(); }, [source]);
  const status = state.status as Status | null;
  const progress = status && loginProgress(source, status, translate);
  // 同期からのログインを始められなかったときの理由。押した所のすぐ下に出す
  const failed = state.message && <div className="plus-page"><p className="setting-error" role="alert">{state.message}</p></div>;
  if (progress) return <SettingSection><div className="plus-page">{progress}</div>{failed}</SettingSection>;
  return status?.signedIn && status.account?.status === 'plus' && !status.needsUpdate && status.state !== 'maintenance'
    ? <><PlusSync view={state.sync} />{failed}</> : null;
}

/** 設定 › ワークスペース（デスクトップ版）。アカウントから移したプラン・使用量・請求と、ワークスペースの各グループを並べる。 */
export function PlusWorkspaceSettings({ source, t }: PlusSettingsOptions & { t: Translate }) {
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const root = useRef<HTMLDivElement>(null);
  const lastFocus = useRef(state.focusRequest);
  useEffect(() => { void source.refresh(); }, [source]);
  useLayoutEffect(() => {
    const request = state.focusRequest;
    if (!root.current || !request || request === lastFocus.current) return;
    lastFocus.current = request;
    focusRemoteControl(root.current, request);
  }, [state.focusRequest]);
  const status: Status = state.status ?? {};
  const account = status.account;
  const mobile = inMobileShell();
  const billing = account?.billing ?? (account?.plan?.id === 'internal' ? { state: 'invited' } : null);
  const billingActions = !status.signedIn || mobile ? [] : billingButtons({ status, billing, source, t });
  const usage = status.signedIn && account?.status === 'plus' && account.usage && account.limits && <>
    <p className="rm-weak">{t('settings.plus.usage', {
      used: fmt.number(account.usage.credits ?? 0), limit: fmt.number(account.limits.creditsPerMonth ?? 0),
      date: resetDateText(account.usage.resetAt),
    })}</p>
    {(account.usage.credits ?? 0) >= (account.limits.creditsPerMonth ?? Infinity) && <p className="setting-error">{t('settings.plus.limitReached')}</p>}
  </>;
  const plan = status.signedIn && (account?.status !== 'disabled' || billing) &&
    <Plan state={state} retry={source.retryPlan} t={t} billing={mobile ? null : billing} />;
  const usageLead = (plan || usage || billingActions.length > 0) && <>
    {plan}
    {usage}
    {billingActions.length > 0 && <div className="rm-acts">{billingActions}</div>}
  </>;
  return <div ref={root} className="plus-page">
    <PlusWorkspacePage t={t} showRemoteLink usageLead={usageLead} />
    {state.message && <p className="setting-error" role="alert">{state.message}</p>}
  </div>;
}
