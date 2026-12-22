import { Fragment } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '../components/Button';
import { ShownButton } from '../components/Shown';
import { useShownMotion } from '../components/useShownMotion';
import { UsageConnection, type UsageConnectionData } from '../components/UsageConnection';
import { t } from '../../i18n.mjs';

export type UsageChipModel = { label: string; used: number; text: string; short?: string };
type UsageMeter = { label: string; used: number | null; percent: string; note: string; expired: boolean; high: boolean };
type Connection = { value: UsageConnectionData; meters: UsageMeter[] };
type UsageSection = { id: string; label: string; notes?: string; failed?: boolean; pending?: boolean;
  stale?: string; held?: string[]; meters?: UsageMeter[]; more?: string; message?: string;
  loginLabel?: string; login?: () => void;
  connections?: { selected?: Connection; others: Connection[]; retry: () => void; pending?: boolean } };

const meterWidth = (used: number | null) => Math.max(0, Math.min(100, used ?? 0));

export function HeaderUsageChip({ label, used, text, short }: UsageChipModel) {
  return <>
    <span className="lb">{label}</span><span className="usage-mini" aria-hidden="true"><i style={{ width: `${meterWidth(used)}%` }} /></span>
    <span className="pc">{short == null ? text : <><span className="long">{text}</span><span className="short">{short}</span></>}</span>
    <svg className="i caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5" /></svg>
  </>;
}

export function HeaderUsageTitle({ busy, when, sheet, refresh, close }: {
  busy: boolean; when: string; sheet: boolean; refresh: () => void; close: () => void;
}) {
  const heading = useShownMotion<HTMLElement>(!sheet);
  return <>
    <b ref={heading}>{t('usage.header.title')}</b><span className="when">{when}</span>
    <Button className="rf" aria-disabled={busy} aria-label={busy ? t('usage.header.refreshing') : t('usage.header.refresh')}
      title={t('usage.header.refresh')} onClick={refresh}>
      {busy ? <svg className="usage-refresh-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-4-6.9" /></svg> : '↻'}
    </Button>
    <ShownButton className="usage-pop-close" shown={!sheet} aria-label={t('usage.header.close')} onClick={close}>×</ShownButton>
  </>;
}

function Meters({ meters }: { meters?: UsageMeter[] }) {
  if (!meters?.length) return null;
  return <div className="usage-rows">{meters.map(({ label, used, percent, note, expired, high }, index) => {
    const tone = high ? ' high' : '';
    return <Fragment key={index}>
      <span className="wl" title={label} aria-hidden="true">{label}</span>
      <span className={`v${tone}`} aria-hidden="true">{percent}</span>
      <span className={`usage-bar${tone}`} role={used == null ? 'img' : 'meter'} aria-description={note}
        aria-label={used == null ? `${label} ${t('usage.unknown')}` : label}
        aria-valuemin={used == null ? undefined : 0} aria-valuemax={used == null ? undefined : 100}
        aria-valuenow={used == null ? undefined : meterWidth(used)} aria-valuetext={used == null ? undefined : percent}>
        <i style={{ width: `${meterWidth(used)}%` }} />
      </span>
      <span className={`rs${tone}`} role={expired ? 'status' : undefined}>{note}</span>
    </Fragment>;
  })}</div>;
}

function AgentUsage({ section }: { section: UsageSection }) {
  const { connections } = section;
  const connection = ({ value, meters }: Connection) => <UsageConnection key={value.provider + (value.identity ?? '')}
    connection={value} pending={connections?.pending} retry={connections?.retry} t={t}><Meters meters={meters} /></UsageConnection>;
  return <section className={`usage-agent${section.failed ? ' usage-old' : ''}`} aria-busy={section.pending} data-usage-agent={section.id}>
    <div className="an">{section.label}{section.notes && <small>{section.notes}</small>}</div>
    {connections ? <>
      {connections.selected ? connection(connections.selected) : <p className="usage-note">{t('usage.connection.unavailable')}</p>}
      {connections.others.length > 0 && <details className="usage-other">
        <summary>{t('usage.connection.others', { count: connections.others.length })}</summary>
        {connections.others.map(connection)}
      </details>}
    </> : <>
      {section.stale && <p className="usage-note">{section.stale}</p>}
      {!!section.held?.length && <div className="usage-held" role="status">{section.held.map((text, index) => <p key={index}>{text}</p>)}</div>}
      <Meters meters={section.meters} />
      {section.more && <p className="more">{section.more}</p>}
      {section.message && <p className="usage-note">{section.message}</p>}
      {section.loginLabel && <Button className="btn btn-quiet" onClick={section.login}>{section.loginLabel}</Button>}
    </>}
  </section>;
}

export function HeaderUsageBody({ current, accounts, agents, openSettings }: {
  current?: UsageSection; accounts: UsageSection[]; agents: UsageSection[]; openSettings?: () => void;
}) {
  return <>
    {current && <AgentUsage key={current.id} section={current} />}
    {accounts.length > 0 && <details className="usage-other-agents" data-usage-section="accounts">
      <summary data-usage-focus="other-accounts">{t('usage.header.otherAccounts')}</summary>
      {accounts.map(section => <AgentUsage key={section.id} section={section} />)}
    </details>}
    {agents.length > 0 && <details className="usage-other-agents" data-usage-section="agents">
      <summary data-usage-focus="other-agents">{t('usage.header.otherAgents')}</summary>
      {agents.map(section => <AgentUsage key={section.id} section={section} />)}
    </details>}
    {openSettings && <div className="foot"><Button data-usage-focus="settings" onClick={openSettings}>{t('usage.header.openSettings')}</Button></div>}
  </>;
}

export function mountHeaderUsage(createRoot: typeof import('react-dom/client').createRoot, chip: HTMLElement, title: HTMLElement, body: HTMLElement) {
  const chipRoot = createRoot(chip), titleRoot = createRoot(title), bodyRoot = createRoot(body);
  return {
    chip: (model: UsageChipModel) => flushSync(() => chipRoot.render(<HeaderUsageChip {...model} />)),
    title: (model: Parameters<typeof HeaderUsageTitle>[0]) => flushSync(() => titleRoot.render(<HeaderUsageTitle {...model} />)),
    body: (model: Parameters<typeof HeaderUsageBody>[0]) => flushSync(() => bodyRoot.render(<HeaderUsageBody {...model} />)),
    dispose() { chipRoot.unmount(); titleRoot.unmount(); bodyRoot.unmount(); },
  };
}
