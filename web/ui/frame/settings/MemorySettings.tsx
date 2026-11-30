import { useEffect, useId, useRef, useState } from 'react';
import type { ComponentProps } from 'react';
import { authOutOf, learnEnabledOf } from '../../../memory-model.mjs';
import { botIcon } from '../../../channels/bot-icon.mjs';
import { createMemoryList } from '../../../channels/memory-list.mjs';
import { Button } from '../../components/Button';
import { Input } from '../../components/Input';
import type { createMemoryPageOperations } from '../../data/memory-page-settings.mjs';
import type { Translate } from '../types';

type Operations = ReturnType<typeof createMemoryPageOperations>;
type MemoryListOptions = Parameters<typeof createMemoryList>[1];
type Backend = { id: string };
type MemoryPrefs = { memoryAutoLearn?: boolean; memoryLearnPaused?: boolean; memoryLearnAt?: string };

export interface MemorySettingsSource {
  operations: Operations;
  getPrefs: () => MemoryPrefs;
  learnBackend: () => Backend | null;
  getAuth: (id: string) => Parameters<typeof authOutOf>[0];
  onLogin: (backend: Backend) => void;
  openBot: (id: string) => void;
  openSource: MemoryListOptions['openSource'];
  memoryDirectory: MemoryListOptions['lookup'];
}

const pollMs = 2000;

function MemorySwitch({ label, ...props }: ComponentProps<typeof Button> & { label: string }) {
  const id = useId();
  return <div className="rm-switch">
    <label className="rm-switch-label" htmlFor={id}>{label}</label>
    <Button id={id} className="cx-sw" role="switch" aria-label={label} {...props} />
  </div>;
}

function BotIcon({ bot }: { bot: Parameters<typeof botIcon>[0] }) {
  const host = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const icon = botIcon(bot, 'bot-row-icon');
    host.current?.append(icon);
    return () => icon.remove();
  }, [bot]);
  return <span ref={host} style={{ display: 'contents' }} />;
}

