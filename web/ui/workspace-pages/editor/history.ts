import { segments, textSplice, type Block, type Edit, type Segment } from '../model';

/**
 * The page body's own Ctrl+Z history.
 *
 * The browser's undo cannot be used: every field is repainted from the page (marks, others' edits, a saved reload), and a repaint
 * empties the browser's undo stack. So each change a person makes is written down here as the way to take it back and do it again:
 * - a text op: the characters typed / deleted at a place in one field (UTF-16 offsets, like the DOM and the page)
 * - an edits op: the page's own edits (insert / delete / move block, attributes, marks) to send to undo or redo it
 * One entry is one Ctrl+Z. Typing runs are folded into one entry (see `merge`), so Ctrl+Z goes back a word at a time, not a letter.
 */
export type TextOp = { kind: 'text'; target: Segment; at: number; removed: string; inserted: string; left: string; right: string };
export type EditsOp = { kind: 'edits'; undo: Edit[]; redo: Edit[]; keepIfWritten?: string[] };
export type Op = TextOp | EditsOp;
export type Entry = { ops: Op[]; time: number; key?: string; solo?: boolean };
export type Direction = 'undo' | 'redo';

/** A pause longer than this ends a typing run */
export const IDLE_MS = 1000;
const LIMIT = 200;

const sameTarget = (left: Segment, right: Segment) => left.blockId === right.blockId && left.segment === right.segment
  && left.path.join('.') === right.path.join('.');

/**
 * The typing / deleting run `head` with `op` (the field going `before` → `after`) added to it, or undefined when `op` is not a
 * continuation (the same field, next to each other, still within one word). Worked out on the text itself, not on `op.at`: where
 * a letter was typed or deleted among the same letters cannot be told from the two texts, and the result is the same either way.
 */
function continued(head: TextOp, op: TextOp, before: string, after: string): TextOp | undefined {
  if (op.removed === '' && head.removed === '') {
    // pure typing: a new word (a letter after a space) starts a new step, so Ctrl+Z goes back to the word before
    const place = head.at + head.inserted.length;
    if (op.inserted.length === 0 || op.inserted.length > 2 || /\s$/u.test(head.inserted) && /^\S/u.test(op.inserted)) return;
    // the characters on both sides come from the joined range, not from the latest diff: when the same letter repeats,
    // the whole-string diff puts the insert after it, so its right neighbour is not the run's
    return before.slice(0, place) + op.inserted + before.slice(place) === after
      ? { ...head, inserted: head.inserted + op.inserted, right: after.slice(place + op.inserted.length, place + op.inserted.length + 1) }
      : undefined;
  }
  if (op.inserted === '' && head.inserted === '' && op.removed.length > 0 && op.removed.length <= 2) {
    const length = op.removed.length;
    // Delete: the next characters
    if (before.slice(0, head.at) + before.slice(head.at + length) === after && before.length >= head.at + length) {
      return { ...head, removed: head.removed + before.slice(head.at, head.at + length), right: after.slice(head.at, head.at + 1) };
    }
    // Backspace: the ones before
    const start = head.at - length;
    if (start >= 0 && before.slice(0, start) + before.slice(head.at) === after) {
      return { ...head, at: start, removed: before.slice(start, head.at) + head.removed, left: start > 0 ? after.slice(start - 1, start) : '' };
    }
  }
  return undefined;
}

/** What changed in a field's text from `before` to `after` (undefined when nothing did) */
export function textChange(target: Segment, before: string, after: string): TextOp | undefined {
  if (before === after) return;
  const { at, remove, insert } = textSplice(before, after);
  return { kind: 'text', target: { blockId: target.blockId, path: target.path, segment: target.segment },
    at, removed: before.slice(at, at + remove), inserted: insert,
    // the characters on both sides of the change: where the same text is found again, it must have the same neighbours
    left: before.slice(at - 1, at), right: before.slice(at + remove, at + remove + 1) };
}

