import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { EVENT_ONS, isHHMM, minutesText, WEEK_ORDER } from '../../channels/routine-model.mjs';

// i18n-dynamic: channels:routines.day.
// i18n-dynamic: channels:routines.event.
type Trigger =
  | { kind: 'daily'; at: string; weekdaysOnly: boolean }
  | { kind: 'weekly'; at: string; days: number[] }
  | { kind: 'interval'; minutes: number; window?: { from: string; to: string } }
  | { kind: 'cron'; expr: string }
  | { kind: 'event'; on: string; scope?: { sessionIds?: string[] } | 'all' }
  | { kind: 'webhook' };

export type TriggerChoice = 'weekdays' | 'every' | 'window';

type Props = {
  trigger: Trigger;
  next: string;
  selected: TriggerChoice | null;
  t: (key: string, options?: Record<string, unknown>) => string;
  update: (fields: Record<string, unknown>) => void;
  choose: (key: TriggerChoice, opener: HTMLButtonElement | null) => void;
};

function Time({ id, label, value, input }: { id: string; label: string; value: string; input: (value: string) => void }) {
  return <Input id={id} className="fin rs-time" type="time" aria-label={label} value={isHHMM(value) ? value : ''}
    onChange={event => input(event.currentTarget.value)} />;
}

function Choice({ id, label, title, expanded, select }: {
  id: string; label: string; title: string; expanded: boolean; select: (node: HTMLButtonElement) => void;
}) {
  return <Button id={id} className="chip fld-chip" aria-label={`${title}: ${label}`}
    aria-haspopup="listbox" aria-expanded={expanded}
    onClick={event => select(event.currentTarget)}
    onKeyDown={event => {
      if (expanded || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      select(event.currentTarget);
    }}>
    <span className="v">{label}</span>
    <svg className="i caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5" /></svg>
  </Button>;
}

export function RoutineTrigger({ trigger, next, selected, t, update, choose }: Props) {
  const note = <span className="nt rs-next" id="rsNext">{next}</span>;
  const time = (value: string) => <Time id="rsAt" label={t('channels:routines.time')} value={value}
    input={at => update({ at })} />;
  switch (trigger.kind) {
    case 'daily':
      return <><div className="row2">
        {time(trigger.at)}
        <Choice id="rsWeekdays" title={t('channels:routines.daily.label')}
          label={trigger.weekdaysOnly ? t('channels:routines.daily.weekdays') : t('channels:routines.daily.everyday')}
          expanded={selected === 'weekdays'} select={opener => choose('weekdays', opener)} />
      </div>{note}</>;
    case 'weekly':
      return <>
        <div className="dayp" role="group" aria-label={t('channels:routines.weekly.label')}>
          {WEEK_ORDER.map(day => {
            const days = trigger.days ?? [];
            const on = days.includes(day);
            return <Button key={day} data-day={day} aria-pressed={on} className={on ? 'on' : undefined}
              onClick={() => update({ days: on ? days.filter(value => value !== day) : [...days, day] })}>
              {t(`channels:routines.day.${day}`)}
            </Button>;
          })}
        </div>
        <div className="row2">{time(trigger.at)}</div>{note}
      </>;
    case 'interval': {
      const window = trigger.window;
      return <><div className="row2">
        <Choice id="rsEvery" title={t('channels:routines.interval.label')}
          label={t('channels:routines.text.interval', { every: minutesText(trigger.minutes, t) })}
          expanded={selected === 'every'} select={opener => choose('every', opener)} />
        <span className="weak">{t('channels:routines.interval.during')}</span>
        <Choice id="rsWindow" title={t('channels:routines.interval.windowLabel')}
          label={window ? t('channels:routines.interval.window') : t('channels:routines.interval.allDay')}
          expanded={selected === 'window'} select={opener => choose('window', opener)} />
        <span className="rs-win">{window && <>
          <Time id="rsFrom" label={t('channels:routines.interval.from')} value={window.from}
            input={from => update({ window: { ...window, from } })} />
          <span className="weak">–</span>
          <Time id="rsTo" label={t('channels:routines.interval.to')} value={window.to}
            input={to => update({ window: { ...window, to } })} />
        </>}</span>
      </div>{note}</>;
    }
    case 'cron':
      return <div className="row2">
        <Input className="fin mono" id="rsCron" type="text" spellCheck={false} autoComplete="off"
          style={{ width: '11em' }} value={trigger.expr ?? ''} aria-label={t('channels:routines.cron.label')}
          onChange={event => update({ expr: event.currentTarget.value })} />
        {note}
      </div>;
    case 'event': {
      const count = typeof trigger.scope === 'object' ? trigger.scope?.sessionIds?.length : 0;
      return <>
        <div className="row2"><div className="seg" role="group" aria-label={t('channels:routines.event.label')}>
          {EVENT_ONS.map(on => <Button key={on} data-on={on} aria-pressed={trigger.on === on}
            className={trigger.on === on ? 'on' : undefined} onClick={() => update({ on })}>
            {t(`channels:routines.event.${on}`)}
          </Button>)}
        </div></div>
        <div className="row2">
          <span className="weak">{t('channels:routines.event.scope')}</span>
          <span className="rs-scope">{count ? t('channels:routines.event.scopeSome', { count }) : t('channels:routines.event.scopeAll')}</span>
        </div>{note}
      </>;
    }
    case 'webhook':
      return null;
  }
}
