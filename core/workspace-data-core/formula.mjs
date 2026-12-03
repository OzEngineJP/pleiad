import { isObject, isText, requireValue, WorkspaceError } from './validation.mjs';

export const FORMULA_LIMITS = Object.freeze({ sourceLength: 4096, depth: 32, steps: 10000, textLength: 65536 });
const formulaError = (code, message) => { throw new WorkspaceError(code, message); };
const assertFormula = (valid, message) => requireValue(valid, message, 'FORMULA_TYPE');
const precedence = new Map([['||', 1], ['&&', 2], ['==', 3], ['!=', 3], ['<', 4], ['<=', 4], ['>', 4], ['>=', 4],
  ['+', 5], ['-', 5], ['*', 6], ['/', 6], ['%', 6]]);
const lexer = /\s*(?:("(?:[^"\\\r\n]|\\.)*")|(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([A-Za-z_]\w*)|(==|!=|<=|>=|&&|\|\||[()+\-*/%,<>!]))/y;
const operatorAliases = new Map([['and', '&&'], ['or', '||'], ['not', '!']]);

export function parseFormula(source, propertyId, limits = FORMULA_LIMITS) {
  requireValue(isText(source) && source.length <= limits.sourceLength, 'Invalid formula length', 'FORMULA_SYNTAX');
  const pattern = new RegExp(lexer);
  const tokens = [];
  while (pattern.lastIndex < source.length) {
    const offset = pattern.lastIndex;
    if (!source.slice(offset).trim()) break;
    const match = pattern.exec(source);
    if (!match) formulaError('FORMULA_SYNTAX', 'Unexpected token at ' + offset);
    const [, string, number, name, symbol] = match;
    if (string) {
      try { tokens.push({ op: 'literal', value: JSON.parse(string) }); }
      catch { formulaError('FORMULA_SYNTAX', 'Invalid string at ' + offset); }
    } else if (number) tokens.push({ op: 'literal', value: Number(number) });
    else if (name === 'true' || name === 'false' || name === 'null') tokens.push({ op: 'literal', value: JSON.parse(name) });
    else tokens.push(symbol ?? operatorAliases.get(name) ?? name);
  }
  let index = 0;
  const peek = () => tokens[index];
  function expect(token) {
    if (tokens[index++] !== token) formulaError('FORMULA_SYNTAX', 'Expected ' + token);
  }
  function expression(minimum = 1, depth = 0) {
    requireValue(depth < limits.depth, 'Formula nesting is too deep', 'FORMULA_LIMIT');
    const token = tokens[index++];
    let left;
    if (token?.op === 'literal') left = token;
    else if (token === '(') {
      left = expression(1, depth + 1);
      expect(')');
    } else if (token === '-' || token === '!') {
      left = { op: token === '-' ? 'negate' : '!', args: [expression(7, depth + 1)] };
    } else if (typeof token === 'string' && /^[a-zA-Z_]/.test(token)) {
      expect('(');
      const args = [];
      if (peek() !== ')') {
        args.push(expression(1, depth + 1));
        while (peek() === ',') { index++; args.push(expression(1, depth + 1)); }
      }
      expect(')');
      if (token === 'prop') {
        const input = args[0];
        assertFormula(args.length === 1 && input?.op === 'literal' && typeof input.value === 'string', 'prop() expects a column name or ID');
        const id = propertyId(input.value);
        assertFormula(typeof id === 'string', 'Unknown or ambiguous property: ' + input.value);
        left = { op: 'prop', id };
      } else left = { op: token, args };
    } else formulaError('FORMULA_SYNTAX', 'Expected a literal, function or expression');
    while ((precedence.get(peek()) ?? 0) >= minimum) {
      const op = tokens[index++];
      left = { op, args: [left, expression(precedence.get(op) + 1, depth + 1)] };
    }
    return left;
  }
  const ast = expression();
  if (index !== tokens.length) formulaError('FORMULA_SYNTAX', 'Unexpected trailing token');
  return { version: 1, ast };
}

