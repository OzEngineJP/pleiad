import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { fmt } from '../../../i18n.mjs';
import { connectionLabel, connectionName, connectionOf, expiredText, heldTexts, isExpired, isStaleUsage, quotaText } from '../../../usage.mjs';
import { REFRESH_MS } from '../../../usage-timing.mjs';
import type { createUsageSource } from '../../../usage-source.mjs';
import type { Translate } from '../types';

type Source = ReturnType<typeof createUsageSource>;
type RequestState = ReturnType<Source['state']>;
type Endpoint = { id: string; name: string; baseUrl: string };
type Backend = { id: string; label: string };
type Window = { label: string; resetsAt?: string; usedPercent?: number; remainingPercent?: number; provider?: string };
type Connection = { provider: string; identity?: string; plan?: string; windows?: Window[]; checkedAt?: string; staleSince?: string; state: string };
type Quota = {
  accounts?: Quota[]; connections?: Connection[]; windows?: Window[]; plan?: string; label?: string; accountId?: string;
  message?: string; reason?: string; needsUsageLogin?: boolean; reauth?: boolean; staleSince?: string; checkedAt?: string;
};
const metrics = ['inputTokens', 'outputTokens', 'costUsd'] as const;
type Period = { turns: number } & Record<typeof metrics[number], { value: number | null; measured: number }>;
type Local = { error?: string; since?: string; fiveHour: Period; sevenDay: Period };
type Usage = { label: string; quota: Quota; held?: unknown[]; local: Local };

export type UsageSettingsOptions = {
  source: Source;
  backends: readonly Backend[];
  endpoints: (backend: string) => Promise<Endpoint[]>;
  onUsageLogin?: (account: string) => void;
  onAccountLogin?: (backend: string, account: string | null) => void;
  current?: { backend?: string; model?: string };
};

type QuotaProps = {
  quota: Quota; request: RequestState; model?: string; retry?: () => void;
  usageLogin?: UsageSettingsOptions['onUsageLogin']; accountLogin?: (account: string | null) => void;
  t: Translate;
};

function ConnectionUsage({ connection: c, request, retry, t }: {
  connection: Connection; request: RequestState; retry?: () => void; t: Translate;
}) {
  return <>
    <h4 className="usage-provider">{connectionName(c.provider)}{c.plan &&
      <small className="usage-note"> {c.plan.replace(/^[a-z]/, letter => letter.toUpperCase())}</small>}</h4>
    <QuotaUsage quota={{ windows: (c.windows ?? []).map(w => ({ ...w, label: connectionLabel(w) })), reason: c.state === 'failed' ? 'error' : undefined }}
      request={request} t={t} />
    {c.staleSince && <p className="usage-note">{[t('usage.checkedAt', { when: fmt.dateTime(c.checkedAt ?? c.staleSince) }),
      t('usage.connection.stale', { when: fmt.relative(c.staleSince) })].join(' · ')}</p>}
    {request.pending && (!c.windows?.length || c.state === 'failed') ? <p className="usage-note" role="status">{t('usage.loading')}</p>
      : (c.state === 'expired' || c.state === 'no-login') ? <>
        <p className="usage-note">{t(c.state === 'expired' ? 'usage.connection.expired' : 'usage.connection.noLogin')}</p>
        <details className="usage-other"><summary>{t('usage.connection.loginHelp')}</summary><code>opencode auth login</code></details>
      </> : c.state === 'not-subscribed' ? <p className="usage-status usage-note">{t('usage.connection.notSubscribed')}
        <a href="https://opencode.ai/go" target="_blank" rel="noopener">{t('usage.connection.goLink')}</a></p>
        : c.state === 'failed' ? <p className="usage-status usage-note" role="status">{t('usage.connection.failed')}
          <Button className="usage-retry" onClick={retry}>{t('usage.connection.retry')}</Button></p>
          : !c.windows?.length && <p className="usage-note">{t('usage.connection.unavailable')}</p>}
  </>;
}

function QuotaUsage({ quota, request, model, retry, usageLogin, accountLogin, t }: QuotaProps) {
  if (quota.accounts?.length) return quota.accounts.map(account => <section key={account.accountId ?? ''}>
    <h4>{account.label}</h4><QuotaUsage quota={account} {...{ request, model, retry, usageLogin, accountLogin, t }} />
  </section>);
  if (quota.connections) {
    const selected = connectionOf(quota, model);
    const others = quota.connections.filter(c => c !== selected);
    return <>
      {selected ? <ConnectionUsage connection={selected} {...{ request, retry, t }} />
        : <p className="usage-note">{t('usage.connection.unavailable')}</p>}
      {others.length > 0 && <details className="usage-other">
        <summary>{t('usage.connection.others', { count: String(others.length) })}</summary>
        {others.map(c => <ConnectionUsage key={c.provider + (c.identity ?? '')} connection={c} {...{ request, retry, t }} />)}
      </details>}
    </>;
  }
  const expired = quota.windows?.some(w => isExpired(w));
  const stale = isStaleUsage(quota.staleSince);
  const showMessage = quota.needsUsageLogin || quota.reauth || quota.reason === 'no-login'
    || (!expired && (quota.staleSince == null || stale));
  return <>
    {quota.plan && <p className="usage-note">{t('usage.plan', { plan: quota.plan })}</p>}
    {quota.windows?.map(w => {
      const ended = isExpired(w);
      return <div key={w.label} className="usage-window"><strong>{w.label}</strong><span className="usage-value">{quotaText(w)}</span>
        {w.usedPercent != null && <progress max={100} value={ended ? 0 : Math.min(100, w.usedPercent)}
          aria-label={t('usage.meter', { label: w.label })} />}
        <small className="usage-note" role={ended ? 'status' : undefined}>{ended ? expiredText(quota, request)
          : w.resetsAt ? t('usage.resetsAt', { when: fmt.dateTime(w.resetsAt) }) : t('usage.resetsUnknown')}</small>
      </div>;
    })}
    {stale && !expired && <p className="usage-note">{t('usage.staleValue', { when: fmt.relative(quota.staleSince) })}</p>}
    {quota.message && showMessage && <p className="usage-note">{quota.message}</p>}
    {(quota.needsUsageLogin || quota.reauth) && quota.accountId && usageLogin
      ? <Button className="btn" onClick={() => usageLogin(quota.accountId!)}>{t(quota.needsUsageLogin ? 'accounts.authorizeUsage' : 'accounts.redoUsage')}</Button>
      : quota.reason === 'no-login' && accountLogin &&
        <Button className="btn" onClick={() => accountLogin(quota.accountId ?? null)}>{t('conn.login')}</Button>}
  </>;
}

