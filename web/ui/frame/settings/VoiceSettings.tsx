import { useRef, useState } from 'react';
import { DEFAULTS, type normalizeVoiceSettings } from '../../../../core/voice/settings.mjs';
import { shellPassesVoice } from '../../../remote-shell.mjs';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { Button } from '../../components/Button';
import { DelayedWait } from '../../components/DelayedWait';
import { Input } from '../../components/Input';
import { Switch } from '../../components/Switch';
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
  const [retrying, setRetrying] = useState(false);
  const busy = useRef(false);
  const { value, refresh } = useDeviceSettingsPage(source, async () => {
    const [result, keys] = await Promise.all([
      source.read().then(status => ({ status, error: '' }), error => ({ status: null, error: String(error?.message || error) })),
      source.listKeys().catch(() => null),
    ]);
    return { ...result, keys };
  }, source.unavailable === undefined);
  if (source.unavailable !== undefined) return <p className="mp-note">{source.unavailable}</p>;
  // 通話の音声を運べない古いモバイルのアプリ。PC 側の設定では直らないので、どこを直すかを先頭に出す（web/remote-shell.mjs）
  const appUpdate = shellPassesVoice() ? null : <p className="mp-note">{t('voice.settings.appUpdate')}</p>;
  const waiting = <DelayedWait label={t('pending.loading')}><span className="history-line" aria-hidden="true" /></DelayedWait>;
  // 読めるまでは待ちの動きだけ出す（空のページにしない）
  if (value === undefined) return <>{appUpdate}{waiting}</>;
  const status = value.status;
  const settings: Settings | undefined = status?.settings;
  async function retry() {
    setRetrying(true);
    try { await refresh(); } finally { setRetrying(false); }
  }
  async function save(patch: VoicePatch) {
    if (busy.current) return;
    busy.current = true;
    try { await source.save(patch); setMessage(t('voice.settings.saved')); }
    catch (error) { setMessage(t('voice.settings.failed', { error: String((error as Error).message) })); }
    finally { await refresh(); busy.current = false; }
  }

  return <>
    {appUpdate}
    {settings && <>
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
      {/* 終わったチャンネルの通話を「この PC › 通話の記録」のページに残すか（web/call/pages.mjs・core/call/pages.mjs） */}
      <section className="nf-section"><div className="nf-card">
        <SettingRow className="nf-row" label={t('voice.settings.callPages')} description={t('voice.settings.callPagesHint')}>
          <Switch aria-label={t('voice.settings.callPages')} checked={settings.callPages !== false}
            onClick={() => void save({ callPages: settings.callPages === false })} />
        </SettingRow>
      </div></section>
    </>}
    <p className="mp-state vc-status" role="status">{settings ? message : t('voice.settings.loadFailed', { error: value.error || t('app.noReply') })}</p>
    {/* 読めなかったときは、その場でやり直せるようにする（空のページのまま残さない） */}
    {!settings && (retrying ? waiting : <div role="alert"><Button className="btn" onClick={() => void retry()}>{t('pending.retry')}</Button></div>)}
  </>;
}
