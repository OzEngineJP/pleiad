import * as Y from 'yjs';
import { fromBase64, isId, isIndex, isObject, isText, requireValue, toBase64, WorkspaceError } from '../workspace-data-core/validation.mjs';
import { isNotetakerAttrs, notetakerText } from '../notetaker/record.mjs';

const textBlocks = new Set(['paragraph', 'heading', 'checklistItem', 'codeBlock', 'mermaid', 'toggleTitle']);
const containers = new Set(['bulletList', 'orderedList', 'listItem', 'blockquote', 'pageToggle', 'pageCallout']);
// notetaker: ノートテイカー（記録の形は core/notetaker/record.mjs。メモ・文字起こし・要約は attrs の JSON に持つ）
const atoms = new Set(['horizontalRule', 'hardBreak', 'childPage', 'markdownTable', 'databaseView', 'image', 'file', 'notetaker']);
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
  if (type === 'notetaker') requireValue(isNotetakerAttrs(attrs), 'Invalid notetaker');
}

/**
 * 断った理由に、どこが悪いかを前に添える（edits[2]: content[0]: Invalid block text）。誤りの種類（code）は変えない。
 * 読む人（AI と画面）が、送った並びのどれを直せばよいか分かるように
 */
export function withPath(error, path) {
  if (error && typeof error === 'object' && typeof error.message === 'string') error.message = path + ': ' + error.message;
  return error;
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
  for (const [index, child] of content.entries()) {
    try { validateNode(child, depth + 1); } catch (error) { throw withPath(error, `content[${index}]`); }
  }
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
  requireValue(index >= 0, 'Block does not exist: ' + id, 'NOT_FOUND');
  return { fragment, index, element: fragment.get(index) };
}

export function insertBlock(doc, block, index = doc.getXmlFragment('default').length) {
  const fragment = doc.getXmlFragment('default');
  requireValue(topLevel(block), 'Invalid block: ' + (isObject(block) ? String(block.type) + ' cannot be a top-level block' : 'not an object'));
  requireValue(isIndex(index) && index <= fragment.length, `Invalid position ${index}: the page has ${fragment.length} blocks (use 0-${fragment.length})`);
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

// Markdown links have a label (even an empty one). They do not track the tree.
const isChildBlock = node => node instanceof Y.XmlElement && node.nodeName === 'childPage' && node.getAttribute('title') == null;

/** Capture only old structural blocks. Remove after applying edits so their positions still match the request. */
export function staleChildCleanup(doc, children) {
  const fragment = doc.getXmlFragment('default');
  const links = fragment.toArray().filter(isChildBlock);
  if (!links.length) return;
  const current = new Set(children().map(child => child.id));
  const isStale = node => isChildBlock(node) && !current.has(node.getAttribute('pageId'));
  const stale = new Set(links.filter(isStale));
  if (!stale.size) return;
  return () => {
    const nodes = fragment.toArray();
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (stale.has(nodes[i]) && isStale(nodes[i])) fragment.delete(i, 1);
    }
  };
}

/** この本文に、ページ pageId への子ページのブロックがあるか */
export const hasChildPageBlock = (doc, pageId) => doc.getXmlFragment('default').toArray().some(node => isChildBlock(node) && node.getAttribute('pageId') === pageId);

/**
 * 本文から、ページ pageId への子ページのブロックを全部外す（そのページは消えない。本文とツリーを合わせるためだけに使う）。
 * 返すのは、先頭にあったブロックの { index, blockId }（元に戻すときに同じ所へ置き直す）。無ければ undefined
 */
export function removeChildPageBlocks(doc, pageId) {
  const fragment = doc.getXmlFragment('default');
  const nodes = fragment.toArray();
  let first;
  doc.transact(() => {
    for (let index = nodes.length - 1; index >= 0; index--) {
      if (!isChildBlock(nodes[index]) || nodes[index].getAttribute('pageId') !== pageId) continue;
      first = { index, blockId: nodes[index].getAttribute('blockId') ?? null };
      fragment.delete(index, 1);
    }
  });
  return first;
}

