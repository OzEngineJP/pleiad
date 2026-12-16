import { newId, paragraph, segments, type Block, type Edit } from '../model';

function blank(block: Block) {
  return segments(block).every(parts => parts.every(part => !part.text));
}

function identified(block: Block): Block {
  return { ...block, attrs: { ...block.attrs, blockId: newId() } };
}

export function emptyListItemExit(block: Block, path: number[], at: number): { edits: Edit[]; focusBlock: string } | undefined {
  const blockId = block.attrs?.blockId;
  if (!blockId) return;
  const emptyParagraph = identified(paragraph());
  const focusBlock = emptyParagraph.attrs?.blockId;
  if (!focusBlock) return;
  const finish = (replacement: Block[]) => {
    const edits: Edit[] = [{ type: 'delete', blockId }];
    replacement.forEach((item, offset) => edits.push({ type: 'insert', block: item, at: at + offset }));
    return { edits, focusBlock };
  };

  if (block.type === 'checklistItem') {
    if (path.length || !blank(block)) return;
    return finish([emptyParagraph]);
  }
  if (block.type !== 'bulletList' && block.type !== 'orderedList') return;
  if (path.length !== 2 || path[1] !== 0) return;

  const type = block.type;
  const itemIndex = path[0];
  const items = block.content ?? [];
  const item = items[itemIndex];
  const itemContent = item?.content ?? [];
  if (item?.type !== 'listItem' || itemContent.length !== 1 || itemContent[0]?.type !== 'paragraph' || !blank(itemContent[0])) return;

  const before = items.slice(0, itemIndex);
  const after = items.slice(itemIndex + 1);
  const start = block.attrs?.start ?? 1;
  const listBlock = (content: Block[], startAt: number): Block => identified({
    type, attrs: type === 'orderedList' ? { start: startAt } : undefined, content,
  });
  const replacement: Block[] = [];
  if (before.length) replacement.push(listBlock(before, start));
  replacement.push(emptyParagraph);
  if (after.length) replacement.push(listBlock(after, start + itemIndex + 1));
  return finish(replacement);
}
