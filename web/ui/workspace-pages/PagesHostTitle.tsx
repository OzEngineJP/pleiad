import { useRef, useState, useSyncExternalStore } from 'react';
import { t } from '../../i18n.mjs';
import { pageRoutePath, readPageRoute } from '../../frame-routes.mjs';
import { Button } from '../components/Controls';
import { Menu } from '../components/Menu';
import { Icon } from './Icon';
import type { PagesAreaOptions, PagesSectionProps } from '.';

export function PagesHostTitle({ label, path, navigate, directory }: Pick<PagesSectionProps, 'path' | 'navigate'> & {
  label: string; directory: NonNullable<PagesAreaOptions['pageHosts']>;
}) {
  const { items } = useSyncExternalStore(directory.subscribe, directory.getState);
  const hostId = readPageRoute(path)?.hostId ?? null;
  const current = hostId ? directory.nameOf(hostId) : undefined;
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const choices = [{ id: null, offline: false, name: t('workspacePages.pages.thisPc') }, ...items];
  if (!items.length && !current) return <h2 id="sideAreaTitle">{current ?? label}</h2>;
  return <h2 id="sideAreaTitle">
    <Button ref={anchor} className="wp-host-current" aria-label={t('workspacePages.pages.choosePc')}
      aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
      {current && <Icon name="monitor" />}<span>{current ?? label}{items.find(item => item.id === hostId)?.offline &&
        <small className="wp-offline">{t('workspacePages.pages.offline')}</small>}</span><Icon name="down" />
    </Button>
    {open && anchor.current && <Menu className="wp-host-menu" label={t('workspacePages.pages.choosePc')}
      anchor={{ x: anchor.current.getBoundingClientRect().left, y: anchor.current.getBoundingClientRect().bottom + 4 }}
      opener={anchor.current} onClose={() => setOpen(false)}
      items={choices.map(item => ({
        key: item.id ?? '', label: item.offline ? item.name + ' · ' + t('workspacePages.pages.offline') : item.name, icon: <Icon name="monitor" />, radio: true, checked: item.id === hostId,
        onClick: () => { if (item.id !== hostId) navigate(pageRoutePath(item.id)); },
      }))} />}
  </h2>;
}
