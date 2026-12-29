import { useHostView } from '../SettingsHost';
import { useShows } from '../../patterns/useShows';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../../components/Button';
import { Glyph } from '../../components/Glyph';
import type { UsageConnectionData, UsageWindow } from '../../components/UsageConnection';
import { useSettingChanges } from '../../patterns/SettingSave';
import { SettingSection } from '../../patterns/SettingSection';
import { WarnMark } from '../../patterns/WarnMark';
import { fmt } from '../../../i18n.mjs';
import { compactNumber, connectionLabel, connectionName, expiredText, heldGuess, heldTexts, heldTime, isExpired, isStaleUsage, quotaText, windowName } from '../../../usage.mjs';
import { REFRESH_MS } from '../../../usage-timing.mjs';
import { resendIcon as REFRESH } from '../../../icons.mjs';
import { SettingsPageActions } from '../settings-page-slots';
import type { createUsageSource } from '../../../usage-source.mjs';
import type { Translate } from '../types';
import { BackendLogo } from './AgentConnections';
import { CopyButton } from './CliExecutable';
import './connections.css';

type Source = ReturnType<typeof createUsageSource>;
type RequestState = ReturnType<Source['state']>;
type Endpoint = { id: string; name: string; baseUrl: string };
type Backend = { id: string; label: string };
type Quota = {
  accounts?: Quota[]; connections?: UsageConnectionData[]; windows?: UsageWindow[]; plan?: string; label?: string; accountId?: string;
  message?: string; reason?: string; needsUsageLogin?: boolean; reauth?: boolean; staleSince?: string; checkedAt?: string;
};
type Held = { account?: string | null; until?: string | null };
const metrics = ['inputTokens', 'outputTokens', 'costUsd'] as const;
const periods = ['fiveHour', 'sevenDay'] as const;
type PeriodId = typeof periods[number];
type Period = { turns: number } & Record<typeof metrics[number], { value: number | null; measured: number }>;
type Local = { error?: string; since?: string; fiveHour: Period; sevenDay: Period };
type Usage = { lastReadAt?: number; label: string; quota: Quota; held?: Held[]; local: Local };

export type UsageSettingsOptions = {
  source: Source;
  /** 停止中のクラウドが、最後に読んだ使用量（起こさずに読む） */
  savedUsage?: (backend: string) => Promise<Usage>;
  backends: readonly Backend[];
  endpoints: (backend: string) => Promise<Endpoint[]>;
  onUsageLogin?: (account: string) => void;
  onAccountLogin?: (backend: string, account: string | null) => void;
  current?: { backend?: string; model?: string };
};

const OPEN = '<svg class="i" viewBox="0 0 24 24"><path d="M14 5h5v5M19 5l-8 8M10 6H6.5A1.5 1.5 0 0 0 5 7.5v10A1.5 1.5 0 0 0 6.5 19h10a1.5 1.5 0 0 0 1.5-1.5V14" /></svg>';
const LOGIN_COMMAND = 'opencode auth login';

const capital = (plan?: string) => plan?.replace(/^[a-z]/, letter => letter.toUpperCase());

/** 枠の下（無ければ枠の代わり）に出す一行。strong は、直すか待つ必要があるもの */
function Say({ strong, action, children }: { strong?: boolean; action?: ReactNode; children: ReactNode }) {
  return <div className="usage-say">
    <p className={strong ? 'agent-strong' : undefined} role="status">{strong && <WarnMark />}{children}</p>
    {action}
  </div>;
}

/** 使用枠の棒。率と戻る時刻を 1 行に置く */
function Windows({ windows, row, request, t }: { windows?: UsageWindow[]; row: { reason?: string }; request: RequestState; t: Translate }) {
  if (!windows?.length) return null;
  return <div className="usage-windows">{windows.map(w => {
    const ended = isExpired(w), label = connectionLabel(w);
    return <div key={label} className="usage-window">
      <span title={label}>{windowName(label)}</span>
      {w.usedPercent != null ? <progress max={100} value={ended ? 0 : Math.min(100, w.usedPercent)} aria-label={t('usage.meter', { label })} /> : <span />}
      <span className="usage-value" title={quotaText(w)}>{ended ? '—' : w.usedPercent == null ? t('usage.unknown') : `${fmt.number(w.usedPercent, { maximumFractionDigits: 1 })}%`}</span>
      <small role={ended ? 'status' : undefined} title={w.resetsAt ? fmt.dateTime(w.resetsAt) : undefined}>{ended ? expiredText(row, request)
        : w.resetsAt ? t('usage.resetsAt', { when: heldTime(w.resetsAt) }) : t('usage.resetsUnknown')}</small>
    </div>;
  })}</div>;
}

