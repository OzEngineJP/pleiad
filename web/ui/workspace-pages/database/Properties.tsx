import { t } from '../../../i18n.mjs';
import { useId, useState } from 'react';
import { DatabaseButton, DatabaseInput, DatabaseSelect, DatabaseTextarea } from '../../components/WorkspaceDatabaseControls';
import { kindAllowed, useCapabilities } from './capabilities';
import { Action, EditorForm, Icon } from './controls';
import {
  databaseTitle, displayValue, errorMessage, formulaSource, isComputed, propertyNames, rollupNames, rowTitle, valueType,
  type Cell, type Database, type DatabaseName, type DateValue, type Formula, type Option, type Page,
  type Property, type PropertyKind, type RollupOperation, type Value,
} from './model';
import { useDatabaseQuery, type DatabaseClient } from './queries';

const icons: Partial<Record<PropertyKind, string>> = {
  select: 'list', multi_select: 'list', date: 'calendar', url: 'relation', created_time: 'time', updated_time: 'time',
};
export const propertyIcon = (property: Property) => icons[property.kind] ?? property.kind;

const statusLabels = new Map([
  [t('workspacePages.properties.notStarted'), { icon: '○', state: 'pending' }],
  [t('workspacePages.properties.inProgress'), { icon: '◐', state: 'active' }],
  [t('workspacePages.properties.done'), { icon: '✓', state: 'done' }],
]);

export function SelectLabel({ label }: { label: string }) {
  const status = statusLabels.get(label);
  return <span className="workspace-db-pill">
    {status && <span className="workspace-db-status-icon" data-status={status.state} aria-hidden="true">{status.icon}</span>}
    {label}
  </span>;
}

export function CellValue({ property, cell, titles, compact, link = false }: {
  property: Property; cell?: Cell; titles: Record<string, string>; compact?: boolean; link?: boolean;
}) {
  if (cell?.error) return <span className="workspace-db-error" title={cell.error.message}>
    {property.kind === 'formula' ? t('workspacePages.properties.formulaError') : t('workspacePages.properties.rollupError')}<span className="workspace-db-visually-hidden"> {cell.error.message}</span>
  </span>;
  const value = cell?.value ?? null;
  const text = displayValue(property, value, titles, compact);
  if (!text) return <span className="workspace-db-muted"><span aria-hidden="true">—</span>
    <span className="workspace-db-visually-hidden">{t('workspacePages.properties.empty')}</span>
  </span>;
  if (property.kind === 'select') return <SelectLabel label={text} />;
  if (property.kind === 'multi_select') return <span className="workspace-db-pills">
    {property.options.filter(option => Array.isArray(value) && value.includes(option.id))
      .map(option => <span key={option.id} className="workspace-db-pill">{option.label}</span>)}
  </span>;
  if (property.kind === 'relation') return <span className="workspace-db-relation"><Icon name="relation" />{text}</span>;
  if (property.kind === 'url' && link && /^https?:\/\/[^\s]+$/i.test(text)) {
    return <a href={text} target="_blank" rel="noreferrer">{text}</a>;
  }
  if (property.kind === 'boolean') return <span title={text}><span aria-hidden="true">{value ? '☑' : '☐'}</span>
    <span className="workspace-db-visually-hidden">{text}</span>
  </span>;
  return <span title={text}>{text}</span>;
}

