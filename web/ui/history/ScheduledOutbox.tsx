import { useLayoutEffect, useState } from 'react';
import { leftText, whenText } from '../../schedule-times.mjs';
import { Button } from '../components/Button';
import { t } from './history-text';

type Entry = { hostId?: string | null; reason?: string | null; id: string; at: number; held?: unknown; args?: { prompt?: string } };
type Action = 'now' | 'edit' | 'cancel';
type Actions = Record<Action, (entry: Entry) => Promise<unknown>> & { sendBlocked?: boolean };

const seenSchedules = new Set<string>();

function ScheduledMessage({ entry, actions, now }: { entry: Entry; actions: Actions; now: number }) {
  const [expanded, setExpanded] = useState(false);
  const [pending, setPending] = useState<Partial<Record<Action, boolean>>>({});
  const [error, setError] = useState('');
  const [entering, setEntering] = useState(() => !seenSchedules.has(entry.id));
  const missed = Boolean(entry.held);
  const prompt = entry.args?.prompt ?? '';
  const when = whenText(entry.at, now);

  useLayoutEffect(() => {
    seenSchedules.add(entry.id);
    if (!entering) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setEntering(false));
    });
    return () => cancelAnimationFrame(frame);
  }, [entry.id, entering]);

  async function run(action: Action) {
    if (entry.reason || pending[action]) return;
    setPending(current => ({ ...current, [action]: true }));
    try {
      await actions[action](entry);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPending(current => ({ ...current, [action]: false }));
    }
  }

  const className = ['sched', missed && 'missed', expanded && 'open', entering && 'enter'].filter(Boolean).join(' ');
  return <div className={className} data-schedule-id={entry.id}>
    <span className="when">
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="8" /><path d="M12 7v5l3 2" />
      </svg>
      {missed ? t('schedule.rowMissed', { when }) : when}
      {!missed && <span className="left">{`· ${leftText(entry.at, now)}`}</span>}
    </span>
    <span className="txt" title={entry.reason || prompt}>{entry.reason ? `${entry.reason} ${prompt}` : error || (missed ? `${t('schedule.rowMissedWhy')} ${prompt}` : prompt)}</span>
    <span className="acts">
      <Button className="btn btn-blue" disabled={Boolean(entry.reason) || actions.sendBlocked || pending.now} onClick={() => void run('now')}>{t('schedule.sendNow')}</Button>
      {!missed && <Button className="btn" disabled={Boolean(entry.reason) || pending.edit} onClick={() => void run('edit')}>{t('schedule.rowEdit')}</Button>}
      <Button className="btn" disabled={Boolean(entry.reason) || pending.cancel} onClick={() => void run('cancel')}>{t('schedule.rowCancel')}</Button>
    </span>
    <Button className="btn more" aria-label={t('schedule.rowMore')} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
        {[5, 12, 19].map(cy => <circle key={cy} cx="12" cy={cy} r="1.2" />)}
      </svg>
    </Button>
  </div>;
}

export function ScheduledOutbox({ entries, actions, now }: { entries: Entry[]; actions: Actions | null; now: number }) {
  if (!actions) return null;
  return entries.map(entry => <ScheduledMessage key={JSON.stringify([entry.hostId, entry.id])} entry={entry} actions={actions} now={now} />);
}
