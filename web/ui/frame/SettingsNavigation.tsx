import { useState, type ComponentProps } from 'react';
import { Button } from '../components/Button';
import { useShownMotion } from '../components/useShownMotion';
import { Input } from '../components/Input';
import { SearchIcon, SettingsIcon } from './icons';
import { settingsGroups, settingsPages } from '../../frame-settings.mjs';
import type { AppRoute, FrameState, SettingsEntry, Translate } from './types';

interface Props extends Pick<FrameState, 'route' | 'settings' | 'plus'> {
  translate: Translate;
  onNavigate: (route: AppRoute) => void;
}

/** 設定の左の列の 1 行。出し隠し（Plus への接続・検索の絞り込み）は動きを付けて切り替える（短い動き。キー入力のたびに重くしない） */
function NavButton({ shown, ...props }: ComponentProps<typeof Button> & { shown: boolean }) {
  return <Button {...props} ref={useShownMotion<HTMLButtonElement>(shown, { kind: 'fast' })} />;
}

export function SettingsNavigation({ route, settings, plus, translate: t, onNavigate }: Props) {
  const [query, setQuery] = useState('');
  const matches = (...labels: string[]) => labels.some(label => label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  // 左のまとまりは「Pleiad Plus」「運営者」「アプリ」の 3 つ。Plus 側が古いまとまり名（profile・account・organization）で
  // 登録した項目は、Plus のまとまりに並べる。運営者のまとまりは、見せる項目が無いときは見出しごと出さない。
  const groupOf = (group: string) => group === 'application' ? 'application' : group === 'operator' ? 'operator' : 'plus';
  // Plus の設定の契約（ブラウザー版。web/plus-settings-contract.mjs）が項目を返しているときは、固定の「Pleiad Plus」の行の代わりにその項目を並べる
  const contract = settings.some(entry => entry.contract && entry.loadBody);
  const entryHidden = (entry: SettingsEntry) => entry.visible === false || Boolean((entry.requiresPlus || entry.group === 'operator') && !plus.connected);
  const entriesOf = (group: string) => settings.filter(entry => groupOf(entry.group) === group && !settingsPages.some(([id]) => id === entry.id));
  return <nav className="settings-menu" id="settingsNav" aria-label={t('app.settings')}>
    <label className="settings-search"><SearchIcon />
      <Input type="search" id="settingsSearch" value={query} onChange={event => setQuery(event.target.value)}
        aria-label={t('app.frame.searchSettings')} placeholder={t('app.frame.searchSettings')} />
    </label>
    {settingsGroups.map(([group, heading, rows]) => group === 'operator' && entriesOf(group).every(entryHidden) ? null
      : <section className="settings-group" key={group}>
      {(group !== 'plus' || (contract && entriesOf(group).some(entry => !entryHidden(entry)))) && <h3>{t(heading)}</h3>}
      {rows.map(([id, button, panel, key]) => {
        const extension = settings.find(entry => entry.id === id);
        const label = extension?.label ?? t(key);
        // ブラウザー版（Plus が配る画面）には Pleiad Plus の登録が無い。ログインしていれば、枠が組み立てるページを出す。
        // 一般・ブラウザーは、この PC だけの設定なので、登録が無ければ出さない。
        const hidden = (id === 'plus' && contract) || (extension
          ? Boolean(extension.loadBody && id === 'plus' && !plus.available) || extension.visible === false
            || Boolean(extension.requiresPlus && !plus.connected)
          : id === 'plus' ? !plus.connected : ['general', 'browser'].includes(id));
        // 「請求」「ストレージ」「組織」は Pleiad Plus のページの中にあるので、その名前でも見つかるようにする
        // （契約があるときは、固定の行ごと隠れ、Plus が返した項目が自分の名前で並ぶ）
        const keywords = id === 'plus'
          ? [label, t('settings.plus.account'), t('app.frame.consumption'), t('app.frame.storage'), t('app.frame.organization')] : [label];
        const warning = extension?.warning === true;
        return <NavButton key={id} id={button} aria-controls={panel} shown={!hidden}
          aria-pressed={route.path[0] === id && route.area === 'settings'}
          aria-label={warning ? extension?.warningLabel : undefined}
          className={matches(...keywords) ? undefined : 'setting-mismatch'}
          onClick={() => onNavigate({ area: 'settings', path: [id] })}>
          <SettingsIcon name={id} />{label}{warning && <span className="settings-warn" aria-hidden="true">⚠</span>}
        </NavButton>;
      })}
      {entriesOf(group).map(entry =>
        <NavButton key={entry.id} id={`frame-setting-${entry.id}`} aria-controls="frameSettingBody"
          aria-pressed={route.path[0] === entry.id && route.area === 'settings'}
          shown={!entryHidden(entry) && matches(entry.label, ...(entry.sub ? [entry.sub] : []))}
          onClick={() => onNavigate({ area: 'settings', path: [entry.id] })}>
          <SettingsIcon name={entry.id} />
          {entry.sub ? <span className="settings-entry-text">{entry.label}<small>{entry.sub}</small></span> : entry.label}
        </NavButton>)}
    </section>)}
  </nav>;
}