const functions = new Map(Object.entries({
  '-': [['number', 'number'], 'number', (a, b) => a - b],
  '*': [['number', 'number'], 'number', (a, b) => a * b],
  '/': [['number', 'number'], 'number', (a, b) => a / b],
  '%': [['number', 'number'], 'number', (a, b) => a % b],
  negate: [['number'], 'number', a => -a],
  '!': [['boolean'], 'boolean', a => !a],
  '&&': [['boolean', 'boolean'], 'boolean', (a, b) => a && b],
  '||': [['boolean', 'boolean'], 'boolean', (a, b) => a || b],
  abs: [['number'], 'number', Math.abs],
  ceil: [['number'], 'number', Math.ceil],
  floor: [['number'], 'number', Math.floor],
  min: [['number', 'number'], 'number', Math.min],
  max: [['number', 'number'], 'number', Math.max],
  round: [['number', 'number?'], 'number', (value, places = 0) => {
    assertFormula(Number.isInteger(places) && Math.abs(places) <= 15, 'round() expects an integer precision between -15 and 15');
    const factor = 10 ** places;
    return Math.sign(value) * Math.round(Math.abs(value) * factor) / factor;
  }],
  upper: [['text'], 'text', a => a.toUpperCase()],
  lower: [['text'], 'text', a => a.toLowerCase()],
  trim: [['text'], 'text', a => a.trim()],
  contains: [['text', 'text'], 'boolean', (a, b) => a.includes(b)],
  substring: [['text', 'number', 'number?'], 'text', (a, lo, hi) => a.slice(lo, hi)],
  length: [['text|list'], 'number', a => a.length],
  empty: [['any'], 'boolean', a => a === null || a === '' || a === 0 || (Array.isArray(a) && a.length === 0)],
  format: [['number|text|boolean|date'], 'text', a => a?.date ?? a?.instant ?? String(a)],
  toNumber: [['text|boolean|number'], 'number', a => {
    if (typeof a === 'string' && !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/i.test(a.trim())) return NaN;
    return Number(a);
  }],
  parseDate: [['text'], 'date', a => readDate({ date: a })],
  now: [[], 'date', () => {}],
  today: [[], 'date', () => {}],
  dateAdd: [['date', 'number', 'text'], 'date', (date, n, unit) => changeDate(date, n, unit)],
  dateSubtract: [['date', 'number', 'text'], 'date', (date, n, unit) => changeDate(date, -n, unit)],
  dateBetween: [['date', 'date', 'text'], 'number', (a, b, unit) => Math.trunc((dateNumber(a) - dateNumber(b)) / milliseconds(unit))],
}));

export function readDate(value) {
  assertFormula(isObject(value), 'Invalid date');
  const day = value.date ?? (typeof value.instant === 'string' ? value.instant.slice(0, 10) : undefined);
  assertFormula(typeof day === 'string' && /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(day)
    && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day, 'Invalid date');
  if (value.date !== undefined) {
    assertFormula(Object.keys(value).length === 1, 'Invalid date');
    return { date: day };
  }
  assertFormula(typeof value.instant === 'string' && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(value.instant)
    && Number.isFinite(Date.parse(value.instant)) && typeof value.timeZone === 'string' && Object.keys(value).length === 2, 'Invalid date');
  try { return { instant: new Date(value.instant).toISOString(), timeZone: new Intl.DateTimeFormat('en', { timeZone: value.timeZone }).resolvedOptions().timeZone }; }
  catch { formulaError('FORMULA_TYPE', 'Invalid date or time zone'); }
}

export const dateNumber = value => Date.parse(value.instant ?? value.date);
function milliseconds(unit) {
  const amount = new Map([['weeks', 604800000], ['days', 86400000], ['hours', 3600000], ['minutes', 60000]]).get(unit);
  if (!amount) formulaError('FORMULA_VALUE', 'Unsupported date unit: ' + unit);
  return amount;
}

function changeDate(date, n, unit) {
  requireValue(Number.isSafeInteger(n), 'Expected whole date units', 'FORMULA_VALUE');
  const result = new Date(dateNumber(date) + n * milliseconds(unit));
  requireValue(Number.isFinite(+result) && /^\d{4}-/.test(result.toISOString()), 'Date is out of range', 'FORMULA_VALUE');
  const instant = result.toISOString();
  return date.date && ['days', 'weeks'].includes(unit) ? readDate({ date: instant.slice(0, 10) })
    : readDate({ instant, timeZone: date.timeZone ?? 'UTC' });
}

