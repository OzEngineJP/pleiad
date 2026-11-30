import { compileFormula, dateNumber, evaluateFormula, FORMULA_LIMITS, readDate } from './formula.mjs';
import { isId, isObject, isText, requireValue, unique, WorkspaceError } from './validation.mjs';

export const propertyKinds = ['text', 'number', 'select', 'multi_select', 'date', 'person', 'boolean', 'url',
  'relation', 'rollup', 'formula', 'created_time', 'updated_time'];
const viewKinds = ['table', 'board', 'list', 'calendar'];
const empty = value => value == null || (Array.isArray(value) && !value.length);
const title = Object.freeze({ id: 'title', name: 'Title', kind: 'text' });
export const field = (database, id) => id === 'title' ? title : database.properties.find(p => p.id === id);

function known(database, id) {
  const property = field(database, id);
  requireValue(property, 'Unknown property: ' + id);
  return property;
}

export function normalizeProperty(input) {
  requireValue(isObject(input), 'Invalid property');
  const { id, name, kind } = input;
  requireValue(isId(id) && isText(name) && name.trim() && propertyKinds.includes(kind), 'Invalid database property');
  const property = { id, name, kind };
  if (kind === 'select' || kind === 'multi_select') {
    const { options = [] } = input;
    requireValue(Array.isArray(options) && options.every(option => isObject(option) && isId(option.id) && isText(option.label)
      && option.label.trim()) && unique(options.map(o => o.id)) && unique(options.map(o => o.label)), 'Invalid select options');
    property.options = options.map(({ id, label }) => ({ id, label }));
  }
  if (kind === 'relation') {
    requireValue(isId(input.databaseId) && typeof input.multiple === 'boolean'
      && [undefined, true].includes(input.unavailable), 'Invalid relation target');
    Object.assign(property, { databaseId: input.databaseId, multiple: input.multiple });
    if (input.unavailable) property.unavailable = true;
  }
  if (kind === 'rollup') {
    requireValue(isId(input.relationId) && ['count', 'sum', 'average', 'min', 'max'].includes(input.operation)
      && (input.operation === 'count' || (input.propertyId === 'title' || isId(input.propertyId))), 'Invalid rollup');
    Object.assign(property, { relationId: input.relationId, operation: input.operation,
      ...(input.operation === 'count' ? {} : { propertyId: input.propertyId }) });
  }
  if (kind === 'formula') {
    requireValue(isObject(input.formula), 'Invalid formula');
    property.formula = input.formula;
  }
  return property;
}

const simpleTypes = new Map(Object.entries({
  text: 'text', number: 'number', select: 'text', multi_select: 'list', date: 'date', person: 'text',
  boolean: 'boolean', url: 'text', relation: 'list', created_time: 'date', updated_time: 'date',
}));

export function typeEnvironment(getDatabase, limits = FORMULA_LIMITS) {
  const compiled = new Map();
  const active = new Set();
  function describe(database, id, depth = 0) {
    const key = database.id + '/' + id;
    if (compiled.has(key)) return compiled.get(key);
    requireValue(depth < limits.depth, 'Column dependency is too deep', 'FORMULA_LIMIT');
    requireValue(!active.has(key), 'Circular column dependency: ' + id, 'FORMULA_CYCLE');
    const property = known(database, id);
    active.add(key);
    try {
      let result;
      if (property.kind === 'formula') {
        result = compileFormula(property.formula, dependency => describe(database, dependency, depth + 1).type, limits);
      } else if (property.kind === 'rollup') {
        const relation = known(database, property.relationId);
        requireValue(relation.kind === 'relation', 'Rollup needs a relation property');
        const target = getDatabase(relation.databaseId);
        requireValue(target || relation.unavailable, 'Unknown relation target');
        if (!relation.unavailable && property.operation !== 'count') {
          requireValue(describe(target, property.propertyId, depth + 1).type === 'number', 'Rollup needs a numeric target');
        }
        result = { type: 'number', dependencies: [relation.id] };
      } else {
        if (property.kind === 'relation') requireValue(property.unavailable || getDatabase(property.databaseId), 'Unknown relation target');
        result = { type: simpleTypes.get(property.kind), dependencies: [] };
      }
      compiled.set(key, result);
      return result;
    } finally { active.delete(key); }
  }
  return describe;
}

export function cellValue(property, value) {
  if (value === null) return null;
  const { kind, options } = property;
  let valid = false;
  switch (kind) {
    case 'text': valid = isText(value); break;
    case 'number': valid = typeof value === 'number' && Number.isFinite(value); break;
    case 'date': return readDate(value);
    case 'person': valid = isText(value) && Boolean(value.trim()); break;
    case 'select': valid = options.some(option => option.id === value); break;
    case 'multi_select': valid = Array.isArray(value) && unique(value) && value.every(id => options.some(o => o.id === id)); break;
    case 'boolean': valid = typeof value === 'boolean'; break;
    case 'url': valid = isText(value) && /^https?:\/\/[^\s]+$/i.test(value) && URL.canParse(value); break;
    case 'relation': valid = Array.isArray(value) && (property.multiple || value.length <= 1) && unique(value) && value.every(isId); break;
  }
  requireValue(valid, 'Invalid cell for ' + property.id + ' (' + kind + ')');
  if (kind === 'multi_select') return options.map(option => option.id).filter(id => value.includes(id));
  return value;
}

