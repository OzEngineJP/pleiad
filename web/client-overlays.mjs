import { createMenuPresentation, createMessageOverlays } from './generated/react.mjs';
import { t } from './i18n.mjs';
import { copyFromButton, COPIED_MS } from './message-actions.mjs';

/** @param {{ closeSidebarPops: () => void }} options */
export function createClientOverlays({ closeSidebarPops }) {
  const contextMenu = createMenuPresentation({ loading: t('pending.loading'), input: t('common.input'),
    copied: t('chat.message.copied'), copyFailed: t('timeline.code.copyFailed') });
  const messageOverlays = createMessageOverlays();
  function showMessageSource(source) {
    messageOverlays.source({
      ...source, copyText: copyFromButton, copiedDuration: COPIED_MS,
      labels: {
        title: t('chat.message.sourceTitle'), close: t('dialog.close'), closeHint: t('dialog.closeWithEscape'),
        copy: t('chat.message.copy'), copied: t('chat.message.copied'), sourceFor: t('chat.message.sourceFor'),
      },
    });
  }
  const closeMenu = contextMenu.close;
  function showMenu(x, y, items, title, opts) { closeSidebarPops(); return contextMenu.open(x, y, items, title, opts); }

  function showChannelMenu({ x, y, alignRight }, items, title, opener, onClose, extra = {}) {
    return showMenu(x, y, items, title, { alignRight, opener, onClose, ...extra });
  }

  return { contextMenu, showMessageSource, closeMenu, showMenu, showChannelMenu };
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