function ChoiceList({ options, value, multiple, onChange, label }: {
  options: Option[]; value: string[]; multiple: boolean; onChange: (value: string[]) => void; label: string;
}) {
  const group = useId();
  const [search, setSearch] = useState('');
  const visible = options.filter(option => option.label.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  return <div className="workspace-db-choice-list">
    {options.length > 6 && <DatabaseInput type="search" aria-label={t('workspacePages.properties.searchNamed', { name: label })} value={search}
      onChange={event => setSearch(event.currentTarget.value)} placeholder={t('workspacePages.actions.search')} />}
    <div className="workspace-db-options" role="group" aria-label={label}>
      {!multiple && <label><DatabaseInput type="radio" name={group} checked={!value.length} onChange={() => onChange([])} />{t('workspacePages.properties.noSelection')}</label>}
      {visible.map(option => <label key={option.id} title={option.label}>
        <DatabaseInput type={multiple ? 'checkbox' : 'radio'} name={group} checked={value.includes(option.id)}
          onChange={event => onChange(multiple
            ? event.currentTarget.checked ? [...value, option.id] : value.filter(id => id !== option.id)
            : [option.id])} />
        {multiple ? option.label : <SelectLabel label={option.label} />}
      </label>)}
      {!visible.length && <span className="workspace-db-muted">{t('workspacePages.properties.noOptions')}</span>}
    </div>
  </div>;
}

function DateInput({ value, onChange, autoFocus }: { value: DateValue | null; onChange: (value: Value) => void; autoFocus?: boolean }) {
  const [withTime, setWithTime] = useState(Boolean(value && 'instant' in value));
  const [zone, setZone] = useState(value && 'timeZone' in value ? value.timeZone : Intl.DateTimeFormat().resolvedOptions().timeZone);
  const instant = value && 'instant' in value ? value.instant : '';
  const date = value && 'date' in value ? value.date : '';
  return <>
    {withTime ? <>
      <label>{t('workspacePages.properties.isoDateTime')}
        <DatabaseInput autoFocus={autoFocus} required placeholder="2026-12-02T09:00:00+09:00" value={instant}
          onChange={event => onChange({ instant: event.currentTarget.value, timeZone: zone })} />
      </label>
      <label>{t('workspacePages.properties.timeZone')}
        <DatabaseInput required placeholder="Asia/Tokyo" value={zone} onChange={event => {
          setZone(event.currentTarget.value);
          onChange({ instant, timeZone: event.currentTarget.value });
        }} />
      </label>
    </> : <label>{t('workspacePages.properties.date')}<DatabaseInput type="date" autoFocus={autoFocus} value={date}
      onChange={event => onChange(event.currentTarget.value ? { date: event.currentTarget.value } : null)} /></label>}
    <label className="workspace-db-check"><DatabaseInput type="checkbox" checked={withTime} onChange={event => {
      setWithTime(event.currentTarget.checked);
      const day = date || instant.slice(0, 10);
      onChange(day ? event.currentTarget.checked ? { instant: day + 'T00:00:00Z', timeZone: zone } : { date: day } : null);
    }} />{t('workspacePages.properties.includeTime')}</label>
  </>;
}

function RelationInput({ client, property, value, onChange, single }: {
  client: DatabaseClient; property: Extract<Property, { kind: 'relation' }>; value: Value;
  onChange: (value: Value) => void; single: boolean;
}) {
  const { data, error, retry } = useDatabaseQuery<Page[]>(client, 'listPages',
    property.unavailable ? null : { parentId: property.databaseId, showInternal: true });
  if (property.unavailable) return <p className="workspace-db-muted">{t('workspacePages.properties.relationUnavailable')}</p>;
  if (error) return <><p role="alert">{errorMessage(error)}</p><DatabaseButton onClick={retry}>{t('workspacePages.actions.reload')}</DatabaseButton></>;
  if (!data) return <p role="status">{t('workspacePages.properties.relationLoading')}</p>;
  const options = data.filter(page => page.kind === 'row').map(page => ({ id: page.id, label: rowTitle(page.title) }));
  return <ChoiceList label={property.name} options={options} value={Array.isArray(value) ? value : value ? [String(value)] : []}
    multiple={!single && property.multiple} onChange={values => onChange(single ? values[0] ?? null : values)} />;
}

export function ValueInput({ client, property, value, onChange, contains = false, autoFocus = false }: {
  client: DatabaseClient; property: Property; value: Value; onChange: (value: Value) => void; contains?: boolean; autoFocus?: boolean;
}) {
  const type = valueType(property);
  if (property.kind === 'relation') return <RelationInput client={client} property={property} value={value}
    onChange={onChange} single={contains} />;
  if (property.kind === 'multi_select' && !contains) return <ChoiceList label={property.name} options={property.options}
    value={Array.isArray(value) ? value : []} onChange={onChange} multiple />;
  if (property.kind === 'select' || property.kind === 'multi_select') {
    return <DatabaseSelect aria-label={property.name} autoFocus={autoFocus} value={typeof value === 'string' ? value : ''}
      onChange={event => onChange(event.currentTarget.value || null)}>
      <option value="">{t('workspacePages.properties.noSelection')}</option>
      {property.options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
    </DatabaseSelect>;
  }
  if (type === 'boolean') return <DatabaseSelect aria-label={property.name} autoFocus={autoFocus}
    value={value === null ? '' : String(value)} onChange={event => onChange(
      event.currentTarget.value === '' ? null : event.currentTarget.value === 'true')}>
    <option value="">{t('workspacePages.properties.empty')}</option><option value="true">{t('workspacePages.actions.yes')}</option><option value="false">{t('workspacePages.actions.no')}</option>
  </DatabaseSelect>;
  if (type === 'date') return <DateInput value={value && typeof value === 'object' && !Array.isArray(value) ? value : null}
    onChange={onChange} autoFocus={autoFocus} />;
  const inputType = type === 'number' ? 'number' : property.kind === 'url' && !contains ? 'url' : 'text';
  return <DatabaseInput type={inputType} step={type === 'number' ? 'any' : undefined} aria-label={property.name}
    value={typeof value === 'string' || typeof value === 'number' ? value : ''}
    autoFocus={autoFocus} onChange={event => {
      const input = event.currentTarget;
      onChange(input.value === '' ? null : type === 'number' ? input.valueAsNumber : input.value);
    }} />;
}

function SelectOptions({ options, setOptions }: { options: Option[]; setOptions: (options: Option[]) => void }) {
  const [label, setLabel] = useState('');
  const add = () => {
    if (!label.trim() || options.some(option => option.label === label.trim())) return;
    setOptions([...options, { id: crypto.randomUUID(), label: label.trim() }]);
    setLabel('');
  };
  return <>
    {options.map((option, index) => <label key={option.id}>{t('workspacePages.properties.options')} {index + 1}
      <DatabaseInput required value={option.label} onChange={event => setOptions(options.map(item =>
        item.id === option.id ? { ...item, label: event.currentTarget.value } : item))} />
    </label>)}
    <div className="workspace-db-inline">
      <DatabaseInput aria-label={t('workspacePages.properties.newOption')} placeholder={t('workspacePages.properties.addOption')} value={label}
        onChange={event => setLabel(event.currentTarget.value)}
        onKeyDown={event => { if (event.key === 'Enter' && label.trim()) { event.preventDefault(); add(); } }} />
      <Action icon="plus" label={t('workspacePages.properties.addOption')} disabled={!label.trim()} onClick={add} />
    </div>
  </>;
}

export function PropertyEditor({ client, database, property, width, onSave, onMove }: {
  client: DatabaseClient; database: Database; property?: Property;
  width?: number; onSave: (property: Property, width?: number) => Promise<unknown>; onMove?: (direction: -1 | 1) => Promise<unknown>;
}) {
  const capabilities = useCapabilities();
  const [id] = useState(() => property?.id ?? crypto.randomUUID());
  const [name, setName] = useState(property?.name ?? '');
  const [size, setSize] = useState(width);
  const [kind, setKind] = useState<PropertyKind>(property?.kind ?? 'text');
  const [options, setOptions] = useState<Option[]>(property?.kind === 'select' || property?.kind === 'multi_select' ? property.options : []);
  const [target, setTarget] = useState(property?.kind === 'relation' ? property.databaseId : '');
  const [multiple, setMultiple] = useState(property?.kind === 'relation' ? property.multiple : true);
  const [relationId, setRelationId] = useState(property?.kind === 'rollup' ? property.relationId : '');
  const [operation, setOperation] = useState<RollupOperation>(property?.kind === 'rollup' ? property.operation : 'count');
  const [targetProperty, setTargetProperty] = useState(property?.kind === 'rollup' ? property.propertyId ?? '' : '');
  const [source, setSource] = useState(property?.kind === 'formula' ? formulaSource(property.formula, database.properties) : '');
  const [moveError, setMoveError] = useState('');
  const relations = database.properties.filter((item): item is Extract<Property, { kind: 'relation' }> => item.kind === 'relation');
  const relation = relations.find(item => item.id === relationId);
  const targetDB = useDatabaseQuery<Database>(client, 'getDatabase',
    kind === 'rollup' && operation !== 'count' && relation && !relation.unavailable ? { id: relation.databaseId } : null);
  const databases = useDatabaseQuery<DatabaseName[]>(client, 'listDatabases', kind === 'relation' ? {} : null);
  const numeric = targetDB.data?.properties.filter(item => valueType(item) === 'number') ?? [];

  return <EditorForm label={property ? t('workspacePages.actions.save') : t('workspacePages.actions.add')} onSave={async () => {
    const base = { id, name: name.trim() };
    if (kind === 'select' || kind === 'multi_select') return onSave({ ...base, kind, options }, size);
    if (kind === 'relation') return onSave({ ...base, kind, databaseId: target, multiple,
      ...(property?.kind === 'relation' && property.databaseId === target && property.unavailable ? { unavailable: true } : {}) }, size);
    if (kind === 'rollup') return onSave({ ...base, kind, relationId, operation,
      ...(operation === 'count' ? {} : { propertyId: targetProperty }) }, size);
    if (kind === 'formula') {
      const formula = await client.request('parseFormula', { databaseId: database.id, source }) as Formula;
      return onSave({ ...base, kind, formula }, size);
    }
    return onSave({ ...base, kind }, size);
  }}>
    <label>{t('workspacePages.properties.name')}<DatabaseInput required autoFocus value={name} onChange={event => setName(event.currentTarget.value)} /></label>
    {width !== undefined && <label>{t('workspacePages.properties.columnWidth')}<DatabaseInput required type="number" min={48} max={1200}
      value={size ?? ''} onChange={event => setSize(event.currentTarget.value === '' ? undefined : event.currentTarget.valueAsNumber)} /></label>}
    {!property && <label>{t('workspacePages.properties.type')}<DatabaseSelect value={kind} onChange={event => setKind(event.currentTarget.value as PropertyKind)}>
      {Object.entries(propertyNames).filter(([key]) => kindAllowed(capabilities, key as PropertyKind))
        .map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </DatabaseSelect></label>}
    {(kind === 'select' || kind === 'multi_select') && <SelectOptions options={options} setOptions={setOptions} />}
    {kind === 'relation' && <>
      <label>{t('workspacePages.properties.relationTarget')}<DatabaseSelect required value={target} onChange={event => setTarget(event.currentTarget.value)}>
        <option value="">{t('workspacePages.database.choose')}</option>
        {target && !databases.data?.some(item => item.id === target) && <option value={target}>{t('workspacePages.properties.currentRelationTarget')}</option>}
        {databases.data?.map(item => <option key={item.id} value={item.id}>{databaseTitle(item.title)}</option>)}
      </DatabaseSelect></label>
      {databases.error != null && <p role="alert">{errorMessage(databases.error)}</p>}
      <label className="workspace-db-check"><DatabaseInput type="checkbox" checked={multiple}
        onChange={event => setMultiple(event.currentTarget.checked)} />{t('workspacePages.properties.multiRow')}</label>
    </>}
    {kind === 'rollup' && <>
      <label>{t('workspacePages.properties.relationField')}<DatabaseSelect required value={relationId} onChange={event => {
        setRelationId(event.currentTarget.value); setTargetProperty('');
      }}>
        <option value="">{t('workspacePages.properties.chooseRelation')}</option>
        {relations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </DatabaseSelect></label>
      <label>{t('workspacePages.properties.operation')}<DatabaseSelect value={operation} onChange={event => setOperation(event.currentTarget.value as RollupOperation)}>
        {Object.entries(rollupNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </DatabaseSelect></label>
      {operation !== 'count' && <label>{t('workspacePages.properties.rollupField')}<DatabaseSelect required value={targetProperty}
        onChange={event => setTargetProperty(event.currentTarget.value)}>
        <option value="">{t('workspacePages.properties.chooseNumeric')}</option>
        {targetProperty && !numeric.some(item => item.id === targetProperty) && <option value={targetProperty}>{t('workspacePages.properties.currentField')}</option>}
        {numeric.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </DatabaseSelect></label>}
      {targetDB.error != null && <p role="alert">{errorMessage(targetDB.error)}</p>}
    </>}
    {kind === 'formula' && <label>{t('workspacePages.properties.formula')}<DatabaseTextarea required rows={3} value={source}
      placeholder={t('workspacePages.properties.formulaExample')} onChange={event => setSource(event.currentTarget.value)} /></label>}
    {onMove && <div className="workspace-db-inline" aria-label={t('workspacePages.properties.columnPosition')}>
      {([-1, 1] as const).map(direction => <Action key={direction} icon={direction < 0 ? 'back' : 'forward'}
        label={direction < 0 ? t('workspacePages.properties.moveLeft') : t('workspacePages.properties.moveRight')} onClick={() => {
          setMoveError(''); void onMove(direction).catch(error => setMoveError(errorMessage(error)));
        }} />)}
      {moveError && <span role="alert">{moveError}</span>}
    </div>}
  </EditorForm>;
}

export function CellEditor({ client, property, cell, titles, onSave }: {
  client: DatabaseClient; property: Property; cell?: Cell; titles: Record<string, string>; onSave: (value: Value) => Promise<unknown>;
}) {
  const [value, setValue] = useState<Value>(cell?.value ?? null);
  return <>
    <strong>{property.name}</strong>
    {isComputed(property) ? <>
      <CellValue property={property} cell={cell} titles={titles} />
      {cell?.error && <p role="alert">{cell.error.message}</p>}
    </> : <EditorForm onSave={() => onSave(value)}>
      <ValueInput client={client} property={property} value={value} onChange={setValue} autoFocus />
      {property.kind === 'url' && typeof value === 'string' && /^https?:\/\/[^\s]+$/i.test(value) &&
        <a href={value} target="_blank" rel="noreferrer">{t('workspacePages.actions.openUrl')}</a>}
    </EditorForm>}
  </>;
}