const calculated = kind => ['formula', 'rollup', 'created_time', 'updated_time'].includes(kind);
function filterValue(property, type, op, value) {
  requireValue(value != null, 'Filter value is required');
  if (type === 'text' && op === 'contains') return cellValue({ ...property, kind: 'text' }, value);
  if (type === 'list' && op === 'contains') {
    if (property.kind === 'multi_select') return cellValue({ ...property, kind: 'select' }, value);
    requireValue(isId(value), 'Expected a related row ID');
    return value;
  }
  if (property.kind === 'formula' && type === 'list') {
    requireValue(false, 'Use empty or not_empty for a list formula');
  }
  const kind = calculated(property.kind) ? type : property.kind;
  return cellValue({ ...property, kind }, value);
}

export function normalizeView(database, view, describe) {
  requireValue(isObject(view) && isId(view.id) && isText(view.name) && viewKinds.includes(view.kind), 'Invalid view');
  const { id, name, kind, settings = {} } = view;
  requireValue(isObject(settings), 'Invalid view settings');
  const { columns, columnWidths, titleName, filters = [], sorts = [], propertyId, groupBy, conversation } = settings;
  requireValue(Array.isArray(filters) && Array.isArray(sorts), 'Invalid filters or sorts');
  const result = {
    filters: filters.map(entry => {
      requireValue(isObject(entry), 'Invalid filter');
      const { propertyId, op, value } = entry;
      const property = known(database, propertyId);
      const { type } = describe(database, propertyId);
      if (['empty', 'not_empty'].includes(op)) return { propertyId, op };
      requireValue(['eq', 'ne'].includes(op) || (['lt', 'lte', 'gt', 'gte'].includes(op) && ['number', 'text', 'date'].includes(type))
        || (op === 'contains' && ['text', 'list'].includes(type)), 'Invalid filter operator');
      return { propertyId, op, value: filterValue(property, type, op, value) };
    }),
    sorts: sorts.map(entry => {
      requireValue(isObject(entry) && ['asc', 'desc'].includes(entry.direction), 'Invalid sort');
      known(database, entry.propertyId);
      return { propertyId: entry.propertyId, direction: entry.direction };
    }),
  };
  if (columns !== undefined) {
    requireValue(Array.isArray(columns) && unique(columns), 'Invalid visible columns');
    result.columns = columns.map(id => known(database, id).id);
  }
  if (columnWidths !== undefined) {
    requireValue(isObject(columnWidths), 'Invalid column widths');
    result.columnWidths = Object.fromEntries(Object.entries(columnWidths).map(([id, width]) => {
      known(database, id);
      requireValue(Number.isSafeInteger(width) && width >= 48 && width <= 1200, 'Invalid column width');
      return [id, width];
    }));
  }
  if (titleName !== undefined) {
    requireValue(isText(titleName) && titleName.trim().length > 0, 'Invalid title column name');
    result.titleName = titleName.trim();
  }
  if (kind === 'board' || kind === 'calendar') {
    const property = known(database, propertyId);
    requireValue(kind === 'board' ? property.kind === 'select' : describe(database, propertyId).type === 'date', 'Invalid board or calendar column');
    result.propertyId = propertyId;
  }
  if (groupBy !== undefined) {
    known(database, groupBy);
    result.groupBy = groupBy;
  }
  if (conversation !== undefined) {
    requireValue(typeof conversation === 'boolean', 'Invalid conversation setting');
    result.conversation = conversation;
  }
  return { id, name, kind, settings: result };
}

export function validateCells(database, cells, getRow) {
  requireValue(isObject(cells), 'Invalid row cells');
  return Object.fromEntries(Object.entries(cells).flatMap(([id, raw]) => {
    const property = known(database, id);
    requireValue(id !== 'title' && !calculated(property.kind), 'Read-only property: ' + id);
    const value = cellValue(property, raw);
    if (property.kind === 'relation' && value !== null) {
      requireValue(!property.unavailable || !value.length, 'Relation target is unavailable');
      requireValue(value.every(rowId => getRow(rowId)?.databaseId === property.databaseId), 'Invalid related row');
    }
    return value === null ? [] : [[id, value]];
  }));
}

