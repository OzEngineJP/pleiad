import { t } from '../../../i18n.mjs';
import { useState, type ReactNode } from 'react';
import { Menu, type MenuItem } from '../../components/Menu';
import type { OverlayAnchor } from '../../components/Popover';
import { below } from '../tree/PageMenu';
import { Action, Icon } from './controls';
import { colorNames, optionColors, randomColor, type Option, type OptionColor } from './model';

/** The colour of an option: a small dot inside its pill (the pill itself stays neutral) */
export function OptionDot({ color }: { color?: OptionColor }) {
  return <svg className="workspace-db-dot" data-color={color ?? 'default'} viewBox="0 0 8 8" aria-hidden="true" focusable="false">
    <circle cx="4" cy="4" r="4" />
  </svg>;
}

export const newOption = (label: string): Option => ({ id: crypto.randomUUID(), label, color: randomColor() });
const withColor = ({ id, label }: Option, color: OptionColor): Option => color === 'default' ? { id, label } : { id, label, color };

export type OptionEdits = {
  rename: (label: string) => void;
  color: (color: OptionColor) => void;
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

function optionItems(option: Option, first: boolean, last: boolean, edits: OptionEdits): MenuItem[] {
  return [
    { input: { placeholder: t('workspacePages.properties.optionName'), value: option.label, onCommit: edits.rename } },
    { sep: true },
    { head: t('workspacePages.properties.optionColor') },
    ...optionColors.map(color => ({
      key: color, label: colorNames[color], icon: <OptionDot color={color} />, radio: true,
      checked: (option.color ?? 'default') === color, onClick: () => edits.color(color),
    })),
    { sep: true },
    { label: t('workspacePages.properties.moveOptionUp'), icon: <Icon name="up" />, disabled: first, onClick: () => edits.move(-1) },
    { label: t('workspacePages.properties.moveOptionDown'), icon: <Icon name="down" />, disabled: last, onClick: () => edits.move(1) },
    { sep: true },
    { label: t('workspacePages.actions.delete'), icon: <Icon name="trash" />, danger: true, onClick: edits.remove },
  ];
}

/** One option with its "…" menu (name, colour, place, delete) — the shared menu, as the page list's "…" */
export function OptionRow({ option, first, last, edits, children }: {
  option: Option; first: boolean; last: boolean; edits?: OptionEdits; children: ReactNode;
}) {
  const [menu, setMenu] = useState<{ anchor: OverlayAnchor; opener: HTMLElement } | null>(null);
  if (!edits) return <>{children}</>;
  return <div className="workspace-db-option">
    {children}
    <Action icon="more" label={t('workspacePages.properties.optionActions', { name: option.label })} aria-haspopup="menu"
      aria-expanded={Boolean(menu)} onClick={event => setMenu({ anchor: below(event.currentTarget), opener: event.currentTarget })} />
    {menu && <Menu label={t('workspacePages.properties.optionActions', { name: option.label })} anchor={menu.anchor} opener={menu.opener}
      onClose={() => setMenu(null)} items={optionItems(option, first, last, edits)} />}
  </div>;
}
