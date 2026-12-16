import { filterNames, type FilterOperator } from './model';

/**
 * The words of one filter chip above a view: the column, the operator (left out for "equals", which reads "name: value")
 * and the value. `text` is the whole chip as plain text (for the accessible name); the value is drawn bold by the chip.
 */
export type FilterChipText = { name: string; separator: string; operator: string; value: string; text: string };

export function filterChipText(name: string, op: FilterOperator, value: string): FilterChipText {
  if (op === 'empty' || op === 'not_empty') {
    return { name, separator: ' ', operator: filterNames[op], value: '', text: `${name} ${filterNames[op]}` };
  }
  if (op === 'eq') return { name, separator: ': ', operator: '', value, text: `${name}: ${value}` };
  return { name, separator: ' ', operator: filterNames[op], value, text: `${name} ${filterNames[op]} ${value}` };
}
