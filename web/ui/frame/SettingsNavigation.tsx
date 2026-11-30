import { useState } from 'react';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { SearchIcon, SettingsIcon } from './icons';
import { accountSettings, plusSettings, plusSettingVisible, settingsGroups, settingsPages } from '../../frame-settings.mjs';
import type { AppRoute, FrameState, Translate } from './types';

interface Props extends Pick<FrameState, 'route' | 'settings' | 'plus'> {
  translate: Translate;
  onNavigate: (route: AppRoute) => void;
}

export function SettingsNavigation({ route, settings, plus, translate: t, onNavigate }: Props) {
  const [query, setQuery] = useState('');
  const matches = (label: string) => label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  return <nav className="settings-menu" id="settingsNav" aria-label={t('app.settings')}>
    <label className="settings-search"><SearchIcon />
      <Input type="search" id="settingsSearch" value={query} onChange={event => setQuery(event.target.value)}
        aria-label={t('app.frame.searchSettings')} placeholder={t('app.frame.searchSettings')} />
    </label>
    {settingsGroups.map(([group, heading, rows]) => <section className="settings-group" key={group}>
      <h3>{group === 'organization' && plus.settings?.organizationName || t(heading)}</h3>
      {rows.map(([id, button, panel, key]) => {
        const extension = settings.find(entry => entry.id === id);
        const label = extension?.label ?? t(key);
        const hostControlled = ['general', 'browser', 'plus'].includes(id);
        const plusHidden = plusSettings.has(id) && !plusSettingVisible(id, plus, extension);
        return <Button key={id} id={button} aria-controls={panel}
          aria-pressed={route.path[0] === id && ['settings', 'account'].includes(route.area)}
          hidden={plusHidden || (id === 'plus' && extension?.loadBody && !plus.available) || (extension?.requiresPlus && !plus.connected)
            || (extension?.visible === false) || (hostControlled && !extension)} className={matches(label) ? undefined : 'setting-mismatch'}
          onClick={() => onNavigate({ area: accountSettings.has(id) ? 'account' : 'settings', path: [id] })}>
          <SettingsIcon name={id} />{label}
        </Button>;
      })}
      {settings.filter(entry => entry.group === group && !settingsPages.some(([id]) => id === entry.id)).map(entry =>
        <Button key={entry.id} id={`frame-setting-${entry.id}`} aria-controls="frameSettingBody"
          aria-pressed={route.path[0] === entry.id && ['settings', 'account'].includes(route.area)}
          hidden={entry.visible === false || !matches(entry.label) || (entry.requiresPlus && !plus.connected)}
          onClick={() => onNavigate({ area: ['profile', 'account', 'organization', 'operator'].includes(group) ? 'account' : 'settings', path: [entry.id] })}>
          <SettingsIcon name={entry.id} />{entry.label}
        </Button>)}
    </section>)}
  </nav>;
}