type RowProps = {
  request: RequestState; retry: () => void; t: Translate;
};

/** エージェントの中の接続先（OpenCode の Go・ChatGPT など）の 1 つ */
function ConnectionRows({ connection: c, request, retry, t }: RowProps & { connection: UsageConnectionData }) {
  const again = <Button className="btn btn-quiet" disabled={request.pending} onClick={retry}>{t('usage.connection.retry')}</Button>;
  const host = useHostView();
  const cli = useShows()('agents.cli');
  const noLogin = c.state === 'expired' || c.state === 'no-login';
  return <>
    {noLogin && !cli ? <Say>{t('settingsHost.auth', { name: host.name ?? '' })}</Say> : noLogin ? <Say strong={c.state === 'expired'} action={<CopyButton text={LOGIN_COMMAND} t={t} />}>
        {t(c.state === 'expired' ? 'usage.connection.expired' : 'usage.connection.noLogin')} · <code className="agent-path">{LOGIN_COMMAND}</code></Say>
      : c.state === 'not-subscribed' ? <Say action={<a className="btn btn-quiet" href="https://opencode.ai/go" target="_blank" rel="noopener">
          <Glyph markup={OPEN} />{t('usage.connection.goLink')}</a>}>{t('usage.connection.notSubscribed')}</Say>
      : request.pending && (!c.windows?.length || c.state === 'failed') ? <Say>{t('usage.loading')}</Say>
      : c.staleSince ? <Say strong action={again}>{t('usage.staleValue', { when: heldTime(c.staleSince) })}</Say>
      : c.state === 'failed' ? <Say strong action={again}>{t('usage.connection.failed')}</Say>
      : !c.windows?.length && <Say>{t('settings.usage.unavailable')}</Say>}
    <Windows windows={c.windows} row={{ reason: c.state === 'failed' ? 'error' : undefined }} request={request} t={t} />
  </>;
}

/** アカウント（接続先を持たないエージェントでは、そのエージェント）の 1 つ */
function QuotaRows({ quota, request, retry, usageLogin, accountLogin, t }: RowProps & {
  quota: Quota; usageLogin?: UsageSettingsOptions['onUsageLogin']; accountLogin?: (account: string | null) => void;
}) {
  const host = useHostView();
  const cli = useShows()('agents.cli');
  const expired = quota.windows?.some(w => isExpired(w));
  const stale = isStaleUsage(quota.staleSince) && !expired;
  const login = (quota.needsUsageLogin || quota.reauth) && quota.accountId && usageLogin
    ? <Button className="btn btn-quiet" onClick={() => usageLogin(quota.accountId!)}>{t(quota.needsUsageLogin ? 'accounts.authorizeUsage' : 'accounts.redoUsage')}</Button>
    : quota.reason === 'no-login' && accountLogin
      ? <Button className="btn btn-quiet" onClick={() => accountLogin(quota.accountId ?? null)}>{t('conn.login')}</Button> : null;
  const showMessage = quota.message && (quota.needsUsageLogin || quota.reauth || quota.reason === 'no-login'
    || (!expired && (quota.staleSince == null || stale)));
  const action = login ?? (quota.reason && <Button className="btn btn-quiet" disabled={request.pending} onClick={retry}>{t('usage.connection.retry')}</Button>);
  return <>
    {!cli && (quota.needsUsageLogin || quota.reauth || quota.reason === 'no-login')
      ? <Say>{t('settingsHost.auth', { name: host.name ?? '' })}</Say>
      : (stale || showMessage || login) ? <Say strong={Boolean(stale || quota.reauth || quota.reason)} action={action}>
      {stale && t('usage.staleValue', { when: heldTime(quota.staleSince!) })}
      {showMessage && (stale ? <small>{quota.message}</small> : quota.message)}
      {!stale && !showMessage && t('usage.header.unauthorized')}
    </Say> : !quota.windows?.length && <Say>{t('settings.usage.unavailable')}</Say>}
    <Windows windows={quota.windows} row={quota} request={request} t={t} />
  </>;
}

