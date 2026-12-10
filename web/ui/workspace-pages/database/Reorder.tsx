import { t } from '../../../i18n.mjs';
import { useEffect, useRef, useState } from 'react';
import { reducedMotion, switchTiming } from '../../../motion.mjs';
import { moveItem } from '../../../reorder.mjs';
import { Menu } from '../../components/Menu';
import { DatabaseButton } from '../../components/WorkspaceDatabaseControls';
import { Action } from './controls';
import type { RowPatch, ViewRow } from './model';

export type ReorderDimension = 'row' | 'column';
export type ReorderMenuState = {
  dimension: ReorderDimension;
  id: string;
  label: string;
  anchor: HTMLButtonElement;
};

export function reorderItems<T>(items: T[], item: T, to: number): T[] | null {
  return (moveItem as (list: T[], entry: T, target: number) => T[] | null)(items, item, to);
}

/** The patch that places a row at its final index. The end uses a positional save, which only some hosts have. */
export function rowReorderPatch(rows: ViewRow[], rowId: string, to: number, endAllowed: boolean): RowPatch | null {
  const ids = rows.map(row => row.id);
  const next = reorderItems(ids, rowId, to);
  if (!next) return null;
  const after = next[to + 1];
  if (after) return { beforeRowId: after };
  return endAllowed ? { position: to } : null;
}

function Grip() {
  return <svg className="workspace-db-icon workspace-db-grip-icon" viewBox="0 0 8 14" aria-hidden="true">
    {[2, 7, 12].map(y => <g key={y}><circle cx="2" cy={y} r="1.3" /><circle cx="6" cy={y} r="1.3" /></g>)}
  </svg>;
}

export function ReorderHandle({ dimension, id, label, disabled, menuOpen, onMenu, onStep, onDragStart }: {
  dimension: ReorderDimension;
  id: string;
  label: string;
  disabled?: boolean;
  menuOpen?: boolean;
  onMenu: (state: ReorderMenuState) => void;
  onStep: (dimension: ReorderDimension, id: string, key: 'first' | 'back' | 'forward' | 'last') => void;
  onDragStart: (event: React.PointerEvent<HTMLButtonElement>, dimension: ReorderDimension, id: string, label: string) => void;
}) {
  const horizontal = dimension === 'column';
  return <DatabaseButton className="workspace-db-reorder-handle" disabled={disabled}
    data-reorder-dimension={dimension} data-reorder-id={id}
    aria-label={t('common.reorder.label', { name: label })} title={t('common.reorder.help')}
    aria-haspopup="menu" aria-expanded={menuOpen}
    onClick={event => onMenu({ dimension, id, label, anchor: event.currentTarget })}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const keys: Record<string, 'first' | 'back' | 'forward' | 'last'> = horizontal ? {
        ArrowLeft: 'back', ArrowRight: 'forward', Home: 'first', End: 'last',
      } : {
        ArrowUp: 'back', ArrowDown: 'forward', Home: 'first', End: 'last',
      };
      const key = keys[event.key];
      if (!key) return;
      event.preventDefault();
      event.stopPropagation();
      onStep(dimension, id, key);
    }}
    onPointerDown={event => onDragStart(event, dimension, id, label)}>
    <Grip />
  </DatabaseButton>;
}

export function ReorderMenu({ menu, index, count, endAllowed, onMove, onClose }: {
  menu: ReorderMenuState;
  index: number;
  count: number;
  endAllowed: boolean;
  onMove: (dimension: ReorderDimension, id: string, to: number) => void;
  onClose: () => void;
}) {
  const horizontal = menu.dimension === 'column';
  const entries = [
    { key: 'first', label: t('common.reorder.first'), to: 0, disabled: index <= 0 },
    { key: 'back', label: horizontal ? t('workspacePages.properties.moveLeft') : t('common.reorder.up'), to: index - 1, disabled: index <= 0 },
    { key: 'forward', label: horizontal ? t('workspacePages.properties.moveRight') : t('common.reorder.down'), to: index + 1, disabled: index < 0 || index >= count - 1 },
    { key: 'last', label: t('common.reorder.last'), to: count - 1, disabled: !endAllowed || index < 0 || index >= count - 1 },
  ];
  const items = entries.filter(item => item.key !== 'last' || endAllowed || horizontal).map(item => ({
    label: item.label, disabled: item.disabled, onClick: () => {
      onClose();
      onMove(menu.dimension, menu.id, item.to);
    },
  }));
  return <Menu label={t('common.reorder.label', { name: menu.label })} title={menu.label} items={items}
    anchor={{ x: 0, y: 0, beside: menu.anchor }} opener={menu.anchor} onClose={onClose} />;
}

