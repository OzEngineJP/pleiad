import * as Y from 'yjs';
import { fromBase64, isId, isIndex, isObject, isText, requireValue, toBase64, WorkspaceError } from './validation.mjs';

const textBlocks = new Set(['paragraph', 'heading', 'checklistItem', 'codeBlock', 'mermaid', 'toggleTitle']);
const containers = new Set(['bulletList', 'orderedList', 'listItem', 'blockquote', 'pageToggle', 'pageCallout']);
const atoms = new Set(['horizontalRule', 'hardBreak', 'childPage', 'markdownTable', 'databaseView', 'image', 'file']);
const inline = node => ['text', 'hardBreak'].includes(node?.type);
/** The block types this version reads and writes. Plus can hold newer ones; those are carried through untouched (never edited here). */
export const knownBlockTypes = new Set([...textBlocks, ...containers, ...atoms]);
export const isKnownBlock = type => knownBlockTypes.has(type);
const topLevel = node => !['listItem', 'toggleTitle'].includes(node?.type) && !inline(node);

export function safeLink(value) {
  if (!isText(value) || /[\s\\\x00-\x1f]/.test(value) || value.startsWith('//')) return false;
  const scheme = /^[a-z][a-z0-9+.-]*:/i.exec(value)?.[0].toLowerCase();
  return !scheme || ['https:', 'http:', 'mailto:'].includes(scheme);
}

function validateAttrs(type, attrs) {
  requireValue(isObject(attrs), 'Invalid block attributes');
  if (attrs.blockId !== undefined && attrs.blockId !== null) requireValue(isId(attrs.blockId), 'Invalid block ID');
  if (type === 'heading') requireValue([1, 2, 3, 4, 5, 6].includes(attrs.level ?? 1), 'Invalid heading level');
  if (type === 'orderedList') requireValue(Number.isSafeInteger(attrs.start ?? 1) && (attrs.start ?? 1) >= 1, 'Invalid list start');
  if (type === 'checklistItem') requireValue(typeof (attrs.checked ?? false) === 'boolean', 'Invalid checklist value');
  if (type === 'codeBlock' && attrs.language != null) requireValue(isText(attrs.language), 'Invalid code language');
  if (type === 'childPage') requireValue(isId(attrs.pageId), 'Invalid child page reference');
  if (type === 'databaseView') {
    requireValue(isId(attrs.databaseId) && isId(attrs.viewId), 'Invalid database view reference');
    requireValue(['inline', 'full', 'linked'].includes(attrs.display ?? 'inline'), 'Invalid database placement');
  }
  if (type === 'image' || type === 'file') {
    const validUrl = Boolean(attrs.url && safeLink(attrs.url) && !/^mailto:/i.test(attrs.url));
    requireValue((attrs.url === undefined || validUrl) && (isId(attrs.attachmentId) || validUrl), 'Invalid attachment reference');
    for (const key of ['name', 'alt']) if (attrs[key] !== undefined) requireValue(isText(attrs[key]), 'Invalid attachment label');
  }
  if (type === 'markdownTable') {
    const { header, rows, align } = attrs;
    requireValue(Array.isArray(header) && header.length > 0 && header.every(isText)
      && Array.isArray(rows) && rows.every(row => Array.isArray(row) && row.length === header.length && row.every(isText))
      && Array.isArray(align) && align.length === header.length && align.every(a => [null, 'left', 'center', 'right'].includes(a)), 'Invalid Markdown table');
  }
}

