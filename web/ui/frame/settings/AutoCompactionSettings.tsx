import { useId, useSyncExternalStore } from 'react';
import { Button } from '../../components/Button';
import type { createAutoCompactionSettings } from '../../data/auto-compaction-settings.mjs';
import type { Translate } from '../types';

export function AutoCompactionSettings({ source, t }: {
  source: ReturnType<typeof createAutoCompactionSettings>;
  t: Translate;
}) {
  const { prefs, backends, saving, error, rebuildError, rebuildSaved } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const note = useId();
  const settings = prefs.autoCompaction;
  const rebuild = prefs.contextRebuild === true;
  const off = rebuild ? ' off-part' : '';
  const disabled = rebuild || saving;
  return <div className="auto-compaction-settings">
    <div className="rm-switch">
      <span className="rm-switch-label">{t('contextRebuild.name')}</span>
      <Button className="cx-sw" role="switch" aria-label={t('contextRebuild.name')} aria-checked={rebuild}
        disabled={saving} onClick={() => void source.changeRebuild(!rebuild)} />
    </div>
    <p className="mp-note" id={note}>{t('contextRebuild.description')}</p>
    <p className="mp-note" role="status" aria-live="polite">{rebuildError
      ? t('contextRebuild.saveFailed', { error: rebuildError })
      : rebuildSaved ? t('contextRebuild.saved') : ''}</p>
    <div className={`rm-switch${off}`}>
      <span className="rm-switch-label">{t('compaction.autoEnabled')}</span>
      <Button className="cx-sw" role="switch" aria-label={t('compaction.autoEnabled')} aria-checked={settings?.enabled ?? true}
        disabled={disabled} aria-describedby={rebuild ? note : undefined}
        onClick={() => void source.change({ enabled: !(settings?.enabled ?? true) })} />
    </div>
    <p className={`mp-note${off}`}>{t('compaction.fixedValues')}</p>
    <section className={`mp-panel auto-compaction-agents${off}`}>
      <div className="auto-compaction-head"><span>{t('compaction.agent')}</span><span>{t('compaction.enabled')}</span></div>
      <div>
        {backends.map(backend => {
          const agent = settings?.[backend.id];
          if (backend.idleCompaction !== backend.id || !agent || typeof agent !== 'object') return null;
          const params = { agent: backend.label };
          return <div className="auto-compaction-row" data-agent={backend.id} key={backend.id}>
            <span>{backend.label}</span>
            <Button className="cx-sw" role="switch" aria-label={t('compaction.agentEnabled', params)} aria-checked={agent.enabled}
              disabled={disabled} onClick={() => void source.change({ [backend.id]: { ...agent, enabled: !agent.enabled } })} />
          </div>;
        })}
        {backends.filter(backend => !backend.capabilities?.compact).map(backend =>
          <div className="auto-compaction-managed" key={backend.id}>{t('compaction.agentAutoManaged', { agent: backend.label })}</div>)}
      </div>
    </section>
    <dl id="autoCompactionRules" className={`auto-compaction-rules mp-note${off}`}>
      <div><dt>{t('compaction.ruleExcludedTitle')}</dt><dd>{t('compaction.ruleExcluded')}</dd></div>
      <div><dt>{t('compaction.ruleSkipTitle')}</dt><dd>{t('compaction.ruleSkip')}</dd></div>
      <div><dt>{t('compaction.ruleOnceTitle')}</dt><dd>{t('compaction.ruleOnce')}</dd></div>
    </dl>
    <p id="autoCompactionError" className="rm-state rm-strong" role="status">{error && t('compaction.saveFailed', { error })}</p>
  </div>;
}