export function createHistory() {
  let undos: Entry[] = [];
  let redos: Entry[] = [];
  const add = (entry: Entry) => {
    redos = [];
    undos.push(entry);
    if (undos.length > LIMIT) undos = undos.slice(-LIMIT);
    return entry;
  };
  return {
    /** A person's change to a field's text: `before` → `after`. `solo`: never folded into the run before (paste, Enter, a menu's edit). */
    text(target: Segment, before: string, after: string, now: number, solo = false) {
      const op = textChange(target, before, after);
      if (!op) return;
      const last = undos.at(-1);
      const head = last?.ops[0];
      const merged = !solo && last && !last.solo && last.ops.length === 1 && head?.kind === 'text' && now - last.time <= IDLE_MS
        && sameTarget(head.target, target) ? continued(head, op, before, after) : undefined;
      if (last && merged) {
        redos = [];
        last.time = now;
        last.ops[0] = merged;
        return;
      }
      add({ ops: [op], time: now, ...(solo && { solo }) });
    },
    /** Page edits (blocks, attributes, marks). `key`: edits of the same kind in a row within a pause are folded into one (e.g. typing in a table cell). */
    edits(ops: Op[], now: number, key?: string) {
      const last = undos.at(-1);
      if (key && last?.key === key && now - last.time <= IDLE_MS && last.ops.length === 1 && ops.length === 1
        && last.ops[0].kind === 'edits' && ops[0].kind === 'edits') {
        redos = [];
        last.time = now;
        last.ops[0] = { ...last.ops[0], redo: ops[0].redo, ...(ops[0].keepIfWritten ? { keepIfWritten: ops[0].keepIfWritten } : {}) };
        return last;
      }
      return add({ ops, time: now, key });
    },
    /** Takes the newest entry off the stack the direction reads from; `settle` puts it on the other one once it is applied. */
    pop(direction: Direction) {
      return (direction === 'undo' ? undos : redos).pop();
    },
    settle(entry: Entry, direction: Direction) {
      // never folded into by later typing
      entry.time = -Infinity;
      (direction === 'undo' ? redos : undos).push(entry);
    },
    canUndo: () => undos.length > 0,
    canRedo: () => redos.length > 0,
    clear() { undos = []; redos = []; },
  };
}
export type History = ReturnType<typeof createHistory>;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const idOf = (block: Block) => block.attrs?.blockId;
const clamp = (value: number, max: number) => Math.max(0, Math.min(value, max));

/**
 * The edits that take `edits` back, worked out against the page they are made on. Undefined when one cannot be taken back exactly
 * (a kind this does not know, or a block without an id).
 */
export function invert(blocks: Block[], edits: Edit[]): Edit[] | undefined {
  const list = [...blocks];
  const undo: Edit[] = [];
  for (const edit of edits) {
    if (edit.type === 'insert') {
      const blockId = idOf(edit.block);
      if (!blockId) return;
      list.splice(clamp(edit.at ?? list.length, list.length), 0, edit.block);
      undo.unshift({ type: 'delete', blockId });
    } else if (edit.type === 'delete') {
      const index = list.findIndex(block => idOf(block) === edit.blockId);
      if (index < 0) continue;
      undo.unshift({ type: 'insert', block: clone(list[index]), at: index });
      list.splice(index, 1);
    } else if (edit.type === 'move') {
      const index = list.findIndex(block => idOf(block) === edit.blockId);
      if (index < 0) continue;
      undo.unshift({ type: 'move', blockId: edit.blockId, at: index });
      const [block] = list.splice(index, 1);
      list.splice(clamp(edit.at, list.length), 0, block);
    } else if (edit.type === 'attributes') {
      const index = list.findIndex(block => idOf(block) === edit.blockId);
      if (index < 0) continue;
      const attrs = { ...list[index].attrs } as Record<string, unknown>;
      const previous: Record<string, unknown> = {};
      for (const key of Object.keys(edit.attributes ?? {})) previous[key] = attrs[key] === undefined ? null : clone(attrs[key]);
      undo.unshift({ type: 'attributes', blockId: edit.blockId, attributes: previous as Block['attrs'] });
      for (const [key, value] of Object.entries(edit.attributes ?? {})) {
        if (value === null) delete attrs[key];
        else attrs[key] = value;
      }
      list[index] = { ...list[index], attrs: attrs as Block['attrs'] };
    } else return;
  }
  return undo;
}

