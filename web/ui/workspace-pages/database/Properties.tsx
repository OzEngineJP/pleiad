import { frameHash } from '../../../frame-routes.mjs';
import { openExternalLink } from '../../../link-open.mjs';
import { t } from '../../../i18n.mjs';
import { formulaErrorMessage } from './formula-errors';
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEventHandler, type Ref } from 'react';
import { DatabaseButton, DatabaseInput, DatabaseSelect, DatabaseTextarea } from '../../components/WorkspaceDatabaseControls';
import { uploadAttachment } from '../editor/Attachments';
import { isComposingKey } from '../../../keyboard.mjs';
import { changeAllowed, kindAllowed, useCapabilities } from './capabilities';
import { Action, EditorForm, Icon } from './controls';
import {
  databaseTitle, displayValue, errorMessage, looksLikeId, filled, formulaSource, isComputed, labelsOf, lostValues, optionUses, propertyNames,
  removedOptions, rollupNames, rollupNeeds, rollupReads, rowTitle, valueType,
  type Cell, type Database, type DatabaseName, type DateValue, type Formula, type Option, type OptionColor, type Page,
  type Property, type PropertyKind, type RollupOperation, type Value, type ViewData,
} from './model';
import { newOption, OptionDot, optionEdits, OptionRow } from './Options';
import { useDatabaseQuery, type DatabaseClient } from './queries';

const icons: Partial<Record<PropertyKind, string>> = {
  select: 'list', multi_select: 'list', date: 'calendar', url: 'relation', email: 'email', phone: 'phone', file: 'file',
  created_time: 'time', updated_time: 'time', created_by: 'person', updated_by: 'person',
};
export const propertyIcon = (property: Property) => icons[property.kind] ?? property.kind;

/** A select value: its colour dot (hidden when 'default' and an icon is set) and optional chosen icon */
export function SelectLabel({ label, color, icon }: { label: string; color?: OptionColor; icon?: string }) {
  return <span className="workspace-db-pill">
    {color && (!icon || color !== 'default') && <OptionDot color={color} />}
    {icon && <span className="workspace-db-option-icon" aria-hidden="true">{icon}</span>}
    {label}
  </span>;
}
/** How many calm colours the initial avatars take (--fill-avatar-*); not the bot colours of */
const avatarColors = 6;
/** The same person always takes the same colour: a hash of their id (or of the name typed in a local user column) */
export function avatarColor(id: string) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return hash % avatarColors + 1;
}
/**
 * A person: the first letter of their name on a colour of their own. A member the host names no display name for
 * reads as "メンバー" with a person icon, never as a raw id.
 */
export function Person({ id, name }: { id: string; name?: string }) {
  const label = name?.trim();
  if (!label) return <span className="workspace-db-person" title={t('workspacePages.properties.member')}>
    <span className="workspace-db-avatar" data-none="" aria-hidden="true"><Icon name="person" /></span>
    <span>{t('workspacePages.properties.member')}</span>
  </span>;
  return <span className="workspace-db-person" title={label}>
    <span className="workspace-db-avatar" data-color={avatarColor(id)} aria-hidden="true">{Array.from(label)[0]}</span><span>{label}</span>
  </span>;
}
const OptionLabel = ({ option }: { option: Option }) =>
  <SelectLabel label={option.label} color={option.color ?? 'default'} icon={option.icon} />;

function UrlLink({ url, label = url }: { url: string; label?: string }) {
  return <a href={url} target="_blank" rel="noopener noreferrer" onClick={event => {
    event.preventDefault();
    openExternalLink(url);
  }}>{label}</a>;
}

/** A link opens the value. The edit button covers the remaining space without containing the links. */
export function PropertyCell({ property, cell, titles, compact, label, numeric, onEdit, buttonRef, onKeyDown }: {
  property: Property; cell?: Cell; titles: Record<string, string>; compact?: boolean;
  label: string; numeric?: boolean; onEdit?: (button: HTMLButtonElement) => void;
  /** The button that edits the cell (a table moves between them with the arrow keys) */
  buttonRef?: Ref<HTMLButtonElement>; onKeyDown?: KeyboardEventHandler<HTMLButtonElement>;
}) {
  const link = property.kind === 'relation' || property.kind === 'url';
  const value = <CellValue property={property} cell={cell} titles={titles} compact={compact} link={link} />;
  if (!onEdit) return value;
  if (link) return <span className="workspace-db-cell workspace-db-link-cell">
    {value}
    <DatabaseButton ref={buttonRef} aria-label={label} onKeyDown={onKeyDown} onClick={event => onEdit(event.currentTarget)} />
  </span>;
  return <DatabaseButton ref={buttonRef} className="workspace-db-cell" data-number={numeric || undefined} aria-label={label} onKeyDown={onKeyDown}
    onClick={event => onEdit(event.currentTarget)}>{value}</DatabaseButton>;
}

