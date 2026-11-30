import { useId, useState, useSyncExternalStore } from 'react';
import { Button } from '../../components/Button';
import { Input } from '../../components/Input';
import type { createAutoCompactionSettings } from '../../data/auto-compaction-settings.mjs';
import type { Translate } from '../types';

function NumberField({ id, label, unit, min, max, value, disabled, commit }: {
  id?: string;
  label: string; unit: string; min: number; max: number; value: number;
  disabled: boolean; commit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return <span className="rt-number-row">
    <Input id={id} type="number" aria-label={label} min={min} max={max} disabled={disabled}
      value={draft ?? value} onChange={event => setDraft(event.currentTarget.value)}
      onBlur={() => {
        if (draft !== null && Number(draft) !== value) commit(Number(draft));
        setDraft(null);
      }} /> <span className="rt-unit">{unit}</span>
  </span>;
}

export function AutoCompactionSettings({ source, t }: {
  source: ReturnType<typeof createAutoCompactionSettings>;
  t: Translate;
}) {
  const { prefs, backends, saving, error, rebuildError, rebuildSaved } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const note = useId();
  const minimum = useId();
  const delegated = useId();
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
    <section className={`mp-panel auto-compaction-minimum${off}`}>
      <label htmlFor={minimum}>{t('compaction.minSize')}</label>
      <NumberField id={minimum} label={t('compaction.minSize')} unit={t('compaction.kTokens')} min={1} max={10000}
        value={(settings?.minTokens ?? 150000) / 1000} disabled={disabled}
        commit={value => void source.change({ minTokens: value * 1000 })} />
    </section>
    <section className="mp-panel auto-compaction-minimum">
      <label htmlFor={delegated}>{t('compaction.delegatedSize')}</label>
      <NumberField id={delegated} label={t('compaction.delegatedSize')} unit={t('compaction.kTokens')} min={0} max={1000}
        value={(settings?.delegatedHeadroom ?? 100000) / 1000} disabled={saving}
        commit={value => void source.change({ delegatedHeadroom: value * 1000 })} />
      <p className="mp-note">{t('compaction.delegatedHint')}</p>
    </section>
    <section className={`mp-panel auto-compaction-agents${off}`}>
      <div className="auto-compaction-head"><span>{t('compaction.agent')}</span><span>{t('compaction.enabled')}</span><span>{t('compaction.delay')}</span></div>
      <div>
        {backends.map(backend => {
          const agent = settings?.[backend.id];
          if (backend.idleCompaction !== backend.id || !agent || typeof agent !== 'object') return null;
          const params = { agent: backend.label };
          return <div className="auto-compaction-row" data-agent={backend.id} key={backend.id}>
            <span>{backend.label}</span>
            <Button className="cx-sw" role="switch" aria-label={t('compaction.agentEnabled', params)} aria-checked={agent.enabled}
              disabled={disabled} onClick={() => void source.change({ [backend.id]: { ...agent, enabled: !agent.enabled } })} />
            <NumberField label={t('compaction.agentDelay', params)} unit={t('compaction.minutes')} min={1} max={10080}
              value={agent.delayMinutes} disabled={disabled}
              commit={delayMinutes => void source.change({ [backend.id]: { ...agent, delayMinutes } })} />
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
