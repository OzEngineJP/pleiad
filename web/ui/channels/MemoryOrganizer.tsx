import { useEffect, useRef, useState } from 'react';
import { shortTime } from '../../channels/bot-model.mjs';
import { authOutOf, billingSkippedView, learnEnabledOf } from '../../memory-model.mjs';
import { hostStatusText } from '../../workspace-hosts.mjs';
import { Button } from '../components/Button';
import { DelayedWait } from '../components/DelayedWait';
import { RunningMark } from '../components/RunningMark';
import type { createMemoryPageOperations } from '../data/memory-page-settings.mjs';
import type { Translate } from '../frame/types';

// hostState はほかのホストの口だけが持つ（createHostMemoryPageOperations）。無ければ手元で、いつもつながっている
type Operations = ReturnType<typeof createMemoryPageOperations> & { hostState?: () => string; hostReason?: () => string | undefined };
type Loose = Record<string, any>;

const pollMs = 2000;
const linkOf = (operations: Operations) => operations.hostState?.() ?? 'ready';
// ホストがその操作を持たない（古い版）
const missingOp = (error: unknown) => (error as { code?: string } | null)?.code === 'NOT_FOUND';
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

/** ボタンを押せないわけの印。つないでいる間は回る弧だけ（待ちの文字は出さない）、ほかは印と、重ねると出る状態名 */
function BlockedMark({ blocked, reason }: { blocked: string; reason?: string }) {
  if (!blocked) return null;
  const label = reason ?? hostStatusText(blocked);
  if (blocked === 'connecting') return <DelayedWait as="span" label={label}><RunningMark /></DelayedWait>;
  return <span className="mem-blocked" role="img" aria-label={label} title={label}>
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
      <path d={blocked === 'update-required' ? 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 16.5v-9M8.5 11 12 7.5l3.5 3.5'
        : 'M3 5h18v11H3zM9 20h6M12 16v4M3 2l18 18'} />
    </svg>
  </span>;
}

function RecentChanges({ operations, running, status, interrupted, scope, blocked: hostBlocked, linkReason, t }: {
  operations: Operations; running: boolean; status: unknown; interrupted: string; scope: string; blocked: string; linkReason?: string; t: Translate;
}) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(20);
  const [changes, setChanges] = useState<Awaited<ReturnType<Operations['readChanges']>>>(null);
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState(false);
  const blocked = hostBlocked || (missing ? 'update-required' : '');
  const reason = blocked && blocked !== 'connecting' ? hostStatusText(blocked, { reason: linkReason }) : undefined;
  const sequence = useRef(0);
  const lastOpen = useRef(false);

  async function refresh() {
    if (linkOf(operations) !== 'ready') return;   // つながらない間は読まず、読めていた行を残す
    const at = ++sequence.current;
    try {
      const rows = await operations.readChanges();
      if (at === sequence.current) { setChanges(rows); setMissing(false); }
    } catch (error) {
      if (at !== sequence.current || linkOf(operations) !== 'ready') return;
      setChanges([]);
      if (missingOp(error)) setMissing(true);
      else setFeedback('settings.memory.changes.unavailable');
    }
  }
  useEffect(() => {
    if (open && (!lastOpen.current || !running)) void refresh();
    lastOpen.current = open;
    return () => { sequence.current++; };
  }, [open, running, status, operations, hostBlocked]);

  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('settings.memory.changes.title')}</summary>
    <p className="mp-note">{scope}</p>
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
          <Button className="btn" disabled={busy || running || !change.canUndo || Boolean(blocked)} title={reason} onClick={async () => {
            setBusy(true);
            try {
              const result = await operations.undo(change);
              setFeedback(result?.restored ? 'settings.memory.changes.restored' : 'settings.memory.changes.unavailable');
            } catch { setFeedback('settings.memory.changes.unavailable'); }
            await refresh();
            setBusy(false);
          }}>{t('settings.memory.changes.undo')}</Button>
        </details>)}
      {changes?.length === 0 && !feedback && !blocked && <p>{t('settings.memory.changes.empty')}</p>}
      {blocked && !changes?.length && <div className="mem-actions">
        <Button className="btn" disabled title={reason}>{t('settings.memory.changes.undo')}</Button>
        <BlockedMark blocked={blocked} reason={reason} />
      </div>}
      {changes?.length > limit && <Button className="btn" onClick={() => setLimit(limit + 20)}>{t('settings.memory.changes.more')}</Button>}
    </div>
  </details>;
}

/**
 * その bot があるホストの 設定 › ホストと端末 › bot の「bot をオンにする」の今の値。読めるまで・読めない画面では undefined（行は隠さない）。
 * 「記憶を自動で整理」などの行は、OFF のとき（false）だけ隠す。
 */
