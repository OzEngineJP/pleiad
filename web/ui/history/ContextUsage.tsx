import { contextMetrics } from '../../conversation-usage.mjs';
import { fmt } from '../../i18n.mjs';
import { t } from './history-text';
import { Button } from '../components/Button';

interface ContextInfo {
  usage?: { usedTokens?: number; windowTokens?: number } | null;
  auto?: { enabled?: boolean; minTokens?: number } | null;
  session?: { autoCompactionOff?: boolean } | null;
  compact?: boolean;
  agent?: string;
  scheduled?: string;
}

const number = (value: number) => fmt.number(Math.round(value));

function UsageGraph({ label, value, maximum, note }: { label: string; value: number; maximum: number; note?: string }) {
  const rate = Math.min(100, 100 * value / maximum);
  return <div className="conversation-graph">
    <span>{label}</span><span className="value">{`${Math.round(rate)}%`}</span>
    <div className="usage-bar" role="img" aria-label={t('compaction.meterLabel', {
      rate: Math.round(rate), used: number(value), window: number(maximum),
    })}><i style={{ width: `${rate}%` }} /></div>
    <small>{t('compaction.graphTokens', { used: fmt.number(value), window: fmt.number(maximum) })}</small>
    {note && <small>{note}</small>}
  </div>;
}

export function ContextUsage({ info }: { info: ContextInfo }) {
  const metrics = contextMetrics(info);
  const { used, window, remaining, threshold } = metrics;
  return <section className="conversation-context">
    {used != null && window != null
      ? <UsageGraph label={t('compaction.contextUsage')} value={used} maximum={window} />
      : <p className="usage-note">{t('usage.unknown')}</p>}
    {used != null && remaining != null && threshold != null
      ? <UsageGraph label={t('compaction.automatic')} value={used} maximum={threshold}
        note={remaining > 0 ? t('compaction.remaining', { tokens: number(remaining) }) : undefined} />
      : <p className="usage-note">{!info.compact ? t('compaction.agentManaged', { agent: info.agent })
        : metrics.automatic ? t('usage.unknown') : t('compaction.autoOff')}</p>}
    {info.scheduled && <p className="usage-note">{t('compaction.scheduled', { time: info.scheduled })}</p>}
  </section>;
}

export function ContextMeter({ percent }: { percent: number | null }) {
  if (percent == null || !Number.isFinite(percent)) return null;
  return <span className="hint conversation-menu-meter">
    <span className="usage-mini" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(100, percent))}%` }} /></span>
    <span>{`${Math.min(Math.round(percent), percent < 100 ? 99 : 100)}%`}</span>
  </span>;
}

export function ContextStripMeter({ amounts, narrow, scheduled, time }: {
  amounts: { rate: number; used: string; window: string } | null;
  narrow: boolean; scheduled: boolean; time: string;
}) {
  return <>
    {amounts && <>{t('compaction.context')}
      <span className="context-meter-bar"><span style={{ width: `${Math.min(100, Math.max(0, amounts.rate))}%` }} /></span>
      {narrow ? t('compaction.meterShort', { rate: amounts.rate }) : t('compaction.meter', amounts)}</>}
    {scheduled && narrow && <>
      {amounts && <span className="context-meter-sep">·</span>}
      <span className="context-meter-clock">{t('compaction.scheduledShort', { time })}</span>
    </>}
    {amounts && <svg className="i caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5" /></svg>}
  </>;
}

export function CompactionBoundary(props: Parameters<typeof CompactionBoundaryContents>[0]) {
  return <div className="m compaction-boundary"><CompactionBoundaryContents {...props} /></div>;
}

export function CompactionBoundaryContents({ entry, retry, open }: {
  entry: { phase: 'complete' | 'failed'; trigger?: string; beforeTokens?: number; afterTokens?: number; reason?: string; summary?: string };
  retry?: () => void;
  open?: boolean;
}) {
  const failed = entry.phase === 'failed';
  const tokens = (value: number) => `${Math.round(value / 1000)}k`;
  return <>
    <div className="boundary-line">
      <strong>{failed ? t('compaction.failed') : entry.trigger === 'manual' ? t('compaction.done') : t('compaction.doneAuto')}</strong>
      {!failed && entry.beforeTokens != null && entry.afterTokens != null &&
        Number.isFinite(entry.beforeTokens) && Number.isFinite(entry.afterTokens) &&
        <span className="boundary-tokens">{t('compaction.tokenChange', { before: tokens(entry.beforeTokens), after: tokens(entry.afterTokens) })}</span>}
      {failed && retry && <Button onClick={() => retry()}>{t('compaction.retry')}</Button>}
    </div>
    {failed && entry.reason && <small>{entry.reason}</small>}
    {!failed && entry.summary && <details open={open}><summary>{t('compaction.showSummary')}</summary>
      <div className="summary-body">{entry.summary}</div>
    </details>}
  </>;
}

export function CompactionControls({ info, available, phase, saving, failure, compact, setOff, cancel }: {
  info: ContextInfo; available: boolean; phase?: 'start' | 'failed'; saving?: boolean; failure?: string;
  compact: () => void; setOff: (off: boolean) => void; cancel: () => void;
}) {
  const off = Boolean(info.session?.autoCompactionOff);
  return <>
    <ContextUsage info={info} />
    <Button className="btn btn-primary" data-action="compact" disabled={!available || phase === 'start'} onClick={() => compact()}>
      {t('compaction.now')}
    </Button>
    {available && <Button className="conversation-auto-toggle" data-action="auto" disabled={saving} role="switch"
      aria-checked={off} onClick={() => setOff(!off)}>
      <span>{t('compaction.disableConversation')}</span><span className="conversation-switch" />
    </Button>}
    <p className="cerr" role="alert">{failure}</p>
    {phase && <p className="usage-note">{phase === 'start' ? t('compaction.running') : t('compaction.failed')}</p>}
    {info.scheduled && <Button className="btn btn-quiet" data-action="cancel" onClick={() => cancel()}>{t('compaction.cancel')}</Button>}
  </>;
}
