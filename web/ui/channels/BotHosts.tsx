// bot のページの「動かし方」の、ホストごとの欄（タブ・メインのホストと同じ／このホスト専用）。2 台より多い時だけ BotPage が出す。
import { useRef } from 'react';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { Select } from '../components/Input';
import { Tabs } from '../components/Tabs';

export type BotHostTab = { id: string; name: string; main: boolean; off: boolean; stopped: boolean; dead: boolean };

export function BotHostTabs({ tabs, selected, panelId, pick }: { tabs: BotHostTab[]; selected: string; panelId: string; pick: (id: string) => void }) {
  const shown = useRef('');
  return <Tabs label={t('channels:bot.hosts.label')} className="seg ch-view-seg bp-hosts" panelId={panelId} selected={selected} onSelect={pick}
    // 選んだタブは、横にあふれた時も見える所へ（選び直した時だけ。描き直しのたびには動かさない）
    activeTabRef={node => {
      if (!node || shown.current === selected) return;
      shown.current = selected;
      node.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }}
    items={tabs.map(tab => ({
      id: tab.id,
      title: tab.name,
      label: <span className={tab.off ? 'bp-host down' : tab.id === selected ? 'bp-host on' : 'bp-host'}>
        {tab.dead && <svg className="i" viewBox="0 0 24 24" role="img" aria-label={t('channels:bot.hosts.noUsable')}><path d="M12 3.5l9.5 16.5h-19z" /><path d="M12 10v4.5M12 17.2v.3" /></svg>}
        <span className="tn">{tab.name}</span>
        {tab.main && <span className="mainmark" title={t('channels:bot.hosts.main')}>{t('channels:bot.hosts.mainShort')}</span>}
        {tab.off && <span className="visually-hidden">{tab.stopped ? t('composer.place.status.cloudStopped') : t('channels:bot.hosts.offline')}</span>}
      </span>,
    }))} />;
}

/** メインでないホストのタブの下の 1 行 */
export function BotHostFollow({ name, own, disabled, change, makeMain }: {
  name: string; own: boolean; disabled: boolean; change: (own: boolean) => void; makeMain: () => void;
}) {
  return <div className="bp-kvr bp-activity bp-follow">
    <Select className="mem-control" aria-label={t('channels:bot.hosts.follow', { name })} disabled={disabled}
      value={own ? 'own' : 'same'} onChange={e => change(e.currentTarget.value === 'own')}>
      <option value="same">{t('channels:bot.hosts.same')}</option>
      <option value="own">{t('channels:bot.hosts.own')}</option>
    </Select>
    <Button type="button" className="btn link bp-tomain" disabled={disabled} onClick={makeMain}>{t('channels:bot.hosts.makeMain')}</Button>
  </div>;
}
