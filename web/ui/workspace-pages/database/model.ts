import { t } from '../../../i18n.mjs';
import { rowTitle } from '../model';
import { formulaErrorMessage } from './formula-errors';

export { rowTitle };
export const viewNames = { table: t('workspacePages.views.table'), board: t('workspacePages.views.board'), list: t('workspacePages.views.list'), calendar: t('workspacePages.views.calendar') } as const;
export type ViewKind = keyof typeof viewNames;
export const propertyNames = {
  text: t('workspacePages.properties.text'), number: t('workspacePages.properties.number'), select: t('workspacePages.properties.select'), multi_select: t('workspacePages.properties.multiSelect'), date: t('workspacePages.properties.date'),
  person: t('workspacePages.properties.person'), boolean: t('workspacePages.properties.checkbox'), url: 'URL', email: t('workspacePages.properties.email'),
  phone: t('workspacePages.properties.phone'), file: t('workspacePages.properties.file'), relation: t('workspacePages.properties.relation'), rollup: t('workspacePages.properties.rollup'),
  formula: t('workspacePages.properties.formula'), created_time: t('workspacePages.properties.createdTime'), updated_time: t('workspacePages.properties.updatedTime'),
  created_by: t('workspacePages.properties.createdBy'), updated_by: t('workspacePages.properties.updatedBy'),
} as const;
export type PropertyKind = keyof typeof propertyNames;
/** Notion's ten option colours; an option without one shows 'default' (the local store keeps no colour for it) */
export const optionColors = ['default', 'gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'] as const;
export type OptionColor = typeof optionColors[number];
export type Option = { id: string; label: string; color?: OptionColor; icon?: string };
// i18n-dynamic: ui:workspacePages.properties.colors.
export const colorNames: Record<OptionColor, string> = Object.fromEntries(optionColors.map(color =>
  [color, t(`workspacePages.properties.colors.${color}`)])) as Record<OptionColor, string>;
/** A new option takes a colour at random, as in Notion (never 'default', so new options stand apart) */
export const randomColor = (): OptionColor => optionColors[1 + Math.floor(Math.random() * (optionColors.length - 1))];
export type DateValue = { date: string } | { instant: string; timeZone: string };
export type Value = string | number | boolean | string[] | DateValue | null;
export type Cell = { value: Value; error?: { code: string; message: string } };
type FormulaNode =
  | { op: 'literal'; value: number | string | boolean | null }
  | { op: 'prop'; id: string }
  | { op: string; args: FormulaNode[] };
export type Formula = { version: 1; ast: FormulaNode };
/**
 * What a rollup does with the related rows' values (the local store's rollupOperations, Notion's "Calculate" menu) and
 * what kind of column it reads: any column, a number, a date or a checkbox (count reads none).
 */