/** 本文に、ページ pageId への子ページのブロックを足す（at が無ければ末尾）。もうあるときは何もしない（足したら true） */
export function addChildPageBlock(doc, pageId, { at, blockId } = {}) {
  if (hasChildPageBlock(doc, pageId)) return false;
  const fragment = doc.getXmlFragment('default');
  const used = blockId && fragment.toArray().some(node => node.getAttribute('blockId') === blockId);
  insertBlock(doc, { type: 'childPage', attrs: { pageId, ...(blockId && !used && { blockId }) } },
    Number.isSafeInteger(at) && at >= 0 ? Math.min(at, fragment.length) : fragment.length);
  return true;
}

export function moveBlock(doc, id, at) {
  const { fragment, index, element } = findBlock(doc, id);
  requireValue(isIndex(at) && at < fragment.length, `Invalid position ${at}: the page has ${fragment.length} blocks (use 0-${fragment.length - 1})`);
  if (at === index) return;
  const copy = element.clone();
  doc.transact(() => {
    fragment.delete(index, 1);
    fragment.insert(at, [copy]);
  });
}

export function duplicateBlock(doc, id, at, blockId = globalThis.crypto.randomUUID()) {
  const { index, element } = findBlock(doc, id);
  const block = readNode(element);
  return insertBlock(doc, { ...block, attrs: { ...block.attrs, blockId } }, at ?? index + 1);
}

