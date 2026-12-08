import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { DEFAULTS, type normalizeVoiceSettings } from '../../../../core/voice/settings.mjs';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { Input } from '../../components/Input';
import { DatabaseSelect as Select } from '../../components/WorkspaceDatabaseControls';
import type { Translate } from '../types';
import { OpenRouterSettings, useDeviceSettingsPage } from './OpenRouterSettings';

type Defaults = ReturnType<typeof normalizeVoiceSettings>;
type Settings = { [Key in keyof Defaults]: Defaults[Key] extends string ? string : Defaults[Key] extends boolean ? boolean : number };
type VoicePatch = { [Key in keyof Settings]?: Settings[Key] | null };
const modelKeys = ['sttModel', 'sttFallbackModel', 'ttsModel', 'ttsVoice'] as const;

function Section({ title, children, note }: { title: string; children: ReactNode; note?: string }) {
  return <section className="nf-section"><h4>{title}</h4><div className="nf-card">{children}</div>
    {note && <p className="mp-note">{note}</p>}
  </section>;
}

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

  // 見出しは t('…') と文字で書く（組み立てると lint:i18n が使うキーを見つけられず、欠けも未使用も見逃す）
  const labels = { sttModel: t('voice.settings.models.stt'), sttFallbackModel: t('voice.settings.models.fallback'), ttsModel: t('voice.settings.models.tts'), ttsVoice: t('voice.settings.models.voice') };

  return <>
    <p>{t('voice.settings.intro')}</p>
    {settings && value && <>
      <OpenRouterSettings source={source} t={t} keys={value.keys} voice={status} refresh={refresh} onMessage={setMessage} />
      <Section title={t('voice.settings.models.title')}>
        {modelKeys.map(key => <label className="mp-field" key={key}>
          <span>{labels[key]}</span>
          <Input key={settings[key]} defaultValue={settings[key]} placeholder={DEFAULTS[key]} spellCheck={false} autoComplete="off"
            onBlur={event => {
              const entered = event.currentTarget.value.trim();
              event.currentTarget.value = settings[key];
              if (entered !== settings[key]) void save({ [key]: entered || (key === 'sttFallbackModel' ? '' : null) });
            }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
          {key === 'sttFallbackModel' && <small>{t('voice.settings.models.fallbackHint')}</small>}
        </label>)}
        <label className="mp-field"><span>{t('voice.settings.models.language')}</span>
          <Select value={settings.language === 'ja' || settings.language === 'en' ? settings.language : 'auto'}
            onChange={event => void save({ language: event.currentTarget.value })}>
            <option value="auto">{t('voice.settings.models.auto')}</option>
            <option value="ja">{t('voice.settings.models.ja')}</option>
            <option value="en">{t('voice.settings.models.en')}</option>
          </Select>
        </label>
      </Section>
      <p className="mp-note vc-nextcall">{t('voice.settings.nextCall')}</p>
    </>}
    <p className="mp-state vc-status" role="status">{value?.error ? t('voice.settings.loadFailed', { error: value.error }) : message}</p>
  </>;
}
