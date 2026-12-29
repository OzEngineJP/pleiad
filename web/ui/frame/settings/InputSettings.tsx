import { SettingSection } from '../../patterns/SettingSection';
import { useSyncExternalStore } from 'react';
import { inputPrefs } from '../../../composer/input-prefs.mjs';
import { SettingRow } from '../../patterns/SettingRow';
import type { createInputSettings } from '../../data/desktop-settings.mjs';
import type { Translate } from '../types';

export function InputSettings({ source, t }: { source: ReturnType<typeof createInputSettings>; t: Translate }) {
  const { prefs, backends, saving, error } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const values = inputPrefs(prefs);
  const suggestible = backends.filter(backend => backend.capabilities?.promptSuggestions);
  const stopped = backends.some(backend => backend.suggestionsStopped);
  const metered = suggestible.some(backend => backend.capabilities?.promptSuggestions !== 'native');
  return <SettingSection title={t('settings.input.title')}>
    <SettingRow item="composer.historyRecall" label={t('settings.input.historyRecall.title')}
      toggle={{ checked: values.historyRecall, disabled: saving, onChange: () => void source.change('composer.historyRecall', !values.historyRecall) }} />
    {(suggestible.length > 0 || stopped) && <SettingRow item="composer.suggestions" label={t('settings.input.suggestions.title')}
      help={t('settings.input.suggestions.description')}
      description={metered ? t('settings.input.suggestions.coveredNote') : !suggestible.length ? t('settings.input.suggestions.descriptionNoAgents') : undefined}
      toggle={{ checked: values.suggestions, disabled: saving, onChange: () => void source.change('composer.suggestions', !values.suggestions) }} />}
    {error && <p className="setting-error" role="alert">{t('settings.input.saveFailed', { error })}</p>}
  </SettingSection>;
}