export const rollupNeeds = {
  count: null, count_values: 'any', count_unique: 'any', count_empty: 'any', count_not_empty: 'any',
  percent_empty: 'any', percent_not_empty: 'any',
  sum: 'number', average: 'number', median: 'number', min: 'number', max: 'number', range: 'number',
  earliest: 'date', latest: 'date',
  checked: 'boolean', unchecked: 'boolean', percent_checked: 'boolean', percent_unchecked: 'boolean',
} as const;
export type RollupOperation = keyof typeof rollupNeeds;
export type Property = { id: string; name: string } & (
  | { kind: Exclude<PropertyKind, 'select' | 'multi_select' | 'relation' | 'rollup' | 'formula'> }
  | { kind: 'select' | 'multi_select'; options: Option[] }
  // pairedPropertyId: a two-way relation's other side (a relation of the target database pointing back); null removes it.
  // pairedName names a new other side (the host uses this database's name without it).
  | { kind: 'relation'; databaseId: string; multiple: boolean; unavailable?: true; pairedPropertyId?: string | null; pairedName?: string }
  | { kind: 'rollup'; relationId: string; operation: RollupOperation; propertyId?: string }
  | { kind: 'formula'; formula: Formula; resultType?: string }
);
export const titleProperty: Property = { id: 'title', name: t('workspacePages.properties.nameField'), kind: 'text' };
export const rollupNames: Record<RollupOperation, string> = {
  count: t('workspacePages.properties.count'), count_values: t('workspacePages.properties.countValues'), count_unique: t('workspacePages.properties.countUnique'),
  count_empty: t('workspacePages.properties.countEmpty'), count_not_empty: t('workspacePages.properties.countNotEmpty'),
  percent_empty: t('workspacePages.properties.percentEmpty'), percent_not_empty: t('workspacePages.properties.percentNotEmpty'),
  sum: t('workspacePages.properties.sum'), average: t('workspacePages.properties.average'), median: t('workspacePages.properties.median'),
  min: t('workspacePages.properties.min'), max: t('workspacePages.properties.max'), range: t('workspacePages.properties.range'),
  earliest: t('workspacePages.properties.earliest'), latest: t('workspacePages.properties.latest'),
  checked: t('workspacePages.properties.checked'), unchecked: t('workspacePages.properties.unchecked'),
  percent_checked: t('workspacePages.properties.percentChecked'), percent_unchecked: t('workspacePages.properties.percentUnchecked'),
};
export const filterNames = {
  eq: t('workspacePages.properties.eq'), ne: t('workspacePages.properties.ne'), contains: t('workspacePages.properties.contains'), lt: t('workspacePages.properties.lt'), lte: t('workspacePages.properties.lte'),
  gt: t('workspacePages.properties.gt'), gte: t('workspacePages.properties.gte'), empty: t('workspacePages.properties.empty'), not_empty: t('workspacePages.properties.notEmpty'),
} as const;
export type FilterOperator = keyof typeof filterNames;
export type Filter = { propertyId: string; op: FilterOperator; value?: Value };
export type Sort = { propertyId: string; direction: 'asc' | 'desc' };
export type ViewSettings = {
  columns?: string[] | null;
  columnWidths?: Record<string, number> | null;
  titleName?: string | null;
  filters: Filter[];
  sorts: Sort[];
  propertyId?: string | null;
  groupBy?: string | null;
  // A relation column of the database to itself: rows nest under the row it points at (their parent)
  subItems?: string | null;
  conversation?: boolean | null;
};
export type View = { id: string; name: string; kind: ViewKind; settings: ViewSettings };
const viewSettingKeys = ['columns', 'columnWidths', 'titleName', 'filters', 'sorts', 'propertyId', 'groupBy', 'subItems', 'conversation'] as const;
/**
 * The settings this screen understands, as they are sent to the host. Keys it does not know stay out (the host keeps
 * their previous values); null stays in, because it explicitly clears a known key.
 */
export function settingsForSave(settings: ViewSettings): ViewSettings {
  const source = settings as unknown as Record<string, unknown>;
  return Object.fromEntries(viewSettingKeys.flatMap(key =>
    Object.hasOwn(source, key) && source[key] !== undefined ? [[key, source[key]]] : [])) as ViewSettings;
}
export type Database = { id: string; revision: number; properties: Property[]; views: View[] };
export type DatabaseName = { id: string; title: string };
export type ViewRow = { id: string; title: string; position: number; version: number; values: Record<string, Cell>; date?: DateValue };
export type Group = { value: Value; rowIds: string[] };
export type FileDetail = { id: string; name: string; mediaType?: string; size?: number };
// relatedTitles: the titles of related rows; files: the attachments of file cells (both keyed by id)
export type ViewData = {
  database: Database;
  view: View;
  columns: string[];
  rows: ViewRow[];
  groups: Group[];
  relatedTitles: Record<string, string>;
  files?: Record<string, FileDetail>;
  nextOffset: number | null;
};
export type RowData = ViewRow & { relatedTitles: Record<string, string>; files?: Record<string, FileDetail> };
/**
 * Relation and file cells both hold ids; the screen shows them by name through one map, so the files' names join the
 * related titles (attachment and row ids are distinct UUIDs).
 */
