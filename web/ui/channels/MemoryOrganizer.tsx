import { useEffect, useRef, useState } from 'react';
import { authOutOf, billingSkippedView, learnEnabledOf } from '../../memory-model.mjs';
import { Button } from '../components/Button';
import type { createMemoryPageOperations } from '../data/memory-page-settings.mjs';
import type { Translate } from '../frame/types';

type Operations = ReturnType<typeof createMemoryPageOperations>;
type Loose = Record<string, any>;

const pollMs = 2000;
const knownReasons = new Set(['legacyPromise', 'unconfirmedImportance', 'organizer', 'deadlineElapsed',
  'trackingElapsed', 'resolvedByPerson', 'cancelledByPerson']);

// i18n-dynamic: settings.memory.changes.reason.
// i18n-dynamic: settings.memory.changes.status.
// i18n-dynamic: channels:memory.tier.
function changeText(entry: { text: string; tier?: string; status?: string; workspace?: string; why?: string } | null, t: Translate) {
  if (!entry) return t('settings.memory.changes.absent');
  const state = entry.tier ? t(`channels:memory.tier.${entry.tier}`)
    : entry.status ? t(`settings.memory.changes.status.${entry.status}`) : '';
  return [entry.text, state, entry.workspace, entry.why].filter(Boolean).join(' · ');
}

function RecentChanges({ operations, running, status, interrupted, t }: {
  operations: Operations; running: boolean; status: unknown; interrupted: string; t: Translate;
}) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(20);
  const [changes, setChanges] = useState<Awaited<ReturnType<Operations['readChanges']>>>(null);
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const lastOpen = useRef(false);

  async function refresh() {
    const at = ++sequence.current;
    try {
      const rows = await operations.readChanges();
      if (at === sequence.current) setChanges(rows);
    } catch {
      if (at === sequence.current) { setChanges([]); setFeedback('settings.memory.changes.unavailable'); }
    }
  }
  useEffect(() => {
    if (open && (!lastOpen.current || !running)) void refresh();
    lastOpen.current = open;
    return () => { sequence.current++; };
  }, [open, running, status, operations]);

  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('settings.memory.changes.title')}</summary>
    <p className="mp-note">{t('settings.memory.changes.scope')}</p>
    <div aria-live="polite">
      {feedback && <p>{t(feedback)}</p>}
      {interrupted && <p>{t(interrupted)}</p>}
      {changes?.slice(0, limit).map((change: Awaited<ReturnType<Operations['readChanges']>>[number]) =>
        <details className="mem-status" key={`${change.runId}:${change.id}:${change.rev}`}>
          <summary>{change.after?.text ?? change.before?.text}</summary>
          <p>{t('settings.memory.changes.before', { text: changeText(change.before, t) })}</p>
          <p>{t('settings.memory.changes.after', { text: changeText(change.after, t) })}</p>
          <p>{t('settings.memory.changes.reasonLabel', { text: knownReasons.has(change.reason)
            ? t(`settings.memory.changes.reason.${change.reason}`) : change.reason })}</p>
          <Button className="btn" disabled={busy || running || !change.canUndo} onClick={async () => {
            setBusy(true);
            try {
              const result = await operations.undo(change);
              setFeedback(result?.restored ? 'settings.memory.changes.restored' : 'settings.memory.changes.unavailable');
            } catch { setFeedback('settings.memory.changes.unavailable'); }
            await refresh();
            setBusy(false);
          }}>{t('settings.memory.changes.undo')}</Button>
        </details>)}
      {changes?.length === 0 && !feedback && <p>{t('settings.memory.changes.empty')}</p>}
      {changes?.length > limit && <Button className="btn" onClick={() => setLimit(limit + 20)}>{t('settings.memory.changes.more')}</Button>}
    </div>
  </details>;
}

/**
 * 設定 › ホストと端末 › bot の「bot をオンにする」の今の値。読めるまで・読めない画面では undefined（行は隠さない）。
 * 「記憶を自動で整理」などの行は、OFF のとき（false）だけ隠す。
 */