export function CellValue({ property, cell, titles, compact, link = false }: {
  property: Property; cell?: Cell; titles: Record<string, string>; compact?: boolean; link?: boolean;
}) {
  if (cell?.error) {
    const message = formulaErrorMessage(cell.error.code, cell.error.message);
    return <span className="workspace-db-error" title={message}>
      {property.kind === 'formula' ? t('workspacePages.properties.formulaError') : t('workspacePages.properties.rollupError')}<span className="workspace-db-visually-hidden"> {message}</span>
    </span>;
  }
  const value = cell?.value ?? null;
  const text = displayValue(property, value, titles, compact);
  // An empty number or user says nothing (the column stays a column of figures, of faces)
  if (!text && (valueType(property) === 'number' || property.kind === 'person')) return <span className="workspace-db-visually-hidden">{t('workspacePages.properties.empty')}</span>;
  if (!text) return <span className="workspace-db-muted"><span aria-hidden="true">—</span>
    <span className="workspace-db-visually-hidden">{t('workspacePages.properties.empty')}</span>
  </span>;
  if (property.kind === 'select') {
    const option = property.options.find(item => item.id === value);
    return option ? <OptionLabel option={option} /> : <SelectLabel label={text} />;
  }
  if (property.kind === 'multi_select') return <span className="workspace-db-pills">
    {property.options.filter(option => Array.isArray(value) && value.includes(option.id))
      .map(option => <OptionLabel key={option.id} option={option} />)}
  </span>;
  if (property.kind === 'relation' && link && Array.isArray(value)) return <span className="workspace-db-relation">
    {value.filter(id => Object.hasOwn(titles, id)).map(id =>
      <a key={id} href={frameHash({ area: 'pages', path: [id] })}><Icon name="relation" />{rowTitle(titles[id])}</a>)}
  </span>;
  if (property.kind === 'relation') return <span className="workspace-db-relation"><Icon name="relation" />{text}</span>;
  if (property.kind === 'url' && link && /^https?:\/\/[^\s]+$/i.test(text)) {
    return <UrlLink url={text} />;
  }
  if (property.kind === 'email' && link && /^[^\s@]+@[^\s@]+$/.test(text)) return <a href={'mailto:' + text}>{text}</a>;
  if (property.kind === 'phone' && link && /^[+\d][\d\s()+-]*$/.test(text)) return <a href={'tel:' + text.replace(/[\s()-]/g, '')}>{text}</a>;
  if (property.kind === 'file') return <span className="workspace-db-relation" title={text}><Icon name="file" />{text}</span>;
  if (property.kind === 'boolean') return <span title={text}><span aria-hidden="true">{value ? '☑' : '☐'}</span>
    <span className="workspace-db-visually-hidden">{text}</span>
  </span>;
  if (['person', 'created_by', 'updated_by'].includes(property.kind) && typeof value === 'string') {
    // The host names a member through the titles; a local user column holds the name itself
    return <Person id={value} name={Object.hasOwn(titles, value) ? titles[value] : looksLikeId(value) ? undefined : value} />;
  }
  return <span title={text}>{text}</span>;
}

/**
 * What a cell may do to its column's options (Notion's select menu): typing a new name creates an option, and each
 * option's "…" renames, recolours, moves or deletes it. `onOptions` saves the column at once; `onRemove` asks first.
 */
type ChoiceEdit = { onOptions: (options: Option[]) => Promise<unknown>; onRemove: (option: Option) => void };

