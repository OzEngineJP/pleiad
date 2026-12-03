import { compileFormula, dateNumber, evaluateFormula, FORMULA_LIMITS, readDate } from './formula.mjs';
import { isId, isObject, isText, requireValue, unique, WorkspaceError } from './validation.mjs';

export const propertyKinds = ['text', 'number', 'select', 'multi_select', 'date', 'person', 'boolean', 'url',
  'email', 'phone', 'file', 'relation', 'rollup', 'formula', 'created_time', 'updated_time', 'created_by', 'updated_by'];
// What a rollup does with the related rows' values, as Notion's "Calculate" menu (without show original, show unique
// and date range). The count family reads any column; the rest need a number, a date or a checkbox.
export const rollupOperations = Object.freeze({
  count: null, count_values: 'any', count_unique: 'any', count_empty: 'any', count_not_empty: 'any',
  percent_empty: 'any', percent_not_empty: 'any',
  sum: 'number', average: 'number', median: 'number', min: 'number', max: 'number', range: 'number',
  earliest: 'date', latest: 'date',
  checked: 'boolean', unchecked: 'boolean', percent_checked: 'boolean', percent_unchecked: 'boolean',
});
export const rollupType = operation => rollupOperations[operation] === 'date' ? 'date' : 'number';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^[0-9+()\-.\s#*,;/pwxPWX]+$/;
const viewKinds = ['table', 'board', 'list', 'calendar'];
/** The colours of a select option, as Notion's (Plus keeps the same names in plus.database_options.color) */
export const optionColors = Object.freeze(['default', 'gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red']);
const optionIcon = value => {
  if (value == null || value === '') return undefined;
  if (!isText(value)) return false;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= 32 ? trimmed : false;
};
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
      && option.label.trim() && (option.color === undefined || optionColors.includes(option.color))
      && optionIcon(option.icon) !== false)
      && unique(options.map(o => o.id)) && unique(options.map(o => o.label)), 'Invalid select options');
    // The colour is one of Notion's option colours; 'default' (Notion's light grey) is kept as no colour, as before colours.
    // The icon is optional; absent or empty is stored as no icon.
    property.options = options.map(({ id, label, color, icon }) => {
      const cleanIcon = optionIcon(icon);
      return { id, label, ...(color && color !== 'default' && { color }), ...(cleanIcon && { icon: cleanIcon }) };
    });
  }
  if (kind === 'relation') {
    requireValue(isId(input.databaseId) && typeof input.multiple === 'boolean'
      && [undefined, true].includes(input.unavailable), 'Invalid relation target');
    Object.assign(property, { databaseId: input.databaseId, multiple: input.multiple });
    // A two-way relation names its other side, a relation of the target database that points back here.
    if (input.pairedPropertyId !== undefined) {
      requireValue(isId(input.pairedPropertyId) && input.pairedPropertyId !== id, 'Invalid paired relation');
      property.pairedPropertyId = input.pairedPropertyId;
    }
    if (input.unavailable) property.unavailable = true;
  }
  if (kind === 'rollup') {
    requireValue(isId(input.relationId) && Object.hasOwn(rollupOperations, input.operation)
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
  boolean: 'boolean', url: 'text', email: 'text', phone: 'text', file: 'list', relation: 'list',
  created_time: 'date', updated_time: 'date', created_by: 'text', updated_by: 'text',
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
        const needs = rollupOperations[property.operation];
        if (!relation.unavailable && needs) {
          const { type } = describe(target, property.propertyId, depth + 1);
          requireValue(needs === 'any' || type === needs, 'Rollup ' + property.operation + ' needs a ' + needs + ' column');
        }
        result = { type: rollupType(property.operation), dependencies: [relation.id] };
      } else {
        if (property.kind === 'relation') {
          requireValue(property.unavailable || getDatabase(property.databaseId), 'Unknown relation target');
          if (property.pairedPropertyId && !property.unavailable) {
            const pair = field(getDatabase(property.databaseId), property.pairedPropertyId);
            requireValue(pair?.kind === 'relation' && pair.databaseId === database.id && pair.pairedPropertyId === property.id,
              'Paired relation does not point back');
          }
        }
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
    case 'email': valid = isText(value) && value.length <= 320 && EMAIL.test(value); break;
    case 'phone': valid = isText(value) && value.length <= 40 && PHONE.test(value) && /\d/.test(value); break;
    case 'file': valid = Array.isArray(value) && value.length <= 100 && unique(value) && value.every(isId); break;
    case 'relation': valid = Array.isArray(value) && (property.multiple || value.length <= 1) && unique(value) && value.every(isId); break;
  }
  requireValue(valid, 'Invalid cell for ' + property.id + ' (' + kind + ')');
  if (kind === 'multi_select') return options.map(option => option.id).filter(id => value.includes(id));
  return value;
}