function LocalUsage({ local, t }: { local: Local; t: Translate }) {
  return <>
    <h4>{t('usage.local.title')}</h4>
    {local.error ? <p className="usage-note">{local.error}</p> : <>
      <table className="usage-table">
        <thead><tr><th>{t('usage.local.period')}</th><th>{t('usage.local.input')}</th>
          <th>{t('usage.local.output')}</th><th>{t('usage.local.cost')}</th></tr></thead>
        <tbody>{(['fiveHour', 'sevenDay'] as const).map(period => {
          const total = local[period];
          return <tr key={period}><th>{t(period === 'fiveHour' ? 'usage.local.fiveHour' : 'usage.local.sevenDay')}</th>
            {metrics.map(key => {
              const metric = total[key];
              const value = !total.turns ? t('usage.local.none') : metric.value == null ? t('usage.unknown')
                : key === 'costUsd' ? '$' + metric.value.toFixed(4) : fmt.number(metric.value, { maximumFractionDigits: 1 });
              return <td key={key} title={t('usage.local.measured', { count: String(total.turns), measured: String(metric.measured) })}>
                {value}{metric.measured > 0 && metric.measured < total.turns && t('usage.local.partial')}</td>;
            })}</tr>;
        })}</tbody>
      </table>
      <p className="usage-note">{local.since ? t('usage.local.noteSince', { when: fmt.dateTime(local.since) }) : t('usage.local.noteEmpty')}</p>
    </>}
  </>;
}

function EndpointUsage({ endpoints, t }: { endpoints: Endpoint[]; t: Translate }) {
  if (!endpoints.length) return null;
  return <>
    {endpoints.map(endpoint => {
      let local = false;
      try { local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(endpoint.baseUrl).hostname); } catch {}
      return <section key={endpoint.id}><h4>{t('usage.endpoint', { name: endpoint.name })}</h4>
        <p className="usage-note">{local ? t('usage.endpointLocal') : t('usage.endpointRemote', { name: endpoint.name })}</p></section>;
    })}
    <p className="usage-note">{t('usage.endpointCost')}</p>
  </>;
}

export function UsageSettings({ source, backends, endpoints, onUsageLogin, onAccountLogin, current, t }: UsageSettingsOptions & { t: Translate }) {
  const [results, setResults] = useState<Record<string, Usage>>({});
  const [endpointRows, setEndpoints] = useState<Record<string, Endpoint[]>>({});
  const [, update] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useRef<(force?: boolean) => Promise<void>>(async () => {});
  useEffect(() => {
    let active = true;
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
  }, [source, backends, endpoints]);
  const force = (backend: string) => source.load(backend, { force: true }).catch(() => {});
  return <>
    <div className="usage-screen-head"><h3>{t('settings.nav.usage')}</h3>
      <Button className="btn" id="refreshUsage" disabled={refreshing} onClick={() => void refresh.current(true)}>{t('settings.usage.refresh')}</Button>
    </div>
    <div id="usageCards" aria-live="polite">
      {!backends.length && <p className="usage-note">{t('usage.waiting')}</p>}
      {backends.map(({ id, label }) => {
        const result: Usage | null = results[id] ?? source.get(id);
        const request = source.state(id);
        const held = result ? heldTexts(result.held, result.quota) : [];
        return <section className="usage-card" data-loaded={result ? '1' : ''} key={id}><h3>{result?.label ?? label}</h3>
          {result ? <>
            {held.length > 0 && <div className="usage-held" role="status">
              {held.map((line, index) => <p key={index}>{line}</p>)}<small className="usage-note">{t('usage.held.note')}</small>
            </div>}
            <QuotaUsage quota={result.quota} request={request} t={t} model={current?.backend === id ? current.model : ''}
              retry={() => void force(id)} usageLogin={onUsageLogin}
              accountLogin={onAccountLogin && (account => onAccountLogin(id, account))} />
            {result.quota.checkedAt && !(result.quota.accounts ?? [result.quota]).some(a => a.connections?.some(c => c.staleSince)) &&
              <p className="usage-note">{t('usage.checkedAt', { when: fmt.dateTime(result.quota.checkedAt) })}</p>}
            <EndpointUsage endpoints={endpointRows[id] ?? []} t={t} /><LocalUsage local={result.local} t={t} />
          </> : <p className="usage-note">{t(request.failed ? 'usage.failed' : 'usage.loading')}</p>}
        </section>;
      })}
    </div>
  </>;
}
