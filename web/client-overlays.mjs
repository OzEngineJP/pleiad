import { createMenuPresentation, createMessageOverlays } from './generated/react.mjs';
import { t } from './i18n.mjs';

/** @param {{ closeSidebarPops: () => void }} options */
export function createClientOverlays({ closeSidebarPops }) {
  const contextMenu = createMenuPresentation({ loading: t('pending.loading'), input: t('common.input') });
  const messageOverlays = createMessageOverlays();
  const closeMenu = contextMenu.close;
  function showMenu(x, y, items, title, opts) { closeSidebarPops(); return contextMenu.open(x, y, items, title, opts); }

  function showChannelMenu({ x, y, alignRight }, items, title, opener, onClose) {
    return showMenu(x, y, items, title, { alignRight, opener, onClose });
  }

  return { contextMenu, messageOverlays, closeMenu, showMenu, showChannelMenu };
}

/**
 * @param {{ showUndo: (text: string, undo: null, options: { retry: boolean }) => void,
 *   showComposerError: (text: string) => void }} options
 */
export function createOperationNotices({ showUndo, showComposerError }) {
  return {
    sideNote(text, { failed = true } = {}) { showUndo(text, null, { retry: failed }); },
    composerError: showComposerError,
  };
}
