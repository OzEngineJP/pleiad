import { expect, test } from 'vitest';
import { createHistory, fit, formatUndo, invert, textChange, IDLE_MS } from '../../web/ui/workspace-pages/editor/history';
import type { Block, Edit } from '../../web/ui/workspace-pages/model';

const field = { blockId: 'a', path: [], segment: 0 };
const paragraph = (blockId: string, value: string, marks?: { type: string }[]): Block =>
  ({ type: 'paragraph', attrs: { blockId }, content: [{ type: 'text', text: value, ...(marks && { marks }) }] });

/** Types `steps` one after another (each is the whole text after one input), 50 ms apart, and returns the history */
function typed(start: string, steps: string[], gap = 50) {
  const history = createHistory();
  let before = start;
  let now = 1000;
  for (const after of steps) {
    history.text(field, before, after, now);
    before = after;
    now += gap;
  }
  return history;
}

/** What Ctrl+Z does to the field's text, one entry at a time */
function undoAll(history: ReturnType<typeof createHistory>, text: string) {
  const states = [text];
  for (let entry = history.pop('undo'); entry; entry = history.pop('undo')) {
    for (const op of [...entry.ops].reverse()) {
      if (op.kind !== 'text') continue;
      expect(text.slice(op.at, op.at + op.inserted.length)).toBe(op.inserted);
      text = text.slice(0, op.at) + op.removed + text.slice(op.at + op.inserted.length);
    }
    states.push(text);
  }
  return states;
}

test('typing a word letter by letter is one step; the next word is another', () => {
  const history = typed('', ['h', 'he', 'hel', 'hell', 'hello', 'hello ', 'hello w', 'hello wo', 'hello wor', 'hello worl', 'hello world']);
  expect(undoAll(history, 'hello world')).toEqual(['hello world', 'hello ', '']);
});

test('a pause longer than the idle time ends the run', () => {
  const history = createHistory();
  history.text(field, '', 'a', 1000);
  history.text(field, 'a', 'ab', 1000 + IDLE_MS - 1);
  history.text(field, 'ab', 'abc', 1000 + IDLE_MS * 3);
  expect(undoAll(history, 'abc')).toEqual(['abc', 'ab', '']);
});

test('a run of Backspace and a run of Delete are each one step', () => {
  const back = typed('hello', ['hell', 'hel', 'he']);
  expect(undoAll(back, 'he')).toEqual(['he', 'hello']);
  const forward = typed('hello', ['ello', 'llo', 'lo']);
  expect(undoAll(forward, 'lo')).toEqual(['lo', 'hello']);
});

test('typing after a deletion, a paste (solo) and another field are steps of their own', () => {
  const history = createHistory();
  history.text(field, 'abc', 'ab', 1000);
  history.text(field, 'ab', 'abx', 1050);
  history.text(field, 'abx', 'abxPASTE', 1100, true);
  history.text(field, 'abxPASTE', 'abxPASTEy', 1150);
  history.text({ ...field, blockId: 'b' }, '', 'z', 1200);
  expect(history.canUndo()).toBe(true);
  let steps = 0;
  while (history.pop('undo')) steps++;
  expect(steps).toBe(5);
});

test('a new change clears what could be done again, and settled entries are not folded into', () => {
  const history = createHistory();
  history.text(field, '', 'a', 1000);
  const entry = history.pop('undo')!;
  history.settle(entry, 'undo');
  expect(history.canRedo()).toBe(true);
  history.text(field, '', 'b', 1010);
  expect(history.canRedo()).toBe(false);
  history.text(field, 'b', 'bc', 1020);
  expect(history.pop('undo')?.ops).toHaveLength(1);
  expect(history.canUndo()).toBe(false);
});

test('textChange reports the characters that went in and came out, and nothing when the text is the same', () => {
  expect(textChange(field, 'abcd', 'abXd')).toMatchObject({ at: 2, removed: 'c', inserted: 'X' });
  expect(textChange(field, 'same', 'same')).toBeUndefined();
});

