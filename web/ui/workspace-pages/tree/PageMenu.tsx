import { t } from '../../../i18n.mjs';
import { Menu } from '../../components/Menu';
import type { OverlayAnchor } from '../../components/Popover';
import { Icon } from '../Icon';
import type { Place } from '../model';

export type PageMenuState = { anchor: OverlayAnchor; opener: HTMLElement | null };

/** Where the menu opens under a "…" button (its right edge lines up with the button's). */
export function below(button: HTMLElement): OverlayAnchor {
  const box = button.getBoundingClientRect();
  return { x: box.right, y: box.bottom + 4, alignRight: true };
}

/**
 * The menu of one page: shared by the page list ("…" and right-click) and the page heading.
 * Every item has an icon; the keys that do the same thing are shown at the right (F2, Ctrl+L); the delete sits after a separator.
 * `moveTo` is where "move" sends the page, and picks its icon (the PC's monitor, Plus's cloud).
 */
export function PageMenu({ state, onRename, onCopyLink, onDelete, onShare, onMove, moveLabel, moveTo, onClose }: {
  state: PageMenuState; onRename?: () => void; onCopyLink?: () => void; onDelete?: () => void; onShare?: () => void;
  onMove?: () => void; moveLabel?: string; moveTo?: Place; onClose: () => void;
}) {
  const before = [
    ...(onRename ? [{ label: t('workspacePages.actions.rename'), icon: <Icon name="pen" />, hint: 'F2', onClick: onRename }] : []),
    ...(onCopyLink ? [{ label: t('workspacePages.sharing.copyLink'), icon: <Icon name="link" />, hint: 'Ctrl+L', confirm: true, onClick: onCopyLink }] : []),
    ...(onShare ? [{ label: t('workspacePages.sharing.title'), icon: <Icon name="people" />, onClick: onShare }] : []),
    ...(onMove && moveLabel ? [{ label: moveLabel, icon: <Icon name={moveTo === 'pc' ? 'monitor' : 'cloud'} />, onClick: onMove }] : []),
  ];
  return <Menu label={t('workspacePages.pages.pageActions')} anchor={state.anchor} opener={state.opener} onClose={onClose}
    items={[
      ...before,
      ...(onDelete ? [...(before.length ? [{ sep: true as const }] : []),
        { label: t('workspacePages.actions.moveToTrash'), icon: <Icon name="trash" />, danger: true, onClick: onDelete }] : []),
    ]} />;
}
