import type { Database, Property, View, ViewData, ViewRow } from './model';

/** A row with the rows nested under it (sub-items), as the table and the list draw them */
export type TreeNode = { row: ViewRow; level: number; children: TreeNode[] };
export type Progress = { done: number; total: number; counted: boolean };

/** The relation columns of a database that point at the database itself: the ones that can be the sub-items setting */
export const selfRelations = (database: Database) =>
  database.properties.filter((property): property is Property & { kind: 'relation' } =>
    property.kind === 'relation' && property.databaseId === database.id);

/** The column a view nests its rows by (its sub-items setting), when it still names a relation of the database to itself */
export function subItemsField(data: Pick<ViewData, 'database' | 'view'>) {
  const id = data.view.settings.subItems;
  return id ? selfRelations(data.database).find(property => property.id === id) : undefined;
}

/** The parent a row names in the sub-items column (the first related row) */
export function parentOf(row: ViewRow, propertyId: string) {
  const value = row.values[propertyId]?.value;
  return Array.isArray(value) && typeof value[0] === 'string' ? value[0] : undefined;
}

/**
 * Nests the rows under their parents, keeping the view's order. A row whose parent is not among the rows (filtered out,
 * deleted, or on another page of the view) stays at the top level, and a cycle of parents is broken where it is met.
 */
export function buildTree(rows: ViewRow[], propertyId: string): TreeNode[] {
  const byId = new Map(rows.map(row => [row.id, row]));
  const kids = new Map<string, ViewRow[]>();
  const roots: ViewRow[] = [];
  for (const row of rows) {
    const parent = parentOf(row, propertyId);
    if (parent && parent !== row.id && byId.has(parent)) {
      if (!kids.has(parent)) kids.set(parent, []);
      kids.get(parent)!.push(row);
    } else roots.push(row);
  }
  const visited = new Set<string>();
  const grow = (row: ViewRow, level: number): TreeNode => {
    visited.add(row.id);
    const children = (kids.get(row.id) ?? []).filter(child => !visited.has(child.id)).map(child => grow(child, level + 1));
    return { row, level, children };
  };
  const tree = roots.map(row => grow(row, 0));
  // Rows only reachable through a cycle (A's parent is B and B's parent is A) have no root: the first one met becomes one
  for (const row of rows) if (!visited.has(row.id)) tree.push(grow(row, 0));
  return tree;
}

/** The rows of a tree in the order they are drawn, skipping the children of the closed rows */
export function flatten(tree: TreeNode[], closed: ReadonlySet<string> = new Set()): TreeNode[] {
  return tree.flatMap(node => [node, ...(closed.has(node.row.id) ? [] : flatten(node.children, closed))]);
}

const doneLabel = /^(done|complete(d)?|closed|finished|resolved|完了|済み?|終了|対応済み?|クローズ)$/i;

/** The select column that says whether a row is done: the board's column, else a select named like a status */
export function statusField(database: Database, view: View) {
  const selects = database.properties.filter((property): property is Property & { kind: 'select' } => property.kind === 'select');
  return selects.find(property => property.id === view.settings.propertyId)
    ?? selects.find(property => /status|ステータス|状態|進捗/i.test(property.name))
    ?? selects.find(property => property.options.some(option => option.color === 'green' || doneLabel.test(option.label.trim())));
}

/** Whether an option of a status column means done: a green option, or one named like done */
export const isDoneOption = (option: { label: string; color?: string }) =>
  option.color === 'green' || doneLabel.test(option.label.trim());

/**
 * How many of the direct children are done. Without a status column among the row's values, only the children are
 * counted (counted: false), and the screen shows their number alone.
 */
export function progressOf(children: ViewRow[], status?: Property & { kind: 'select' }): Progress {
  if (!status || !children.every(row => status.id in row.values)) return { done: 0, total: children.length, counted: false };
  const done = children.filter(row => {
    const value = row.values[status.id]?.value;
    const option = status.options.find(item => item.id === value);
    return option ? isDoneOption(option) : false;
  }).length;
  return { done, total: children.length, counted: true };
}