export function setBlockAttributes(doc, id, changes) {
  requireValue(isObject(changes) && !Object.hasOwn(changes, 'blockId'), 'Invalid attribute changes');
  const { element } = findBlock(doc, id);
  // null はその項目を消す指定なので、消えた後の形で確かめる（null のまま確かめると、日付などの任意の項目が「不正」になる）
  const merged = { ...element.getAttributes(), ...changes };
  for (const [key, value] of Object.entries(merged)) if (value === null) delete merged[key];
  validateAttrs(element.nodeName, merged);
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
    case 'duplicate': return duplicateBlock(doc, edit.blockId, edit.at, edit.newBlockId);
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

// --- 共同編集のカーソル: 画面の位置 {blockId, path, segment, offset} ↔ Yjs の相対位置 ---
// 相対位置は、ほかの人が前に書いても同じ文字に付いてくる。collab を通して、本文なしで相手に届く（{anchor, head}）。
// path = 入れ物（リスト・引用・トグルなど）の中の子の番号、segment = 改行（hardBreak）で分けた何番目か、offset = その中の UTF-16 の位置。
// Plus のエディター（y-prosemirror）の位置も、Y.XmlText・Y.XmlElement・文書の根のどれでも画面の位置に直せる。

const relativeJson = position => JSON.parse(JSON.stringify(Y.relativePositionToJSON(position)));
const nodes = element => element.toArray();

/** 文字のある 1 行（段落・見出しなど）を、ブロックの id と path から探す。無ければ null */
function textElementAt(doc, { blockId, path }) {
  let element = doc.getXmlFragment('default').toArray()
    .find(node => node instanceof Y.XmlElement && node.getAttribute('blockId') === blockId);
  for (const index of path) {
    if (!element || !containers.has(element.nodeName)) return null;
    element = element.get(index);
  }
  return element instanceof Y.XmlElement && textBlocks.has(element.nodeName) ? element : null;
}

function relativePointOf(doc, point) {
  if (!isObject(point) || !isId(point.blockId) || !Array.isArray(point.path) || !point.path.every(isIndex)
    || !isIndex(point.segment) || !isIndex(point.offset)) return null;
  const element = textElementAt(doc, point);
  if (!element) return null;
  const children = nodes(element);
  let index = 0;
  for (let skipped = 0; skipped < point.segment; index++) {
    if (index >= children.length) return null; // その行は無い
    if (children[index] instanceof Y.XmlElement) skipped++;
  }
  // この行の文字列（hardBreak までの XmlText）のうち、offset の入るものに付ける。行が空なら、行の中の位置（子の番号）に付ける
  let rest = point.offset;
  let last;
  for (let at = index; at < children.length && children[at] instanceof Y.XmlText; at++) {
    last = children[at];
    if (rest <= last.length) return relativeJson(Y.createRelativePositionFromTypeIndex(last, rest));
    rest -= last.length;
  }
  return relativeJson(last ? Y.createRelativePositionFromTypeIndex(last, last.length) : Y.createRelativePositionFromTypeIndex(element, index));
}

/** 画面の選択 {anchor, head}（どちらも {blockId, path, segment, offset}）を、送れる形にする。直せなければ null */
export function makeCursor(doc, selection) {
  if (!isObject(selection)) return null;
  const anchor = relativePointOf(doc, selection.anchor);
  const head = relativePointOf(doc, selection.head);
  return anchor && head ? { anchor, head } : null;
}

/** 入れ物か文字の行の中の、最初の文字のある行（無ければ null） */
function firstText(element) {
  if (textBlocks.has(element.nodeName)) return element;
  if (!containers.has(element.nodeName)) return null;
  for (const child of nodes(element)) {
    const found = child instanceof Y.XmlElement ? firstText(child) : null;
    if (found) return found;
  }
  return null;
}

/** 行の位置（ブロックの id と、入れ物の中の子の番号）。文書から外れていれば null */
function placeOf(doc, element) {
  const fragment = doc.getXmlFragment('default');
  const path = [];
  let node = element;
  while (node.parent && node.parent !== fragment) {
    const parent = node.parent;
    if (!(parent instanceof Y.XmlElement) || !containers.has(parent.nodeName)) return null;
    path.unshift(nodes(parent).indexOf(node));
    node = parent;
  }
  const blockId = node.parent === fragment && node instanceof Y.XmlElement ? node.getAttribute('blockId') : undefined;
  return isId(blockId) ? { blockId, path } : null;
}

/** 行の子（XmlText と hardBreak）の先頭から `until` 番目までの、行の番号と行の中の位置 */
function lineOffset(children, until, extra = 0) {
  let segment = 0;
  let offset = 0;
  for (let at = 0; at < until && at < children.length; at++) {
    if (children[at] instanceof Y.XmlElement) { segment++; offset = 0; }
    else if (children[at] instanceof Y.XmlText) offset += children[at].length;
  }
  return { segment, offset: offset + extra };
}

function screenPointOf(doc, type, index) {
  const fragment = doc.getXmlFragment('default');
  let element;
  let line;
  if (type instanceof Y.XmlText) {
    element = type.parent;
    if (!(element instanceof Y.XmlElement) || !textBlocks.has(element.nodeName)) return null;
    line = lineOffset(nodes(element), nodes(element).indexOf(type), index);
  } else if (type === fragment || (type instanceof Y.XmlElement && !textBlocks.has(type.nodeName))) {
    // ブロックや入れ物の位置: 指された子（無ければ最後）の、最初の文字へ。文字が無いもの（画像・区切り線）は、ブロックそのものを指す
    const children = nodes(type);
    const child = children[Math.min(index, children.length - 1)];
    const top = type === fragment ? child : type;
    element = child instanceof Y.XmlElement ? firstText(child) : null;
    if (!element) {
      const place = top instanceof Y.XmlElement ? placeOf(doc, top) : null;
      return place && { blockId: place.blockId, path: [], segment: 0, offset: 0 };
    }
    line = { segment: 0, offset: 0 };
  } else if (type instanceof Y.XmlElement) {
    element = type;
    line = lineOffset(nodes(type), index);
  } else return null;
  const place = placeOf(doc, element);
  return place && { ...place, ...line };
}

/** 届いた {anchor, head}（Yjs の相対位置）を、この複製の上の画面の位置に直す。直せなければ（消えた・読めない）null */
export function resolveCursor(doc, cursor) {
  if (!isObject(cursor)) return null;
  const resolve = relative => {
    if (!isObject(relative)) return null;
    try {
      const position = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(relative), doc);
      return position && screenPointOf(doc, position.type, position.index);
    } catch { return null; }
  };
  const anchor = resolve(cursor.anchor);
  const head = resolve(cursor.head);
  return anchor && head ? { anchor, head } : null;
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
  if (node.type === 'notetaker') return notetakerText(node.attrs).replace(/\n/g, ' ');
  return node.content.map(blockText).join(containers.has(node.type) ? ' ' : '');
}