/** 接続先 1 つ分の節。見出しは、エージェントと、接続先の名前・プラン */
function UsageSection({ backend, loaded, note, checkedAt, children, t }: {
  backend: Backend; loaded: boolean; note?: (string | false | null | undefined)[]; checkedAt?: string | number; children: ReactNode; t: Translate;
}) {
  const text = note?.filter(Boolean).join(' · ');
  return <section className="usage-section" data-backend={backend.id} data-loaded={loaded ? '1' : ''}>
    <h4 title={checkedAt ? t('usage.checkedAt', { when: fmt.dateTime(checkedAt) }) : undefined}>
      <span aria-hidden="true"><BackendLogo id={backend.id} label={backend.label} /></span>{backend.label}{text && <small>{text}</small>}
    </h4>
    {children}
  </section>;
}

/** エージェント 1 つ分。アカウント・接続先・互換の接続先を、全部最初から並べる */
function AgentUsage({ backend, result, endpoints, model, request, stopped, retry, usageLogin, accountLogin, t }: RowProps & {
  backend: Backend; result: Usage | null; endpoints: Endpoint[]; model: string; stopped: boolean;
  usageLogin?: UsageSettingsOptions['onUsageLogin']; accountLogin?: (account: string | null) => void;
}) {
  if (!result) return <UsageSection backend={backend} loaded={false} t={t}>
    {stopped ? <Say action={<Button className="btn btn-quiet" onClick={retry}>{t('stopped.fetch')}</Button>}>{t('stopped.background')}</Say>
      : request.failed ? <Say strong action={<Button className="btn btn-quiet" onClick={retry}>{t('usage.connection.retry')}</Button>}>{t('usage.failed')}</Say>
      : <Say>{t('usage.loading')}</Say>}
  </UsageSection>;
  const { quota } = result;
  const rows = quota.accounts?.length ? quota.accounts : [quota];
  const several = rows.length + endpoints.length > 1;
  const live = (result.held ?? []).filter(s => !s.until || new Date(s.until).getTime() > Date.now());
  const known = new Set(rows.map(row => row.accountId ?? ''));
  /** 上限で止まっている枠。どのアカウントのものか分からないときは、先頭に出す */
  const heldRows = (row: Quota, first: boolean) => {
    const own = live.filter(s => (s.account || '') === (row.accountId ?? '') || (first && !known.has(s.account || '')));
    const lines = heldTexts(own, quota);
    return lines.map((line, index) => <Say key={line} strong>{line}
      {index === lines.length - 1 && own.some(s => s.until && !heldGuess(s)) && <small>{t('usage.held.note')}</small>}</Say>);
  };
  const provider = model.includes('/') ? model.split('/')[0] : '';
  const checked = (row: Quota) => row.checkedAt ?? quota.checkedAt ?? result.lastReadAt;
  return <>
    {rows.flatMap((row, i) => {
      const name = several && (row.accountId ? row.label : t('conn.cliLogin'));
      const common = { backend, loaded: true, t }, state = { request, retry, t };
      if (!row.connections) return [<UsageSection key={row.accountId ?? ''} {...common} note={[name, capital(row.plan)]} checkedAt={checked(row)}>
        {heldRows(row, i === 0)}<QuotaRows quota={row} {...state} {...{ usageLogin, accountLogin }} />
      </UsageSection>];
      // いま選んでいるモデルの接続先の使用量が読めないときは、それも 1 つの節で示す
      const missing = provider && !row.connections.some(c => c.provider === provider) ? provider : '';
      const sections = row.connections.map((c, at) => <UsageSection key={`${row.accountId ?? ''}/${c.provider}/${c.identity ?? ''}`} {...common}
        note={[name, connectionName(c.provider) || c.provider, capital(c.plan)]} checkedAt={c.checkedAt ?? checked(row)}>
        {at === 0 && heldRows(row, i === 0)}<ConnectionRows connection={c} {...state} />
      </UsageSection>);
      if (missing || !sections.length) sections.push(<UsageSection key={`${row.accountId ?? ''}/missing`} {...common} note={[name, connectionName(missing) || missing]}>
        {!sections.length && heldRows(row, i === 0)}<Say>{t('settings.usage.unavailable')}</Say>
      </UsageSection>);
      return sections;
    })}
    {endpoints.map(endpoint => {
      let host = endpoint.name, local = false;
      try {
        const url = new URL(endpoint.baseUrl);
        host = url.host;
        local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      } catch { /* 読めない URL は名前で示す */ }
      return <UsageSection key={endpoint.id} backend={backend} loaded note={[endpoint.name]} t={t}>
        <Say>{local ? t('usage.endpointLocal') : t('usage.endpointRemote', { host })}</Say>
      </UsageSection>;
    })}
  </>;
}

