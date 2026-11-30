import { useState } from 'react';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { SearchIcon, SettingsIcon } from './icons';
import { settingsGroups, settingsPages } from '../../frame-settings.mjs';
import type { AppRoute, FrameState, Translate } from './types';

interface Props extends Pick<FrameState, 'route' | 'settings' | 'plus'> {
  translate: Translate;
  onNavigate: (route: AppRoute) => void;
}

export function SettingsNavigation({ route, settings, plus, translate: t, onNavigate }: Props) {
  const [query, setQuery] = useState('');
  const matches = (...labels: string[]) => labels.some(label => label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  // 左のまとまりは「Pleiad Plus」と「アプリ」の 2 つ。Plus 側が古いまとまり名（profile・account・organization・operator）で
  // 登録した項目は、Plus のまとまりに並べる。
  const groupOf = (group: string) => group === 'application' ? 'application' : 'plus';
  return <nav className="settings-menu" id="settingsNav" aria-label={t('app.settings')}>
    <label className="settings-search"><SearchIcon />
      <Input type="search" id="settingsSearch" value={query} onChange={event => setQuery(event.target.value)}
        aria-label={t('app.frame.searchSettings')} placeholder={t('app.frame.searchSettings')} />
    </label>
    {settingsGroups.map(([group, heading, rows]) => <section className="settings-group" key={group}>
      {group !== 'plus' && <h3>{t(heading)}</h3>}
      {rows.map(([id, button, panel, key]) => {
        const extension = settings.find(entry => entry.id === id);
        const label = extension?.label ?? t(key);
        // ブラウザー版（Plus が配る画面）には Pleiad Plus の登録が無い。ログインしていれば、枠が組み立てるページを出す。
        // 一般・ブラウザーは、この PC だけの設定なので、登録が無ければ出さない。
        const hidden = extension
          ? Boolean(extension.loadBody && id === 'plus' && !plus.available) || extension.visible === false
            || Boolean(extension.requiresPlus && !plus.connected)
          : id === 'plus' ? !plus.connected : ['general', 'browser'].includes(id);
        // 「請求」「組織」は Pleiad Plus のページの中にあるので、その名前でも見つかるようにする
        const keywords = id === 'plus'
          ? [label, t('settings.plus.account'), t('app.frame.consumption'), t('app.frame.organization')] : [label];
        return <Button key={id} id={button} aria-controls={panel}
          aria-pressed={route.path[0] === id && route.area === 'settings'}
          hidden={hidden} className={matches(...keywords) ? undefined : 'setting-mismatch'}
          onClick={() => onNavigate({ area: 'settings', path: [id] })}>
          <SettingsIcon name={id} />{label}
        </Button>;
      })}
      {settings.filter(entry => groupOf(entry.group) === group && !settingsPages.some(([id]) => id === entry.id)).map(entry =>
        <Button key={entry.id} id={`frame-setting-${entry.id}`} aria-controls="frameSettingBody"
          aria-pressed={route.path[0] === entry.id && route.area === 'settings'}
          hidden={entry.visible === false || !matches(entry.label) || (entry.requiresPlus && !plus.connected)}
          onClick={() => onNavigate({ area: 'settings', path: [entry.id] })}>
          <SettingsIcon name={entry.id} />{entry.label}
        </Button>)}
    </section>)}
  </nav>;
}
