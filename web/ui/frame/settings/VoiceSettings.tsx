import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { DEFAULTS, type normalizeVoiceSettings } from '../../../../core/voice/settings.mjs';
import { shellPassesVoice } from '../../../remote-badge.mjs';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { Button } from '../../components/Button';
import { DelayedWait } from '../../components/DelayedWait';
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
  // 通話の音声を運べない古いモバイルのアプリ。PC 側の設定では直らないので、どこを直すかを先頭に出す（web/remote-badge.mjs）
  const appUpdate = shellPassesVoice() ? null : <p className="mp-note">{t('voice.settings.appUpdate')}</p>;
  const intro = <p>{t('voice.settings.intro')}</p>;
  const waiting = <DelayedWait label={t('pending.loading')}><span className="history-line" aria-hidden="true" /></DelayedWait>;
  // 読めるまでは待ちの動きだけ出す（空のページにしない）
  if (value === undefined) return <>{appUpdate}{intro}{waiting}</>;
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

  // 見出しは t('…') と文字で書く（組み立てると lint:i18n が使うキーを見つけられず、欠けも未使用も見逃す）
  const labels = { sttModel: t('voice.settings.models.stt'), sttFallbackModel: t('voice.settings.models.fallback'), ttsModel: t('voice.settings.models.tts'), ttsVoice: t('voice.settings.models.voice') };

  return <>
    {appUpdate}
    {intro}
    {settings && <>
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
    <p className="mp-state vc-status" role="status">{settings ? message : t('voice.settings.loadFailed', { error: value.error || t('app.noReply') })}</p>
    {/* 読めなかったときは、その場でやり直せるようにする（空のページのまま残さない） */}
    {!settings && (retrying ? waiting : <div role="alert"><Button className="btn" onClick={() => void retry()}>{t('pending.retry')}</Button></div>)}
  </>;
}
