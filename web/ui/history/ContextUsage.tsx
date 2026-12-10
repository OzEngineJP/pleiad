import { contextMetrics } from '../../conversation-usage.mjs';
import { formatTokens } from '../../controls/tokens.mjs';
import { Fragment, useEffect, useState, type MouseEvent, type SyntheticEvent } from 'react';
import { fmt } from '../../i18n.mjs';
import { fetchCompactionSummary } from '../../compaction-summary.mjs';
import { t } from './history-text';
import { Button } from '../components/Button';
import { RunningMark } from '../components/RunningMark';
import { Shown } from '../components/Shown';

interface ContextInfo {
  usage?: { usedTokens?: number; windowTokens?: number } | null;
  auto?: { enabled?: boolean } | null;
  session?: { autoCompactionOff?: boolean; contextLimit?: number | null; bot?: unknown } | null;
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

/** 1 本のグラフ: 分母は自動圧縮が始まる線。モデルの長さは 1 行で添える（グラフは 2 本にしない） */
export function ContextUsage({ info }: { info: ContextInfo }) {
  const metrics = contextMetrics(info);
  const { used, window, line, remaining } = metrics;
  const note = !info.compact ? t('compaction.agentManaged', { agent: info.agent })
    : metrics.automatic ? null : t('compaction.autoOff');
  return <section className="conversation-context">
    {used != null && line != null
      ? <UsageGraph label={t('compaction.contextUsage')} value={used} maximum={line}
        note={remaining ? t('compaction.remaining', { tokens: number(remaining) }) : undefined} />
      : <p className="usage-note">{t('usage.unknown')}</p>}
    {window != null && <p className="usage-note">{t('composer.context.modelLength', { value: formatTokens(window) })}</p>}
    {note && <p className="usage-note">{note}</p>}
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

export function ContextStripMeter({ amounts, narrow, scheduled, time, readOnly = false, subject, id, label }: {
  amounts: { rate: number; used: string; window: string } | null;
  narrow: boolean; scheduled: boolean; time: string;
  readOnly?: boolean; subject?: string; id?: string; label?: string;
}) {
  const body = <>
    {subject && (amounts || (scheduled && narrow)) && <>
      <span className="context-meter-subject">{subject}</span>
      <span className="context-meter-sep">·</span>
    </>}
    {amounts && <>{t('compaction.context')}
      <span className="context-meter-bar"><span style={{ width: `${Math.min(100, Math.max(0, amounts.rate))}%` }} /></span>
      {narrow ? t('compaction.meterShort', { rate: amounts.rate }) : t('compaction.meter', amounts)}</>}
    {scheduled && narrow && <>
      {amounts && <span className="context-meter-sep">·</span>}
      <span className="context-meter-clock">{t('compaction.scheduledShort', { time })}</span>
    </>}
    {amounts && !readOnly && <svg className="i caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5" /></svg>}
  </>;
  if (!readOnly) return body;
  return <div className="context-meter readonly" id={id} role="group" aria-label={label || undefined} title={label || undefined}>{body}</div>;
}

export function ContextMeterMenu({ amounts, narrow, scheduled, time, disabled, compact, settings, cancel, prefix, reason }: {
  amounts?: { rate: number; used: string; window: string } | null;
  narrow?: boolean; scheduled?: boolean; time?: string; disabled: boolean; prefix?: string; reason?: string;
  compact: () => void; settings: () => void; cancel?: () => void;
}) {
  const heading = [amounts && t('compaction.menuTokens', amounts), scheduled && t('compaction.scheduled', { time })]
    .filter(Boolean).join(' · ');
  return <>
    {narrow && <Shown className="head wrap" role="presentation" shown={Boolean(heading)}>{heading}</Shown>}
    {narrow && scheduled && <Button className="li meter-cancel" role="menuitem" onClick={cancel}>
      {t('compaction.cancelAt', { time })}</Button>}
    <Button className="li" role="menuitem" id={prefix ? prefix + 'MeterCompact' : 'meterCompact'} disabled={disabled} title={reason} onClick={compact}>{t('compaction.compactNow')}</Button>
    <Button className="li" role="menuitem" id={prefix ? prefix + 'MeterSettings' : 'meterSettings'} onClick={settings}>{t('compaction.settings')}</Button>
  </>;
}

export function ContextStripStatus({ id, phase, narrow, workDialog, reason, time, retry, cancel }: {
  id: string; phase?: 'rebuilding' | 'running' | 'failed' | 'scheduled' | null;
  narrow?: boolean; workDialog?: boolean; reason?: string; time?: string;
  retry?: () => void; cancel?: () => void;
}) {
  const short = narrow && !workDialog;
  const scheduled = phase === 'scheduled' && !narrow;
  const failed = phase === 'failed';
  let label = '';
  if (phase === 'running') label = short ? t('compaction.runningShort') : t('compaction.running');
  else if (failed) label = short ? t('compaction.failedShort') : t('compaction.failed');
  else if (scheduled) label = t('compaction.scheduled', { time });
  return <>
    <span className="context-strip-text" id={id} role="status" title={failed ? reason ?? '' : undefined}>
      {(phase === 'rebuilding' || (phase === 'running' && (short || workDialog))) && <RunningMark />}
      {failed && short && <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 4l9 16H3z" /><path d="M12 10v4" /><path d="M12 17h.01" />
      </svg>}
      {label}
    </span>
    {failed && retry && <Button onClick={retry}>{t('compaction.retry')}</Button>}
    {failed && reason && !narrow && <small>{reason}</small>}
    {scheduled && cancel && <Button onClick={cancel}>{t('compaction.cancel')}</Button>}
  </>;
}

export function CompactionBoundary(props: Parameters<typeof CompactionBoundaryContents>[0]) {
  return <div className="m compaction-boundary"><CompactionBoundaryContents {...props} /></div>;
}

type CompactionEntry = { id?: string; phase: 'complete' | 'failed'; trigger?: string; beforeTokens?: number; afterTokens?: number; reason?: string; summary?: string; hasSummary?: boolean };

/**
 * 「要約を表示」。本文を持つ区切り（ライブの通知・古い画面への返答）はそのまま出し、
 * 印だけの区切り（hasSummary。開く返答は本文を運ばない）は、開かれたときに /compaction-summary から取る。待つ間は動くマークだけ（文字は出さない）
 */
function CompactionSummary({ entry, sessionId, open }: { entry: CompactionEntry; sessionId?: string; open?: boolean }) {
  const lazy = !entry.summary && Boolean(entry.hasSummary && entry.id && sessionId);
  const [wanted, setWanted] = useState(Boolean(open));
  const [attempt, setAttempt] = useState(0);
  const key = `${sessionId}\n${entry.id}`;
  const [body, setBody] = useState<{ key: string; attempt: number; text: string | null } | null>(null);
  useEffect(() => {
    if (!lazy || !wanted) return;
    let live = true;
    fetchCompactionSummary(sessionId!, entry.id!).then(
      (text: string) => { if (live) setBody({ key, attempt, text }); },
      () => { if (live) setBody({ key, attempt, text: null }); });
    return () => { live = false; };
  }, [lazy, wanted, key, attempt, sessionId, entry.id]);
  const current = body && body.key === key && body.attempt === attempt ? body : null;
  return <details open={open} onToggle={lazy ? (event: SyntheticEvent<HTMLDetailsElement>) => setWanted(event.currentTarget.open) : undefined}>
    <summary>{t('compaction.showSummary')}</summary>
    {!lazy ? <div className="summary-body">{entry.summary}</div>
      : !wanted ? null
      : current?.text != null ? <div className="summary-body">{current.text}</div>
      : current ? <div className="summary-body"><Button onClick={() => { setBody(null); setAttempt(attempt + 1); }}>{t('compaction.retry')}</Button></div>
      : <div className="summary-body"><RunningMark /></div>}
  </details>;
}

export function CompactionBoundaryContents({ entry, retry, open, sessionId }: {
  entry: CompactionEntry;
  retry?: () => void;
  open?: boolean;
  sessionId?: string;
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
    {!failed && (entry.summary || entry.hasSummary) && <CompactionSummary entry={entry} sessionId={sessionId} open={open} />}
  </>;
}

interface RebuildEntry {
  phase?: string;
  kind?: string;
  beforeTokens?: number;
  afterTokens?: number;
  reason?: string;
  ref?: string;
  stats?: {
    users?: number; files?: string[]; fileCount?: number; commands?: string[]; commandCount?: number;
    urls?: number; reports?: number; presents?: number; turns?: number;
  };
}

export function RebuildBoundaryContents({ entry, open }: { entry: RebuildEntry; open: (anchor: HTMLButtonElement) => void }) {
  if (entry.phase === 'start') return <div className="boundary-line rebuild-start" role="status"><RunningMark /></div>;
  const failed = entry.phase === 'failed';
  const tokens = (value: number) => `${Math.round(value / 1000)}k`;
  const after = entry.phase === 'complete' && Number.isFinite(entry.afterTokens) ? tokens(entry.afterTokens!) : null;
  const before = Number.isFinite(entry.beforeTokens) ? tokens(entry.beforeTokens!) : null;
  const stats = entry.stats ?? {};
  const list = (items: string[] = [], count?: number) => count
    ? `${count} · ${items.join(t('contextRebuild.itemJoin'))}${count > items.length ? t('contextRebuild.more', { count: count - items.length }) : ''}`
    : '';
  const rows = [
    [t('contextRebuild.rows.users'), stats.users],
    [t('contextRebuild.rows.files'), list(stats.files, stats.fileCount)],
    [t('contextRebuild.rows.commands'), list(stats.commands, stats.commandCount)],
    [t('contextRebuild.rows.urls'), stats.urls],
    [t('contextRebuild.rows.reports'), stats.reports],
    [t('contextRebuild.rows.presents'), stats.presents],
    [t('contextRebuild.rows.turns'), stats.turns],
  ] as const;
  const visible = rows.filter(([, value]) => Boolean(value));
  return <>
    <div className="boundary-line">
      {!failed && entry.kind === 'recover' && <svg className="i boundary-kind" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 12a8 8 0 0 1 13.66-5.66L20 8" /><path d="M20 4v4h-4" />
        <path d="M20 12a8 8 0 0 1-13.66 5.66L4 16" /><path d="M4 20v-4h4" />
      </svg>}
      <strong>{failed ? t('contextRebuild.failed') : entry.kind === 'recover' ? t('contextRebuild.recovered') : t('contextRebuild.done')}</strong>
      {after && <span className="boundary-tokens">{before ? t('compaction.tokenChange', { before, after })
        : t('contextRebuild.tokens', { tokens: after })}</span>}
    </div>
    {failed ? entry.reason && <small>{entry.reason}</small> : (visible.length > 0 || entry.ref) && <details>
      <summary>{t('contextRebuild.show')}</summary>
      <dl className="boundary-rows">{visible.map(([label, value]) =>
        <Fragment key={label}><dt>{label}</dt><dd>{value}</dd></Fragment>)}</dl>
      {entry.ref && <Button className="rebuild-open" onClick={(event: MouseEvent<HTMLButtonElement>) => open(event.currentTarget)}>
        {t('contextRebuild.openFull')}</Button>}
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
      <span>{t('compaction.disableConversation')}</span><span className="cx-sw" />
    </Button>}
    <p className="cerr" role="alert">{failure}</p>
    {phase && <p className="usage-note">{phase === 'start' ? t('compaction.running') : t('compaction.failed')}</p>}
    {info.scheduled && <Button className="btn btn-quiet" data-action="cancel" onClick={() => cancel()}>{t('compaction.cancel')}</Button>}
  </>;
}
