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

/**
 * Where a new top-level page goes. A first choice is asked once (both places usable) and then the host remembers it.
 * `unreachable`: Plus cannot be reached right now, so it cannot be picked (the reason is shown in its place).
 */
export function PlaceChoiceDialog({ onPick, onClose, unreachable = false }: { onPick: (place: Place) => void; onClose: () => void; unreachable?: boolean }) {
  const label = t('workspacePages.places.choiceTitle');
  return <Dialog label={label} onClose={onClose} className="wp-sharing wp-place-dialog">
    <header className="wp-sharing-head"><h2>{label}</h2><DialogClose onClose={onClose} /></header>
    <ul className="wp-place-options">
      {(['pc', 'plus'] as const).map(place => <li key={place}>
        <Button type="button" className="wp-place-option" disabled={place === 'plus' && unreachable} onClick={() => onPick(place)}>
          {placeIcon(place)}
          <span><strong>{placeName(place)}</strong><small>{place === 'plus' && unreachable
            ? t('workspacePages.places.plusUnreachableReason') : t(`workspacePages.places.${place}Hint`)}</small></span>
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
 * Creates a page at the top, in the place the person wants. With both places usable and no choice remembered by the host it
 * asks first (the dialog is `dialog`, to be rendered by the caller); a section's own "＋" names the place and never asks.
 * While Plus cannot be reached it asks too (Plus is shown, but cannot be picked), unless the host remembers this PC: a page
 * goes to this PC only when the person says so, and that choice is not remembered (it was made for the outage).
 */
export function usePlaceChoice(store: PagesStore) {
  const states = useStore(store, state => state.placeStates);
  const remembered = useStore(store, state => state.defaultPlace) ?? undefined;
  const [asking, setAsking] = useState<{ database: boolean; done: (page: Created) => void } | null>(null);
  const unreachable = Boolean(states?.pc && states.plus === 'unavailable');
  const both = Boolean(states?.pc && states.plus === 'ready');
  return {
    create(database: boolean, done: (page: Created) => void) {
      const stored = both || unreachable ? remembered : undefined;
      if ((both || unreachable) && (!stored || (unreachable && stored === 'plus'))) setAsking({ database, done });
      else done(store.create(null, database, false, undefined, stored));
    },
    dialog: asking && <PlaceChoiceDialog unreachable={unreachable} onClose={() => setAsking(null)} onPick={place => {
      if (!unreachable) store.chooseDefaultPlace(place);
      setAsking(null);
      asking.done(store.create(null, asking.database, false, undefined, place));
    }} />,
  };
}