/** What the lists of a choice share: the search, the options typed in, the ones created here, and the options' own edits */
function useChoices({ options, value, multiple, onChange, edit }: {
  options: Option[]; value: string[]; multiple: boolean; onChange: (value: string[]) => void; edit?: ChoiceEdit;
}) {
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // Options this list created, by id: a host that gives its own id is matched back by name once the column reloads
  const created = useRef(new Map<string, string>());
  const text = search.trim();
  const visible = options.filter(option => option.label.toLocaleLowerCase().includes(text.toLocaleLowerCase()));
  const exact = options.find(option => option.label === text);
  useEffect(() => {
    const swap = new Map<string, string>();
    for (const id of value) {
      const name = created.current.get(id);
      const match = name !== undefined && !options.some(option => option.id === id) && options.find(option => option.label === name);
      if (match) swap.set(id, match.id);
    }
    if (swap.size) onChange(value.map(id => swap.get(id) ?? id));
  }, [options, value, onChange]);
  const pick = (id: string) => onChange(multiple ? value.includes(id) ? value : [...value, id] : [id]);
  async function save(next: Option[]) {
    if (!edit) return false;
    setError('');
    setSaving(true);
    try { await edit.onOptions(next); return true; }
    catch (failure) { setError(errorMessage(failure)); return false; }
    finally { setSaving(false); }
  }
  async function create() {
    if (!text || exact) return;
    const option = newOption(text);
    created.current.set(option.id, option.label);
    if (await save([...options, option])) { pick(option.id); setSearch(''); }
  }
  const edits = edit && optionEdits(options, next => void save(next), setError, edit.onRemove);
  return { search, setSearch, error, saving, text, visible, exact, pick, create, edits };
}