export function withFileNames<T extends { relatedTitles: Record<string, string>; files?: Record<string, FileDetail> }>(data: T): T {
  if (!data.files || !Object.keys(data.files).length) return data;
  const names = Object.fromEntries(Object.entries(data.files).map(([id, file]) => [id, file.name]));
  return { ...data, relatedTitles: { ...data.relatedTitles, ...names } };
}
export type RowPatch = { title?: string; cells?: Record<string, Value>; beforeRowId?: string; position?: number };
export type Location = { databaseId: string; viewId?: string };
export type BlockLocation = { pageId: string; blockId: string };
export type Page = DatabaseName & { parentId: string | null; revision: number; kind: string; blocks: PageBlock[] };
type PageBlock = { type: string; text?: string; attrs: Record<string, unknown>; content: PageBlock[] };

export const databaseTitle = (name: string) => name.trim() || t('workspacePages.database.untitled');
export const fields = (database: Database, view?: View) => [
  view?.settings.titleName ? { ...titleProperty, name: view.settings.titleName } : titleProperty,
  ...database.properties,
];
const computed = ['rollup', 'formula', 'created_time', 'updated_time', 'created_by', 'updated_by'];
export const isComputed = (property: Property | { kind: PropertyKind }) => computed.includes(property.kind);
export const valueType = (property: Property) => {
  if (property.kind === 'formula') return property.resultType ?? 'text';
  if (property.kind === 'rollup') return rollupNeeds[property.operation] === 'date' ? 'date' : 'number';
  if (property.kind === 'created_time' || property.kind === 'updated_time') return 'date';
  if (property.kind === 'multi_select' || property.kind === 'relation' || property.kind === 'file') return 'list';
  if (['select', 'person', 'url', 'email', 'phone', 'created_by', 'updated_by'].includes(property.kind)) return 'text';
  return property.kind;
};
/** Whether a column of this kind reads the given rollup's values (the local store's rollup check) */
export const rollupReads = (operation: RollupOperation, property: Property) => {
  const needs = rollupNeeds[operation];
  return needs === 'any' || (needs !== null && valueType(property) === needs);
};
export const filled = (value: Value) => value !== null && value !== '' && !(Array.isArray(value) && !value.length);
/**
 * How many values a column change throws away, so the screen can ask first. A column that becomes calculated loses every
 * value it holds, and a relation pointed at another database loses its links. Other kind changes convert the values
 * (the host refuses the change when one cannot be converted), and a calculated column holds no values of its own.
 * A select that keeps its kind but drops options loses those options from the cells that held them (as in Notion).
 */
export function lostValues(rows: ViewRow[], before: Property, after: Property) {
  if (isComputed(before)) return 0;
  const values = rows.map(row => row.values[before.id]?.value ?? null).filter(filled);
  if (isComputed(after)) return values.length;
  if ((before.kind === 'select' || before.kind === 'multi_select') && after.kind === before.kind) {
    return optionUses(rows, before, removedOptions(before.options, after.options));
  }
  if (before.kind === 'relation' && after.kind === 'relation' && before.databaseId !== after.databaseId) {
    return values.reduce<number>((sum, value) => sum + (Array.isArray(value) ? value.length : 1), 0);
  }
  return 0;
}
/** The ids of the options a select had before and no longer has */
export const removedOptions = (before: Option[], after: Option[]) =>
  before.filter(option => !after.some(item => item.id === option.id)).map(option => option.id);
/** How many cells of a select column hold one of these options (each such cell loses it) */
export function optionUses(rows: ViewRow[], property: Property, ids: string[]) {
  if (!ids.length) return 0;
  return rows.filter(row => {
    const value = row.values[property.id]?.value ?? null;
    return Array.isArray(value) ? value.some(id => ids.includes(id)) : typeof value === 'string' && ids.includes(value);
  }).length;
}
/** The distinct texts a column holds (at most 100), to offer as the options of the select it becomes */
export function labelsOf(rows: ViewRow[], property: Property) {
  const labels = new Set<string>();
  // A select holds option ids, not texts; its options already carry over
  if (!['text', 'url', 'email', 'phone'].includes(property.kind)) return [];
  for (const row of rows) {
    const value = row.values[property.id]?.value;
    if (typeof value === 'string' && value.trim()) labels.add(value.trim());
  }
  return [...labels].slice(0, 100);
}
export const isViewField = (kind: ViewKind, property: Property) =>
  kind === 'board' ? property.kind === 'select' : kind === 'calendar' && valueType(property) === 'date';
