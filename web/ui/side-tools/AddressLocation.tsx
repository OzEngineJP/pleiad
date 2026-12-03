import { Fragment, type MouseEvent } from 'react';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { BrowserIcon } from './BrowserIcon';

type Crumb = { name: string; path: string };
export type AddressLocationProps = {
  location: { kind: 'saved' | 'path' | 'app' | 'phone-file' | 'text'; label: string };
  parts: Crumb[];
  folder: Crumb | null;
  hasParent: boolean;
  onEdit: () => void;
  onOpen: (path: string, newTab: boolean) => void;
};

export function AddressLocation({ location, parts, folder, hasParent, onEdit, onOpen }: AddressLocationProps) {
  if (location.kind === 'saved') return <>
    <span className="bu-saved"><BrowserIcon name="saved" />{t('tabs:address.savedVersion')}</span>
    <span className="bu-saved-title">{location.label}</span>
  </>;
  if (location.kind === 'phone-file') return <>{hasParent && '… › '}<span className="bu-phone-filename">{location.label}</span></>;
  if (location.kind === 'app') return <>{folder && <>
    <Button className="bu-crumb" onClick={event => { event.stopPropagation(); onOpen(folder.path, false); }}>{folder.name}</Button>{' › '}
  </>}{location.label}</>;
  if (location.kind !== 'path') return <>{location.label}</>;
  return <>{parts.map(({ name, path }, index) => {
    const current = index === parts.length - 1;
    const open = (event: MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      if (current) onEdit();
      else onOpen(path, event.ctrlKey || event.metaKey || event.button === 1);
    };
    return <Fragment key={path}>
      <Button className={current ? 'bu-crumb bu-current' : 'bu-crumb'} title={path} onClick={open} onAuxClick={event => {
        if (event.button === 1) { event.preventDefault(); open(event); }
      }}>{name}</Button>
      {!current && <span className="bu-separator">›</span>}
      {index === 0 && <span className="bu-ellipsis" hidden>…</span>}
    </Fragment>;
  })}</>;
}
