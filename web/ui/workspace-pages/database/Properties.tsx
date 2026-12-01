import { t } from '../../../i18n.mjs';
import { useEffect, useId, useRef, useState } from 'react';
import { DatabaseButton, DatabaseInput, DatabaseSelect, DatabaseTextarea } from '../../components/WorkspaceDatabaseControls';
import { uploadAttachment } from '../editor/Attachments';
import { changeAllowed, kindAllowed, useCapabilities } from './capabilities';
import { Action, EditorForm, Icon } from './controls';
import {
  databaseTitle, displayValue, errorMessage, formulaSource, isComputed, labelsOf, lostValues, propertyNames, rollupNames, rollupNeeds,
  rollupReads, rowTitle, valueType,
  type Cell, type Database, type DatabaseName, type DateValue, type Formula, type Option, type Page,
  type Property, type PropertyKind, type RollupOperation, type Value, type ViewData,
} from './model';
import { useDatabaseQuery, type DatabaseClient } from './queries';

const icons: Partial<Record<PropertyKind, string>> = {
  select: 'list', multi_select: 'list', date: 'calendar', url: 'relation', email: 'email', phone: 'phone', file: 'file',
  created_time: 'time', updated_time: 'time', created_by: 'person', updated_by: 'person',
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
  if (property.kind === 'email' && link && /^[^\s@]+@[^\s@]+$/.test(text)) return <a href={'mailto:' + text}>{text}</a>;
  if (property.kind === 'phone' && link && /^[+\d][\d\s()+-]*$/.test(text)) return <a href={'tel:' + text.replace(/[\s()-]/g, '')}>{text}</a>;
  if (property.kind === 'file') return <span className="workspace-db-relation" title={text}><Icon name="file" />{text}</span>;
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
  const inputType = type === 'number' ? 'number' : contains ? 'text'
    : ({ url: 'url', email: 'email', phone: 'tel' } as Partial<Record<PropertyKind, string>>)[property.kind] ?? 'text';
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
  // editable: the name, options, width and place (the local store). changeable: the kind and what a formula, relation or
  // rollup reads (also a Plus that answers its kinds). The title column only has a name.
  const editable = capabilities.propertyEdit !== false;
  const changeable = changeAllowed(capabilities) && property?.id !== 'title';
  const [id] = useState(() => property?.id ?? crypto.randomUUID());
  const [pairId] = useState(() => crypto.randomUUID());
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
  const [twoWay, setTwoWay] = useState(property?.kind === 'relation' && !!property.pairedPropertyId);
  const [pairedName, setPairedName] = useState('');
  const [confirming, setConfirming] = useState(false);
  const confirmation = useRef<HTMLDivElement>(null);
  const [moveError, setMoveError] = useState('');
  const relations = database.properties.filter((item): item is Extract<Property, { kind: 'relation' }> => item.kind === 'relation');
  const relation = relations.find(item => item.id === relationId);
  const targetDB = useDatabaseQuery<Database>(client, 'getDatabase',
    kind === 'rollup' && rollupNeeds[operation] !== null && relation && !relation.unavailable ? { id: relation.databaseId } : null);
  const databases = useDatabaseQuery<DatabaseName[]>(client, 'listDatabases', kind === 'relation' ? {} : null);
  const readable = targetDB.data?.properties.filter(item => rollupReads(operation, item)) ?? [];

  // A change that cannot be undone: another kind, a relation to another database, or a two-way relation losing its other side
  const oldPair = property?.kind === 'relation' ? property.pairedPropertyId ?? null : null;
  const retargeted = property?.kind === 'relation' && kind === 'relation' && target !== property.databaseId;
  const kindChanged = !!property && kind !== property.kind;
  const pairDropped = !!oldPair && (kind !== 'relation' || retargeted || !twoWay);
  const changing = kindChanged || retargeted || pairDropped;
  // The rows the change reaches: every row with the local store; with Plus, a view without filters when there is one
  // (Plus has no "every row" read, so through a filtered view the count is only a lower bound)
  const sample = database.views.find(view => view.kind === 'table' && !view.settings.filters?.length)
    ?? database.views.find(view => !view.settings.filters?.length) ?? database.views[0];
  const exact = editable || !sample?.settings.filters?.length;
  const rows = useDatabaseQuery<ViewData>(client, 'getView', property && changing && sample
    ? { databaseId: database.id, viewId: sample.id, ...(editable && { allRows: true }) } : null);
  const lost = property && rows.data
    ? lostValues(rows.data.rows, property, { id, name, kind, databaseId: target, multiple } as Property) : undefined;
  // A text column becoming a select offers the texts it holds as the options, so its values carry over
  useEffect(() => {
    if (!property || !rows.data || options.length || (kind !== 'select' && kind !== 'multi_select')) return;
    const labels = labelsOf(rows.data.rows, property);
    if (labels.length) setOptions(labels.map(label => ({ id: crypto.randomUUID(), label })));
  }, [property, rows.data, options.length, kind]);
  useEffect(() => { if (confirming) confirmation.current?.focus(); }, [confirming]);

  async function draft(): Promise<Property> {
    const base = { id, name: property && !editable ? property.name : name.trim() };
    if (kind === 'select' || kind === 'multi_select') return { ...base, kind, options };
    if (kind === 'relation') {
      const sameTarget = property?.kind === 'relation' && property.databaseId === target;
      const kept = sameTarget ? oldPair : null;
      const pairing = twoWay
        ? kept ? { pairedPropertyId: kept } : { pairedPropertyId: pairId, ...(pairedName.trim() && { pairedName: pairedName.trim() }) }
        : oldPair ? { pairedPropertyId: null } : {};
      return { ...base, kind, databaseId: target, multiple, ...pairing,
        ...(sameTarget && property.kind === 'relation' && property.unavailable ? { unavailable: true as const } : {}) };
    }
    if (kind === 'rollup') return { ...base, kind, relationId, operation,
      ...(rollupNeeds[operation] === null ? {} : { propertyId: targetProperty }) };
    if (kind === 'formula') {
      const formula = await client.request('parseFormula', { databaseId: database.id, source }) as Formula;
      return { ...base, kind, formula };
    }
    return { ...base, kind };
  }

  const kinds = Object.entries(propertyNames).filter(([key]) => key === property?.kind || kindAllowed(capabilities, key as PropertyKind));
  const loss = () => {
    if (rows.error != null) return <p role="alert">{t('workspacePages.properties.countFailed')} {errorMessage(rows.error)}</p>;
    if (lost === undefined) return <p role="status">{t('workspacePages.properties.countingLoss')}</p>;
    if (!lost) return null;
    const values = { property: property?.name ?? '', count: lost };
    const text = retargeted && !kindChanged
      ? exact ? t('workspacePages.properties.linksLost', values) : t('workspacePages.properties.linksLostAtLeast', values)
      : exact ? t('workspacePages.properties.valuesLost', values) : t('workspacePages.properties.valuesLostAtLeast', values);
    return <p><strong>{text}</strong></p>;
  };
  if (confirming && property) return <EditorForm label={t('workspacePages.properties.confirmChange')} onBack={() => setConfirming(false)}
    disabled={rows.data === undefined && rows.error == null} onSave={async () => onSave(await draft(), size)}>
    <div ref={confirmation} tabIndex={-1} aria-live="polite" className="workspace-db-change-confirm">
      <h3>{kindChanged
        ? t('workspacePages.properties.changeKindTitle', { property: property.name, from: propertyNames[property.kind], to: propertyNames[kind] })
        : retargeted ? t('workspacePages.properties.changeTargetTitle', { property: property.name })
          : t('workspacePages.properties.removePairTitle', { property: property.name })}</h3>
      <p>{t('workspacePages.properties.cannotUndo')}</p>
      {loss()}
      {kindChanged && !isComputed(property) && !isComputed({ kind }) && <p>{t('workspacePages.properties.valuesConverted')}</p>}
      {pairDropped && <p>{t('workspacePages.properties.pairRemoved')}</p>}
    </div>
  </EditorForm>;

  return <EditorForm label={property ? t('workspacePages.actions.save') : t('workspacePages.actions.add')} onSave={async () => {
    const next = await draft();
    // Ask before a change that loses something; the formula is parsed first, so its mistakes show here
    if (changing) { setConfirming(true); return; }
    return onSave(next, size);
  }}>
    <label>{t('workspacePages.properties.name')}<DatabaseInput required autoFocus={!property || editable} value={name} readOnly={!!property && !editable}
      aria-describedby={property && !editable ? id + '-rename' : undefined} onChange={event => setName(event.currentTarget.value)} /></label>
    {property && !editable && <p id={id + '-rename'} className="workspace-db-muted">{t('workspacePages.properties.renameUnavailable')}</p>}
    {width !== undefined && capabilities.columnWidths !== false && <label>{t('workspacePages.properties.columnWidth')}<DatabaseInput required type="number" min={48} max={1200}
      value={size ?? ''} onChange={event => setSize(event.currentTarget.value === '' ? undefined : event.currentTarget.valueAsNumber)} /></label>}
    {(!property || changeable) && <label>{t('workspacePages.properties.type')}<DatabaseSelect autoFocus={!!property && !editable} value={kind} onChange={event => setKind(event.currentTarget.value as PropertyKind)}>
      {kinds.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </DatabaseSelect></label>}
    {(kind === 'select' || kind === 'multi_select') && (!property || editable || kindChanged) &&
      <SelectOptions options={options} setOptions={setOptions} />}
    {kind === 'relation' && <>
      <label>{t('workspacePages.properties.relationTarget')}<DatabaseSelect required value={target} onChange={event => setTarget(event.currentTarget.value)}>
        <option value="">{t('workspacePages.database.choose')}</option>
        {target && !databases.data?.some(item => item.id === target) && <option value={target}>{t('workspacePages.properties.currentRelationTarget')}</option>}
        {databases.data?.map(item => <option key={item.id} value={item.id}>{databaseTitle(item.title)}</option>)}
      </DatabaseSelect></label>
      {databases.error != null && <p role="alert">{errorMessage(databases.error)}</p>}
      <label className="workspace-db-check"><DatabaseInput type="checkbox" checked={multiple}
        onChange={event => setMultiple(event.currentTarget.checked)} />{t('workspacePages.properties.multiRow')}</label>
      <label className="workspace-db-check"><DatabaseInput type="checkbox" checked={twoWay}
        onChange={event => setTwoWay(event.currentTarget.checked)} />{t('workspacePages.properties.twoWay')}</label>
      {twoWay && !(oldPair && !retargeted) && <label>{t('workspacePages.properties.pairedName')}
        <DatabaseInput value={pairedName} placeholder={t('workspacePages.properties.pairedNameDefault')}
          onChange={event => setPairedName(event.currentTarget.value)} /></label>}
    </>}
    {kind === 'rollup' && <>
      <label>{t('workspacePages.properties.relationField')}<DatabaseSelect required value={relationId} onChange={event => {
        setRelationId(event.currentTarget.value); setTargetProperty('');
      }}>
        <option value="">{t('workspacePages.properties.chooseRelation')}</option>
        {relations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </DatabaseSelect></label>
      <label>{t('workspacePages.properties.operation')}<DatabaseSelect value={operation} onChange={event => {
        const next = event.currentTarget.value as RollupOperation;
        setOperation(next);
        // The column read so far may not suit the new calculation (a sum reads numbers, "earliest" reads dates)
        const read = targetDB.data?.properties.find(item => item.id === targetProperty);
        if (read && !rollupReads(next, read)) setTargetProperty('');
      }}>
        {Object.entries(rollupNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </DatabaseSelect></label>
      {rollupNeeds[operation] !== null && <label>{t('workspacePages.properties.rollupField')}<DatabaseSelect required value={targetProperty}
        onChange={event => setTargetProperty(event.currentTarget.value)}>
        <option value="">{t('workspacePages.properties.chooseField')}</option>
        {targetProperty && !readable.some(item => item.id === targetProperty) && <option value={targetProperty}>{t('workspacePages.properties.currentField')}</option>}
        {readable.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </DatabaseSelect></label>}
      {targetDB.error != null && <p role="alert">{errorMessage(targetDB.error)}</p>}
    </>}
    {kind === 'formula' && <label>{t('workspacePages.properties.formula')}<DatabaseTextarea required rows={3} value={source}
      placeholder={t('workspacePages.properties.formulaExample')} onChange={event => setSource(event.currentTarget.value)} /></label>}
    {onMove && editable && <div className="workspace-db-inline" aria-label={t('workspacePages.properties.columnPosition')}>
      {([-1, 1] as const).map(direction => <Action key={direction} icon={direction < 0 ? 'back' : 'forward'}
        label={direction < 0 ? t('workspacePages.properties.moveLeft') : t('workspacePages.properties.moveRight')} onClick={() => {
          setMoveError(''); void onMove(direction).catch(error => setMoveError(errorMessage(error)));
        }} />)}
      {moveError && <span role="alert">{moveError}</span>}
    </div>}
  </EditorForm>;
}

/**
 * A file cell holds attachments of its row's page: a chosen file is uploaded there first and its id joins the cell.
 * Removing one from the cell leaves the attachment on the page.
 */
function FileInput({ client, pageId, property, value, titles, onChange }: {
  client: DatabaseClient; pageId: string; property: Property; value: Value; titles: Record<string, string>; onChange: (value: Value) => void;
}) {
  const [names, setNames] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const ids = Array.isArray(value) ? value : [];
  return <div className="workspace-db-files" role="group" aria-label={property.name}>
    {ids.map(fileId => {
      const fileName = names[fileId] ?? titles[fileId] ?? fileId;
      return <div key={fileId} className="workspace-db-inline">
        <span className="workspace-db-relation" title={fileName}><Icon name="file" />{fileName}</span>
        <Action icon="close" label={t('workspacePages.properties.removeFile', { name: fileName })}
          onClick={() => onChange(ids.filter(item => item !== fileId))} />
      </div>;
    })}
    {!ids.length && <span className="workspace-db-muted">{t('workspacePages.properties.noFiles')}</span>}
    <label>{uploading ? t('workspacePages.properties.uploading') : t('workspacePages.properties.addFile')}
      <DatabaseInput type="file" multiple disabled={uploading} onChange={async event => {
        const input = event.currentTarget;
        const files = Array.from(input.files ?? []);
        if (!files.length) return;
        setUploading(true);
        setError('');
        let next = ids;
        try {
          for (const file of files) {
            const id = crypto.randomUUID();
            // The database client is the same workspace client, typed without the generic answer
            const added = await uploadAttachment(client as unknown as Parameters<typeof uploadAttachment>[0], pageId, file, id);
            setNames(current => ({ ...current, [added.id ?? id]: added.name ?? file.name }));
            next = [...next, added.id ?? id];
            onChange(next);
          }
        } catch (failure) { setError(errorMessage(failure)); }
        finally { setUploading(false); input.value = ''; }
      }} /></label>
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function CellEditor({ client, pageId, property, cell, titles, onSave }: {
  client: DatabaseClient; pageId?: string; property: Property; cell?: Cell; titles: Record<string, string>; onSave: (value: Value) => Promise<unknown>;
}) {
  const [value, setValue] = useState<Value>(cell?.value ?? null);
  return <>
    <strong>{property.name}</strong>
    {isComputed(property) || (property.kind === 'file' && !pageId) ? <>
      <CellValue property={property} cell={cell} titles={titles} />
      {cell?.error && <p role="alert">{cell.error.message}</p>}
    </> : <EditorForm onSave={() => onSave(value)}>
      {property.kind === 'file' && pageId
        ? <FileInput client={client} pageId={pageId} property={property} value={value} titles={titles} onChange={setValue} />
        : <ValueInput client={client} property={property} value={value} onChange={setValue} autoFocus />}
      {property.kind === 'url' && typeof value === 'string' && /^https?:\/\/[^\s]+$/i.test(value) &&
        <a href={value} target="_blank" rel="noreferrer">{t('workspacePages.actions.openUrl')}</a>}
    </EditorForm>}
  </>;
}
