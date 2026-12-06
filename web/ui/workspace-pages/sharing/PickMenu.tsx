import { useRef, useState } from 'react';
import { t } from '../../../i18n.mjs';
import { Button } from '../../components/Controls';
import { Menu, type MenuItem } from '../../components/Menu';
import type { OverlayAnchor } from '../../components/Popover';
import { below } from '../tree/PageMenu';

/**
 * The one way this dialog chooses among a few things: a button that says the current choice and opens the shared Menu.
 * Esc, the arrow keys and the return of focus to the button are the shared Menu's.
 */
export function PickMenu({ text, name, items, disabled, ghost }: {
  /** What the button says: the current choice. */
  text: string;
  /** What the choice is about, for reading aloud and for the list's name. */
  name: string;
  items: readonly MenuItem[];
  disabled?: boolean;
  /** A button of the row's end (no outline of its own until hovered). */
  ghost?: boolean;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<OverlayAnchor>();
  return <>
    <Button ref={button} className={`btn wp-sharing-pick${ghost ? ' btn-quiet' : ''}`} aria-haspopup="menu" aria-expanded={Boolean(anchor)}
      aria-label={`${name}: ${text}`} disabled={disabled} onClick={() => button.current && setAnchor(below(button.current))}>
      <span>{text}</span>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg>
    </Button>
    {anchor && <Menu label={name} items={items} anchor={anchor} opener={button.current} onClose={() => setAnchor(undefined)}
      labels={{ loading: t('common.loading'), input: name }} />}
  </>;
}