export const calculated = kind => ['formula', 'rollup', 'created_time', 'updated_time', 'created_by', 'updated_by'].includes(kind);

const textKinds = ['text', 'url', 'email', 'phone'];
// The value a cell takes in the new kind, as Plus's convertValue (services/api/src/database-types.mjs); undefined = none.
function converted(from, to, value) {
  if (textKinds.includes(from.kind) && textKinds.includes(to.kind)) return value;
  if (from.kind === 'text' && to.kind === 'number' && String(Number(value)) === value) return Number(value);
  if (from.kind === 'number' && to.kind === 'text') return String(value);
  if (from.kind === 'text' && to.kind === 'boolean' && ['true', 'false'].includes(value)) return value === 'true';
  if (from.kind === 'boolean' && to.kind === 'text') return String(value);
  if (from.kind === 'text' && to.kind === 'date') return { date: value };
  if (from.kind === 'date' && to.kind === 'text' && value.date) return value.date;
  const label = id => from.options.find(option => option.id === id)?.label;
  if (from.kind === 'select' && to.kind === 'text') return label(value);
  const labels = from.kind === 'text' ? [value] : from.kind === 'select' ? [label(value)]
    : from.kind === 'multi_select' ? value.map(label) : undefined;
  const idOf = name => to.options.find(option => option.label === name)?.id;
  if (labels && to.kind === 'multi_select') return labels.map(idOf);
  if (labels?.length === 1 && to.kind === 'select') return idOf(labels[0]);
  return undefined;
}

/**
 * A stored cell when its column changes kind or a relation its target, as Plus's changeProperty: a calculated kind keeps
 * no values, a relation that points at another database drops its links, and the rest move when the new kind takes them
 * (text, URL, email and phone among each other, a number or a checkbox written as text, a date-only day, a select's label;
 * labels into the new options of the same name). Anything else, links and files included, is refused (CONFLICT,
 * property_conversion, as Plus answers) so that nothing is lost unseen. null = the cell is dropped.
 */
export function convertCell(from, to, value) {
  if (calculated(to.kind)) return null;
  if (from.kind === 'relation' && to.kind === 'relation' && from.databaseId !== to.databaseId) return null;
  // A removed option leaves the cells that held it, as Plus's changeOptions: a select becomes empty, a multi-select keeps
  // its other tags (none left = empty)
  if (from.kind === to.kind && to.kind === 'select') return to.options.some(option => option.id === value) ? value : null;
  if (from.kind === to.kind && to.kind === 'multi_select') {
    const kept = to.options.map(option => option.id).filter(id => value.includes(id));
    return kept.length ? kept : null;
  }
  if (from.kind === to.kind) return value;
  const next = converted(from, to, value);
  if (next != null) {
    try { return cellValue(to, next); } catch (error) { if (!(error instanceof WorkspaceError)) throw error; }
  }
  throw new WorkspaceError('CONFLICT', 'property_conversion: ' + from.id + ' holds a value that cannot become ' + to.kind);
}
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