/** トークン数・費用の短い書き方。正確な値はセルの title に出す */
const amount = (key: typeof metrics[number], value: number) => key !== 'costUsd' ? (value < 1000 ? fmt.number(value) : compactNumber(value))
  : `$${value.toFixed(value > 0 && value < 0.01 ? 4 : 2)}`;
const exact = (key: typeof metrics[number], value: number) => key === 'costUsd' ? `$${value.toFixed(4)}` : fmt.number(value);

/** Pleiad での使用実績。エージェントを行にした 1 つの表で、期間を切り替える */
function LocalUsage({ rows, stopped, t }: { rows: { backend: Backend; local?: Local; failed: boolean }[]; stopped: boolean; t: Translate }) {
  const [period, setPeriod] = useState<PeriodId>('sevenDay');
  // 7 日の間に一度も使っていないエージェントは出さない（5 時間へ切り替えても行は動かない）
  const shown = rows.filter(({ local }) => !local || local.error || local.sevenDay.turns > 0);
  const since = rows.map(row => row.local?.since).filter((at): at is string => Boolean(at)).sort()[0];
  return <SettingSection className="usage-local" title={t('usage.local.title')}
    help={since ? t('usage.local.noteSince', { when: fmt.dateTime(since, { year: 'numeric', month: 'numeric', day: 'numeric' }) }) : t('usage.local.noteEmpty')}
    actions={<div className="seg" role="group" aria-label={t('usage.local.period')}>
      {periods.map(id => <Button key={id} className={period === id ? 'on' : ''} aria-pressed={period === id} onClick={() => setPeriod(id)}>
        {id === 'fiveHour' ? t('usage.local.fiveHour') : t('usage.local.sevenDay')}</Button>)}
    </div>}>
    <table className="usage-table">
      <thead><tr><th>{t('usage.local.agent')}</th><th>{t('usage.local.input')}</th><th>{t('usage.local.output')}</th><th>{t('usage.local.cost')}</th></tr></thead>
      <tbody>{!shown.length && <tr><td colSpan={4}>{t('usage.local.none')}</td></tr>}{shown.map(({ backend, local, failed }) => {
        const total = local && !local.error ? local[period] : null;
        return <tr key={backend.id}><th scope="row">{backend.label}</th>
          {total ? metrics.map(key => {
            const metric = total[key], none = !total.turns;
            return <td key={key} title={none ? t('usage.local.none') : [metric.value != null && exact(key, metric.value),
              t('usage.local.measured', { count: total.turns, measured: metric.measured })].filter(Boolean).join(' · ')}>
              {none ? '—' : metric.value == null ? t('usage.unknown') : amount(key, metric.value)}
              {metric.measured > 0 && metric.measured < total.turns && <span>{t('usage.local.partial')}</span>}</td>;
          }) : <td colSpan={3}>{local?.error ?? (stopped ? t('stopped.background') : failed ? t('usage.refreshFailed') : t('usage.loading'))}</td>}</tr>;
      })}</tbody>
    </table>
  </SettingSection>;
}

