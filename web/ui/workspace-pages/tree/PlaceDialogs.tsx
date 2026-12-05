import { useState, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { t } from '../../../i18n.mjs';
import { Button } from '../../components/Controls';
import { Dialog, DialogClose } from '../../components/Dialog';
import { Icon } from '../Icon';
import type { Place } from '../model';
import type { PagesStore } from '../pages-store';

type Created = ReturnType<PagesStore['create']>;

/** What the guide's two buttons do (the host's sign-in, and Plus's payment page). Absent: the button is not shown. */
export type PlusEntrance = { signIn?: () => void; billing?: () => void };

// i18n-dynamic: ui:workspacePages.places.
export const placeIcon = (place: Place) => <Icon name={place === 'pc' ? 'monitor' : 'cloud'} />;
export const placeName = (place: Place) => t(place === 'pc' ? 'workspacePages.places.pc' : 'workspacePages.places.plus');

const storageKey = 'pleiad.pages.defaultPlace';
function remembered(): Place | undefined {
  try {
    const value = window.localStorage.getItem(storageKey);
    return value === 'pc' || value === 'plus' ? value : undefined;
  } catch {
    return undefined;
  }
}
function remember(place: Place) {
  try { window.localStorage.setItem(storageKey, place); } catch { /* the choice is asked again next time */ }
}

/** Where a new top-level page goes. A first choice is asked once (both places usable) and then remembered. */
export function PlaceChoiceDialog({ onPick, onClose }: { onPick: (place: Place) => void; onClose: () => void }) {
  const label = t('workspacePages.places.choiceTitle');
  return <Dialog label={label} onClose={onClose} className="wp-sharing wp-place-dialog">
    <header className="wp-sharing-head"><h2>{label}</h2><DialogClose onClose={onClose} /></header>
    <ul className="wp-place-options">
      {(['pc', 'plus'] as const).map(place => <li key={place}>
        <Button type="button" className="wp-place-option" onClick={() => onPick(place)}>
          {placeIcon(place)}
          <span><strong>{placeName(place)}</strong><small>{t(`workspacePages.places.${place}Hint`)}</small></span>
        </Button>
      </li>)}
    </ul>
  </Dialog>;
}

/** What Plus adds, for someone who has none of it: three rows with a line each, then the way in. */
export function PlusGuideDialog({ entrance, signedOut, onClose }: { entrance?: PlusEntrance; signedOut: boolean; onClose: () => void }) {
  const label = t('workspacePages.places.guideTitle');
  const rows: [ReactNode, string][] = [[<Icon key="a" name="cloud" />, 'sync'], [<Icon key="b" name="link" />, 'share'], [<Icon key="c" name="people" />, 'team']];
  const signIn = signedOut ? entrance?.signIn : undefined;
  return <Dialog label={label} onClose={onClose} className="wp-sharing wp-place-dialog">
    <header className="wp-sharing-head"><h2>{label}</h2><DialogClose onClose={onClose} /></header>
    <ul className="wp-place-options">
      {rows.map(([icon, key]) => <li key={key} className="wp-place-row">
        {icon}
        <span><strong>{t(`workspacePages.places.guide.${key}`)}</strong><small>{t(`workspacePages.places.guide.${key}Hint`)}</small></span>
      </li>)}
    </ul>
    {(signIn || entrance?.billing) && <div className="wp-sharing-actions">
      {signIn && <Button type="button" className="btn" onClick={() => { onClose(); signIn(); }}>{t('settings.remote.groups.plusLogin')}</Button>}
      {entrance?.billing && <Button type="button" className="btn btn-primary" onClick={() => { onClose(); entrance.billing?.(); }}>{t('settings.plus.getPlus')}</Button>}
    </div>}
  </Dialog>;
}

/**
 * Creates a page at the top, in the place the person wants. With both places usable and no remembered choice it asks first
 * (the dialog is `dialog`, to be rendered by the caller); a section's own "＋" names the place and never asks.
 */
export function usePlaceChoice(store: PagesStore) {
  const states = useStore(store, state => state.placeStates);
  const [asking, setAsking] = useState<{ database: boolean; done: (page: Created) => void } | null>(null);
  const both = Boolean(states?.pc && states.plus === 'ready');
  return {
    create(database: boolean, done: (page: Created) => void) {
      const stored = both ? remembered() : undefined;
      if (both && !stored) setAsking({ database, done });
      else done(store.create(null, database, false, undefined, stored));
    },
    dialog: asking && <PlaceChoiceDialog onClose={() => setAsking(null)} onPick={place => {
      remember(place);
      setAsking(null);
      asking.done(store.create(null, asking.database, false, undefined, place));
    }} />,
  };
}
