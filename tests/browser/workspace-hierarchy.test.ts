import { expect, test } from 'vitest';
import { buildTree, flatten, progressOf, selfRelations, statusField, subItemsField } from '../../web/ui/workspace-pages/database/hierarchy';
import type { Database, Property, View, ViewRow } from '../../web/ui/workspace-pages/database/model';

// The sub-items of a database view: which column nests the rows, how the rows nest, and how many children are done.

const status: Property & { kind: 'select' } = { id: 'status', name: '状態', kind: 'select',
  options: [{ id: 'todo', label: '未着手' }, { id: 'doing', label: '進行中', color: 'blue' }, { id: 'done', label: '完了', color: 'green' }] };
const parent = { id: 'parent', name: '親アイテム', kind: 'relation', databaseId: 'db', multiple: false } as Property;
const other = { id: 'other', name: '別の表', kind: 'relation', databaseId: 'elsewhere', multiple: true } as Property;
const database: Database = { id: 'db', revision: 1, properties: [status, parent, other], views: [] };
const view = (settings: View['settings'] = { filters: [], sorts: [] }): View => ({ id: 'v', name: '表', kind: 'table', settings });
const row = (id: string, up?: string, state?: string): ViewRow => ({ id, title: id, position: 0, version: 1,
  values: { parent: { value: up ? [up] : null }, ...(state && { status: { value: state } }) } });
const ids = (nodes: ReturnType<typeof flatten>) => nodes.map(node => `${'-'.repeat(node.level)}${node.row.id}`);

test('only a relation of the database to itself can nest its rows', () => {
  expect(selfRelations(database).map(property => property.id)).toEqual(['parent']);
  expect(subItemsField({ database, view: view({ filters: [], sorts: [], subItems: 'parent' }) })?.id).toBe('parent');
  expect(subItemsField({ database, view: view({ filters: [], sorts: [], subItems: 'other' }) })).toBeUndefined();
  expect(subItemsField({ database, view: view() })).toBeUndefined();
});

test('rows nest under their parents in the view order, and a row whose parent is not shown stays at the top', () => {
  const tree = buildTree([row('a'), row('a1', 'a'), row('b'), row('a2', 'a'), row('a1x', 'a1'), row('orphan', 'filtered-out')], 'parent');
  expect(ids(flatten(tree))).toEqual(['a', '-a1', '--a1x', '-a2', 'b', 'orphan']);
  expect(ids(flatten(tree, new Set(['a'])))).toEqual(['a', 'b', 'orphan']);
});

test('a cycle of parents is broken where it is met, and every row is still drawn once', () => {
  const tree = buildTree([row('x', 'y'), row('y', 'x'), row('self', 'self')], 'parent');
  expect(ids(flatten(tree))).toEqual(['self', 'x', '-y']);
});

test('progress counts the done children by the status column, else only how many there are', () => {
  expect(statusField(database, view())?.id).toBe('status');
  expect(progressOf([row('c1', 'p', 'done'), row('c2', 'p', 'doing'), row('c3', 'p', 'todo')], status))
    .toEqual({ done: 1, total: 3, counted: true });
  expect(progressOf([row('c1', 'p'), row('c2', 'p')], status)).toEqual({ done: 0, total: 2, counted: false });
  expect(progressOf([row('c1', 'p', 'done')])).toEqual({ done: 0, total: 1, counted: false });
});
