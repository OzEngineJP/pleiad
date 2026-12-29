import { useEffect, useState } from 'react';
import { useSettingChanges } from '../../patterns/SettingSave';
import { SettingRow } from '../../patterns/SettingRow';
import type { Translate } from '../types';

type Agent = { id: string; label: string; shellDefault?: string; capabilities?: { nativeShellOff?: boolean } };
type Choices = Record<string, string>;

export interface ShellToolSource {
  agents: () => readonly Agent[];
  invoke: (op: string, args?: Record<string, unknown>) => Promise<any>;
  subscribe?: (listener: (event: { type?: string }) => void) => () => void;
}

/**
 * 設定 › エージェント › 接続先 › シェルの実行方法。この PC だけの設定なので、範囲の帯は使わず（常にこの PC の層を読み書きする）、
 * エージェントのシェルを切って pleiad_shell だけを使うかを、切れるエージェントごとに選ぶ
 */
export function ShellToolSettings({ source, t }: { source: ShellToolSource; t: Translate }) {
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
  return <section className="shell-tool-settings" aria-labelledby="shellToolTitle">
    <h4 id="shellToolTitle" className="auto-compaction-sub">{t('settings.shell.title')}</h4>
    <p className="mp-note">{t('settings.shell.hostNote')}</p>
    {agents.map(agent => {
      const own = stored?.[agent.id];
      const pleiadOnly = (own ?? agent.shellDefault ?? 'native') === 'ply';
      return <SettingRow item="shellTool" saveKey={'shellTool.' + agent.id} key={agent.id} label={t('settings.shell.plyOnly', { agent: agent.label })}
        description={t('settings.shell.description')}
        source={own ? { kind: 'local', scopeName: t('pattern.scope.host') } : { kind: 'default' }}
        toggle={{ checked: pleiadOnly, name: t('settings.shell.plyOnly', { agent: agent.label }), disabled: !stored,
          onChange: next => void choose(agent, next) }} />;
    })}
    <p className="mp-note rm-strong" role="status" aria-live="polite">{error}</p>
  </section>;
}