function SharedMemoryList({ source, open }: { source: MemorySettingsSource; open: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const list = useRef<ReturnType<typeof createMemoryList> | null>(null);
  useEffect(() => {
    const view = createMemoryList({ invoke: source.operations.invoke }, {
      lookup: source.memoryDirectory, openSource: source.openSource, userOnly: true,
    });
    list.current = view;
    host.current?.append(view.el);
    return () => {
      list.current = null;
      view.el.remove();
    };
  }, [source]);
  useEffect(() => { if (open) void list.current?.refresh('user'); }, [open]);
  return <div ref={host} hidden={!open} />;
}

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

export function MemorySettings({ source, t }: { source: MemorySettingsSource; t: Translate }) {
  const { operations } = source;
  const [prefs, setPrefs] = useState(source.getPrefs);
  const [enabled, setEnabled] = useState<boolean>();
  const [directory, setDirectory] = useState<Awaited<ReturnType<Operations['readDirectory']>>>({ bots: [], common: false });
  const [status, setStatus] = useState<Awaited<ReturnType<Operations['readStatus']>>>(undefined);
  const [enabledSaving, setEnabledSaving] = useState(false);
  const [enabledError, setEnabledError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [time, setTime] = useState<string | null>(null);
  const [commonOpen, setCommonOpen] = useState<boolean | null>(null);
  const refresh = useRef<() => void>(() => {});
  const refreshStatus = useRef<() => Promise<void>>(async () => {});
  const backend = source.learnBackend();
  const authOut = backend && authOutOf(source.getAuth(backend.id));
  const auto = learnEnabledOf(null, prefs);
  const failed = learnEnabledOf(status, prefs) && !status?.running
    && (status === null || status?.failure || status?.halted || authOut);
  const showCommon = directory.common && (!enabled || !directory.bots.length);
  const showDirectory = directory.bots.length > 0 || showCommon;

  useEffect(() => {
    let mounted = true;
    let stateRead = 0;
    let directoryRead = 0;
    let poll: ReturnType<typeof setTimeout>;
    let retry: ReturnType<typeof setTimeout>;
    const readStatus = async () => {
      clearTimeout(poll);
      const at = ++stateRead;
      const result = await operations.readStatus().catch(() => null);
      if (!mounted || at !== stateRead) return;
      setStatus(result);
      if (result?.running) poll = setTimeout(readStatus, pollMs);
    };
    const read = async () => {
      clearTimeout(retry);
      const at = ++directoryRead;
      setPrefs({ ...source.getPrefs() });
      try {
        const on = await operations.readEnabled();
        if (!mounted || at !== directoryRead) return;
        setEnabled(on);
        void readStatus();
        const result = await operations.readDirectory(on);
        if (mounted && at === directoryRead) setDirectory(result);
      } catch {
        if (mounted && at === directoryRead) retry = setTimeout(read, pollMs);
      }
    };
    refresh.current = read;
    refreshStatus.current = readStatus;
    const unsubscribe = operations.subscribe(read);
    void read();
    return () => {
      mounted = false;
      unsubscribe();
      clearTimeout(retry);
      clearTimeout(poll);
      refresh.current = () => {};
      refreshStatus.current = async () => {};
    };
  }, [source, operations]);

  useEffect(() => { if (!showCommon) setCommonOpen(open => open === null ? null : false); }, [showCommon]);

  async function savePreference(key: 'memoryAutoLearn' | 'memoryLearnAt', value: boolean | string) {
    setSaving(true);
    setFeedback('');
    try { await operations.setPreference(key, value); refresh.current(); }
    catch { setFeedback('settings.memory.act.saveFailed'); }
    finally { setSaving(false); }
  }

  return <>
    <MemorySwitch label={t('settings.memory.botEnabled')} aria-checked={enabled ?? false}
      disabled={enabledSaving || typeof enabled !== 'boolean'} onClick={async () => {
        setEnabledSaving(true);
        setEnabledError(false);
        try { setEnabled(await operations.writeEnabled(!enabled)); refresh.current(); }
        catch { setEnabledError(true); }
        finally { setEnabledSaving(false); }
      }} />
    <p className="mp-note" id="botEnableSaved" role="status">{enabledError && t('settings.memory.act.saveFailed')}</p>
    <h3 id="memoryHeading" hidden={!enabled && !showDirectory}>{t('settings.memory.title')}</h3>
    <div id="memoryOptions" className="mp-feature" hidden={!enabled}>
      <MemorySwitch label={t('settings.memory.autoLearn')} aria-checked={auto}
        disabled={saving} onClick={() => void savePreference('memoryAutoLearn', !auto)} />
      <label className={`rm-switch learn-dep${auto ? '' : ' off-part'}`}>
        <span className="rm-switch-label">{t('settings.memory.learnAt')}</span>
        <Input className="mem-time" type="time" disabled={!auto || saving}
          aria-label={t('settings.memory.learnAt')} value={time ?? prefs.memoryLearnAt ?? '02:00'}
          onChange={event => setTime(event.currentTarget.value)} onBlur={() => {
            if (time !== null && time !== prefs.memoryLearnAt) void savePreference('memoryLearnAt', time);
            setTime(null);
          }} />
      </label>
      <div className="mem-status" role="status" hidden={!failed}>{failed && t('settings.memory.status.organizeFailed')}</div>
      <div className="mem-actions" hidden={!failed}>
        <Button className="btn" disabled={saving} onClick={async () => {
          setSaving(true);
          setFeedback('');
          try { if (status !== null) await operations.retry(); }
          catch { setFeedback('settings.memory.status.organizeFailed'); }
          finally { await refreshStatus.current(); setSaving(false); }
        }}>{t('settings.memory.act.retry')}</Button>
        {authOut && backend && <Button className="btn" onClick={() => source.onLogin(backend)}>{t('settings.memory.act.login')}</Button>}
      </div>
      <p className="mp-note" role="status">{feedback && t(feedback)}</p>
    </div>
    <RecentChanges operations={operations} running={Boolean(status?.running)} status={status} t={t}
      interrupted={status?.failure || status?.halted || status?.lastResult?.stopped === 'halted'
        ? 'settings.memory.status.organizeFailed'
        : status?.lastResult?.stopped === 'off' ? 'settings.memory.changes.stoppedOff' : ''} />
    <div className="mem-bots" hidden={!showDirectory}>
      <span>{t('settings.memory.bots')}</span>
      <span className="mem-bot-list">
        {directory.bots.map((bot: { id: string; name: string }) => <Button className="mem-bot" key={bot.id} onClick={() => source.openBot(bot.id)}>
          <BotIcon bot={bot} /><span>{bot.name} ›</span>
        </Button>)}
        {showCommon && <Button className="mem-bot" onClick={() => setCommonOpen(!commonOpen)}>{t('channels:memory.scopeUser')}</Button>}
      </span>
    </div>
    {commonOpen !== null && <SharedMemoryList source={source} open={showCommon && commonOpen} />}
  </>;
}