test('keyed page edits in a row (typing in a table cell) are one step, with the first undo and the last redo', () => {
  const history = createHistory();
  const edit = (value: string): Edit => ({ type: 'attributes', blockId: 'a', attributes: { language: value } });
  history.edits([{ kind: 'edits', undo: [edit('')], redo: [edit('j')] }], 1000, 'k');
  history.edits([{ kind: 'edits', undo: [edit('j')], redo: [edit('js')] }], 1100, 'k');
  const entry = history.pop('undo')!;
  expect(entry.ops[0]).toMatchObject({ undo: [edit('')], redo: [edit('js')] });
  expect(history.canUndo()).toBe(false);
});

test('invert takes back insert, delete, move and attributes, in the order that puts the page back', () => {
  const blocks = [paragraph('a', 'one'), paragraph('b', 'two'), paragraph('c', 'three')];
  const edits: Edit[] = [
    { type: 'delete', blockId: 'a' },
    { type: 'move', blockId: 'c', at: 0 },
    { type: 'attributes', blockId: 'b', attributes: { level: 2, fresh: 'x' } as never },
    { type: 'insert', block: paragraph('d', 'four'), at: 1 },
  ];
  const undo = invert(blocks, edits)!;
  expect(undo.map(edit => edit.type)).toEqual(['delete', 'attributes', 'move', 'insert']);
  expect(undo[1]).toMatchObject({ blockId: 'b', attributes: { level: null, fresh: null } });
  expect(undo[2]).toMatchObject({ blockId: 'c', at: 1 });
  expect(undo[3]).toMatchObject({ at: 0, block: { attrs: { blockId: 'a' } } });
});

test('invert gives up on what it cannot take back exactly (a text edit, a block without an id)', () => {
  expect(invert([paragraph('a', 'x')], [{ type: 'text', blockId: 'a', path: [], segment: 0, at: 0, remove: 0, insert: 'y' }])).toBeUndefined();
  expect(invert([], [{ type: 'insert', block: { type: 'paragraph' } as Block, at: 0 }])).toBeUndefined();
});

test('fit keeps edits that still make sense, moves their places into range, and drops all when the page has moved on', () => {
  const blocks = [paragraph('a', 'one'), paragraph('b', 'two')];
  expect(fit(blocks, [{ type: 'delete', blockId: 'a' }])).toHaveLength(1);
  expect(fit(blocks, [{ type: 'delete', blockId: 'gone' }])).toEqual([]);
  expect(fit(blocks, [{ type: 'insert', block: paragraph('a', 'again'), at: 1 }])).toEqual([]);
  expect(fit(blocks, [{ type: 'insert', block: paragraph('n', 'new'), at: 9 }])).toMatchObject([{ at: 2 }]);
  expect(fit(blocks, [{ type: 'move', blockId: 'a', at: 5 }])).toMatchObject([{ at: 1 }]);
  expect(fit(blocks, [{ type: 'format', blockId: 'a', path: [], segment: 0, at: 1, length: 9, mark: 'bold', attrs: {} }])).toEqual([]);
});

test('formatUndo turns the mark off over the range, then back on where it was already there', () => {
  const block: Block = { type: 'paragraph', attrs: { blockId: 'a' }, content: [
    { type: 'text', text: 'ab', marks: [{ type: 'bold' }] }, { type: 'text', text: 'cd' }, { type: 'text', text: 'ef', marks: [{ type: 'strong' }] }] };
  const undo = formatUndo([block], [{ blockId: 'a', path: [], segment: 0, from: 1, to: 6 }], 'bold');
  expect(undo).toMatchObject([
    { type: 'format', at: 1, length: 5, mark: 'bold', attrs: null },
    { type: 'format', at: 1, length: 1, mark: 'bold', attrs: {} },
    { type: 'format', at: 4, length: 2, mark: 'bold', attrs: {} },
  ]);
});
