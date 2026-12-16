import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ReactNode,
} from 'react';
import { t } from '../../i18n.mjs';
import { bindPaneResize } from '../../pane-resize.mjs';
import { reducedMotion } from '../../motion.mjs';
import { Button } from '../components/Controls';
import { Icon } from './Icon';
import './right-pane.css';

/** 開閉の長さ（ms）。承認されたモックの 200ms ease。動きを減らす設定では 0 */
const PANE_MS = 200;
const narrowQuery = '(max-width: 700px)';
const hasMedia = () => typeof matchMedia === 'function';
const subscribeNarrow = (listener: () => void) => {
  if (!hasMedia()) return () => {};
  const media = matchMedia(narrowQuery);
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
};
const narrowSnapshot = () => hasMedia() && matchMedia(narrowQuery).matches;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const storageKey = (kind: string) => `pleiad-pane-width:${kind === 'row' ? 'db-row' : kind}`;
const readWidth = (kind: string) => {
  try {
    const value = Number(localStorage.getItem(storageKey(kind)));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch { return null; }
};
const writeWidth = (kind: string, width: number) => {
  try { localStorage.setItem(storageKey(kind), String(Math.round(width))); } catch { /* 保存できなくても開閉は動く */ }
};

export type RightPaneSpec = {
  kind: 'row' | 'comments';
  label: string;
  heading?: ReactNode;
  actions?: ReactNode;
  onClose: () => void;
  closeLabel?: string;
  closeWithBack?: boolean;
  /** Page name shown next to the back arrow when the panel fills the body */
  backLabel?: string;
  forceFull?: boolean;
  focusClose?: boolean;
  /** Called once the panel has closed and the body is back, to give focus to the opener */
  returnFocus?: () => void;
  className?: string;
  bodyClassName?: string;
};

type Entry = { owner: object; spec: RightPaneSpec & { children: ReactNode } };
type RightPaneApi = {
  show: (owner: object, spec: RightPaneSpec & { children: ReactNode }) => void;
  hide: (owner: object) => void;
};
const RightPaneContext = createContext<RightPaneApi | null>(null);

/** The nearest right panel of the page. Database blocks inside a document use the document's panel, not one inside the block. */
export function useRightPane() {
  return useContext(RightPaneContext);
}

/** Publishes a panel into the nearest RightPaneProvider. The owner object must be stable for the lifetime of the opener. */
export function RightPanePortal({ owner, spec, children }: {
  owner: object; spec: RightPaneSpec; children: ReactNode;
}) {
  const api = useRightPane();
  useEffect(() => {
    if (!api) return;
    api.show(owner, { ...spec, children });
    return () => api.hide(owner);
  }, [api, owner, spec, children]);
  return null;
}

/** A page-width split whose right end hosts database rows and comments. The host owns width, motion, keyboard resize, and the three ways to close. */
export function RightPaneProvider({ children }: { children: ReactNode }) {
  const shell = useRef<HTMLDivElement>(null);
  const grip = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const lastShown = useRef<Entry | null>(null);
  const [entry, setEntry] = useState<Entry | null>(null);
  const [shown, setShown] = useState<Entry | null>(null);
  const [open, setOpen] = useState(false);
  const [area, setArea] = useState(0);
  const [chosenWidth, setChosenWidth] = useState<number | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const narrowWindow = useSyncExternalStore(subscribeNarrow, narrowSnapshot);

  const api = useMemo<RightPaneApi>(() => ({
    show: (owner, spec) => setEntry({ owner, spec }),
    hide: owner => setEntry(current => current?.owner === owner ? null : current),
  }), []);

  useEffect(() => {
    const node = shell.current;
    if (!node) return;
    const measure = () => setArea(node.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setAdjusting(false);
    if (entry) {
      setShown(entry);
      const frame = requestAnimationFrame(() => setOpen(true));
      return () => cancelAnimationFrame(frame);
    }
    setOpen(false);
    const wait = reducedMotion() ? 0 : PANE_MS;
    const timer = setTimeout(() => setShown(null), wait);
    return () => clearTimeout(timer);
  }, [entry]);

  const spec = shown?.spec;
  const kind = spec?.kind ?? 'row';
  useEffect(() => { setChosenWidth(null); }, [kind]);

  const narrow = area > 0 && area < 760;
  const full = narrowWindow || narrow || Boolean(spec?.forceFull);
  const limits = useMemo(() => {
    if (full) return { min: area, max: area };
    return { min: Math.max(Math.round(area * 0.39), 320), max: Math.round(area * 0.67) };
  }, [area, full]);
  const width = full ? area : clamp(chosenWidth ?? readWidth(kind) ?? area * 0.5, limits.min, limits.max);
  const widthRef = useRef(width);
  widthRef.current = width;
  const limitsRef = useRef(limits);
  limitsRef.current = limits;

  const close = useCallback(() => spec?.onClose(), [spec]);
  useEffect(() => {
    if (shown) { lastShown.current = shown; return; }
    const last = lastShown.current;
    lastShown.current = null;
    if (last) requestAnimationFrame(() => last.spec.returnFocus?.());
  }, [shown]);
  useEffect(() => {
    if (open && !wasOpen.current && entry?.spec.focusClose) closeButton.current?.focus({ preventScroll: true });
    wasOpen.current = open;
  }, [open, entry]);
  useEffect(() => {
    const node = grip.current;
    if (!node) return;
    return bindPaneResize(node, (event: PointerEvent) => {
      if (full) return null;
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = widthRef.current;
      let next = startWidth;
      return {
        move: (moveEvent: PointerEvent) => {
          const current = limitsRef.current;
          next = clamp(startWidth + startX - moveEvent.clientX, current.min, current.max);
          setAdjusting(true);
          setChosenWidth(next);
        },
        end: () => writeWidth(kind, next),
      };
    });
  }, [full, kind]);

  function resizeByKey(event: React.KeyboardEvent<HTMLDivElement>) {
    if (full) return;
    const current = limitsRef.current;
    let next: number | undefined;
    if (event.key === 'ArrowLeft') next = widthRef.current + 16;
    else if (event.key === 'ArrowRight') next = widthRef.current - 16;
    else if (event.key === 'Home') next = current.min;
    else if (event.key === 'End') next = current.max;
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const width = clamp(next, current.min, current.max);
    setAdjusting(true);
    setChosenWidth(width);
    writeWidth(kind, width);
  }

  function keyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!entry || event.key !== 'Escape' || event.defaultPrevented) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && shell.current?.contains(active) &&
      active.matches('input, textarea, select, [contenteditable=true]')) {
      active.blur();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    close();
  }

  function pointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (!entry || full) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('button, input, textarea, select, a, [contenteditable], [role=button], [role=menu], [role=dialog], .workspace-db-toolbar, .workspace-db-view-tabs, .wp-format, .wp-actions, .wp-comment-pop')) return;
    close();
  }

  const mainInert = Boolean(entry && full);
  const backed = full && Boolean(spec?.closeWithBack);
  return <RightPaneContext.Provider value={api}>
    <div ref={shell} className="wp-right-pane-shell" data-open={open || undefined} data-full={full || undefined} data-auto-full={(narrowWindow || narrow) || undefined} data-window-full={narrowWindow || undefined} onKeyDown={keyDown}>
      <div className="wp-right-pane-main" inert={mainInert} onPointerDown={pointerDown}>{children}</div>
      <div className="wp-right-pane-wrap" data-adjusting={adjusting || undefined}
        style={{ width: open ? width : 0 }}>
        {shown && spec && <aside ref={pane} className={`wp-right-pane ${spec.className ?? ''}`} role={full ? 'dialog' : 'complementary'}
          aria-modal={full || undefined} aria-label={spec.label} style={{ width: full ? '100%' : width }}>
          {!full && <div ref={grip} className="wp-right-pane-grip" role="separator" aria-orientation="vertical" tabIndex={0}
            aria-label={t('workspacePages.panes.width')} aria-valuemin={limits.min} aria-valuemax={limits.max} aria-valuenow={Math.round(width)}
            onKeyDown={resizeByKey} />}
          <div className="wp-right-pane-card">
            <div className="wp-right-pane-bar">
              {backed && <Button ref={closeButton} type="button" className="wp-pane-back" aria-label={spec.closeLabel ?? t('workspacePages.actions.close')}
                onClick={close}><Icon name="back" />{spec.backLabel && <span>{spec.backLabel}</span>}</Button>}
              {spec.heading}{spec.actions}
              {!backed && <Button ref={closeButton} type="button" className="wp-icon-button" aria-label={spec.closeLabel ?? t('workspacePages.actions.close')}
                onClick={close}><Icon name="close" /></Button>}
            </div>
            <div className={`wp-right-pane-scroll ${spec.bodyClassName ?? ''}`}>{spec.children}</div>
          </div>
        </aside>}
      </div>
    </div>
  </RightPaneContext.Provider>;
}
