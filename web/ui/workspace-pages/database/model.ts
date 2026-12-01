import { t } from '../../../i18n.mjs';
export const viewNames = { table: t('workspacePages.views.table'), board: t('workspacePages.views.board'), list: t('workspacePages.views.list'), calendar: t('workspacePages.views.calendar') } as const;
export type ViewKind = keyof typeof viewNames;
export const propertyNames = {
  text: t('workspacePages.properties.text'), number: t('workspacePages.properties.number'), select: t('workspacePages.properties.select'), multi_select: t('workspacePages.properties.multiSelect'), date: t('workspacePages.properties.date'),
  person: t('workspacePages.properties.person'), boolean: t('workspacePages.properties.checkbox'), url: 'URL', relation: t('workspacePages.properties.relation'), rollup: t('workspacePages.properties.rollup'),
  formula: t('workspacePages.properties.formula'), created_time: t('workspacePages.properties.createdTime'), updated_time: t('workspacePages.properties.updatedTime'),
} as const;
export type PropertyKind = keyof typeof propertyNames;
export type Option = { id: string; label: string };
export type DateValue = { date: string } | { instant: string; timeZone: string };
export type Value = string | number | boolean | string[] | DateValue | null;
export type Cell = { value: Value; error?: { code: string; message: string } };
type FormulaNode =
  | { op: 'literal'; value: number | string | boolean | null }
  | { op: 'prop'; id: string }
  | { op: string; args: FormulaNode[] };
export type Formula = { version: 1; ast: FormulaNode };
export type RollupOperation = 'count' | 'sum' | 'average' | 'min' | 'max';
export type Property = { id: string; name: string } & (
  | { kind: Exclude<PropertyKind, 'select' | 'multi_select' | 'relation' | 'rollup' | 'formula'> }
  | { kind: 'select' | 'multi_select'; options: Option[] }
  | { kind: 'relation'; databaseId: string; multiple: boolean; unavailable?: true }
  | { kind: 'rollup'; relationId: string; operation: RollupOperation; propertyId?: string }
  | { kind: 'formula'; formula: Formula; resultType?: string }
);
export const titleProperty: Property = { id: 'title', name: t('workspacePages.properties.nameField'), kind: 'text' };
export const rollupNames: Record<RollupOperation, string> = {
  count: t('workspacePages.properties.count'), sum: t('workspacePages.properties.sum'), average: t('workspacePages.properties.average'), min: t('workspacePages.properties.min'), max: t('workspacePages.properties.max'),
};
export const filterNames = {
  eq: t('workspacePages.properties.eq'), ne: t('workspacePages.properties.ne'), contains: t('workspacePages.properties.contains'), lt: t('workspacePages.properties.lt'), lte: t('workspacePages.properties.lte'),
  gt: t('workspacePages.properties.gt'), gte: t('workspacePages.properties.gte'), empty: t('workspacePages.properties.empty'), not_empty: t('workspacePages.properties.notEmpty'),
} as const;
export type FilterOperator = keyof typeof filterNames;
export type Filter = { propertyId: string; op: FilterOperator; value?: Value };
export type Sort = { propertyId: string; direction: 'asc' | 'desc' };
export type ViewSettings = {
  columns?: string[];
  columnWidths?: Record<string, number>;
  titleName?: string;
  filters: Filter[];
  sorts: Sort[];
  propertyId?: string;
  groupBy?: string;
  conversation?: boolean;
};
export type View = { id: string; name: string; kind: ViewKind; settings: ViewSettings };
export type Database = { id: string; revision: number; properties: Property[]; views: View[] };
export type DatabaseName = { id: string; title: string };
export type ViewRow = { id: string; title: string; position: number; version: number; values: Record<string, Cell>; date?: DateValue };
export type Group = { value: Value; rowIds: string[] };
export type ViewData = {
  database: Database;
  view: View;
  columns: string[];
  rows: ViewRow[];
  groups: Group[];
  relatedTitles: Record<string, string>;
  nextOffset: number | null;
};
export type RowData = ViewRow & { relatedTitles: Record<string, string> };
export type RowPatch = { title?: string; cells?: Record<string, Value>; beforeRowId?: string };
export type Location = { databaseId: string; viewId?: string };
export type BlockLocation = { pageId: string; blockId: string };
export type Page = DatabaseName & { parentId: string | null; revision: number; kind: string; blocks: PageBlock[] };
type PageBlock = { type: string; text?: string; attrs: Record<string, unknown>; content: PageBlock[] };

