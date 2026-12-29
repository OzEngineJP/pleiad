import { useEffect, useState, useSyncExternalStore } from 'react';
import type { createAutoCompactionSettings } from '../../data/auto-compaction-settings.mjs';
import { AgentChip, AgentStrip } from '../../patterns/AgentStrip';
import { SettingRow } from '../../patterns/SettingRow';
import { useSettingChanges } from '../../patterns/SettingSave';
import { SettingSection } from '../../patterns/SettingSection';
import { useSettingScope } from '../settings-scope';
import type { Translate } from '../types';

type Layer = 'host' | 'account' | 'default';
type Compaction = { enabled?: boolean } & Record<string, unknown>;
type Read = { value: Compaction; items: Record<string, Layer>; default?: Compaction };
type Rebuild = { value: boolean; source: Layer; default?: boolean };

const enabledOf = (value: unknown) =>
  value && typeof value === 'object' && typeof (value as { enabled?: unknown }).enabled === 'boolean'
    ? (value as { enabled: boolean }).enabled : true;

/**
 * 設定 › チャット › 長い会話。選んだ範囲（アカウント・この PC）の層だけを読み書きする。
 * 層には変えた項目だけが入り、↺ はこの範囲で変えた項目だけを外す。「記録から組み立て直す」はこの PC だけの設定
 */
export function AutoCompactionSettings({ source, t }: {
  source: ReturnType<typeof createAutoCompactionSettings>;
  t: Translate;
}) {
  const changes = useSettingChanges();
  const scope = useSettingScope();
  const { prefs, backends } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [read, setRead] = useState<Read>();
  const [accountValue, setAccountValue] = useState<Compaction>();
  const [rebuild, setRebuild] = useState<Rebuild>();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  // 設定が変わった出来事（prefs・autoCompactionSettings）で読み直す
  const seen = JSON.stringify([prefs.autoCompaction, prefs.contextRebuild]);

  useEffect(() => {
    if (!scope) return;
    let alive = true;
    scope.get('compaction.auto').then(result => {
      if (alive && result) setRead({ value: result.value ?? {}, items: result.items ?? {}, default: result.default });
    }, () => {});
    setAccountValue(undefined);
    if (scope.scope === 'host') scope.getAt?.('compaction.auto', 'account').then(result => {
      if (alive) setAccountValue(result?.value);
    }, () => {});
    if (scope.scope === 'host') scope.get('contextRebuild').then(result => {
      if (alive && result) setRebuild({ value: result.value === true, source: result.source, default: result.default });
    }, () => {});
    return () => { alive = false; };
  }, [scope, revision, seen, changes.revision]);

  if (!scope) return null;
  const host = scope.scope === 'host';
  const targetScope = host ? t('pattern.scope.account') : undefined;
  async function run(change: () => Promise<unknown>) {
    setError('');
    try { await change(); setRevision(value => value + 1); } catch (failure) {
      if ((failure as { settingFailed?: boolean }).settingFailed) return;
      setError(String((failure as Error)?.message ?? failure));
    }
  }
  const onOff = (value: unknown) => typeof value === 'boolean' ? t(value ? 'pattern.settingRow.on' : 'pattern.settingRow.off') : undefined;
  /** 戻り先（アカウントの範囲なら既定、この PC ならアカウント）の値。停止中などで読めなければ付けない */
  const targetValueOf = (item: string) => {
    const target = host ? accountValue : read?.default;
    return onOff(item === 'enabled' ? target?.enabled : (target?.[item] as { enabled?: boolean } | undefined)?.enabled);
  };
  /** この範囲で変えた項目だけを外す ↺。変えていなければ出さない */
  const resetOf = (items: string[], name: string) => {
    const changed = items.filter(item => read?.items[item] === scope.scope);
    if (!changed.length) return undefined;
    const values = [...new Set(changed.map(targetValueOf))];
    const targetValue = values.length === 1 ? values[0] : values.includes(undefined) ? undefined
      : changed.map(id => `${backends.find(agent => agent.id === id)?.label ?? id} ${targetValueOf(id)}`).join(t('routing.settings.nameJoin'));
    return { targetScope, ...(targetValue ? { targetValue } : {}), name, onReset: () => void run(async () => {
      for (const item of changed) await scope.reset('compaction.auto', { item });
    }) };
  };

  const value = read?.value ?? {};
  const rebuilding = host && rebuild?.value === true;
  const compacted = backends.filter(backend => {
    const agent = value[backend.id];
    return backend.idleCompaction === backend.id && agent && typeof agent === 'object';
  });
  const managed = backends.filter(backend => !backend.capabilities?.compact);
  // i18n-dynamic: compaction.agentEnabled
  return <SettingSection item="compaction.auto" title={t('compaction.section')}>
    <SettingRow item="compaction.auto" saveKey="compaction.auto.enabled" label={t('compaction.autoEnabled')} help={t('compaction.autoHelp')} locked={rebuilding}
      description={rebuilding ? t('compaction.whileRebuild') : undefined} reset={resetOf(['enabled'], t('compaction.autoEnabled'))}
      toggle={{ checked: enabledOf(value), name: t('compaction.autoEnabled'),
        onChange: next => void run(() => scope.set('compaction.auto', { enabled: next })) }} />
    {enabledOf(value) && !rebuilding && compacted.length > 0 && <SettingRow item="compaction.auto" saveKey={compacted.map(({ id }) => 'compaction.auto.' + id)} sub wide label={t('compaction.agents')}
      description={managed.length ? managed.map(backend => t('compaction.agentAutoManaged', { agent: backend.label })).join(' · ') : undefined}
      reset={resetOf(compacted.map(backend => backend.id), t('compaction.agents'))}>
      <AgentStrip label={t('compaction.agents')}>
        {compacted.map(({ id }) => <AgentChip key={id} agent={id} cell={{ on: enabledOf(value[id]) }} name={t('compaction.agents')} ariaLabelKey="compaction.agentEnabled"
          saveKey={'compaction.auto.' + id} onToggle={(next = !enabledOf(value[id])) => run(() => scope.set('compaction.auto', { [id]: { enabled: next } }))} />)}
      </AgentStrip>
    </SettingRow>}
    <SettingRow item="contextRebuild" label={t('contextRebuild.name')} help={t('contextRebuild.description')} locked={!host}
      description={host ? undefined : t('contextRebuild.hostOnly')}
      reset={host && rebuild?.source === 'host' ? { targetValue: onOff(rebuild.default), onReset: () => void run(() => scope.reset('contextRebuild')) } : undefined}
      toggle={{ checked: host ? rebuild?.value === true : prefs.contextRebuild === true, name: t('contextRebuild.name'),
        onChange: next => void run(() => scope.set('contextRebuild', next)) }} />
    <p id="autoCompactionError" className="setting-error" role="status" aria-live="polite">
      {error && t('compaction.saveFailed', { error })}
    </p>
  </SettingSection>;
}
