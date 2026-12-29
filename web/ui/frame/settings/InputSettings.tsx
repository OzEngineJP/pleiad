import { useSyncExternalStore } from 'react';
import { inputPrefs } from '../../../composer/input-prefs.mjs';
import { SettingRow } from '../../patterns/SettingRow';
import type { createInputSettings } from '../../data/desktop-settings.mjs';
import type { Translate } from '../types';

// i18n-dynamic: settings.input.
const rows = [
  ['historyRecall', 'composer.historyRecall', 'settings.input.historyRecall'],
  ['suggestions', 'composer.suggestions', 'settings.input.suggestions'],
] as const;

export function InputSettings({ source, t }: { source: ReturnType<typeof createInputSettings>; t: Translate }) {
  const { prefs, backends, saving, error } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const values = inputPrefs(prefs);
  const suggestible = backends.filter(backend => backend.capabilities?.promptSuggestions);
  const names = (items: typeof backends) => items.map(backend => backend.label ?? backend.id).join('・');
  const stopped = names(backends.filter(backend => backend.suggestionsStopped));
  const agents = names(suggestible);
  const covered = names(suggestible.filter(backend => backend.capabilities?.promptSuggestions !== 'native'));
  const stoppedNote = stopped ? t('settings.input.suggestions.stoppedNote', { agents: stopped }) : '';
  const suggestionsDescription = agents ? t('settings.input.suggestions.description', {
    agents, covered: covered ? t('settings.input.suggestions.coveredNote', { agents: covered }) : '', stopped: stoppedNote,
  }) : t('settings.input.suggestions.descriptionNoAgents', { stopped: stoppedNote });
  return <>
    <section className="nf-section"><div className="nf-card">
      {rows.filter(([name]) => name !== 'suggestions' || suggestible.length || stopped).map(([name, key, label]) =>
        <SettingRow /* settings-label: settings.input.historyRecall.title, settings.input.suggestions.title */ item={name === 'suggestions' ? 'composer.suggestions' : 'composer.historyRecall'} key={key} className="nf-row" label={t(`${label}.title`)}
          description={name === 'suggestions' ? suggestionsDescription : t(`${label}.description`)}
          toggle={{ checked: values[name], disabled: saving, onChange: () => { void source.change(key, !values[name]); } }} />)}
    </div></section>
    <p className="mp-state" role="status">{error && t('settings.input.saveFailed', { error })}</p>
  </>;
}