export const untitled = t('workspacePages.actions.untitled');
export const databaseTitle = (name: string) => name.trim() || t('workspacePages.database.untitled');
export const rowTitle = (name: string) => name.trim() || untitled;
export const fields = (database: Database, view?: View) => [
  view?.settings.titleName ? { ...titleProperty, name: view.settings.titleName } : titleProperty,
  ...database.properties,
];
const computed = ['rollup', 'formula', 'created_time', 'updated_time'];
export const isComputed = (property: Property) => computed.includes(property.kind);
export const valueType = (property: Property) => {
  if (property.kind === 'formula') return property.resultType ?? 'text';
  if (property.kind === 'rollup') return 'number';
  if (property.kind === 'created_time' || property.kind === 'updated_time') return 'date';
  if (property.kind === 'multi_select' || property.kind === 'relation') return 'list';
  if (['select', 'person', 'url'].includes(property.kind)) return 'text';
  return property.kind;
};
export const isViewField = (kind: ViewKind, property: Property) =>
  kind === 'board' ? property.kind === 'select' : kind === 'calendar' && valueType(property) === 'date';
export const columnWidth = (id: string, view: View) => view.settings.columnWidths?.[id] ?? (id === 'title' ? 180 : 120);
export const clampWidth = (width: number) => Math.min(1200, Math.max(48, Math.round(width)));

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
  if (type === 'list') return property.kind === 'formula' ? ['empty', 'not_empty'] : ['contains', ...common];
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
export function dayOf(value?: DateValue | null) {
  if (!value) return '';
  // The view and the workspace formula engine both use UTC for calendar days.
  return 'date' in value ? value.date : new Date(value.instant).toISOString().slice(0, 10);
}
export function displayValue(property: Property, value: Value, titles: Record<string, string> = {}, compact = false): string {
  if (value === null) return '';
  if (property.kind === 'select' || property.kind === 'multi_select') {
    const ids = Array.isArray(value) ? value : [value];
    return ids.map(id => property.options.find(option => option.id === id)?.label ?? '').filter(Boolean).join('、');
  }
  if (property.kind === 'relation') return (Array.isArray(value) ? value : []).flatMap(id =>
    Object.hasOwn(titles, id) ? [rowTitle(titles[id])] : []).join('、');
  if (typeof value === 'number') return numberFormat.format(value);
  if (typeof value === 'boolean') return value ? t('workspacePages.actions.yes') : t('workspacePages.actions.no');
  if (Array.isArray(value)) return value.join('、');
  if (typeof value !== 'object') return value;
  if ('date' in value) return compact ? value.date.slice(5).replace('-', '/') : value.date;
  return new Intl.DateTimeFormat('ja-JP', {
    timeZone: value.timeZone, dateStyle: compact ? 'short' : 'medium', timeStyle: 'short',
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
    // A workspace scheduled for deletion refuses every write; it is not an overlap with someone else's change
    if (error.code === 'READ_ONLY') return t('workspacePages.pages.readOnly');
    if (error.code === 'CONFLICT') return t('workspacePages.database.conflict');
    if (error.code === 'NOT_FOUND' || error.code === 'FORBIDDEN' || error.code === 'UNAUTHORIZED') {
      return t('workspacePages.database.unavailable');
    }
  }
  return error instanceof Error ? error.message : t('workspacePages.actions.failed');
}
