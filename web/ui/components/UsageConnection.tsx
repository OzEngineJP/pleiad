import type { ReactNode } from 'react';
import { Button } from './Button';
import { fmt } from '../../i18n.mjs';
import { connectionName } from '../../usage.mjs';

export type UsageWindow = { label: string; resetsAt?: string; usedPercent?: number; remainingPercent?: number; provider?: string };
export type UsageConnectionData = { provider: string; identity?: string; plan?: string; windows?: UsageWindow[]; checkedAt?: string; staleSince?: string; state: string };

export function UsageConnection({ connection: c, pending, retry, showPlan, children, t }: {
  connection: UsageConnectionData; pending?: boolean; retry?: () => void; showPlan?: boolean;
  children?: ReactNode; t: (key: string, params?: Record<string, string>) => string;
}) {
  return <>
    <h4 className="usage-provider">{connectionName(c.provider)}{showPlan && c.plan &&
      <small className="usage-note"> {c.plan.replace(/^[a-z]/, letter => letter.toUpperCase())}</small>}</h4>
    {children}
    {c.staleSince && <p className="usage-note">{[t('usage.checkedAt', { when: fmt.dateTime(c.checkedAt ?? c.staleSince) }),
      t('usage.connection.stale', { when: fmt.relative(c.staleSince) })].join(' · ')}</p>}
    {pending && (!c.windows?.length || c.state === 'failed') ? <p className="usage-note" role="status">{t('usage.loading')}</p>
      : (c.state === 'expired' || c.state === 'no-login') ? <>
        <p className="usage-note">{c.state === 'expired' ? t('usage.connection.expired') : t('usage.connection.noLogin')}</p>
        <details className="usage-other"><summary>{t('usage.connection.loginHelp')}</summary><code>opencode auth login</code></details>
      </> : c.state === 'not-subscribed' ? <p className="usage-status usage-note">{t('usage.connection.notSubscribed')}
        <a href="https://opencode.ai/go" target="_blank" rel="noopener">{t('usage.connection.goLink')}</a></p>
        : c.state === 'failed' ? <p className="usage-status usage-note" role="status">{t('usage.connection.failed')}
          <Button className="usage-retry" onClick={retry}>{t('usage.connection.retry')}</Button></p>
          : !c.windows?.length && <p className="usage-note">{t('usage.connection.unavailable')}</p>}
  </>;
}