/**
 * `edits` as they stand now: the same edits when the page still has what they are about (blocks to delete, move or change are there,
 * a block to put back is not), with places moved into range. Empty when the page has changed so that they no longer fit.
 */
export function fit(blocks: Block[], edits: Edit[]): Edit[] {
  const ids = new Set(blocks.map(idOf));
  let length = blocks.length;
  const result: Edit[] = [];
  for (const edit of edits) {
    if (edit.type === 'insert') {
      const blockId = idOf(edit.block);
      if (!blockId || ids.has(blockId)) return [];
      ids.add(blockId);
      result.push({ ...edit, at: clamp(edit.at ?? length, length) });
      length++;
    } else if (edit.type === 'delete') {
      if (!ids.has(edit.blockId)) return [];
      ids.delete(edit.blockId);
      result.push(edit);
      length--;
    } else if (edit.type === 'move') {
      if (!ids.has(edit.blockId)) return [];
      result.push({ ...edit, at: clamp(edit.at, length - 1) });
    } else if (edit.type === 'attributes') {
      if (!ids.has(edit.blockId)) return [];
      result.push(edit);
    } else if (edit.type === 'format' || edit.type === 'text') {
      const end = edit.at + (edit.type === 'format' ? edit.length : edit.remove);
      const block = blockAt(blocks, edit);
      if (!block || end > (textOf(block, edit.segment)?.length ?? -1)) return [];
      result.push(edit);
    } else result.push(edit);
  }
  return result;
}

function blockAt(blocks: Block[], target: Segment) {
  let block = blocks.find(candidate => idOf(candidate) === target.blockId);
  for (const index of target.path) block = block?.content?.[index];
  return block;
}

function textOf(block: Block, segment: number) {
  return segments(block)[segment]?.map(part => part.text ?? '').join('');
}

const markNames: Record<string, string[]> = { bold: ['bold', 'strong'], italic: ['italic', 'em'], underline: ['underline'], code: ['code'] };
export type FormatPart = Segment & { from: number; to: number };

/**
 * The edits that put the marks back as they were before `mark` was turned on / off over `parts`: take it off the whole range, then turn it
 * on again where it was already (a range that was half bold goes back to half bold, not all or nothing).
 */
export function formatUndo(blocks: Block[], parts: FormatPart[], mark: string): Edit[] {
  const names = markNames[mark] ?? [mark];
  const undo: Edit[] = [];
  for (const { blockId, path, segment, from, to } of parts) {
    const target = { blockId, path, segment };
    undo.push({ type: 'format', ...target, at: from, length: to - from, mark, attrs: null });
    const block = blockAt(blocks, target);
    let offset = 0;
    const had: [number, number][] = [];
    for (const part of block ? segments(block)[segment] ?? [] : []) {
      const end = offset + (part.text?.length ?? 0);
      if (part.marks?.some(item => names.includes(item.type)) && Math.max(from, offset) < Math.min(to, end)) {
        const range: [number, number] = [Math.max(from, offset), Math.min(to, end)];
        const last = had.at(-1);
        if (last && last[1] === range[0]) last[1] = range[1];
        else had.push(range);
      }
      offset = end;
    }
    for (const [start, stop] of had) undo.push({ type: 'format', ...target, at: start, length: stop - start, mark, attrs: {} });
  }
  return undo;
}
