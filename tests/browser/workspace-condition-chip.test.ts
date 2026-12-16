import { expect, test } from 'vitest';
import { filterChipText } from '../../web/ui/workspace-pages/database/conditions';
import { filterNames } from '../../web/ui/workspace-pages/database/model';

// The chip above a view must keep the kind of the condition: "is not" and "less than" must not read like "equals".

test('equals reads "name: value"', () => {
  expect(filterChipText('状態', 'eq', '進行中')).toEqual({ name: '状態', separator: ': ', operator: '', value: '進行中', text: '状態: 進行中' });
});

test('every other comparison keeps its operator between the name and the value', () => {
  expect(filterChipText('状態', 'ne', '進行中').text).toBe(`状態 ${filterNames.ne} 進行中`);
  expect(filterChipText('期限', 'lt', '2026-12-20').text).toBe(`期限 ${filterNames.lt} 2026-12-20`);
  expect(filterChipText('名前', 'contains', 'A')).toMatchObject({ separator: ' ', operator: filterNames.contains, value: 'A' });
});

test('empty and not-empty have no value', () => {
  expect(filterChipText('期限', 'empty', '')).toEqual({ name: '期限', separator: ' ', operator: filterNames.empty, value: '', text: `期限 ${filterNames.empty}` });
  expect(filterChipText('期限', 'not_empty', '').text).toBe(`期限 ${filterNames.not_empty}`);
});

test('the five kinds read differently from each other', () => {
  const texts = (['eq', 'ne', 'lt', 'contains', 'empty'] as const).map(op => filterChipText('列', op, 'x').text);
  expect(new Set(texts).size).toBe(5);
});