export function validateNode(node, depth = 0) {
  requireValue(depth < 100 && isObject(node), 'Invalid block nesting');
  const { type, attrs = {}, content = [] } = node;
  requireValue(isObject(attrs) && Array.isArray(content), 'Invalid block content');
  if (type === 'text') {
    requireValue(isText(node.text) && content.length === 0, 'Invalid block text');
    if (node.marks !== undefined) {
      requireValue(Array.isArray(node.marks) && node.marks.every(mark =>
        isObject(mark) && /^[a-zA-Z][\w-]*$/.test(mark.type) && isObject(mark.attrs ?? {}) &&
        (mark.type !== 'link' || safeLink(mark.attrs?.href))), 'Invalid text mark');
    }
    return;
  }
  requireValue(textBlocks.has(type) || containers.has(type) || atoms.has(type), 'Unknown block type: ' + type);
  validateAttrs(type, attrs);
  if (atoms.has(type)) requireValue(content.length === 0, 'Leaf block has children');
  if (textBlocks.has(type)) requireValue(content.every(inline), 'Expected inline text');
  if (type === 'bulletList' || type === 'orderedList') {
    requireValue(content.every(child => child?.type === 'listItem'), 'Expected list items');
  } else if (type === 'pageToggle') {
    requireValue(content[0]?.type === 'toggleTitle' && content.slice(1).every(topLevel), 'Expected toggle title and blocks');
  } else if (containers.has(type)) {
    requireValue(content.every(topLevel), 'Expected nested blocks');
  }
  for (const child of content) validateNode(child, depth + 1);
}

function xmlNode({ type, attrs = {}, content = [] }) {
  const element = new Y.XmlElement(type);
  for (const [name, value] of Object.entries(attrs)) if (value != null) element.setAttribute(name, value);
  const children = [];
  let delta = [];
  const flush = () => {
    if (!delta.length) return;
    const text = new Y.XmlText();
    text.applyDelta(delta);
    children.push(text);
    delta = [];
  };
  for (const child of content) {
    if (child.type !== 'text') {
      flush();
      children.push(xmlNode(child));
      continue;
    }
    const marks = Object.fromEntries((child.marks ?? []).map(mark => [mark.type, mark.attrs ?? {}]));
    if (child.text) delta.push({ insert: child.text, attributes: marks });
  }
  flush();
  if (children.length) element.insert(0, children);
  return element;
}

function readNode(element, depth = 0, includeEmptyText = false) {
  requireValue(depth < 100 && element instanceof Y.XmlElement, 'Invalid Yjs block');
  const content = element.toArray().flatMap(child => child instanceof Y.XmlText
    ? (includeEmptyText && child.length === 0 ? [{ insert: '' }] : child.toDelta()).map(({ insert, attributes }) => ({
      type: 'text', text: insert,
      ...(attributes ? { marks: Object.entries(attributes).map(([type, attrs]) => ({ type: type.split('--')[0], attrs })) } : {}),
    }))
    : [readNode(child, depth + 1, includeEmptyText)]);
  return { type: element.nodeName, attrs: element.getAttributes(), content };
}

export function createPageDocument(snapshot) {
  const doc = new Y.Doc();
  doc.getXmlFragment('default');
  try {
    if (snapshot) applyPageUpdate(doc, snapshot);
    return doc;
  } catch (error) {
    doc.destroy();
    throw error;
  }
}

export const snapshotOf = doc => Y.encodeStateAsUpdate(doc);
export const stateVectorOf = doc => Y.encodeStateVector(doc);
export const diffOf = (doc, vector) => Y.encodeStateAsUpdate(doc, vector);
export const mergeUpdates = updates => Y.mergeUpdates(updates);
export function applyPageUpdate(doc, update, origin) {
  try { Y.applyUpdate(doc, update, origin); }
  catch (error) { throw new WorkspaceError('INVALID', 'Invalid Yjs update', { cause: error }); }
}
export const blocksOf = (doc, { includeEmptyText = false } = {}) =>
  doc.getXmlFragment('default').toArray().map(element => readNode(element, 0, includeEmptyText));

export function validateDocument(doc) {
  requireValue([...doc.share.keys()].every(name => name === 'default'), 'Unknown Yjs document root');
  const ids = new Set();
  for (const block of blocksOf(doc)) {
    requireValue(topLevel(block), 'Invalid top-level block');
    validateNode(block);
    const id = block.attrs.blockId;
    if (id) requireValue(!ids.has(id), 'Duplicate block ID');
    if (id) ids.add(id);
  }
}

function findBlock(doc, id) {
  const fragment = doc.getXmlFragment('default');
  const index = fragment.toArray().findIndex(node => node instanceof Y.XmlElement && node.getAttribute('blockId') === id);
  requireValue(index >= 0, 'Block does not exist', 'NOT_FOUND');
  return { fragment, index, element: fragment.get(index) };
}