export function useBotsEnabled(operations: Operations | undefined): boolean | undefined {
  const [enabled, setEnabled] = useState<boolean>();
  useEffect(() => {
    setEnabled(undefined);   // 別のホストの bot へ移ったとき、前のホストの値を持ち越さない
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
 * bot のページの記憶の欄の下に置く、その bot があるホスト全体の記憶の整理。失敗の行と［再試行］［ログイン］、
 * 課金で飛ばした表示、前回の整理（開閉）と［元に戻す］、bot がオフの案内。
 * operations は手元なら host.memoryOps、ほかのホスト（remote）なら host.memoryOpsFor(hostId)。
 * ほかのホストでは手元の設定・ログインの状態を使わず、［ログイン］と設定へのリンク（どちらも手元を開く）を出さない。
 * ほかのホストにつながらない・版が古くて操作が無いときは、ボタンを消さずに押せなくする。
 */
export function MemoryOrganizer({ host, operations, remote, t }: {
  host: Loose; operations: Operations; remote: boolean; t: Translate;
}) {
  const [enabled, setEnabled] = useState<boolean>();
  const [status, setStatus] = useState<Awaited<ReturnType<Operations['readStatus']>>>(undefined);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [link, setLink] = useState(() => linkOf(operations));
  const [linkReason, setLinkReason] = useState(operations.hostReason?.());
  const [missing, setMissing] = useState(false);
  const refreshStatus = useRef<() => Promise<void>>(async () => {});
  const prefs = remote ? {} : host.state?.prefs ?? {};
  const backends: Loose[] = remote ? [] : host.state?.backends ?? [];
  const wanted = prefs.memoryLearnBackend || prefs.backend;
  const backend = wanted ? backends.find(b => b.id === wanted) ?? null : backends[0] ?? null;
  const authOut = backend ? authOutOf(host.state?.auth?.get?.(backend.id)) : false;

  useEffect(() => {
    let mounted = true;
    let poll: ReturnType<typeof setTimeout>;
    let stateRead = 0;
    const readStatus = async () => {
      clearTimeout(poll);
      const at = ++stateRead;
      let old = false;
      const result = await operations.readStatus().catch((error: unknown) => { old = missingOp(error); return null; });
      // 読む間に切れたときは、前の表示を残す
      if (!mounted || at !== stateRead || linkOf(operations) !== 'ready') return;
      setMissing(old);
      setStatus(result);
      if (result?.running) poll = setTimeout(readStatus, pollMs);
    };
    const read = async () => {
      const state = linkOf(operations);
      setLink(state);
      setLinkReason(operations.hostReason?.());
      if (state !== 'ready') { clearTimeout(poll); stateRead++; return; }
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

  const blocked = link !== 'ready' ? link : missing ? 'update-required' : '';
  const reason = blocked && blocked !== 'connecting' ? hostStatusText(blocked, { reason: linkReason }) : undefined;
  // ほかのホストは、読めなかった（null）ときも失敗として出す（手元の設定からは、整理が動くかを決められない）
  const learnEnabled = learnEnabledOf(status, prefs);
  const failed = !(missing && !status) && (remote && status === null
    || learnEnabled && !status?.running
      && (status === null || status?.failure || status?.halted || authOut));
  const wait = learnEnabled && !status?.running && status?.limitWait;
  const skipped = billingSkippedView(status, { enabled: learnEnabled });

  const retryAt = wait && wait.retryAt;
  useEffect(() => {
    if (!retryAt || blocked) return;
    const timer = setTimeout(() => void refreshStatus.current(), Math.max(0, retryAt - Date.now()) + pollMs);
    return () => clearTimeout(timer);
  }, [retryAt, blocked]);

  async function retry() {
    setSaving(true);
    setFeedback('');
    try { if (status !== null) await operations.retry(); }
    catch { setFeedback('settings.memory.status.organizeFailed'); }
    finally { await refreshStatus.current(); setSaving(false); }
  }

  return <>
    <div className="mem-status" role="status" hidden={!failed && !wait && !skipped}>
      {failed && <span>{t('settings.memory.status.organizeFailed')}</span>}
      {wait && <span>{t('settings.memory.status.limitWait', { groups: wait.count, at: shortTime(wait.retryAt) })}</span>}
      {skipped && <span>{t('settings.memory.status.billingSkipped')}{skipped.near && <> {t('settings.memory.status.billingSkippedOld')}</>}</span>}
    </div>
    <div className="mem-actions" hidden={!failed && !wait && !blocked}>
      <Button className="btn" disabled={saving || Boolean(blocked)} title={reason} onClick={() => void retry()}>{t('settings.memory.act.retry')}</Button>
      {authOut && backend && <Button className="btn" onClick={() => host.loginMemory?.(backend)}>{t('settings.memory.act.login')}</Button>}
      <BlockedMark blocked={blocked} reason={reason} />
    </div>
    <p className="mp-note" role="status">{feedback && t(feedback)}</p>
    <RecentChanges operations={operations} linkReason={linkReason} running={!blocked && Boolean(status?.running)} status={status} t={t}
      scope={remote ? t('settings.memory.changes.scopeRemote') : t('settings.memory.changes.scope')} blocked={blocked}
      interrupted={status?.failure || status?.halted || status?.lastResult?.stopped === 'halted'
        ? 'settings.memory.status.organizeFailed'
        : status?.lastResult?.stopped === 'off' ? 'settings.memory.changes.stoppedOff' : ''} />
    {enabled === false && <p className="mp-note" role="status">
      {t('settings.memory.botOffNote')}
      {!remote && host.openMemory && <> <Button className="btn" onClick={host.openMemory}>{t('settings.memory.botOffLink')}</Button></>}
    </p>}
  </>;
}