const scalar = v => v?.instant || v?.date ? dateNumber(v) : v;
const compare = new Map(Object.entries({
  '==': (a, b) => a === b, '!=': (a, b) => a !== b, '<': (a, b) => a < b,
  '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b,
}));
const literalType = value => value === null ? 'null' : typeof value === 'string' ? 'text' : typeof value;
const compatible = (a, b) => a === b || a === 'null' || b === 'null';

export function compileFormula(formula, typeOf, limits = FORMULA_LIMITS) {
  assertFormula(formula?.version === 1, 'Unsupported formula version');
  const dependencies = new Set();
  let nodes = 0;
  function inspect(node, depth) {
    requireValue(depth < limits.depth && ++nodes <= limits.steps, 'Formula is too complex', 'FORMULA_LIMIT');
    assertFormula(isObject(node) && isText(node.op), 'Invalid formula expression');
    if (node.op === 'literal') {
      const type = literalType(node.value);
      assertFormula(['null', 'boolean', 'number', 'text'].includes(type) &&
        (type !== 'number' || Number.isFinite(node.value)) &&
        (type !== 'text' || node.value.length <= limits.sourceLength), 'Invalid formula literal');
      return type;
    }
    if (node.op === 'prop') {
      assertFormula(typeof node.id === 'string', 'Invalid property reference');
      const type = typeOf(node.id);
      assertFormula(type, 'Unknown property: ' + node.id);
      dependencies.add(node.id);
      return type;
    }
    assertFormula(Array.isArray(node.args), 'Invalid formula arguments');
    const types = node.args.map(arg => inspect(arg, depth + 1));
    if (node.op === 'if') {
      assertFormula(types.length === 3 && compatible('boolean', types[0]) && compatible(types[1], types[2]), 'if() expects a condition and matching branches');
      return types[1] === 'null' ? types[2] : types[1];
    }
    if (compare.has(node.op)) {
      assertFormula(types.length === 2 && compatible(...types) && !types.includes('list') &&
        (['==', '!='].includes(node.op) || types.every(t => ['null', 'number', 'text', 'date'].includes(t))), 'Incompatible comparison');
      return 'boolean';
    }
    if (node.op === '+') {
      assertFormula(types.length === 2 && compatible(...types) && types.every(t => ['null', 'text', 'number'].includes(t)), 'Expected two numbers or two strings');
      return types.includes('text') ? 'text' : 'number';
    }
    const definition = functions.get(node.op);
    assertFormula(definition, 'Unknown function: ' + node.op);
    const [parameters, type] = definition;
    assertFormula(types.length <= parameters.length && parameters.every((parameter, i) => {
      if (i >= types.length) return parameter.endsWith('?');
      return types[i] === 'null' || parameter === 'any' || parameter.replace(/\?$/, '').split('|').includes(types[i]);
    }), 'Wrong argument types for ' + node.op);
    return type;
  }
  return { type: inspect(formula.ast, 0), dependencies: [...dependencies] };
}

export function evaluateFormula(formula, read, spend, now, limits = FORMULA_LIMITS) {
  function evaluate(node) {
    spend();
    if (node.op === 'literal') return node.value;
    if (node.op === 'prop') return read(node.id);
    if (node.op === 'if') {
      const test = evaluate(node.args[0]);
      return test === null ? null : evaluate(node.args[test ? 1 : 2]);
    }
    if (node.op === 'now') return { instant: now, timeZone: 'UTC' };
    if (node.op === 'today') return { date: now.slice(0, 10) };
    if (node.op === '&&' || node.op === '||') {
      const left = evaluate(node.args[0]);
      if (left === null || left === (node.op === '||')) return left;
      return evaluate(node.args[1]);
    }
    const args = node.args.map(evaluate);
    const [a, b] = args;
    if (node.op === 'empty') return functions.get('empty')[2](a);
    if (args.includes(null)) return null;
    if (compare.has(node.op)) return compare.get(node.op)(scalar(a), scalar(b));
    const result = node.op === '+' ? a + b : functions.get(node.op)[2](...args);
    requireValue(typeof result !== 'number' || Number.isFinite(result), 'Calculation did not yield a finite number', 'FORMULA_VALUE');
    requireValue(typeof result !== 'string' || result.length <= limits.textLength, 'Calculated text is too long', 'FORMULA_LIMIT');
    return result;
  }
  return evaluate(formula.ast);
}