export function insertBlock(doc, block, index = doc.getXmlFragment('default').length) {
  const fragment = doc.getXmlFragment('default');
  requireValue(topLevel(block) && isIndex(index) && index <= fragment.length, 'Invalid block or position');
  const blockId = block.attrs?.blockId ?? globalThis.crypto.randomUUID();
  requireValue(!fragment.toArray().some(node => node.getAttribute('blockId') === blockId), 'Duplicate block ID');
  const value = { ...block, attrs: { ...block.attrs, blockId } };
  validateNode(value);
  fragment.insert(index, [xmlNode(value)]);
  return blockId;
}

export function deleteBlock(doc, id) {
  const { fragment, index } = findBlock(doc, id);
  fragment.delete(index, 1);
}

export function moveBlock(doc, id, at) {
  const { fragment, index, element } = findBlock(doc, id);
  requireValue(isIndex(at) && at < fragment.length, 'Invalid block position');
  if (at === index) return;
  const copy = element.clone();
  doc.transact(() => {
    fragment.delete(index, 1);
    fragment.insert(at, [copy]);
  });
}

export function duplicateBlock(doc, id, at) {
  const { index, element } = findBlock(doc, id);
  const block = readNode(element);
  const blockId = globalThis.crypto.randomUUID();
  return insertBlock(doc, { ...block, attrs: { ...block.attrs, blockId } }, at ?? index + 1);
}

export function setBlockAttributes(doc, id, changes) {
  requireValue(isObject(changes) && !Object.hasOwn(changes, 'blockId'), 'Invalid attribute changes');
  const { element } = findBlock(doc, id);
  validateAttrs(element.nodeName, { ...element.getAttributes(), ...changes });
  doc.transact(() => {
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) element.removeAttribute(key);
      else element.setAttribute(key, value);
    }
  });
}

export function ensureBlockIds(doc) {
  for (const element of doc.getXmlFragment('default').toArray()) {
    // a block from a newer version is left exactly as it is (it keeps whatever it has, ID or not)
    if (isKnownBlock(element.nodeName) && !element.getAttribute('blockId')) element.setAttribute('blockId', globalThis.crypto.randomUUID());
  }
}

function textLeaves(element) {
  return element.toArray().flatMap(child => child instanceof Y.XmlText ? [child] : textLeaves(child));
}

function textLeaf(doc, id, leaf = 0, create = false) {
  const { element } = findBlock(doc, id);
  let result = textLeaves(element)[leaf];
  if (!result && create && leaf === 0 && textBlocks.has(element.nodeName) && !element.length) {
    result = new Y.XmlText();
    element.insert(0, [result]);
  }
  requireValue(result, 'Text segment does not exist', 'NOT_FOUND');
  return result;
}

function textSegment(doc, id, path, segment, create) {
  requireValue(Array.isArray(path) && path.every(isIndex) && isIndex(segment), 'Invalid text segment');
  let { element } = findBlock(doc, id);
  for (const index of path) {
    requireValue(containers.has(element.nodeName), 'Invalid text container');
    element = element.get(index);
    requireValue(element instanceof Y.XmlElement, 'Invalid text path');
  }
  requireValue(textBlocks.has(element.nodeName), 'Expected a text block');
  const children = element.toArray();
  let remaining = segment;
  let index = 0;
  while (index < children.length && remaining > 0) {
    if (children[index] instanceof Y.XmlElement) remaining--;
    index++;
  }
  requireValue(remaining === 0, 'Text segment does not exist');
  if (children[index] instanceof Y.XmlText) return children[index];
  requireValue(create, 'Text segment does not exist', 'NOT_FOUND');
  const text = new Y.XmlText();
  element.insert(index, [text]);
  return text;
}

export function editText(doc, id, { at, remove = 0, insert = '', leaf = 0, path, segment = 0 }) {
  requireValue(isIndex(at) && isIndex(remove) && isIndex(leaf) && isText(insert), 'Invalid text edit');
  doc.transact(() => {
    const create = at === 0 && remove === 0;
    const text = path === undefined ? textLeaf(doc, id, leaf, create) : textSegment(doc, id, path, segment, create);
    requireValue(at + remove <= text.length, 'Text edit is out of range');
    if (remove) text.delete(at, remove);
    if (insert) text.insert(at, insert);
  });
}

