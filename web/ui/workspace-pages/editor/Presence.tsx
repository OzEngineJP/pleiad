import { useEffect, useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';
import { t } from '../../../i18n.mjs';
import type { CursorPoint, CursorSelection, PagePeer } from '../../data/workspace-http';
import { fieldFor, locate } from './EditableText';

/** 他の人の表示は、色を CSS の変数 --fill-peer に渡す（枠・字・選択の色はそこから） */
const tint = (color: string) => ({ '--fill-peer': color }) as CSSProperties;
const AVATARS = 4;

/** 見出しの近くに並べる、このページを開いている人（自分以外・1 人 1 つ）。丸の中は表示名の頭の 1 文字、名前は重ねたときの title と読み上げに出す */
export function PeerAvatars({ peers }: { peers: PagePeer[] }) {
  if (!peers.length) return null;
  const shown = peers.slice(0, AVATARS);
  const rest = peers.slice(AVATARS);
  return <span className="wp-peers" role="group" aria-label={t('workspacePages.editor.peers')}>
    {shown.map(peer => <span key={peer.uid} className="wp-peer-avatar" role="img" aria-label={peer.name} title={peer.name} style={tint(peer.color)}
      data-peer={peer.uid}>{[...peer.name][0]}</span>)}
    {rest.length > 0 && <span className="wp-peer-avatar wp-peer-more" role="img" title={rest.map(peer => peer.name).join(', ')}
      aria-label={t('workspacePages.editor.peersMore', { count: rest.length })}>+{rest.length}</span>}
  </span>;
}

/** 画面の選択を、collab へ知らせる位置（ブロック・入れ物の中の子の番号・何行目か・その中の UTF-16 の位置）にする。本文の外・字の無い所は null */
export function ownCursor(root: HTMLElement): CursorSelection | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !selection.anchorNode || !selection.focusNode) return null;
  if (!root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return null;
  const point = (node: Node, offset: number): CursorPoint | null => {
    const field = fieldFor(node);
    if (!field) return null;
    const range = document.createRange();
    range.selectNodeContents(field.element);
    range.setEnd(node, offset);
    return { blockId: field.blockId, path: field.path, segment: field.segment, offset: range.toString().length };
  };
  const anchor = point(selection.anchorNode, selection.anchorOffset);
  const head = point(selection.focusNode, selection.focusOffset);
  return anchor && head ? { anchor, head } : null;
}

type Place = { node: Node; offset: number; field: HTMLElement };
type Box = { left: number; top: number; width: number; height: number };
export type PeerMark = { uid: string; name: string; color: string; caret: { left: number; top: number; height: number }; edge: boolean; selection: Box[] };

/** root の中で、属性 attribute を持つ要素を文書順に集める（画面の部品は DOM を問い合わせず、木を歩くだけにする） */
function elementsWith(root: HTMLElement, attribute: string) {
  const found: HTMLElement[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if ((node as HTMLElement).hasAttribute(attribute)) found.push(node as HTMLElement);
  }
  return found;
}

/** collab から届いた位置（ブロック id・path・segment・offset）が、いま画面のどこの字か。ブロックが無い・消えた所は undefined */
function placeOf(root: HTMLElement, point: CursorPoint): Place | undefined {
  const path = point.path.join('.');
  for (const block of elementsWith(root, 'data-wp-block')) {
    if (block.dataset.wpBlock !== point.blockId) continue;
    const field = elementsWith(block, 'data-wp-leaf')
      .find(element => (element.dataset.wpPath ?? '') === path && element.dataset.wpSegment === String(point.segment));
    if (!field) return undefined;
    const [node, offset] = locate(field, point.offset);
    return { node, offset, field };
  }
  return undefined;
}

/** 選んだ範囲の、行ごとの四角（字のある所だけ。ブロックの外枠は含めない） */
function lineBoxes(root: HTMLElement, from: Place, to: Place, origin: DOMRect) {
  const range = document.createRange();
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  const boxes: Box[] = [];
  for (const field of elementsWith(root, 'data-wp-leaf')) {
    if (!range.intersectsNode(field)) continue;
    const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!range.intersectsNode(node)) continue;
      const part = document.createRange();
      part.selectNodeContents(node);
      if (node === range.startContainer) part.setStart(node, range.startOffset);
      if (node === range.endContainer) part.setEnd(node, range.endOffset);
      if (part.collapsed) continue;
      for (const rect of part.getClientRects()) {
        if (rect.width > 0) boxes.push({ left: rect.left - origin.left, top: rect.top - origin.top, width: rect.width, height: rect.height });
      }
    }
  }
  return boxes;
}

/** 他の人ごとの、カーソル（線）と選択（色の帯）の位置。root（.wp-blocks）の左上からの距離で返す */
export function peerMarks(root: HTMLElement, peers: PagePeer[]): PeerMark[] {
  const origin = root.getBoundingClientRect();
  return peers.flatMap(peer => {
    if (!peer.cursor) return [];
    const anchor = placeOf(root, peer.cursor.anchor);
    const head = placeOf(root, peer.cursor.head);
    if (!head) return [];
    const caret = document.createRange();
    caret.setStart(head.node, head.offset);
    caret.collapse(true);
    // 字の間の位置は線の高さの四角になる。空の行など四角が無いときは、その行全体の左上
    const rect = caret.getClientRects()[0] ?? head.field.getBoundingClientRect();
    const height = rect.height || Number.parseFloat(getComputedStyle(head.field).lineHeight) || 20;
    const box = { left: rect.left - origin.left, top: rect.top - origin.top, height };
    let selection: Box[] = [];
    if (anchor && (anchor.node !== head.node || anchor.offset !== head.offset)) {
      const order = document.createRange();
      order.setStart(anchor.node, anchor.offset);
      order.setEnd(head.node, head.offset);
      // 終わりが始まりより前にあるとき、Range は閉じる: 向きを入れ替える
      selection = order.collapsed ? lineBoxes(root, head, anchor, origin) : lineBoxes(root, anchor, head, origin);
    }
    // 右の端に近い所では、名前の札を線の左へ伸ばす（外へはみ出して横にスクロールさせない）
    return [{ uid: peer.uid, name: peer.name, color: peer.color, caret: box, edge: box.left > origin.width - 140, selection }];
  });
}

/** 他の人が書いている所（カーソルの線と名前の札・選択の色の帯）。本文の上に重ねるだけで、押せない・読み上げない */
export function PeerCarets({ root, peers, version }: { root: RefObject<HTMLElement | null>; peers: PagePeer[]; version: unknown }) {
  const [marks, setMarks] = useState<PeerMark[]>([]);
  const [layout, setLayout] = useState(0);
  useEffect(() => {
    const element = root.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => setLayout(count => count + 1));
    watch.observe(element);
    return () => watch.disconnect();
  }, [root]);
  // 本文を描き直した後（同じ commit の子の layout effect の後）に位置を測る
  useLayoutEffect(() => {
    const element = root.current;
    setMarks(element && peers.some(peer => peer.cursor) ? peerMarks(element, peers) : []);
  }, [root, peers, version, layout]);
  if (!marks.length) return null;
  return <div className="wp-peer-layer" aria-hidden="true">
    {marks.map(mark => <div key={mark.uid} className="wp-peer-mark" style={tint(mark.color)} data-peer={mark.uid}>
      {mark.selection.map((box, index) => <span key={index} className="wp-peer-selection" style={box} />)}
      <span className="wp-peer-caret" style={mark.caret} data-edge={mark.edge || undefined}>
        <span className="wp-peer-flag">{mark.name}</span>
      </span>
    </div>)}
  </div>;
}