export const columnWidth = (id: string, view: View) => view.settings.columnWidths?.[id] ?? (id === 'title' ? 180 : 120);
export const clampWidth = (width: number) => Math.min(1200, Math.max(48, Math.round(width)));
/** The view without every place that names a column (the local store applies the same shape when it is removed). */
export function withoutColumn(view: View, propertyId: string): View {
  const { columns, columnWidths, filters = [], sorts = [], groupBy, subItems } = view.settings ?? {};
  const settings: ViewSettings = {
    ...view.settings,
    filters: filters.filter(filter => filter.propertyId !== propertyId),
    sorts: sorts.filter(sort => sort.propertyId !== propertyId),
  };
  if (columns) settings.columns = columns.filter(id => id !== propertyId);
  if (columnWidths) settings.columnWidths = Object.fromEntries(Object.entries(columnWidths).filter(([id]) => id !== propertyId));
  if (groupBy === propertyId) delete settings.groupBy;
  if (subItems === propertyId) delete settings.subItems;
  return { ...view, settings };
}
/** The columns a table shows when its view has no explicit list: the title, then every property. */
export const defaultColumns = (database: Database) => ['title', ...database.properties.map(property => property.id)];

const binary = new Set(['+', '-', '*', '/', '%', '==', '!=', '<', '>', '<=', '>=', '&&', '||']);
export function formulaSource(formula: Formula, properties: Property[]) {
  function write(node: FormulaNode): string {
    if ('value' in node) return JSON.stringify(node.value);
    if ('id' in node) {
      const name = properties.find(property => property.id === node.id)?.name;
      const unique = name && name !== 'title' && properties.filter(property => property.name === name).length === 1;
      return `prop(${JSON.stringify(unique ? name : node.id)})`;
    }
    const args = node.args.map(write);
    if (binary.has(node.op)) return `(${args[0]} ${node.op} ${args[1]})`;
    if (node.op === 'negate' || node.op === '!') return `${node.op === 'negate' ? '-' : '!'}${args[0]}`;
    return `${node.op}(${args.join(', ')})`;
  }
  return write(formula.ast);
}

function operatorsOf(property: Property): FilterOperator[] {
  const type = valueType(property);
  const common: FilterOperator[] = ['eq', 'ne', 'empty', 'not_empty'];
  if (type === 'list') return property.kind === 'formula' || property.kind === 'file' ? ['empty', 'not_empty'] : ['contains', ...common];
  if (property.kind === 'select') return common;
  if (type === 'text') return ['contains', ...common];
  if (type === 'number' || type === 'date') return [...common, 'lt', 'lte', 'gt', 'gte'];
  return common;
}
// containsKinds: the kinds of column a host can filter with "contains" (the host's capabilities); absent = every kind
export function filterOperators(property: Property, containsKinds?: readonly string[]): FilterOperator[] {
  const operators = operatorsOf(property);
  return containsKinds && !containsKinds.includes(property.kind) ? operators.filter(item => item !== 'contains') : operators;
}

const numberFormat = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 12 });
export function dayOf(value?: DateValue | null, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  if (!value) return '';
  if ('date' in value) return value.date;
  // Calendar days follow the timezone the screen shows, not UTC (an instant near midnight can fall on another day).
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(value.instant));
  const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

