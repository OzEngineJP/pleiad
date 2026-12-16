import { t } from '../../../i18n.mjs';
import { useState } from 'react';
import { DatabaseInput, DatabaseSelect } from '../../components/WorkspaceDatabaseControls';
import { kindAllowed, useCapabilities } from './capabilities';
import { Action, EditorForm } from './controls';
import { selfRelations } from './hierarchy';
import { ValueInput } from './Properties';
import {
  databaseTitle, displayValue, fields, filterNames, filterOperators, isViewField, viewNames,
  type Database, type DatabaseName, type Filter, type FilterOperator, type Location, type Property,
  type Sort, type Value, type View, type ViewData, type ViewKind, type ViewSettings,
} from './model';
import { useDatabaseQuery, type DatabaseClient } from './queries';

export function NewView({ database, onSave }: {
  database: Database; onSave: (view: View, properties: Property[]) => Promise<unknown>;
}) {
  const [kind, setKind] = useState<ViewKind>('table');
  const [name, setName] = useState('');
  const [field, setField] = useState('');
  const eligible = database.properties.filter(property => isViewField(kind, property));
  const fieldLabel = kind === 'board' ? t('workspacePages.properties.status') : t('workspacePages.properties.date');
  return <EditorForm label={t('workspacePages.views.add')} onSave={() => {
    const settings: ViewSettings = { filters: [], sorts: [] };
    let properties = database.properties;
    if (kind === 'board' || kind === 'calendar') {
      settings.propertyId = field || eligible[0]?.id;
      if (!settings.propertyId) {
        const id = crypto.randomUUID();
        const property: Property = kind === 'board' ? {
          id, name: fieldLabel, kind: 'select', options: [t('workspacePages.properties.notStarted'), t('workspacePages.properties.inProgress'), t('workspacePages.properties.done')].map(label => ({ id: crypto.randomUUID(), label })),
        } : { id, name: fieldLabel, kind: 'date' };
        properties = [...properties, property];
        settings.propertyId = id;
      }
    }
    if (kind === 'board' || kind === 'list') {
      settings.columns = ['title', ...properties.filter(property => ['select', 'person', 'date'].includes(property.kind)).map(property => property.id)];
    }
    return onSave({ id: crypto.randomUUID(), name: name.trim() || viewNames[kind], kind, settings }, properties);
  }}>
    <label>{t('workspacePages.views.type')}<DatabaseSelect value={kind} onChange={event => {
      setKind(event.currentTarget.value as ViewKind);
      setField('');
    }}>
      {Object.entries(viewNames).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </DatabaseSelect></label>
    <label>{t('workspacePages.views.name')}<DatabaseInput autoFocus placeholder={viewNames[kind]} value={name}
      onChange={event => setName(event.currentTarget.value)} /></label>
    {eligible.length > 0 && <label>{t('workspacePages.views.useProperty')}<DatabaseSelect value={field || eligible[0]?.id}
      onChange={event => setField(event.currentTarget.value)}>
      {eligible.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
    </DatabaseSelect></label>}
    {(kind === 'board' || kind === 'calendar') && eligible.length === 0 && <p>{t('workspacePages.views.createsProperty', { property: fieldLabel })}</p>}
  </EditorForm>;
}

export function Filters({ client, data, onSave }: {
  client: DatabaseClient; data: ViewData; onSave: (filters: Filter[]) => Promise<unknown>;
}) {
  const properties = fields(data.database, data.view);
  const { filterContains } = useCapabilities();
  const [filters, setFilters] = useState(data.view.settings.filters);
  const [index, setIndex] = useState<number>();
  const [field, setField] = useState(properties[0].id);
  const [operator, setOperator] = useState<FilterOperator>(() => {
    const operators = filterOperators(properties[0], filterContains);
    return operators.includes('contains') ? 'contains' : operators[0];
  });
  const [value, setValue] = useState<Value>(null);
  const [dirty, setDirty] = useState(false);
  const property = properties.find(item => item.id === field) ?? properties[0];
  const needsValue = operator !== 'empty' && operator !== 'not_empty';
  function edit(filter: Filter, at: number) {
    setIndex(at);
    setField(filter.propertyId);
    setOperator(filter.op);
    setValue(filter.value ?? null);
    setDirty(false);
  }
  function apply() {
    const filter: Filter = { propertyId: property.id, op: operator, ...(needsValue ? { value } : {}) };
    return onSave(dirty && (!needsValue || value !== null)
      ? index === undefined ? [...filters, filter] : filters.map((item, i) => i === index ? filter : item)
      : filters);
  }
  return <EditorForm onSave={apply}>
    {filters.map((item, i) => {
      const column = properties.find(p => p.id === item.propertyId) ?? properties[0];
      const description = [column.name, filterNames[item.op],
        item.value == null ? '' : displayValue(column, item.value, data.relatedTitles)].filter(Boolean).join(' ');
      return <div key={i} className="workspace-db-inline">
        <Action icon="filter" label={t('workspacePages.views.editFilter', { filter: description })} aria-pressed={i === index}
          onClick={() => edit(item, i)}>{description}</Action>
        <Action icon="close" label={t('workspacePages.views.removeFilter', { filter: description })} onClick={() => {
          setFilters(filters.filter((_, at) => at !== i)); setIndex(undefined); setValue(null); setDirty(false);
        }} />
      </div>;
    })}
    {index !== undefined && <Action icon="plus" label={t('workspacePages.views.addFilter')} onClick={() => { setIndex(undefined); setValue(null); setDirty(false); }}>
      {t('workspacePages.views.addFilter')}
    </Action>}
    <label>{t('workspacePages.properties.title')}<DatabaseSelect autoFocus value={property.id} onChange={event => {
      const next = properties.find(item => item.id === event.currentTarget.value) ?? properties[0];
      setField(next.id);
      setOperator(filterOperators(next, filterContains)[0]);
      setValue(null);
      setDirty(true);
    }}>
      {properties.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </DatabaseSelect></label>
    <label>{t('workspacePages.views.condition')}<DatabaseSelect value={operator} onChange={event => { setOperator(event.currentTarget.value as FilterOperator); setValue(null); setDirty(true); }}>
      {filterOperators(property, filterContains).map(item => <option key={item} value={item}>{filterNames[item]}</option>)}
    </DatabaseSelect></label>
    {needsValue && <ValueInput key={property.id} client={client} property={property} value={value}
      onChange={next => { setValue(next); setDirty(true); }} contains={operator === 'contains'} />}
  </EditorForm>;
}

export function Sorts({ data, onSave }: { data: ViewData; onSave: (sorts: Sort[]) => Promise<unknown> }) {
  const properties = fields(data.database, data.view);
  const [items, setItems] = useState(data.view.settings.sorts);
  function change(index: number, patch: Partial<Sort>) {
    setItems(items.map((item, at) => at === index ? { ...item, ...patch } : item));
  }
  return <EditorForm onSave={() => onSave(items)}>
    {items.map((item, index) => <div key={index} className="workspace-db-sort-rule">
      <DatabaseSelect aria-label={t('workspacePages.views.sortProperty', { index: index + 1 })} value={item.propertyId}
        onChange={event => change(index, { propertyId: event.currentTarget.value })}>
        {properties.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
      </DatabaseSelect>
      <DatabaseSelect aria-label={t('workspacePages.views.sortDirection', { index: index + 1 })} value={item.direction}
        onChange={event => change(index, { direction: event.currentTarget.value as Sort['direction'] })}>
        <option value="asc">{t('workspacePages.views.ascending')}</option><option value="desc">{t('workspacePages.views.descending')}</option>
      </DatabaseSelect>
      <Action icon="up" label={t('workspacePages.views.prioritizeSort', { index: index + 1 })} disabled={index === 0} onClick={() => {
        const next = [...items];
        [next[index - 1], next[index]] = [next[index], next[index - 1]];
        setItems(next);
      }} />
      <Action icon="close" label={t('workspacePages.views.removeSort', { index: index + 1 })} onClick={() => setItems(items.filter((_, at) => at !== index))} />
    </div>)}
    <Action icon="plus" label={t('workspacePages.views.addSort')} onClick={() => setItems([...items, {
      propertyId: (properties.find(property => !items.some(item => item.propertyId === property.id)) ?? properties[0]).id,
      direction: 'asc',
    }])}>{t('workspacePages.views.addSort')}</Action>
  </EditorForm>;
}

/** The sub-items choice that makes a new relation of the database to itself (named 「親アイテム」) and nests the rows by it */
const newParent = '\u0000new';

/** properties: given when the choices add a column (a new parent relation for the sub-items) */
export function ViewOptions({ data, onSave }: { data: ViewData; onSave: (view: View, properties?: Property[]) => Promise<unknown> }) {
  const { view, database } = data;
  const [name, setName] = useState(view.name);
  const [columns, setColumns] = useState(data.columns);
  const capabilities = useCapabilities();
  const [groupBy, setGroupBy] = useState(view.settings.groupBy ?? '');
  const [propertyId, setPropertyId] = useState(view.settings.propertyId ?? '');
  const [subItems, setSubItems] = useState(view.settings.subItems ?? '');
  const properties = fields(database, view);
  const eligible = properties.filter(property => isViewField(view.kind, property));
  const parents = selfRelations(database);
  // Grouping is offered where the rows are drawn in groups (table, list) or lanes (board), never by the title
  const groupable = capabilities.groupBy === true && view.kind !== 'calendar';
  const groupChoices = properties.filter(property => property.id !== 'title' && (view.kind !== 'board' || property.id !== propertyId));
  return <EditorForm onSave={() => {
    const created: Property | undefined = subItems === newParent
      ? { id: crypto.randomUUID(), name: t('workspacePages.views.parentName'), kind: 'relation', databaseId: database.id, multiple: false } : undefined;
    const clearGroup = groupable && !groupBy && view.settings.groupBy !== undefined;
    const clearSubItems = capabilities.subItems === true && view.kind !== 'calendar' && !created && !subItems && view.settings.subItems !== undefined;
    const next = { ...view, name: name.trim() || viewNames[view.kind], settings: {
      ...view.settings, columns: created && view.settings.columns ? [...columns, created.id] : columns,
      groupBy: groupable ? groupBy || (clearGroup ? null : undefined) : view.settings.groupBy,
      propertyId: propertyId || undefined,
      subItems: capabilities.subItems === true && view.kind !== 'calendar'
        ? created?.id ?? (subItems || (clearSubItems ? null : undefined)) : view.settings.subItems,
    } };
    return created ? onSave(next, [...database.properties, created]) : onSave(next);
  }}>
    <label>{t('workspacePages.views.name')}<DatabaseInput autoFocus value={name} onChange={event => setName(event.currentTarget.value)} /></label>
    {eligible.length > 0 && <label>{view.kind === 'board' ? t('workspacePages.views.boardColumn') : t('workspacePages.views.calendarDate')}
      <DatabaseSelect value={propertyId} onChange={event => {
        const next = event.currentTarget.value;
        setPropertyId(next);
        if (next === groupBy) setGroupBy('');
      }}>
        {eligible.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
      </DatabaseSelect>
    </label>}
    {groupable && <label>{view.kind === 'board' ? t('workspacePages.views.lanes') : t('workspacePages.views.groupBy')}
      <DatabaseSelect value={groupBy} onChange={event => setGroupBy(event.currentTarget.value)}>
        <option value="">{t('workspacePages.views.noGrouping')}</option>
        {groupChoices.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
      </DatabaseSelect></label>}
    {capabilities.subItems === true && view.kind !== 'calendar' && <label>{t('workspacePages.views.subItems')}
      <DatabaseSelect value={subItems} onChange={event => setSubItems(event.currentTarget.value)}>
        <option value="">{t('workspacePages.views.noSubItems')}</option>
        {parents.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
        {kindAllowed(capabilities, 'relation') && <option value={newParent}>{t('workspacePages.views.newParentRelation')}</option>}
      </DatabaseSelect></label>}
    <fieldset className="workspace-db-choice">
      <legend>{t('workspacePages.views.visibleProperties')}</legend>
      {properties.map(property => <label key={property.id} className="workspace-db-check">
        <DatabaseInput type="checkbox" checked={columns.includes(property.id)} onChange={event => setColumns(event.currentTarget.checked
          ? [...columns, property.id] : columns.filter(id => id !== property.id))} />{property.name}
      </label>)}
    </fieldset>
  </EditorForm>;
}

export function DatabaseLinkPicker({ client, onSelect }: { client: DatabaseClient; onSelect: (location: Location) => void | Promise<unknown> }) {
  const [databaseId, setDatabaseId] = useState('');
  const [viewId, setViewId] = useState('');
  const databases = useDatabaseQuery<DatabaseName[]>(client, 'listDatabases', {});
  const definition = useDatabaseQuery<Database>(client, 'getDatabase', databaseId ? { id: databaseId } : null);
  const selected = definition.data?.views.find(view => view.id === viewId) ?? definition.data?.views[0];
  return <EditorForm label={t('workspacePages.views.link')} disabled={!selected} onSave={async () => onSelect({ databaseId, viewId: selected?.id })}>
    <label>{t('workspacePages.database.title')}<DatabaseSelect autoFocus value={databaseId} onChange={event => {
      setDatabaseId(event.currentTarget.value); setViewId('');
    }}>
      <option value="">{t('workspacePages.database.choose')}</option>
      {databases.data?.map(database => <option key={database.id} value={database.id}>{databaseTitle(database.title)}</option>)}
    </DatabaseSelect></label>
    {selected && <label>{t('workspacePages.views.title')}<DatabaseSelect value={selected.id} onChange={event => setViewId(event.currentTarget.value)}>
      {definition.data?.views.map(view => <option key={view.id} value={view.id}>{view.name}</option>)}
    </DatabaseSelect></label>}
  </EditorForm>;
}