function ChoiceList({ options, value, multiple, onChange, label, edit, colored = false, reserveClear = false, alwaysSearch = false }: {
  options: Option[]; value: string[]; multiple: boolean; onChange: (value: string[]) => void; label: string;
  edit?: ChoiceEdit; colored?: boolean; reserveClear?: boolean; alwaysSearch?: boolean;
}) {
  const group = useId();
  const { search, setSearch, error, saving, text, visible, exact, pick, create, edits } = useChoices({ options, value, multiple, onChange, edit });
  const searchable = edit || alwaysSearch || options.length > 6;
  return <div className="workspace-db-choice-list">
    {searchable && <DatabaseInput type="search" value={search} disabled={saving}
      aria-label={edit ? t('workspacePages.properties.searchOrCreateNamed', { name: label }) : t('workspacePages.properties.searchNamed', { name: label })}
      placeholder={edit ? t('workspacePages.properties.searchOrCreate') : t('workspacePages.actions.search')}
      onChange={event => setSearch(event.currentTarget.value)} onKeyDown={event => {
        // Enter chooses the option of that name, or creates it; an empty search leaves Enter to the form
        if (event.key !== 'Enter' || !text || isComposingKey(event.nativeEvent)) return;
        event.preventDefault();
        if (exact) { pick(exact.id); setSearch(''); }
        else if (edit) void create();
      }} />}
    <div className="workspace-db-options" role="group" aria-label={label} data-reserve={reserveClear || undefined}
      style={reserveClear ? { '--db-options': options.length + (multiple ? 0 : 1) } as CSSProperties : undefined}>
      {!multiple && <label><DatabaseInput type="radio" name={group} checked={!value.length} onChange={() => onChange([])} />{t('workspacePages.properties.noSelection')}</label>}
      {visible.map(option => <OptionRow key={option.id} option={option} first={options.indexOf(option) === 0}
        last={options.indexOf(option) === options.length - 1} edits={edits?.(option, options.indexOf(option))}>
        <label title={option.label}>
          <DatabaseInput type={multiple ? 'checkbox' : 'radio'} name={group} checked={value.includes(option.id)}
            onChange={event => onChange(multiple
              ? event.currentTarget.checked ? [...value, option.id] : value.filter(id => id !== option.id)
              : [option.id])} />
          {colored ? <OptionLabel option={option} /> : multiple ? option.label : <SelectLabel label={option.label} />}
        </label>
      </OptionRow>)}
      {edit && text && !exact && <Action icon="plus" className="workspace-db-create" disabled={saving} onClick={() => void create()}
        label={t('workspacePages.properties.createOption', { name: text })}>{t('workspacePages.properties.createOption', { name: text })}</Action>}
      {!visible.length && !(edit && text) && <span className="workspace-db-muted">{t('workspacePages.properties.noOptions')}</span>}
    </div>
    {multiple && (reserveClear || value.length > 0) && <DatabaseButton className="workspace-db-clear" disabled={!value.length} onClick={() => onChange([])}>{t('workspacePages.properties.clearAll')}</DatabaseButton>}
    {saving && <p role="status">{t('workspacePages.actions.processing')}</p>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

/**
 * The list of a select or multi-select cell: the options are rows of pills with a ✓ on the chosen ones, and the arrow keys
 * move the highlighted row (Enter chooses it). The focus stays in the search field; each row's "…" shows on the row that
 * is touched or focused. Filters and the other editors keep ChoiceList.
 */
function CellChoiceList({ options, value, multiple, onChange, label, edit }: {
  options: Option[]; value: string[]; multiple: boolean; onChange: (value: string[]) => void; label: string; edit?: ChoiceEdit;
}) {
  const group = useId();
  const { search, setSearch, error, saving, text, visible, exact, pick, create, edits } = useChoices({ options, value, multiple, onChange, edit });
  // The row the arrow keys moved to; until then the first chosen one is highlighted
  const [moved, setMoved] = useState<string | null>(null);
  const shown = visible.find(option => option.id === moved) ?? visible.find(option => value.includes(option.id));
  const rowId = (option: Option) => `${group}-${options.indexOf(option)}`;
  const choose = (id: string) => multiple && value.includes(id) ? onChange(value.filter(item => item !== id)) : pick(id);
  const active = useRef<HTMLDivElement>(null);
  useEffect(() => { if (moved) active.current?.scrollIntoView?.({ block: 'nearest' }); }, [moved]);
  return <div className="workspace-db-choice-list">
    <DatabaseInput type="search" value={search} disabled={saving} aria-controls={`${group}-list`} aria-activedescendant={shown ? rowId(shown) : undefined}
      aria-label={edit ? t('workspacePages.properties.searchOrCreateNamed', { name: label }) : t('workspacePages.properties.searchNamed', { name: label })}
      placeholder={edit ? t('workspacePages.properties.searchOrCreate') : t('workspacePages.actions.search')}
      onChange={event => { setSearch(event.currentTarget.value); setMoved(null); }} onKeyDown={event => {
        if (isComposingKey(event.nativeEvent)) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (!visible.length) return;
          const at = shown ? visible.indexOf(shown) : -1;
          setMoved(visible[Math.min(visible.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)))].id);
          return;
        }
        if (event.key !== 'Enter') return;
        event.preventDefault();
        if (moved && shown) choose(shown.id);
        else if (text) {
          if (exact) { pick(exact.id); setSearch(''); }
          else if (edit) void create();
          else if (visible[0]) choose(visible[0].id);
        } else if (shown) choose(shown.id);
      }} />
    <div id={`${group}-list`} role="listbox" aria-label={label} aria-multiselectable={multiple || undefined}
      className="workspace-db-options workspace-db-cell-options" data-reserve style={{ '--db-options': options.length } as CSSProperties}
      onMouseMove={event => {
        // The mouse and the arrow keys move the same one highlight: the row under the pointer is the highlighted one
        const row = event.target instanceof Element ? event.target.closest('.workspace-db-option') ?? event.target.closest('[role="option"]') : null;
        // A row wrapped for its "…" holds the option first
        const id = row?.getAttribute('role') === 'option' ? row.id : row?.firstElementChild?.id;
        const option = id?.startsWith(group + '-') ? options[Number(id.slice(group.length + 1))] : undefined;
        if (option && option.id !== moved) setMoved(option.id);
      }}>
      {visible.map(option => {
        const index = options.indexOf(option);
        const selected = value.includes(option.id);
        return <OptionRow key={option.id} option={option} first={index === 0} last={index === options.length - 1} edits={edits?.(option, index)}>
          <div role="option" id={rowId(option)} ref={option === shown ? active : undefined} aria-selected={selected} data-active={option === shown || undefined} title={option.label}
            className="workspace-db-cell-option" onMouseDown={event => event.preventDefault()} onClick={() => choose(option.id)}>
            <span className="workspace-db-cell-mark" aria-hidden="true">{selected ? '✓' : ''}</span>
            <OptionLabel option={option} />
          </div>
        </OptionRow>;
      })}
      {edit && text && !exact && <Action icon="plus" className="workspace-db-create" disabled={saving} onClick={() => void create()}
        label={t('workspacePages.properties.createOption', { name: text })}>{t('workspacePages.properties.createOption', { name: text })}</Action>}
      {!visible.length && !(edit && text) && <span className="workspace-db-muted">{t('workspacePages.properties.noOptions')}</span>}
    </div>
    {multiple && <DatabaseButton className="workspace-db-clear" disabled={!value.length} onClick={() => onChange([])}>{t('workspacePages.properties.clearAll')}</DatabaseButton>}
    {saving && <p role="status">{t('workspacePages.actions.processing')}</p>}
    {error && <p role="alert">{error}</p>}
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
        <DatabaseInput autoFocus={autoFocus} placeholder="2026-12-02T09:00:00+09:00" value={instant}
          onChange={event => onChange(event.currentTarget.value ? { instant: event.currentTarget.value, timeZone: zone } : null)} />
      </label>
      <label>{t('workspacePages.properties.timeZone')}
        <DatabaseInput required placeholder="Asia/Tokyo" value={zone} onChange={event => {
          setZone(event.currentTarget.value);
          if (instant) onChange({ instant, timeZone: event.currentTarget.value });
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
    multiple={!single && property.multiple} reserveClear alwaysSearch onChange={values => onChange(single ? values[0] ?? null : values)} />;
}

function PersonInput({ property, value, onChange, autoFocus, suggestions }: {
  property: Property; value: Value; onChange: (value: Value) => void; autoFocus?: boolean; suggestions: string[];
}) {
  const list = useId();
  const text = typeof value === 'string' ? value : '';
  const query = text.trim().toLocaleLowerCase();
  const visible = suggestions.filter((name, index) => suggestions.indexOf(name) === index && (!query || name.toLocaleLowerCase().includes(query))).slice(0, 8);
  return <div className="workspace-db-person-picker">
    <label>{t('workspacePages.properties.userName')}
      <DatabaseInput autoFocus={autoFocus} value={text} role="combobox" aria-expanded="true" aria-controls={list}
        placeholder={t('workspacePages.properties.userNamePlaceholder')}
        onChange={event => onChange(event.currentTarget.value || null)} />
    </label>
    {visible.length > 0 && <div id={list} className="workspace-db-person-options" role="listbox" aria-label={t('workspacePages.properties.userCandidates')}>
      {visible.map(name => <DatabaseButton key={name} type="button" role="option" aria-selected={text === name}
        className="workspace-db-person-option" onClick={() => onChange(name)}>
        <Person id={name} name={name} />
      </DatabaseButton>)}
    </div>}
    {text && <p className="workspace-db-muted">{t('workspacePages.properties.userFreeInput')}</p>}
  </div>;
}

type PersonCandidate = { id: string; displayName: string };

function PlusPersonInput({ value, onChange, autoFocus, candidates }: {
  value: Value; onChange: (value: Value) => void; autoFocus?: boolean; candidates: PersonCandidate[];
}) {
  const [query, setQuery] = useState('');
  const current = typeof value === 'string' ? candidates.find(person => person.id === value) : undefined;
  const unknown = typeof value === 'string' && value && !current;
  const text = query.trim().toLocaleLowerCase();
  const visible = candidates.filter(person => !text || person.displayName.toLocaleLowerCase().includes(text)).slice(0, 8);
  return <div className="workspace-db-person-picker">
    {current && <Person id={current.id} name={current.displayName} />}
    {unknown && <p className="workspace-db-muted">{t('workspacePages.properties.userNotCandidate')}</p>}
    <DatabaseInput type="search" autoFocus={autoFocus} value={query} aria-label={t('workspacePages.properties.userCandidates')}
      placeholder={t('workspacePages.properties.userNamePlaceholder')} onChange={event => setQuery(event.currentTarget.value)} />
    {visible.length > 0 ? <div className="workspace-db-person-options" role="listbox" aria-label={t('workspacePages.properties.userCandidates')}>
      {visible.map(person => <DatabaseButton key={person.id} type="button" role="option" aria-selected={value === person.id}
        className="workspace-db-person-option" onClick={() => onChange(person.id)}>
        <Person id={person.id} name={person.displayName} />
      </DatabaseButton>)}
    </div> : <span className="workspace-db-muted">{t('workspacePages.properties.noOptions')}</span>}
  </div>;
}

export function ValueInput({ client, property, value, onChange, contains = false, autoFocus = false, cell = false, edit, people = [], plusPeople }: {
  client: DatabaseClient; property: Property; value: Value; onChange: (value: Value) => void; contains?: boolean; autoFocus?: boolean;
  /** A cell (not a filter): a select shows its options as a list, and with `edit` they can be created and edited in place */
  cell?: boolean; edit?: ChoiceEdit; people?: string[]; plusPeople?: PersonCandidate[];
}) {
  const type = valueType(property);
  const capabilities = useCapabilities();
  const localPeople = capabilities.propertyKinds === undefined;
  if (property.kind === 'relation') return <RelationInput client={client} property={property} value={value}
    onChange={onChange} single={contains} />;
  if (property.kind === 'person' && cell && !contains && plusPeople) return <PlusPersonInput value={value} onChange={onChange}
    autoFocus={autoFocus} candidates={plusPeople} />;
  if (property.kind === 'person' && cell && !contains && localPeople) return <PersonInput property={property} value={value} onChange={onChange}
    autoFocus={autoFocus} suggestions={people} />;
  if (property.kind === 'multi_select' && !contains && cell) return <CellChoiceList label={property.name} options={property.options}
    value={Array.isArray(value) ? value : []} onChange={values => onChange(values.length ? values : null)} multiple edit={edit} />;
  if (property.kind === 'multi_select' && !contains) return <ChoiceList label={property.name} options={property.options}
    value={Array.isArray(value) ? value : []} onChange={values => onChange(cell && !values.length ? null : values)} multiple
    colored={cell} edit={cell ? edit : undefined} alwaysSearch={cell} reserveClear={cell} />;
  if (property.kind === 'select' && cell) return <CellChoiceList label={property.name} options={property.options}
    value={typeof value === 'string' ? [value] : []} onChange={values => onChange(values[0] ?? null)} multiple={false} edit={edit} />;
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

/** The options of a select in its column settings; saved with the column (a removed option in use is confirmed then) */
function SelectOptions({ options, setOptions }: { options: Option[]; setOptions: (options: Option[]) => void }) {
  const [label, setLabel] = useState('');
  const [error, setError] = useState('');
  const edits = optionEdits(options, next => { setError(''); setOptions(next); }, setError);
  const add = () => {
    const text = label.trim();
    if (!text) return;
    if (options.some(option => option.label === text)) { setError(t('workspacePages.properties.optionTaken', { name: text })); return; }
    setError('');
    setOptions([...options, newOption(text)]);
    setLabel('');
  };
  return <div className="workspace-db-option-list" role="group" aria-label={t('workspacePages.properties.options')}>
    <span>{t('workspacePages.properties.options')}</span>
    {options.map((option, index) => <OptionRow key={option.id} option={option} first={index === 0} last={index === options.length - 1}
      edits={edits(option, index)}><OptionLabel option={option} /></OptionRow>)}
    {!options.length && <span className="workspace-db-muted">{t('workspacePages.properties.noOptions')}</span>}
    {error && <p role="alert">{error}</p>}
    <div className="workspace-db-inline">
      <DatabaseInput aria-label={t('workspacePages.properties.newOption')} placeholder={t('workspacePages.properties.addOption')} value={label}
        onChange={event => setLabel(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && label.trim() && !isComposingKey(event.nativeEvent)) { event.preventDefault(); add(); }
        }} />
      <Action icon="plus" label={t('workspacePages.properties.addOption')} disabled={!label.trim()} onClick={add} />
    </div>
  </div>;
}

/** The rows a column change reaches: a view without filters when there is one (Plus has no "every row" read) */
const sampleView = (database: Database) => database.views.find(view => view.kind === 'table' && !view.settings.filters?.length)
  ?? database.views.find(view => !view.settings.filters?.length) ?? database.views[0];

/** Asks before an option leaves its column from a cell: it cannot be undone, and the cells holding it lose it */
export function OptionRemoval({ client, database, property, option, onConfirm, onBack }: {
  client: DatabaseClient; database: Database; property: Property; option: Option; onConfirm: () => Promise<unknown>; onBack: () => void;
}) {
  const editable = useCapabilities().propertyEdit !== false;
  const sample = sampleView(database);
  const exact = editable || !sample?.settings.filters?.length;
  const rows = useDatabaseQuery<ViewData>(client, 'getView', sample
    ? { databaseId: database.id, viewId: sample.id, ...(editable && { allRows: true }) } : null);
  const uses = !sample ? 0 : rows.data ? optionUses(rows.data.rows, property, [option.id]) : undefined;
  const heading = useRef<HTMLDivElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const values = { property: property.name, count: uses ?? 0 };
  return <EditorForm label={t('workspacePages.properties.removeOption')} onBack={onBack} disabled={uses === undefined && rows.error == null}
    onSave={onConfirm}>
    <div ref={heading} tabIndex={-1} aria-live="polite" className="workspace-db-change-confirm">
      <h3>{t('workspacePages.properties.removeOptionTitle', { option: option.label, property: property.name })}</h3>
      <p>{t('workspacePages.properties.cannotUndo')}</p>
      {rows.error != null ? <p role="alert">{t('workspacePages.properties.countFailed')} {errorMessage(rows.error)}</p>
        : uses === undefined ? <p role="status">{t('workspacePages.properties.countingLoss')}</p>
          : uses > 0 && <p><strong>{exact ? t('workspacePages.properties.valuesLost', values) : t('workspacePages.properties.valuesLostAtLeast', values)}</strong></p>}
      <p>{t('workspacePages.properties.optionRemoved')}</p>
    </div>
  </EditorForm>;
}

export function PropertyEditor({ client, database, property, initialKind, onSave }: {
  client: DatabaseClient; database: Database; property?: Property; initialKind?: PropertyKind;
  onSave: (property: Property) => Promise<unknown>;
}) {
  const capabilities = useCapabilities();
  // editable: the name, options and place (the local store). changeable: the kind and what a formula, relation or
  // rollup reads (also a Plus that answers its kinds). The title column only has a name.
  const editable = capabilities.propertyEdit !== false;
  const changeable = changeAllowed(capabilities) && property?.id !== 'title';
  // renamable: the name of a column (also a Plus that renames columns; its title column keeps the name Plus gives it)
  const renamable = changeAllowed(capabilities) && (editable || property?.id !== 'title');
  const [id] = useState(() => property?.id ?? crypto.randomUUID());
  const [pairId] = useState(() => crypto.randomUUID());
  const [name, setName] = useState(property?.name ?? '');
  const [kind, setKind] = useState<PropertyKind>(initialKind ?? property?.kind ?? 'text');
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
  // Options removed from a select that keeps its kind: the cells holding them lose them (as in Notion)
  const dropped = property && !kindChanged && (property.kind === 'select' || property.kind === 'multi_select')
    ? removedOptions(property.options, options) : [];
  const changing = kindChanged || retargeted || pairDropped || dropped.length > 0;
  // The rows the change reaches: every row with the local store; with Plus, a view without filters when there is one
  // (Plus has no "every row" read, so through a filtered view the count is only a lower bound)
  const sample = sampleView(database);
  const exact = editable || !sample?.settings.filters?.length;
  const rows = useDatabaseQuery<ViewData>(client, 'getView', property && changing && sample
    ? { databaseId: database.id, viewId: sample.id, ...(editable && { allRows: true }) } : null);
  const lost = property && rows.data
    ? lostValues(rows.data.rows, property, { id, name, kind, databaseId: target, multiple, options } as Property) : undefined;
  // A text column becoming a select offers the texts it holds as the options, so its values carry over
  useEffect(() => {
    if (!property || !rows.data || options.length || (kind !== 'select' && kind !== 'multi_select')) return;
    const labels = labelsOf(rows.data.rows, property);
    if (labels.length) setOptions(labels.map(label => ({ id: crypto.randomUUID(), label })));
  }, [property, rows.data, options.length, kind]);
  useEffect(() => { if (confirming) confirmation.current?.focus(); }, [confirming]);

  async function draft(): Promise<Property> {
    const base = { id, name: property && !renamable ? property.name : name.trim() };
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
    disabled={rows.data === undefined && rows.error == null} onSave={async () => onSave(await draft())}>
    <div ref={confirmation} tabIndex={-1} aria-live="polite" className="workspace-db-change-confirm">
      <h3>{kindChanged
        ? t('workspacePages.properties.changeKindTitle', { property: property.name, from: propertyNames[property.kind], to: propertyNames[kind] })
        : retargeted ? t('workspacePages.properties.changeTargetTitle', { property: property.name })
          : pairDropped ? t('workspacePages.properties.removePairTitle', { property: property.name })
            : t('workspacePages.properties.removeOptionsTitle', { property: property.name, count: dropped.length })}</h3>
      <p>{t('workspacePages.properties.cannotUndo')}</p>
      {loss()}
      {kindChanged && !isComputed(property) && !isComputed({ kind }) && <p>{t('workspacePages.properties.valuesConverted')}</p>}
      {pairDropped && <p>{t('workspacePages.properties.pairRemoved')}</p>}
      {dropped.length > 0 && <p>{t('workspacePages.properties.optionRemoved')}</p>}
    </div>
  </EditorForm>;

  return <EditorForm label={property ? t('workspacePages.actions.save') : t('workspacePages.actions.add')} onSave={async () => {
    const next = await draft();
    // Ask before a change that loses something; the formula is parsed first, so its mistakes show here
    if (changing) { setConfirming(true); return; }
    return onSave(next);
  }}>
    <label>{t('workspacePages.properties.name')}<DatabaseInput required autoFocus={!property || renamable} value={name} readOnly={!!property && !renamable}
      aria-describedby={property && !renamable ? id + '-rename' : undefined} onChange={event => setName(event.currentTarget.value)} /></label>
    {property && !renamable && <p id={id + '-rename'} className="workspace-db-muted">{t('workspacePages.properties.renameUnavailable')}</p>}
    {(!property || changeable) && <label>{t('workspacePages.properties.type')}<DatabaseSelect autoFocus={!!property && !renamable} value={kind} onChange={event => setKind(event.currentTarget.value as PropertyKind)}>
      {kinds.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </DatabaseSelect></label>}
    {(kind === 'select' || kind === 'multi_select') && (!property || changeAllowed(capabilities) || kindChanged) &&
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

/**
 * The editor of one cell. A filled value can be emptied in one step ("空にする" saves the empty value). With `onOptions`
 * (a host that edits options) a select cell creates options by typing and edits them through each option's "…".
 */
export function CellEditor({ client, pageId, database, property, cell, titles, onSave, onOptions, people = [], instant = false, onInstantClose }: {
  client: DatabaseClient; pageId?: string; database?: Database; property: Property; cell?: Cell; titles: Record<string, string>;
  onSave: (value: Value) => Promise<unknown>; onOptions?: (options: Option[]) => Promise<unknown>; people?: string[];
  /** Choice cells save every pick at once; a single-value pick also closes its list. */
  instant?: boolean; onInstantClose?: () => void;
}) {
  const [value, setValue] = useState<Value>(cell?.value ?? null);
  const capabilities = useCapabilities();
  const plusPerson = property.kind === 'person' && capabilities.propertyKinds !== undefined && database;
  const memberQuery = useDatabaseQuery<{ people: PersonCandidate[] }>(client, 'listPeople',
    plusPerson && capabilities.propertyKinds?.includes('person') ? { databaseId: database.id, rowId: pageId ?? null } : null);
  const [removing, setRemoving] = useState<Option | null>(null);
  const clearing = useRef(false);
  const choices = property.kind === 'select' || property.kind === 'multi_select';
  const edit: ChoiceEdit | undefined = choices && onOptions && database ? { onOptions, onRemove: setRemoving } : undefined;
  if (removing && edit && database && choices) return <>
    <strong>{property.name}</strong>
    <OptionRemoval client={client} database={database} property={property} option={removing} onBack={() => setRemoving(null)}
      onConfirm={async () => {
        await edit.onOptions(property.options.filter(option => option.id !== removing.id));
        // The hosts take the option out of every cell; this unsaved value follows
        setValue(current => {
          if (!Array.isArray(current)) return current === removing.id ? null : current;
          const kept = current.filter(id => id !== removing.id);
          return kept.length ? kept : null;
        });
        setRemoving(null);
      }} />
  </>;
  if (instant) return <>
    {!choices && <strong>{property.name}</strong>}
    <ValueInput client={client} property={property} value={value} onChange={next => {
      setValue(next);
      void onSave(next).then(() => {
        if (property.kind === 'select' || property.kind === 'relation' && !property.multiple) onInstantClose?.();
      }).catch(() => {});
    }} autoFocus cell edit={edit} people={people} plusPeople={plusPerson ? memberQuery.data?.people ?? [] : undefined} />
    {property.kind === 'select' && <DatabaseButton type="button" className="workspace-db-clear" disabled={!filled(value)}
      onClick={() => { setValue(null); void onSave(null).then(() => onInstantClose?.()).catch(() => {}); }}>{t('workspacePages.properties.clearValue')}</DatabaseButton>}
  </>;
  return <>
    <strong>{property.name}</strong>
    {isComputed(property) || (property.kind === 'file' && !pageId) ? <>
      <CellValue property={property} cell={cell} titles={titles} />
      {cell?.error && <p role="alert">{formulaErrorMessage(cell.error.code, cell.error.message)}</p>}
    </> : <EditorForm onSave={async () => {
      const next = clearing.current ? null : value;
      clearing.current = false;
      await onSave(next);
    }}>
      {property.kind === 'file' && pageId
        ? <FileInput client={client} pageId={pageId} property={property} value={value} titles={titles} onChange={setValue} />
        : <ValueInput client={client} property={property} value={value} onChange={setValue} autoFocus cell edit={edit} people={people}
          plusPeople={plusPerson ? memberQuery.data?.people ?? [] : undefined} />}
      {property.kind === 'url' && typeof value === 'string' && /^https?:\/\/[^\s]+$/i.test(value) &&
        <UrlLink url={value} label={t('workspacePages.actions.openUrl')} />}
      {property.kind !== 'boolean' && filled(cell?.value ?? null) && <DatabaseButton type="submit" formNoValidate className="workspace-db-clear"
        onClick={() => { clearing.current = true; }}>{t('workspacePages.properties.clearValue')}</DatabaseButton>}
    </EditorForm>}
  </>;
}
