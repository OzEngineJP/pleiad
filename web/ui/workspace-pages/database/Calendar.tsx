import { t } from '../../../i18n.mjs';
import { useMemo, useState, type MouseEvent } from 'react';
import { DatabaseButton } from '../../components/WorkspaceDatabaseControls';
import type { PageMenuState } from '../tree/PageMenu';
import { Action, Icon } from './controls';
import { CellValue } from './Properties';
import { dayOf, rowTitle, timeOf, type ViewData, type ViewRow } from './model';

type RowAction = (row: ViewRow, event: MouseEvent<HTMLButtonElement>) => void;
type RowMenu = {
  open: (row: ViewRow, anchor: PageMenuState['anchor'], opener: HTMLElement | null) => void;
  current?: string;
};

const dayKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const monthKey = (day: string) => day.slice(0, 7);

function contextMenuOf(row: ViewRow, menu?: RowMenu) {
  if (!menu) return undefined;
  return (event: MouseEvent<HTMLElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    event.preventDefault();
    event.stopPropagation();
    menu.open(row, { x: event.clientX, y: event.clientY }, target?.closest<HTMLElement>('button') ?? null);
  };
}

function EventButton({ row, open, selected, className = '', children }: {
  row: ViewRow; open: RowAction; selected?: string; className?: string; children?: React.ReactNode;
}) {
  return <DatabaseButton className={`workspace-db-calendar-event ${className}`} aria-label={t('workspacePages.actions.openNamed', { name: rowTitle(row.title) })}
    aria-current={selected === row.id ? 'true' : undefined} onClick={event => open(row, event)}>
    {children ?? <span>{rowTitle(row.title)}</span>}
  </DatabaseButton>;
}

function Summary({ row, data }: { row: ViewRow; data: ViewData }) {
  const shown = data.columns.filter(id => id !== 'title' && id !== data.view.settings.propertyId)
    .map(id => data.database.properties.find(property => property.id === id)).filter(Boolean);
  return <span className="workspace-db-summary">{shown.map(property => {
    const cell = row.values[property!.id];
    return cell && cell.value !== null && <span key={property!.id} aria-label={property!.name}>
      <CellValue property={property!} cell={cell} titles={data.relatedTitles} compact />
    </span>;
  })}</span>;
}

