import { useRef, useState } from 'react';
import { DEFAULTS, type normalizeVoiceSettings } from '../../../../core/voice/settings.mjs';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { Input } from '../../components/Input';
import { DatabaseSelect as Select } from '../../components/WorkspaceDatabaseControls';
import { SettingRow } from '../../patterns/SettingRow';
import type { Translate } from '../types';
import { OpenRouterSettings, useDeviceSettingsPage } from './OpenRouterSettings';

type Defaults = ReturnType<typeof normalizeVoiceSettings>;
type Settings = { [Key in keyof Defaults]: Defaults[Key] extends string ? string : Defaults[Key] extends boolean ? boolean : number };
type VoicePatch = { [Key in keyof Settings]?: Settings[Key] | null };
// i18n-dynamic: voice.settings.models.
const modelFields = [
  ['ttsVoice', 'voice.settings.models.voice'],
  ['sttModel', 'voice.settings.models.stt'],
  ['sttFallbackModel', 'voice.settings.models.fallback'],
  ['ttsModel', 'voice.settings.models.tts'],
] as const;

export function VoiceSettings({ source, t }: { source: ReturnType<typeof createDeviceSettings>['voice']; t: Translate }) {
  const [message, setMessage] = useState('');
  const busy = useRef(false);
  const { value, refresh } = useDeviceSettingsPage(source, async () => {
    const [result, keys] = await Promise.all([
      source.read().then(status => ({ status, error: '' }), error => ({ status: null, error: error.message as string })),
      source.listKeys().catch(() => null),
    ]);
    return { ...result, keys };
  }, source.unavailable === undefined);
  if (source.unavailable !== undefined) return <p className="mp-note">{source.unavailable}</p>;
  const status = value?.status;
  const settings: Settings | undefined = status?.settings;
  async function save(patch: VoicePatch) {
    if (busy.current) return;
    busy.current = true;
    try { await source.save(patch); setMessage(t('voice.settings.saved')); }
    catch (error) { setMessage(t('voice.settings.failed', { error: String((error as Error).message) })); }
    finally { await refresh(); busy.current = false; }
  }

  return <>
    {settings && value && <>
      <OpenRouterSettings source={source} t={t} keys={value.keys} voice={status} refresh={refresh} onMessage={setMessage} />
      <section className="nf-section"><div className="nf-card">
        <SettingRow className="nf-row" label={t('voice.settings.models.language')}>
          <Select aria-label={t('voice.settings.models.language')} value={settings.language === 'ja' || settings.language === 'en' ? settings.language : 'auto'}
            onChange={event => void save({ language: event.currentTarget.value })}>
            <option value="auto">{t('voice.settings.models.auto')}</option>
            <option value="ja">{t('voice.settings.models.ja')}</option>
            <option value="en">{t('voice.settings.models.en')}</option>
          </Select>
        </SettingRow>
        {modelFields.map(([key, label]) => <SettingRow className="nf-row" key={key} label={t(label)}
          description={key === 'sttFallbackModel' ? t('voice.settings.models.fallbackHint') : undefined}>
          <Input key={settings[key]} aria-label={t(label)} defaultValue={settings[key]} placeholder={DEFAULTS[key]} spellCheck={false} autoComplete="off"
            onBlur={event => {
              const entered = event.currentTarget.value.trim();
              event.currentTarget.value = settings[key];
              if (entered !== settings[key]) void save({ [key]: entered || (key === 'sttFallbackModel' ? '' : null) });
            }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
        </SettingRow>)}
      </div></section>
    </>}
    <p className="mp-state vc-status" role="status">{value?.error ? t('voice.settings.loadFailed', { error: value.error }) : message}</p>
  </>;
}