/**
 * Merges one view's saved settings with the settings a client sent. A key the client did not send keeps its previous
 * value, so an old client does not erase settings it does not know; null removes a key the client explicitly cleared.
 * undefined is treated as absent (it cannot cross JSON).
 */
export function mergeViewSettings(previous = {}, incoming = {}) {
  requireValue(isObject(previous) && isObject(incoming), 'Invalid view settings');
  const merged = { ...previous };
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  return merged;
}

const FILTER_LIMIT = 20;
const SORT_LIMIT = 8;
const COLUMN_LIMIT = 100;

function settingsField(properties, id) {
  const property = id === 'title' ? title : properties.find(item => item?.id === id);
  requireValue(property, 'Unknown property: ' + id);
  return property;
}

// The type a column filters as. Plus marks a formula's checked result as type, the local store as resultType;
// a rollup's type follows its operation, and the legacy reference is a list of row ids.
function settingsType(property, typeOf) {
  if (typeOf) return typeOf(property.id, property);
  if (property.kind === 'formula') return property.resultType ?? property.type ?? 'text';
  if (property.kind === 'rollup') return rollupType(property.operation);
  if (property.kind === 'reference') return 'list';
  return simpleTypes.get(property.kind);
}

/** Whether a column can hang sub-items: a legacy reference, or a relation whose target is this database. */
function selfReference(property, databaseId) {
  return property.kind === 'reference' || (property.kind === 'relation'
    && (property.databaseId ?? property.targetDatabaseId) === databaseId);
}

/**
 * Validates and normalizes the settings of one view against the database's columns. Unknown keys pass through:
 * a newer client can save a setting this package does not know yet, while the merge above keeps it when an older
 * client saves the view. The known keys follow the shared contract: filters and sorts, visible columns and widths,
 * the title column's name, the board / calendar column, groupBy (a real column other than the title), subItems
 * (a reference or a relation to the database itself), and conversation.
 *
 * properties are the database's columns (without the title). Options accept the view's kind for the board / calendar
 * check and a typeOf(propertyId, property) callback for a host that checks formulas while it validates.
 */
export function normalizeViewSettings(settings, properties, { databaseId, kind, typeOf } = {}) {
  requireValue(isObject(settings), 'Invalid view settings');
  requireValue(Array.isArray(properties), 'Invalid database properties');
  const known = id => settingsField(properties, id);
  const {
    columns, columnWidths, titleName, filters = [], sorts = [], propertyId, groupBy, subItems, conversation,
    ...rest
  } = settings;
  requireValue(Array.isArray(filters) && filters.length <= FILTER_LIMIT && Array.isArray(sorts) && sorts.length <= SORT_LIMIT,
    'Invalid filters or sorts');
  const result = {
    ...rest,
    filters: filters.map(entry => {
      requireValue(isObject(entry), 'Invalid filter');
      const { propertyId, op, value } = entry;
      const property = known(propertyId);
      const type = settingsType(property, typeOf);
      if (['empty', 'not_empty'].includes(op)) return { propertyId, op };
      requireValue(['eq', 'ne'].includes(op) || (['lt', 'lte', 'gt', 'gte'].includes(op) && ['number', 'text', 'date'].includes(type))
        || (op === 'contains' && ['text', 'list'].includes(type)), 'Invalid filter operator');
      return { propertyId, op, value: filterValue(property, type, op, value) };
    }),
    sorts: sorts.map(entry => {
      requireValue(isObject(entry) && ['asc', 'desc'].includes(entry.direction), 'Invalid sort');
      known(entry.propertyId);
      return { propertyId: entry.propertyId, direction: entry.direction };
    }),
  };
  if (columns !== undefined) {
    requireValue(Array.isArray(columns) && columns.length <= COLUMN_LIMIT && unique(columns), 'Invalid visible columns');
    result.columns = columns.map(id => known(id).id);
  }
  if (columnWidths !== undefined) {
    requireValue(isObject(columnWidths), 'Invalid column widths');
    result.columnWidths = Object.fromEntries(Object.entries(columnWidths).map(([id, width]) => {
      known(id);
      requireValue(Number.isSafeInteger(width) && width >= 48 && width <= 1200, 'Invalid column width');
      return [id, width];
    }));
  }
  if (titleName !== undefined) {
    requireValue(isText(titleName) && titleName.trim().length > 0, 'Invalid title column name');
    result.titleName = titleName.trim();
  }
  if (propertyId !== undefined || kind === 'board' || kind === 'calendar') {
    const property = known(propertyId);
    if (kind === 'board' || kind === 'calendar') {
      requireValue(kind === 'board' ? property.kind === 'select' : settingsType(property, typeOf) === 'date',
        'Invalid board or calendar column');
    }
    result.propertyId = property.id;
  }
  if (groupBy !== undefined) {
    requireValue(typeof groupBy === 'string' && groupBy !== 'title', 'Invalid group-by column');
    result.groupBy = known(groupBy).id;
  }
  // Sub-items nest rows under the row a reference or a relation of the database to itself points at
  if (subItems !== undefined) {
    requireValue(typeof subItems === 'string' && subItems !== 'title', 'Invalid sub-items column');
    const property = known(subItems);
    requireValue(selfReference(property, databaseId), 'Invalid sub-items column');
    result.subItems = property.id;
  }
  if (conversation !== undefined) {
    requireValue(typeof conversation === 'boolean', 'Invalid conversation setting');
    result.conversation = conversation;
  }
  return result;
}