const hidden = Symbol('hidden relation');
const isCalculationError = value => value instanceof WorkspaceError && /^FORMULA_/.test(value.code);
export function rowCalculator({ getRow, getDatabase, now, canReadDatabase = () => true, canReadRow = () => true, limits = FORMULA_LIMITS }) {
  requireValue(Number.isFinite(Date.parse(now)), 'Invalid calculation clock');
  now = new Date(now).toISOString();
  const cache = new Map();
  let steps = 0;
  const spend = () => requireValue(++steps <= limits.steps, 'Calculation exceeded its budget', 'FORMULA_LIMIT');

  function read(database, row, id, depth = 0) {
    const key = row.id + '/' + id;
    if (cache.has(key)) return cache.get(key);
    const property = known(database, id);
    let value = row.cells[id] ?? null;
    if (id === 'title') return row.title;
    if (property.kind === 'created_time' || property.kind === 'updated_time') {
      return { instant: property.kind === 'created_time' ? row.createdAt : row.updatedAt, timeZone: 'UTC' };
    }
    if (property.kind === 'relation') {
      if (property.unavailable || !canReadDatabase(property.databaseId)) return hidden;
      value = value?.filter(targetId => {
        if (depth) spend();
        const target = getRow(targetId);
        return target && canReadRow(target);
      }) ?? null;
      if (value?.length === 0) value = null;
    }
    if (property.kind === 'formula' || property.kind === 'rollup') {
      requireValue(depth < limits.depth, 'Calculation dependency is too deep', 'FORMULA_LIMIT');
      spend();
    }
    if (property.kind === 'formula') {
      try {
        value = evaluateFormula(property.formula, dependency => {
          const result = read(database, row, dependency, depth + 1);
          if (result === hidden) throw hidden;
          return result;
        }, spend, now, limits);
      } catch (error) {
        if (error !== hidden) throw error;
        value = hidden;
      }
    }
    if (property.kind === 'rollup') {
      const related = read(database, row, property.relationId, depth + 1);
      const relation = known(database, property.relationId);
      if (related === hidden) value = hidden;
      else if (property.operation === 'count') value = related?.length ?? 0;
      else {
        let count = 0, total = 0, low = Infinity, high = -Infinity;
        const targetDatabase = getDatabase(relation.databaseId);
        for (const targetId of related ?? []) {
          spend();
          const number = read(targetDatabase, getRow(targetId), property.propertyId, depth + 1);
          if (number === hidden) { value = hidden; break; }
          if (number === null) continue;
          count++;
          total += number;
          low = Math.min(low, number);
          high = Math.max(high, number);
        }
        if (value !== hidden) {
          value = { sum: total, average: count ? total / count : null, min: count ? low : null, max: count ? high : null }[property.operation];
          requireValue(value === null || Number.isFinite(value), 'Rollup did not yield a finite number', 'FORMULA_VALUE');
        }
      }
    }
    cache.set(key, value);
    return value;
  }
  return (database, row, id) => {
    steps = 0;
    try {
      const value = read(database, row, id);
      return { value: value === hidden ? null : value };
    } catch (error) {
      if (!isCalculationError(error)) throw error;
      return { value: null, error: { code: error.code, message: error.message } };
    }
  };
}

function orderValue(property, value, sort = false) {
  if (value?.instant || value?.date) return dateNumber(value);
  if (Array.isArray(value)) return JSON.stringify(value);
  if (sort && property.kind === 'select' && value != null) return property.options.findIndex(option => option.id === value);
  return value;
}

function matches(property, value, filter) {
  if (filter.op === 'empty') return empty(value);
  if (filter.op === 'not_empty') return !empty(value);
  if (value == null) return false;
  if (filter.op === 'contains') return value.includes(filter.value);
  const a = orderValue(property, value);
  const b = orderValue(property, filter.value);
  return { eq: a === b, ne: a !== b, lt: a < b, lte: a <= b, gt: a > b, gte: a >= b }[filter.op];
}

export function projectView(database, rows, view, read, { offset = 0, limit = Infinity } = {}) {
  const { filters, sorts, groupBy, propertyId } = view.settings;
  const columns = view.settings.columns ?? ['title', ...database.properties.map(p => p.id)];
  const conditions = filters.map(filter => [known(database, filter.propertyId), filter]);
  const order = sorts.map(sort => [known(database, sort.propertyId), sort.direction]);
  const cell = (row, id) => read(database, row, id);
  const candidates = rows.filter(row => conditions.every(([property, filter]) => matches(property, cell(row, property.id).value, filter)));
  candidates.sort((a, b) => {
    for (const [property, direction] of order) {
      const left = orderValue(property, cell(a, property.id).value, true);
      const right = orderValue(property, cell(b, property.id).value, true);
      if (left === right) continue;
      if (left == null) return 1;
      if (right == null) return -1;
      return (left < right ? -1 : 1) * (direction === 'asc' ? 1 : -1);
    }
    return a.position - b.position || a.id.localeCompare(b.id);
  });
  const groups = new Map();
  const result = candidates.slice(offset, offset + limit).map(row => {
    const values = Object.fromEntries(columns.map(id => [id, cell(row, id)]));
    const groupProperty = groupBy ?? (view.kind === 'board' ? propertyId : undefined);
    if (groupProperty) {
      const value = cell(row, groupProperty).value;
      const key = JSON.stringify(value);
      if (!groups.has(key)) groups.set(key, { value, rowIds: [] });
      groups.get(key).rowIds.push(row.id);
    }
    return { id: row.id, title: row.title, version: row.version, position: row.position, values,
      ...(view.kind === 'calendar' ? { date: cell(row, propertyId).value } : {}) };
  });
  return { columns, rows: result, groups: [...groups.values()], nextOffset: offset + result.length < candidates.length
    ? offset + result.length : null };
}
