import { useEffect, useState, useSyncExternalStore } from 'react';
import type { createAutoCompactionSettings } from '../../data/auto-compaction-settings.mjs';
import { useSettingChanges } from '../../patterns/SettingSave';
import { SettingRow, type SettingSource } from '../../patterns/SettingRow';
import { useSettingScope } from '../settings-scope';
import type { Translate } from '../types';

type Layer = 'host' | 'account' | 'default';
type Compaction = { enabled?: boolean } & Record<string, unknown>;
type Read = { value: Compaction; items: Record<string, Layer> };
type Rebuild = { value: boolean; source: Layer };

const enabledOf = (value: unknown) =>
  value && typeof value === 'object' && typeof (value as { enabled?: unknown }).enabled === 'boolean'
    ? (value as { enabled: boolean }).enabled : true;

/**
 * 設定 › エージェント › 自動圧縮。帯で選んだ範囲（アカウント・この PC）の層だけを読み書きする。
 * 層には変えた項目だけが入り、↺ はこの範囲のその項目だけを外す。「記録から組み立て直す」はこの PC だけの設定
 */
export function AutoCompactionSettings({ source, t }: {
  source: ReturnType<typeof createAutoCompactionSettings>;
  t: Translate;
}) {
  const changes = useSettingChanges();
  const scope = useSettingScope();
  const { prefs, backends } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [read, setRead] = useState<Read>();
  const [rebuild, setRebuild] = useState<Rebuild>();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  // 設定が変わった出来事（prefs・autoCompactionSettings）で読み直す
  const seen = JSON.stringify([prefs.autoCompaction, prefs.contextRebuild]);

  useEffect(() => {
    if (!scope) return;
    let alive = true;
    scope.get('compaction.auto').then(result => {
      if (alive && result) setRead({ value: result.value ?? {}, items: result.items ?? {} });
    }, () => {});
    if (scope.scope === 'host') scope.get('contextRebuild').then(result => {
      if (alive && result) setRebuild({ value: result.value === true, source: result.source });
    }, () => {});
    return () => { alive = false; };
  }, [scope, revision, seen, changes.revision]);

  if (!scope) return null;
  const host = scope.scope === 'host';
  const scopeName = (layer: string) => t(`pattern.scope.${layer}`);
  const sourceOf = (item: string): SettingSource => {
    const layer = read?.items[item];
    if (!layer || layer === 'default') return { kind: 'default' };
    return layer === scope.scope ? { kind: 'local', scopeName: scopeName(layer) } : { kind: 'inherited', scopeName: scopeName(layer) };
  };
  async function run(change: () => Promise<unknown>) {
    setError('');
    try { await change(); setRevision(value => value + 1); } catch (failure) {
      if ((failure as { settingFailed?: boolean }).settingFailed) return;
      setError(String((failure as Error)?.message ?? failure));
    }
  }
  const resetOf = (item: string) => read?.items[item] === scope.scope
    ? { onReset: () => void run(() => scope.reset('compaction.auto', { item })), targetScope: host ? scopeName('account') : undefined }
    : undefined;

  const value = read?.value ?? {};
  const rebuilding = host && rebuild?.value === true;
  const rebuildSource: SettingSource = rebuild?.source === 'host' ? { kind: 'local', scopeName: scopeName('host') } : { kind: 'default' };
  return <div className="auto-compaction-settings" data-scope={scope.scope}>
    <SettingRow item="contextRebuild" label={t('contextRebuild.name')} description={t('contextRebuild.description')}
      locked={!host} sourceNote={host ? undefined : t('contextRebuild.hostOnly')} source={rebuildSource}
      reset={host && rebuild?.source === 'host' ? { onReset: () => void run(() => scope.reset('contextRebuild')) } : undefined}
      toggle={{ checked: host ? rebuild?.value === true : prefs.contextRebuild === true, name: t('contextRebuild.name'),
        onChange: next => void run(() => scope.set('contextRebuild', next)) }} />
    <SettingRow item="compaction.auto" saveKey="compaction.auto.enabled" label={t('compaction.autoEnabled')} className={rebuilding ? 'off-part' : undefined}
      source={sourceOf('enabled')} reset={resetOf('enabled')} locked={rebuilding}
      toggle={{ checked: enabledOf(value), name: t('compaction.autoEnabled'),
        onChange: next => void run(() => scope.set('compaction.auto', { enabled: next })) }} />
    <p className={`mp-note${rebuilding ? ' off-part' : ''}`}>{t('compaction.fixedValues')}</p>
    <h4 className="auto-compaction-sub">{t('compaction.perAgent')}</h4>
    <div className={`auto-compaction-agents${rebuilding ? ' off-part' : ''}`}>
      {backends.map(backend => {
        const agent = value[backend.id];
        if (backend.idleCompaction !== backend.id || !agent || typeof agent !== 'object') return null;
        const params = { agent: backend.label };
        return <SettingRow item="compaction.auto" saveKey={'compaction.auto.' + backend.id} key={backend.id} label={backend.label}
          source={sourceOf(backend.id)} reset={resetOf(backend.id)} locked={rebuilding}
          toggle={{ checked: enabledOf(agent), name: t('compaction.agentEnabled', params),
            onChange: next => void run(() => scope.set('compaction.auto', { [backend.id]: { enabled: next } })) }} />;
      })}
      {backends.filter(backend => !backend.capabilities?.compact).map(backend =>
        <p className="mp-note auto-compaction-managed" key={backend.id}>{t('compaction.agentAutoManaged', { agent: backend.label })}</p>)}
    </div>
    <dl id="autoCompactionRules" className={`auto-compaction-rules mp-note${rebuilding ? ' off-part' : ''}`}>
      <div><dt>{t('compaction.ruleExcludedTitle')}</dt><dd>{t('compaction.ruleExcluded')}</dd></div>
      <div><dt>{t('compaction.ruleSkipTitle')}</dt><dd>{t('compaction.ruleSkip')}</dd></div>
      <div><dt>{t('compaction.ruleOnceTitle')}</dt><dd>{t('compaction.ruleOnce')}</dd></div>
    </dl>
    <p id="autoCompactionError" className="mp-note rm-strong" role="status" aria-live="polite">
      {error && t('compaction.saveFailed', { error })}
    </p>
  </div>;
}
