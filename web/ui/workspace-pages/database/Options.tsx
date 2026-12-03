import { t } from '../../../i18n.mjs';
import { closeEmojiPicker, openEmojiPicker } from '../../../emoji-picker.mjs';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Menu, type MenuItem } from '../../components/Menu';
import type { OverlayAnchor } from '../../components/Popover';
import { below } from '../tree/PageMenu';
import { optionIconsAllowed, useCapabilities } from './capabilities';
import { Action, Icon } from './controls';
import { colorNames, optionColors, randomColor, type Option, type OptionColor } from './model';

const NO_ICON = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM5.6 5.6l12.8 12.8';

/** The colour of an option: a small dot inside its pill (the pill itself stays neutral) */
export function OptionDot({ color }: { color?: OptionColor }) {
  return <svg className="workspace-db-dot" data-color={color ?? 'default'} viewBox="0 0 8 8" aria-hidden="true" focusable="false">
    <circle cx="4" cy="4" r="4" />
  </svg>;
}

export const newOption = (label: string): Option => ({ id: crypto.randomUUID(), label, color: randomColor() });
const withColor = ({ id, label, icon }: Option, color: OptionColor): Option => ({
  id, label, ...(color !== 'default' && { color }), ...(icon && { icon }),
});
const withIcon = ({ id, label, color }: Option, icon?: string): Option => ({
  id, label, ...(color && color !== 'default' && { color }), ...(icon && { icon }),
});

export type OptionEdits = {
  rename: (label: string) => void;
  color: (color: OptionColor) => void;
  icon: (icon?: string) => void;
  move: (direction: -1 | 1) => void;
  remove: () => void;
};

/**
 * The edits of one option, the same in the column settings and in a cell: a name another option has is refused
 * (the hosts keep the names unique), and removing goes through `onRemove` when the caller asks first.
 */
export function optionEdits(options: Option[], setOptions: (next: Option[]) => void, onError: (message: string) => void,
  onRemove?: (option: Option) => void) {
  return (option: Option, index: number): OptionEdits => ({
    rename: label => {
      if (label === option.label) return;
      if (options.some(item => item.id !== option.id && item.label === label)) {
        onError(t('workspacePages.properties.optionTaken', { name: label }));
        return;
      }
      setOptions(options.map(item => item.id === option.id ? { ...item, label } : item));
    },
    color: color => setOptions(options.map(item => item.id === option.id ? withColor(item, color) : item)),
    icon: icon => setOptions(options.map(item => item.id === option.id ? withIcon(item, icon) : item)),
    move: direction => {
      const to = index + direction;
      if (to < 0 || to >= options.length) return;
      const next = [...options];
      [next[index], next[to]] = [next[to], next[index]];
      setOptions(next);
    },
    remove: () => onRemove ? onRemove(option) : setOptions(options.filter(item => item.id !== option.id)),
  });
}

function optionItems(option: Option, first: boolean, last: boolean, edits: OptionEdits, onPickIcon?: () => void, reorder = true): MenuItem[] {
  return [
    { input: { placeholder: t('workspacePages.properties.optionName'), value: option.label, onCommit: edits.rename } },
    ...(onPickIcon ? [
      { sep: true as const },
      {
        label: t('workspacePages.properties.optionIcon'),
        icon: <Icon name="icon" />,
        hint: option.icon ? () => <span className="hint workspace-db-option-icon" aria-hidden="true">{option.icon}</span> : undefined,
        onClick: onPickIcon,
      },
    ] : []),
    { sep: true },
    { head: t('workspacePages.properties.optionColor') },
    ...optionColors.map(color => ({
      key: color, label: colorNames[color], icon: <OptionDot color={color} />, radio: true,
      checked: (option.color ?? 'default') === color, onClick: () => edits.color(color),
    })),
    ...(reorder ? [
      { sep: true as const },
      { label: t('workspacePages.properties.moveOptionUp'), icon: <Icon name="up" />, disabled: first, onClick: () => edits.move(-1) },
      { label: t('workspacePages.properties.moveOptionDown'), icon: <Icon name="down" />, disabled: last, onClick: () => edits.move(1) },
    ] : []),
    { sep: true },
    { label: t('workspacePages.actions.delete'), icon: <Icon name="trash" />, danger: true, onClick: edits.remove },
  ];
}

/** One option with its "…" menu (name, icon, colour, place, delete) — the shared menu, as the page list's "…" */
export function OptionRow({ option, first, last, edits, reorder = true, children }: {
  option: Option; first: boolean; last: boolean; edits?: OptionEdits; reorder?: boolean; children: ReactNode;
}) {
  const iconsAllowed = optionIconsAllowed(useCapabilities());
  const [menu, setMenu] = useState<{ anchor: OverlayAnchor; opener: HTMLElement } | null>(null);
  const picking = useRef(false);
  useEffect(() => () => { if (picking.current) closeEmojiPicker(); }, []);
  if (!edits) return <>{children}</>;
  function pickIcon(opener: HTMLElement) {
    picking.current = true;
    void openEmojiPicker({
      anchor: opener,
      title: t('workspacePages.properties.optionIconTitle', { name: option.label }),
      current: option.icon ?? '',
      resetLabel: t('workspacePages.properties.noIcon'),
      resetHint: '',
      resetIcon: NO_ICON,
      onPick: emoji => edits?.icon(emoji),
      onReset: () => edits?.icon(undefined),
      onClose: () => {
        picking.current = false;
        if (opener.isConnected) opener.focus({ preventScroll: true });
      },
    });
  }
  return <div className="workspace-db-option">
    {children}
    <Action icon="more" label={t('workspacePages.properties.optionActions', { name: option.label })} aria-haspopup="menu"
      aria-expanded={Boolean(menu)} onClick={event => {
        closeEmojiPicker();
        setMenu({ anchor: below(event.currentTarget), opener: event.currentTarget });
      }} />
    {menu && <Menu label={t('workspacePages.properties.optionActions', { name: option.label })} anchor={menu.anchor} opener={menu.opener}
      onClose={() => setMenu(null)} items={optionItems(option, first, last, edits, iconsAllowed ? () => pickIcon(menu.opener) : undefined, reorder)} />}
  </div>;
}