/** The clock time of an instant in the timezone the screen shows; empty for a date-only value. */
export function timeOf(value?: DateValue | null, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  if (!value || 'date' in value) return '';
  return new Intl.DateTimeFormat(undefined, { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value.instant));
}
/** A member id the host gave no name for (a UUID or a long opaque id), as opposed to a name typed in a local user column */
export const looksLikeId = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) || /^[A-Za-z0-9_-]{20,}$/.test(value);
export function displayValue(property: Property, value: Value, titles: Record<string, string> = {}, compact = false): string {
  if (value === null) return '';
  if (property.kind === 'select' || property.kind === 'multi_select') {
    const ids = Array.isArray(value) ? value : [value];
    return ids.map(id => property.options.find(option => option.id === id)?.label ?? '').filter(Boolean).join('、');
  }
  if (property.kind === 'relation') return (Array.isArray(value) ? value : []).flatMap(id =>
    Object.hasOwn(titles, id) ? [rowTitle(titles[id])] : []).join('、');
  if (property.kind === 'file') return (Array.isArray(value) ? value : []).flatMap(id =>
    Object.hasOwn(titles, id) ? [titles[id]] : []).join('、');
  if (['person', 'created_by', 'updated_by'].includes(property.kind) && typeof value === 'string') {
    // The host names its members through the titles ('' when it has no name for one); a local user column holds the name itself
    if (Object.hasOwn(titles, value)) return titles[value] || t('workspacePages.properties.member');
    return looksLikeId(value) ? t('workspacePages.properties.member') : value;
  }
  // A rollup's percentages are fractions (0.25 for a quarter), shown as Notion shows them
  if (property.kind === 'rollup' && property.operation.startsWith('percent_') && typeof value === 'number') {
    return numberFormat.format(Math.round(value * 1000) / 10) + '%';
  }
  if (typeof value === 'number') return numberFormat.format(value);
  if (typeof value === 'boolean') return value ? t('workspacePages.actions.yes') : t('workspacePages.actions.no');
  if (Array.isArray(value)) return value.join('、');
  if (typeof value !== 'object') return value;
  if ('date' in value) return compact ? value.date.slice(5).replace('-', '/') : value.date;
  return new Intl.DateTimeFormat('ja-JP', {
    timeZone: property.kind === 'created_time' || property.kind === 'updated_time' ? undefined : value.timeZone,
    dateStyle: compact ? 'short' : 'medium', timeStyle: 'short',
  }).format(new Date(value.instant));
}

export function viewGroups(data: ViewData, property?: Property): Group[] {
  if (!property || data.view.kind !== 'board' || property.kind !== 'select') return data.groups;
  const groups = property.options.map(option => ({
    value: option.id, rowIds: data.groups.find(group => group.value === option.id)?.rowIds ?? [],
  }));
  const unassigned = data.groups.find(group => group.value === null);
  return [...groups, ...(groups.length && !unassigned ? [] : [unassigned ?? { value: null, rowIds: [] }])];
}

export function errorMessage(error: unknown) {
  if (error instanceof Error && 'code' in error) {
    if (typeof error.code === 'string' && error.code.startsWith('FORMULA_')) return formulaErrorMessage(error.code, error.message);
    // A workspace scheduled for deletion refuses every write; it is not an overlap with someone else's change
    if (error.code === 'UPDATE_REQUIRED' || error.code === 'update_required') return t('settings.plus.needsUpdate');
    if (error.code === 'READ_ONLY') return t('workspacePages.pages.readOnly');
    // A kind change the host refuses (both Plus and the local store name the reason in the message)
    if (/\bproperty_conversion\b/.test(error.message)) return t('workspacePages.properties.conversionRefused');
    if (/\bproperty_used_in_(formula|view)\b/.test(error.message)) return t('workspacePages.properties.kindInUse');
    if (error.code === 'view_in_use' || /\bview_in_use\b/.test(error.message)) return t('workspacePages.views.inUse');
    // A name another column has (Plus says property_name, the local store refuses the duplicate)
    if (/\bproperty_name\b|^Duplicate property ID or name$/.test(error.message)) return t('workspacePages.properties.nameTaken');
    if (error.code === 'CONFLICT') return t('workspacePages.database.conflict');
    if (error.code === 'NOT_FOUND' || error.code === 'FORBIDDEN' || error.code === 'UNAUTHORIZED') {
      return t('workspacePages.database.unavailable');
    }
  }
  return error instanceof Error ? error.message : t('workspacePages.actions.failed');
}