export function formatText(doc, id, { at, length, path = [], segment = 0, mark, attrs = null }) {
  requireValue(isIndex(at) && isIndex(length) && /^[a-zA-Z][\w-]*$/.test(mark)
    && (attrs === null || isObject(attrs)), 'Invalid format');
  if (mark === 'link' && attrs) requireValue(safeLink(attrs.href), 'Invalid link');
  const text = textSegment(doc, id, path, segment, false);
  requireValue(at + length <= text.length, 'Text format is out of range');
  text.format(at, length, { [mark]: attrs });
}

/** One block edit of an editBlocks request; the local store and the Plus relay apply the same edits. */
export function applyBlockEdit(doc, edit) {
  switch (edit.type) {
    case 'insert': return insertBlock(doc, edit.block, edit.at);
    case 'delete': return deleteBlock(doc, edit.blockId);
    case 'move': return moveBlock(doc, edit.blockId, edit.at);
    case 'duplicate': return duplicateBlock(doc, edit.blockId, edit.at);
    case 'attributes': return setBlockAttributes(doc, edit.blockId, edit.attributes);
    case 'text': return editText(doc, edit.blockId, edit);
    case 'format': return formatText(doc, edit.blockId, edit);
    case 'ensureBlockIds': return ensureBlockIds(doc);
    default: requireValue(false, 'Unknown block edit');
  }
}

function anchor(doc, point, association) {
  requireValue(isObject(point) && isIndex(point.offset) && isIndex(point.leaf ?? 0), 'Invalid comment position');
  const text = textLeaf(doc, point.blockId, point.leaf);
  requireValue(point.offset <= text.length, 'Comment position is out of range');
  return { blockId: point.blockId, relative: toBase64(Y.encodeRelativePosition(
    Y.createRelativePositionFromTypeIndex(text, point.offset, association))) };
}

export function makeRange(doc, { start, end }) {
  const range = { start: anchor(doc, start, 0), end: anchor(doc, end, -1) };
  requireValue(resolveRange(doc, range), 'Comment range must select text');
  return range;
}

export function resolveRange(doc, range) {
  if (!range) return null;
  const blocks = doc.getXmlFragment('default').toArray();
  const resolve = point => {
    const position = Y.createAbsolutePositionFromRelativePosition(decodeAnchor(point), doc);
    if (!position) return null;
    const index = blocks.findIndex(element => element.getAttribute('blockId') === point.blockId);
    const leaf = index < 0 ? -1 : textLeaves(blocks[index]).indexOf(position.type);
    return leaf < 0 ? null : { blockId: point.blockId, index, leaf, offset: position.index };
  };
  const start = resolve(range.start);
  const end = resolve(range.end);
  if (!start || !end || start.index > end.index ||
      (start.index === end.index && (start.leaf > end.leaf || (start.leaf === end.leaf && start.offset >= end.offset)))) return null;
  return { start: { blockId: start.blockId, leaf: start.leaf, offset: start.offset },
    end: { blockId: end.blockId, leaf: end.leaf, offset: end.offset } };
}

function decodeAnchor(point) {
  requireValue(isId(point?.blockId), 'Invalid comment anchor');
  try { return Y.decodeRelativePosition(fromBase64(point.relative)); }
  catch { throw new WorkspaceError('INVALID', 'Invalid comment anchor'); }
}

export function validateRange(range) {
  requireValue(range === null || isObject(range), 'Invalid comment range');
  if (range) { decodeAnchor(range.start); decodeAnchor(range.end); }
}

export function blockText(node) {
  if (node.type === 'text') return node.text;
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'markdownTable') return [node.attrs.header, ...node.attrs.rows].flat().join(' ');
  if (node.type === 'file' || node.type === 'image') return [node.attrs.name, node.attrs.alt].filter(Boolean).join(' ');
  return node.content.map(blockText).join(containers.has(node.type) ? ' ' : '');
}