export function normalizeView(database, view, describe) {
  requireValue(isObject(view) && isId(view.id) && isText(view.name) && viewKinds.includes(view.kind), 'Invalid view');
  const { id, name, kind, settings = {} } = view;
  return { id, name, kind, settings: normalizeViewSettings(settings, database.properties, {
    databaseId: database.id, kind, typeOf: propertyId => describe(database, propertyId).type,
  }) };
}

// A file cell lists attachments of the row's own page; getAttachment checks that when the caller knows the row.
export function validateCells(database, cells, getRow, { rowId, getAttachment } = {}) {
  requireValue(isObject(cells), 'Invalid row cells');
  return Object.fromEntries(Object.entries(cells).flatMap(([id, raw]) => {
    const property = known(database, id);
    requireValue(id !== 'title' && !calculated(property.kind), 'Read-only property: ' + id);
    const value = cellValue(property, raw);
    if (property.kind === 'relation' && value !== null) {
      requireValue(!property.unavailable || !value.length, 'Relation target is unavailable');
      requireValue(value.every(rowId => getRow(rowId)?.databaseId === property.databaseId), 'Invalid related row');
    }
    if (property.kind === 'file' && value !== null && getAttachment) {
      requireValue(value.every(attachmentId => getAttachment(attachmentId)?.pageId === rowId), 'Invalid file for this row');
    }
    // A multi-select with every option removed is an empty cell, as in Plus (not an empty list that differs from a cleared one)
    return value === null || (property.kind === 'multi_select' && !value.length) ? [] : [[id, value]];
  }));
}

/**
 * One rollup over the values the related rows hold in the target column (null for an empty cell). A sum of nothing is
 * 0; an average, median, minimum, maximum, range, earliest or latest of nothing, and a percentage of no rows, is null.
 * Percentages are fractions (0.25 for a quarter), as a formula's numbers are.
 */