type DragCommit = (dimension: ReorderDimension, id: string, to: number) => void;

/**
 * Pointer reordering for the database table. The cells of the dragged row/column become the moving empty place,
 * a small ghost follows the pointer, and the surrounding cells slide for the shared switch duration. This mirrors web/reorder.mjs;
 * the table needs the column-aware, cell-based variant because a tr cannot carry a transform consistently.
 */
export function useTableReorder({ root, idsFor, commit, endAllowed }: {
  root: React.RefObject<HTMLElement | null>;
  idsFor: (dimension: ReorderDimension) => string[];
  commit: DragCommit;
  endAllowed: (dimension: ReorderDimension) => boolean;
}) {
  const [dragging, setDragging] = useState(false);
  const active = useRef(false);
  useEffect(() => () => {
    document.body.classList.remove('workspace-db-dragging');
  }, []);

  return {
    dragging,
    start(event: React.PointerEvent<HTMLButtonElement>, dimension: ReorderDimension, id: string, label: string) {
      const zone = root.current as HTMLElement;
      if (!zone || event.button !== 0 || !event.isPrimary || active.current) return;
      event.preventDefault();
      const pointer = event.pointerId;
      const origin = event.currentTarget;
      const startX = event.clientX;
      const startY = event.clientY;
      const horizontal = dimension === 'column';
      const dataKey = dimension === 'row' ? 'rowId' : 'columnId';
      const targets = [...zone.getElementsByTagName(horizontal ? 'th' : 'tr')]
        .filter(node => node instanceof HTMLElement && node.dataset[dataKey] !== undefined) as HTMLElement[];
      const ids = idsFor(dimension);
      const from = ids.indexOf(id);
      if (!targets.length || from < 0) return;
      const zoneRect = zone.getBoundingClientRect();
      const metrics = targets.map(node => {
        const rect = node.getBoundingClientRect();
        return {
          start: horizontal ? rect.left + zone.scrollLeft - zoneRect.left : rect.top + zone.scrollTop - zoneRect.top,
          size: horizontal ? rect.width : rect.height,
        };
      });
      const nodes = [...zone.getElementsByTagName(dimension === 'row' ? 'tr' : '*')]
        .filter(node => node instanceof HTMLElement && node.dataset[dataKey] !== undefined) as HTMLElement[];
      const reduced = reducedMotion();
      const { duration, easing } = switchTiming('dur');
      let live = true;
      let moved = false;
      let to = from;
      let inside = true;
      let ghost: HTMLDivElement | undefined;
      active.current = true;

      function positionOf(clientX: number, clientY: number) {
        const current = zone.getBoundingClientRect();
        inside = clientX >= current.left && clientX <= current.right && clientY >= current.top && clientY <= current.bottom;
        if (horizontal && inside) {
          if (clientX > current.right - 24) zone.scrollLeft += 12;
          if (clientX < current.left + 24) zone.scrollLeft -= 12;
        }
        return horizontal ? clientX + zone.scrollLeft - current.left : clientY + zone.scrollTop - current.top;
      }
      function targetOf(position: number) {
        let next = ids.length - 1;
        for (let index = 0; index < metrics.length; index++) {
          const item = metrics[index];
          if (position < item.start + item.size / 2) {
            next = index > from ? index - 1 : index;
            break;
          }
        }
        if (!endAllowed(dimension)) next = Math.min(next, ids.length - 2);
        return Math.max(0, next);
      }
      function paint(clientX: number, clientY: number) {
        const position = positionOf(clientX, clientY);
        const nextTo = targetOf(position);
        to = nextTo;
        if (ghost) {
          ghost.style.left = `${Math.min(window.innerWidth - 142, Math.max(3, clientX + 10))}px`;
          ghost.style.top = `${Math.max(2, clientY - 17)}px`;
          ghost.style.opacity = inside ? '1' : '.55';
        }
        const order = reorderItems(ids, id, nextTo) ?? ids;
        const before: Record<string, number> = {};
        let original = 0;
        ids.forEach((entry, index) => {
          before[entry] = original;
          original += metrics[index]?.size ?? 0;
        });
        const after: Record<string, number> = {};
        let arranged = 0;
        for (const entry of order) {
          after[entry] = arranged;
          arranged += metrics[ids.indexOf(entry)]?.size ?? 0;
        }
        for (const node of nodes) {
          const entry = node.dataset[dataKey];
          if (!entry) continue;
          const index = ids.indexOf(entry);
          const delta = (after[entry] ?? 0) - (before[entry] ?? 0);
          node.style.transition = reduced ? 'none' : `transform ${duration}ms ${easing}`;
          node.style.transform = delta ? `translate${horizontal ? 'X' : 'Y'}(${delta}px)` : '';
        }
      }
      function activate(clientX: number, clientY: number) {
        moved = true;
        setDragging(true);
        document.body.classList.add('workspace-db-dragging');
        zone.dataset.reordering = dimension;
        ghost = document.createElement('div');
        ghost.className = 'workspace-db-reorder-ghost';
        if (reduced) ghost.dataset.still = '';
        ghost.textContent = label;
        document.body.append(ghost);
        for (const node of nodes) {
          if (node.dataset[dataKey] === id) node.classList.add('workspace-db-reorder-source');
        }
        paint(clientX, clientY);
      }
      function clearPaint() {
        for (const node of nodes) {
          node.style.transition = '';
          node.style.transform = '';
          node.classList.remove('workspace-db-reorder-source');
        }
        delete zone.dataset.reordering;
      }
      function finish(commitDrop: boolean, clientX?: number, clientY?: number) {
        if (!live) return;
        live = false;
        active.current = false;
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('pointercancel', cancel, true);
        window.removeEventListener('keydown', key, true);
        window.removeEventListener('blur', cancel);
        window.removeEventListener('resize', cancel);
        document.body.classList.remove('workspace-db-dragging');
        if (!moved) return;
        if (clientX !== undefined && clientY !== undefined) paint(clientX, clientY);
        ghost?.remove();
        clearPaint();
        setDragging(false);
        if (commitDrop && inside) commit(dimension, id, to);
        requestAnimationFrame(() => {
          const restored = [...zone.getElementsByClassName('workspace-db-reorder-handle')]
            .find((node): node is HTMLButtonElement => node instanceof HTMLButtonElement &&
              node.dataset.reorderDimension === dimension && node.dataset.reorderId === id);
          (restored ?? (origin.isConnected ? origin : null))?.focus({ preventScroll: true });
        });
      }
      function move(event: PointerEvent) {
        if (event.pointerId !== pointer) return;
        event.preventDefault();
        if (!moved && Math.hypot(event.clientX - startX, event.clientY - startY) >= 5) activate(event.clientX, event.clientY);
        else if (moved) paint(event.clientX, event.clientY);
      }
      function up(event: PointerEvent) {
        if (event.pointerId !== pointer) return;
        finish(true, event.clientX, event.clientY);
      }
      function cancel() { finish(false); }
      function key(event: KeyboardEvent) {
        if (event.key !== 'Escape' || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        finish(false);
      }
      window.addEventListener('pointermove', move, { capture: true, passive: false });
      window.addEventListener('pointerup', up, true);
      window.addEventListener('pointercancel', cancel, true);
      window.addEventListener('keydown', key, true);
      window.addEventListener('blur', cancel);
      window.addEventListener('resize', cancel);
    },
  };
}
