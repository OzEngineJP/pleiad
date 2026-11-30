import { useState } from 'react';
import { DatabaseInput, DatabaseSelect } from '../../components/WorkspaceDatabaseControls';
import { Action, EditorForm } from './controls';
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
  const fieldLabel = kind === 'board' ? '状態' : '日付';
  return <EditorForm label="ビューを追加" onSave={() => {
    const settings: ViewSettings = { filters: [], sorts: [] };
    let properties = database.properties;
    if (kind === 'board' || kind === 'calendar') {
      settings.propertyId = field || eligible[0]?.id;
      if (!settings.propertyId) {
        const id = crypto.randomUUID();
        const property: Property = kind === 'board' ? {
          id, name: fieldLabel, kind: 'select', options: ['未着手', '進行中', '完了'].map(label => ({ id: crypto.randomUUID(), label })),
        } : { id, name: fieldLabel, kind: 'date' };
        properties = [...properties, property];
        settings.propertyId = id;
      }
    }
    return onSave({ id: crypto.randomUUID(), name: name.trim() || viewNames[kind], kind, settings }, properties);
  }}>
    <label>ビューの種類<DatabaseSelect value={kind} onChange={event => {
      setKind(event.currentTarget.value as ViewKind);
      setField('');
    }}>
      {Object.entries(viewNames).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </DatabaseSelect></label>
    <label>ビュー名<DatabaseInput autoFocus placeholder={viewNames[kind]} value={name}
      onChange={event => setName(event.currentTarget.value)} /></label>
    {eligible.length > 0 && <label>使用するプロパティ<DatabaseSelect value={field || eligible[0]?.id}
      onChange={event => setField(event.currentTarget.value)}>
      {eligible.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
    </DatabaseSelect></label>}
    {(kind === 'board' || kind === 'calendar') && eligible.length === 0 && <p>「{fieldLabel}」プロパティを作成します。</p>}
  </EditorForm>;
}

export function Filters({ client, data, onSave }: {
  client: DatabaseClient; data: ViewData; onSave: (filters: Filter[]) => Promise<unknown>;
}) {
  const properties = fields(data.database, data.view);
  const [filters, setFilters] = useState(data.view.settings.filters);
  const [index, setIndex] = useState<number>();
  const [field, setField] = useState(properties[0].id);
  const [operator, setOperator] = useState<FilterOperator>('contains');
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
        <Action icon="filter" label={`条件を編集 ${description}`} aria-pressed={i === index}
          onClick={() => edit(item, i)}>{description}</Action>
        <Action icon="close" label={`条件を削除 ${description}`} onClick={() => {
          setFilters(filters.filter((_, at) => at !== i)); setIndex(undefined); setValue(null); setDirty(false);
        }} />
      </div>;
    })}
    {index !== undefined && <Action icon="plus" label="別の条件を設定" onClick={() => { setIndex(undefined); setValue(null); setDirty(false); }}>
      別の条件を設定
    </Action>}
    <label>プロパティ<DatabaseSelect autoFocus value={property.id} onChange={event => {
      const next = properties.find(item => item.id === event.currentTarget.value) ?? properties[0];
      setField(next.id);
      setOperator(filterOperators(next)[0]);
      setValue(null);
      setDirty(true);
    }}>
      {properties.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </DatabaseSelect></label>
    <label>条件<DatabaseSelect value={operator} onChange={event => { setOperator(event.currentTarget.value as FilterOperator); setValue(null); setDirty(true); }}>
      {filterOperators(property).map(item => <option key={item} value={item}>{filterNames[item]}</option>)}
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
      <DatabaseSelect aria-label={`並べ替え ${index + 1} のプロパティ`} value={item.propertyId}
        onChange={event => change(index, { propertyId: event.currentTarget.value })}>
        {properties.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
      </DatabaseSelect>
      <DatabaseSelect aria-label={`並べ替え ${index + 1} の順序`} value={item.direction}
        onChange={event => change(index, { direction: event.currentTarget.value as Sort['direction'] })}>
        <option value="asc">昇順</option><option value="desc">降順</option>
      </DatabaseSelect>
      <Action icon="up" label={`並べ替え ${index + 1} を優先`} disabled={index === 0} onClick={() => {
        const next = [...items];
        [next[index - 1], next[index]] = [next[index], next[index - 1]];
        setItems(next);
      }} />
      <Action icon="close" label={`並べ替え ${index + 1} を削除`} onClick={() => setItems(items.filter((_, at) => at !== index))} />
    </div>)}
    <Action icon="plus" label="並べ替えを追加" onClick={() => setItems([...items, {
      propertyId: (properties.find(property => !items.some(item => item.propertyId === property.id)) ?? properties[0]).id,
      direction: 'asc',
    }])}>並べ替えを追加</Action>
  </EditorForm>;
}

export function ViewOptions({ data, onSave }: { data: ViewData; onSave: (view: View) => Promise<unknown> }) {
  const { view, database } = data;
  const [name, setName] = useState(view.name);
  const [columns, setColumns] = useState(data.columns);
  const [groupBy, setGroupBy] = useState(view.settings.groupBy ?? '');
  const [propertyId, setPropertyId] = useState(view.settings.propertyId ?? '');
  const properties = fields(database, view);
  const eligible = properties.filter(property => isViewField(view.kind, property));
  return <EditorForm onSave={() => onSave({ ...view, name: name.trim() || viewNames[view.kind], settings: {
    ...view.settings, columns, groupBy: groupBy || undefined, propertyId: propertyId || undefined,
  } })}>
    <label>ビュー名<DatabaseInput autoFocus value={name} onChange={event => setName(event.currentTarget.value)} /></label>
    {eligible.length > 0 && <label>{view.kind === 'board' ? 'ボードの列' : 'カレンダーの日付'}
      <DatabaseSelect value={propertyId} onChange={event => setPropertyId(event.currentTarget.value)}>
        {eligible.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
      </DatabaseSelect>
    </label>}
    <label>グループ化<DatabaseSelect value={groupBy} onChange={event => setGroupBy(event.currentTarget.value)}>
      <option value="">グループ化しない</option>
      {properties.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
    </DatabaseSelect></label>
    <fieldset className="workspace-db-choice">
      <legend>表示するプロパティ</legend>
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
  return <EditorForm label="ビューをリンク" disabled={!selected} onSave={async () => onSelect({ databaseId, viewId: selected?.id })}>
    <label>データベース<DatabaseSelect autoFocus value={databaseId} onChange={event => {
      setDatabaseId(event.currentTarget.value); setViewId('');
    }}>
      <option value="">データベースを選択</option>
      {databases.data?.map(database => <option key={database.id} value={database.id}>{databaseTitle(database.title)}</option>)}
    </DatabaseSelect></label>
    {selected && <label>ビュー<DatabaseSelect value={selected.id} onChange={event => setViewId(event.currentTarget.value)}>
      {definition.data?.views.map(view => <option key={view.id} value={view.id}>{view.name}</option>)}
    </DatabaseSelect></label>}
  </EditorForm>;
}