export function rollup(operation, values) {
  const filled = values.filter(value => !empty(value));
  const fraction = count => values.length ? count / values.length : null;
  const numbers = filled.filter(value => typeof value === 'number').sort((a, b) => a - b);
  const dates = filled.filter(value => value?.instant || value?.date).sort((a, b) => dateNumber(a) - dateNumber(b));
  switch (operation) {
    case 'count': return values.length;
    case 'count_values': return filled.reduce((total, value) => total + (Array.isArray(value) ? value.length : 1), 0);
    case 'count_unique': return new Set(filled.flatMap(value => Array.isArray(value) ? value.map(item => JSON.stringify(item))
      : [JSON.stringify(value?.instant || value?.date ? dateNumber(value) : value)])).size;
    case 'count_empty': return values.length - filled.length;
    case 'count_not_empty': return filled.length;
    case 'percent_empty': return fraction(values.length - filled.length);
    case 'percent_not_empty': return fraction(filled.length);
    case 'sum': return numbers.reduce((total, value) => total + value, 0);
    case 'average': return numbers.length ? numbers.reduce((total, value) => total + value, 0) / numbers.length : null;
    case 'median': {
      if (!numbers.length) return null;
      const middle = numbers.length >> 1;
      return numbers.length % 2 ? numbers[middle] : (numbers[middle - 1] + numbers[middle]) / 2;
    }
    case 'min': return numbers.length ? numbers[0] : null;
    case 'max': return numbers.length ? numbers.at(-1) : null;
    case 'range': return numbers.length ? numbers.at(-1) - numbers[0] : null;
    case 'earliest': return dates[0] ?? null;
    case 'latest': return dates.at(-1) ?? null;
    case 'checked': return values.filter(value => value === true).length;
    case 'unchecked': return values.filter(value => value !== true).length;
    case 'percent_checked': return fraction(values.filter(value => value === true).length);
    case 'percent_unchecked': return fraction(values.filter(value => value !== true).length);
  }
  throw new WorkspaceError('INVALID', 'Unknown rollup operation');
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
    if (property.kind === 'created_by' || property.kind === 'updated_by') {
      return (property.kind === 'created_by' ? row.createdBy : row.updatedBy) ?? null;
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
        const targetDatabase = getDatabase(relation.databaseId);
        const values = [];
        for (const targetId of related ?? []) {
          spend();
          const item = read(targetDatabase, getRow(targetId), property.propertyId, depth + 1);
          if (item === hidden) { value = hidden; break; }
          values.push(item);
        }
        if (value !== hidden) {
          value = rollup(property.operation, values);
          requireValue(value === null || typeof value === 'object' || Number.isFinite(value), 'Rollup did not yield a finite number', 'FORMULA_VALUE');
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

// The order of text, as Notion sorts it: kana by reading with katakana beside hiragana, kanji after kana, full-width and
// half-width forms together, numbers by their value (2 before 10).
const textOrder = new Intl.Collator('ja', { numeric: true });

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
  // The lanes and the parent of each row are read even from a column the view hides
  const shown = [...new Set([...columns, ...[groupBy, view.settings.subItems].filter(id => id && id !== 'title')])];
  const candidates = rows.filter(row => conditions.every(([property, filter]) => matches(property, cell(row, property.id).value, filter)));
  candidates.sort((a, b) => {
    for (const [property, direction] of order) {
      const leftValue = cell(a, property.id).value;
      const rightValue = cell(b, property.id).value;
      const left = orderValue(property, leftValue, true);
      const right = orderValue(property, rightValue, true);
      if (left === right) continue;
      if (left == null) return 1;
      if (right == null) return -1;
      // A text sorts in the natural Japanese order (Plus sorts with the same order, its plus.natural_ja collation); the
      // values it calls equal (さくら and サクラ) go on to the next sort and keep the row order.
      const text = typeof left === 'string' && typeof right === 'string' && left === leftValue && right === rightValue;
      const compared = text ? textOrder.compare(left, right) : left < right ? -1 : 1;
      if (compared === 0) continue;
      return compared * (direction === 'asc' ? 1 : -1);
    }
    return a.position - b.position || a.id.localeCompare(b.id);
  });
  const groups = new Map();
  const result = candidates.slice(offset, offset + limit).map(row => {
    const values = Object.fromEntries(shown.map(id => [id, cell(row, id)]));
    // A board's columns follow its column setting; its groupBy makes lanes, which the screen draws from the rows
    const groupProperty = view.kind === 'board' ? propertyId : groupBy;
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