/** Month-shaped calendar. The rows keep the view's date property and open through the same row action as the other layouts. */
export function Calendar({ data, selected, rowMenu, openRow }: {
  data: ViewData; selected?: string; rowMenu?: RowMenu; openRow: RowAction;
}) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const todayKey = dayKey(new Date());
  const [selectedDay, setSelectedDay] = useState(todayKey);
  const [month, setMonth] = useState(monthKey(todayKey));
  const entries = useMemo(() => data.rows.map(row => ({ row, day: dayOf(row.date, zone) })), [data.rows, zone]);
  const byDay = useMemo(() => {
    const map = new Map<string, { row: ViewRow; day: string }[]>();
    for (const entry of entries) {
      if (!entry.day) continue;
      map.set(entry.day, [...map.get(entry.day) ?? [], entry]);
    }
    return map;
  }, [entries]);
  const undated = entries.filter(entry => !entry.day);
  const [year, monthIndex] = month.split('-').map(Number);
  const first = new Date(year, monthIndex - 1, 1);
  const startOffset = (first.getDay() + 6) % 7;
  const lastDate = new Date(year, monthIndex, 0).getDate();
  const cellCount = Math.ceil((startOffset + lastDate) / 7) * 7;
  const days = Array.from({ length: cellCount }, (_, index) => {
    const date = new Date(year, monthIndex - 1, 1 - startOffset + index);
    const key = dayKey(date);
    return { date, key, outside: date.getMonth() !== monthIndex - 1, events: byDay.get(key) ?? [] };
  });
  const weekdays = Array.from({ length: 7 }, (_, index) =>
    new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(new Date(2024, 0, 1 + index)));
  const monthName = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'long' }).format(first);
  const dayName = new Intl.DateTimeFormat(undefined, { month: 'numeric', day: 'numeric' }).format(new Date(`${selectedDay}T12:00:00`));
  const selectedEvents = byDay.get(selectedDay) ?? [];
  function choose(key: string) {
    setSelectedDay(key);
    setMonth(monthKey(key));
  }
  function step(months: number) {
    const next = new Date(year, monthIndex - 1 + months, 1);
    const key = dayKey(next);
    setMonth(monthKey(key));
    setSelectedDay(key);
  }
  return <div className="workspace-db-calendar workspace-db-month-calendar">
    <div className="workspace-db-calendar-bar">
      <strong aria-live="polite">{monthName}</strong>
      <div className="workspace-db-calendar-actions">
        <DatabaseButton className="workspace-db-action" onClick={() => { setMonth(monthKey(todayKey)); setSelectedDay(todayKey); }}>
          {t('workspacePages.database.today')}
        </DatabaseButton>
        <Action icon="back" label={t('workspacePages.database.previousMonth')} onClick={() => step(-1)} />
        <Action icon="forward" label={t('workspacePages.database.nextMonth')} onClick={() => step(1)} />
      </div>
    </div>
    <div className="workspace-db-month" role="grid" aria-label={monthName}>
      {weekdays.map(day => <div key={day} className="workspace-db-weekday" role="columnheader">{day}</div>)}
      {days.map(day => <div key={day.key} role="gridcell" className="workspace-db-day" data-outside={day.outside || undefined}
        data-selected={selectedDay === day.key || undefined}>
        <DatabaseButton className="workspace-db-day-number" aria-pressed={selectedDay === day.key}
          aria-current={day.key === todayKey ? 'date' : undefined}
          aria-label={t('workspacePages.database.dayLabel', { day: new Intl.DateTimeFormat(undefined, { month: 'numeric', day: 'numeric' }).format(day.date), count: day.events.length })}
          onClick={() => choose(day.key)}>{day.date.getDate()}</DatabaseButton>
        {day.events.length > 0 && <span className="workspace-db-date-dot" aria-hidden="true" />}
        {day.events.map(({ row }) => <EventButton key={row.id} row={row} open={openRow} selected={selected}>
          <span>{timeOf(row.date, zone)} {rowTitle(row.title)}</span>
        </EventButton>)}
      </div>)}
    </div>
    <section className="workspace-db-agenda" aria-label={t('workspacePages.database.selectedDayRows', { day: dayName })}>
      <h3>{dayName}</h3>
      {selectedEvents.length ? <ul aria-label={t('workspacePages.database.rowsByDate')}>{selectedEvents.map(({ row }) => <li key={row.id} data-menu={rowMenu?.current === row.id || undefined}
        onContextMenu={contextMenuOf(row, rowMenu)}>
        {timeOf(row.date, zone) && <time>{timeOf(row.date, zone)}</time>}
        <EventButton row={row} open={openRow} selected={selected} className="workspace-db-calendar-agenda-row" />
        <Summary row={row} data={data} />
      </li>)}</ul> : <p className="workspace-db-muted">{t('workspacePages.database.noRowsOnDay')}</p>}
    </section>
    {undated.length > 0 && <details className="workspace-db-agenda workspace-db-undated">
      <summary>{t('workspacePages.database.noDate')} <span>{undated.length}</span></summary>
      <ul>{undated.map(({ row }) => <li key={row.id} data-menu={rowMenu?.current === row.id || undefined}
        onContextMenu={contextMenuOf(row, rowMenu)}>
        <Icon name="file" /><EventButton row={row} open={openRow} selected={selected} className="workspace-db-calendar-agenda-row" />
        <Summary row={row} data={data} />
      </li>)}</ul>
    </details>}
  </div>;
}