/** 設定 › 接続先 › 使用量。接続先ごとの使用枠と、Pleiad での使用実績 */
export function UsageSettings({ source, savedUsage, backends, endpoints, onUsageLogin, onAccountLogin, current, t }: UsageSettingsOptions & { t: Translate }) {
  const { stopped, refresh: wake } = useSettingChanges();
  const [results, setResults] = useState<Record<string, Usage>>({});
  const [endpointRows, setEndpoints] = useState<Record<string, Endpoint[]>>({});
  const [, update] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useRef<(force?: boolean) => Promise<void>>(async () => {});
  useEffect(() => {
    let active = true;
    if (stopped) {
      for (const { id } of backends) {
        void savedUsage?.(id).then((result: Usage | null) => {
          if (active && result) setResults(old => ({ ...old, [id]: result }));
        }).catch(() => {});
      }
      return () => { active = false; };
    }
    let reading = false;
    const endpointRequests = new Map<string, number>();
    const loadEndpoints = async (id: string) => {
      const sequence = (endpointRequests.get(id) ?? 0) + 1;
      endpointRequests.set(id, sequence);
      const found = await endpoints(id).catch(() => []);
      if (active && endpointRequests.get(id) === sequence) setEndpoints(old => ({ ...old, [id]: found }));
    };
    const stopResults = source.onResult((backend: string, result: Usage) => {
      if (!result || !backends.some(({ id }) => id === backend)) return;
      setResults(old => ({ ...old, [backend]: result }));
      if (!reading) void loadEndpoints(backend);
    });
    const stopState = source.onState(() => update(version => version + 1));
    const read = async (force = false) => {
      if (reading || document.hidden) return;
      reading = true;
      setRefreshing(true);
      try {
        await Promise.all(backends.map(({ id }) => Promise.all([loadEndpoints(id), source.load(id, { force }).catch(() => {})])));
      } finally {
        reading = false;
        if (active) setRefreshing(false);
      }
    };
    refresh.current = read;
    const foreground = () => { source.resume(); void read(); };
    void read();
    const timer = setInterval(() => void read(), REFRESH_MS);
    document.addEventListener('visibilitychange', foreground);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', foreground);
      stopResults();
      stopState();
    };
  }, [source, savedUsage, backends, endpoints, stopped]);
  // 止まっている間の取り直しは、起こしてから読む（起きた後の読み直しは、上の effect がする）
  const fetchSaved = () => void wake?.().catch(() => {});
  const force = (backend: string) => stopped ? fetchSaved() : source.load(backend, { force: true }).catch(() => {});
  const agents = backends.map(backend => {
    const result: Usage | null = results[backend.id] ?? source.get(backend.id);
    return { backend: { id: backend.id, label: result?.label ?? backend.label }, result, request: source.state(backend.id) };
  });
  const fetched = agents.map(({ result }) => new Date(result?.quota.checkedAt ?? result?.lastReadAt ?? NaN).getTime()).filter(Number.isFinite);
  return <>
    <SettingsPageActions><div className="usage-refresh">
      {fetched.length > 0 && <small>{t('settings.usage.fetched', { when: heldTime(Math.max(...fetched)) })}</small>}
      <Button className="btn btn-icon" id="refreshUsage" disabled={refreshing} title={t('settings.usage.refresh')} aria-label={t('settings.usage.refresh')}
        onClick={stopped ? fetchSaved : () => void refresh.current(true)}><Glyph markup={REFRESH} /></Button>
    </div></SettingsPageActions>
    <div id="usageCards" aria-live="polite">
      {!agents.length && !stopped && <Say>{t('usage.waiting')}</Say>}
      {agents.map(({ backend, result, request }) => <AgentUsage key={backend.id} {...{ backend, result, request, stopped, t }}
        endpoints={endpointRows[backend.id] ?? []} model={current?.backend === backend.id ? current.model ?? '' : ''}
        retry={() => void force(backend.id)} usageLogin={onUsageLogin}
        accountLogin={onAccountLogin && (account => onAccountLogin(backend.id, account))} />)}
    </div>
    {agents.length > 0 && <LocalUsage rows={agents.map(({ backend, result, request }) => ({ backend, local: result?.local, failed: request.failed }))} stopped={stopped} t={t} />}
  </>;
}
