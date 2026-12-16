import { t } from '../../../i18n.mjs';
import { Menu } from '../../components/Menu';
import type { OverlayAnchor } from '../../components/Popover';
import { Icon } from '../Icon';

export type PageMenuState = { anchor: OverlayAnchor; opener: HTMLElement | null };

/** Where the menu opens under a "…" button (its right edge lines up with the button's). */
export function below(button: HTMLElement): OverlayAnchor {
  const box = button.getBoundingClientRect();
  return { x: box.right, y: box.bottom + 4, alignRight: true };
}

/** The menu of one page: shared by the page list ("…" and right-click) and the page heading. */
export function PageMenu({ state, onRename, onCopyLink, onDelete, onShare, onMove, moveLabel, onClose }: {
  state: PageMenuState; onRename?: () => void; onCopyLink?: () => void; onDelete?: () => void; onShare?: () => void;
  onMove?: () => void; moveLabel?: string; onClose: () => void;
}) {
  return <Menu label={t('workspacePages.pages.pageActions')} anchor={state.anchor} opener={state.opener} onClose={onClose}
    items={[
      ...(onRename ? [{ label: t('workspacePages.actions.rename'), icon: <Icon name="pen" />, onClick: onRename }] : []),
      ...(onCopyLink ? [{ label: t('workspacePages.sharing.copyLink'), icon: <Icon name="link" />, confirm: true, onClick: onCopyLink }] : []),
      ...(onShare ? [{ label: t('workspacePages.sharing.title'), onClick: onShare }] : []),
      ...(onMove && moveLabel ? [{ label: moveLabel, onClick: onMove }] : []),
      ...(onDelete ? [{ label: t('workspacePages.actions.moveToTrash'), icon: <Icon name="trash" />, danger: true, onClick: onDelete }] : []),
    ]} />;
}
