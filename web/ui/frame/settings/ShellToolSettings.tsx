import { usePermissionConfirmation } from '../SettingsHost';
import { useEffect, useState } from 'react';
import { SettingRow } from '../../patterns/SettingRow';
import { useSettingChanges } from '../../patterns/SettingSave';
import { SettingSection } from '../../patterns/SettingSection';
import type { Translate } from '../types';
import './operation-access.css';

type Agent = { id: string; label: string; shellDefault?: string; capabilities?: { nativeShellOff?: boolean } };
type Choices = Record<string, string>;

export interface ShellToolSource {
  agents: () => readonly Agent[];
  invoke: (op: string, args?: Record<string, unknown>) => Promise<any>;
  subscribe?: (listener: (event: { type?: string }) => void) => () => void;
}

/**
 * 設定 › 操作の権限 › シェル。この PC だけの設定なので、範囲の切り替えは使わず（常にこの PC の層を読み書きする）、
 * エージェントのシェルを切って Pleiad のシェルだけを使うかを、切れるエージェントごとに選ぶ
 */
export function ShellToolSettings({ source, t }: { source: ShellToolSource; t: Translate }) {
  const { confirm, dialog } = usePermissionConfirmation();
  const changes = useSettingChanges();
  const [stored, setStored] = useState<Choices>();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const agents = source.agents().filter(agent => agent.capabilities?.nativeShellOff);

  useEffect(() => source.subscribe?.(event => {
    if (event?.type === 'prefs' || event?.type === 'settingsChanged') setRevision(value => value + 1);
  }), [source]);
  useEffect(() => {
    let alive = true;
    source.invoke('settings.get', { key: 'shellTool', scope: 'host' }).then(result => {
      const value = result?.value;
      if (alive) setStored(value && typeof value === 'object' ? value as Choices : {});
    }, () => {});
    return () => { alive = false; };
  }, [source, revision, changes.revision]);

  if (!agents.length) return null;
  async function choose(agent: Agent, pleiadOnly: boolean) {
    setError('');
    try {
      await source.invoke('settings.set', { key: 'shellTool', scope: 'host', value: { [agent.id]: pleiadOnly ? 'ply' : 'native' } });
      setRevision(value => value + 1);
    } catch (failure) {
      if ((failure as { settingFailed?: boolean }).settingFailed) return;
      setError(t('settings.shell.saveFailed', { error: String((failure as Error)?.message ?? failure) }));
    }
  }
  return <SettingSection item="shellTool" title={t('settings.shell.title')} help={t('settings.shell.help')}>
    {dialog}
    {agents.map(agent => {
      const own = stored?.[agent.id];
      const pleiadOnly = (own ?? agent.shellDefault ?? 'native') === 'ply';
      return <SettingRow item="shellTool" saveKey={'shellTool.' + agent.id} unlisted key={agent.id} label={agent.label}
        toggle={{ checked: pleiadOnly, name: t('settings.shell.plyOnly', { agent: agent.label }), disabled: !stored,
          onChange: next => confirm(!next, () => void choose(agent, next)) }} />;
    })}
    {error && <p className="oa-error" role="status">{error}</p>}
  </SettingSection>;
}
