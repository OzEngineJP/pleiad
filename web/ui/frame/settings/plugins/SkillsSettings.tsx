import type { ReactNode } from 'react';
import { t } from '../../../../i18n.mjs';
import { DocList } from './DocList';
import { useStatus, usePluginPlace, type PluginsSource } from './shared';

/**
 * 今、エージェントへ渡している Skill の一覧とオン・オフ。
 * 追加の入口は `addEntry` に置ける（一覧の末尾に出る）。今は何も渡さない
 */
export function SkillsSettings({ source, addEntry }: { source: PluginsSource; addEntry?: ReactNode }) {
  const place = usePluginPlace();
  const status = useStatus();
  return <div className="cx-block">
    <DocList source={source} kind="skill" place={place} empty={t('settings.plugins.skillsEmpty')} run={status.run}>
      {addEntry}
    </DocList>
    {status.node}
  </div>;
}