export function useBotsEnabled(operations: Operations | undefined): boolean | undefined {
  const [enabled, setEnabled] = useState<boolean>();
  useEffect(() => {
    if (!operations) return;
    let mounted = true;
    const read = async () => {
      const on = await operations.readEnabled().catch(() => undefined);
      if (mounted && typeof on === 'boolean') setEnabled(on);
    };
    const unsubscribe = operations.subscribe(read);
    void read();
    return () => { mounted = false; unsubscribe(); };
  }, [operations]);
  return enabled;
}

/**
 * bot のページの記憶の欄の下に置く、この PC 全体の記憶の整理。失敗の行と［再試行］［ログイン］、
 * 課金で飛ばした表示、前回の整理（開閉）と［元に戻す］、bot がオフの案内。
 * operations は host.memoryOps（web/ui/data/memory-page-settings.mjs）。無い画面では何も出さない。
 */
export function MemoryOrganizer({ host, t }: { host: Loose; t: Translate }) {
  const operations = host.memoryOps as Operations | undefined;
  const [enabled, setEnabled] = useState<boolean>();
  const [status, setStatus] = useState<Awaited<ReturnType<Operations['readStatus']>>>(undefined);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState('');
  const refreshStatus = useRef<() => Promise<void>>(async () => {});
  const prefs = host.state?.prefs ?? {};
  const backends: Loose[] = host.state?.backends ?? [];
  const wanted = prefs.memoryLearnBackend || prefs.backend;
  const backend = wanted ? backends.find(b => b.id === wanted) ?? null : backends[0] ?? null;
  const authOut = backend ? authOutOf(host.state?.auth?.get?.(backend.id)) : false;

  useEffect(() => {
    if (!operations) return;
    let mounted = true;
    let poll: ReturnType<typeof setTimeout>;
    let stateRead = 0;
    const readStatus = async () => {
      clearTimeout(poll);
      const at = ++stateRead;
      const result = await operations.readStatus().catch(() => null);
      if (!mounted || at !== stateRead) return;
      setStatus(result);
      if (result?.running) poll = setTimeout(readStatus, pollMs);
    };
    const read = async () => {
      const on = await operations.readEnabled().catch(() => undefined);
      if (!mounted) return;
      if (typeof on === 'boolean') setEnabled(on);
      void readStatus();
    };
    refreshStatus.current = readStatus;
    const unsubscribe = operations.subscribe(read);
    void read();
    return () => {
      mounted = false;
      unsubscribe();
      clearTimeout(poll);
      refreshStatus.current = async () => {};
    };
  }, [operations]);

  if (!operations) return null;
  const ops = operations;
  const failed = learnEnabledOf(status, prefs) && !status?.running
    && (status === null || status?.failure || status?.halted || authOut);
  const skipped = billingSkippedView(status, { enabled: learnEnabledOf(status, prefs) });

  async function retry() {
    setSaving(true);
    setFeedback('');
    try { if (status !== null) await ops.retry(); }
    catch { setFeedback('settings.memory.status.organizeFailed'); }
    finally { await refreshStatus.current(); setSaving(false); }
  }

  return <>
    <div className="mem-status" role="status" hidden={!failed && !skipped}>
      {failed && <span>{t('settings.memory.status.organizeFailed')}</span>}
      {skipped && <span>{t('settings.memory.status.billingSkipped')}{skipped.near && <> {t('settings.memory.status.billingSkippedOld')}</>}</span>}
    </div>
    <div className="mem-actions" hidden={!failed}>
      <Button className="btn" disabled={saving} onClick={() => void retry()}>{t('settings.memory.act.retry')}</Button>
      {authOut && backend && <Button className="btn" onClick={() => host.loginMemory?.(backend)}>{t('settings.memory.act.login')}</Button>}
    </div>
    <p className="mp-note" role="status">{feedback && t(feedback)}</p>
    <RecentChanges operations={operations} running={Boolean(status?.running)} status={status} t={t}
      interrupted={status?.failure || status?.halted || status?.lastResult?.stopped === 'halted'
        ? 'settings.memory.status.organizeFailed'
        : status?.lastResult?.stopped === 'off' ? 'settings.memory.changes.stoppedOff' : ''} />
    {enabled === false && <p className="mp-note" role="status">
      {t('settings.memory.botOffNote')}
      {host.openMemory && <> <Button className="btn" onClick={host.openMemory}>{t('settings.memory.botOffLink')}</Button></>}
    </p>}
  </>;
}
