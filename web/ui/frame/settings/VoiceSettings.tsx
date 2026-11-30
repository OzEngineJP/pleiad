import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { DEFAULTS, type normalizeVoiceSettings } from '../../../../core/voice/settings.mjs';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { Button } from '../../components/Button';
import { Input } from '../../components/Input';
import { DatabaseSelect as Select } from '../../components/WorkspaceDatabaseControls';
import type { Translate } from '../types';
import { OpenRouterSettings, useDeviceSettingsPage } from './OpenRouterSettings';

type Defaults = ReturnType<typeof normalizeVoiceSettings>;
type Settings = { [Key in keyof Defaults]: Defaults[Key] extends string ? string : Defaults[Key] extends boolean ? boolean : number };
type VoicePatch = { [Key in keyof Settings]?: Settings[Key] | null };
const modelFields = [
  ['sttModel', 'voice.settings.models.stt'],
  ['sttFallbackModel', 'voice.settings.models.fallback'],
  ['ttsModel', 'voice.settings.models.tts'],
  ['ttsVoice', 'voice.settings.models.voice'],
] as const;

function Section({ title, children, note }: { title: string; children: ReactNode; note?: string }) {
  return <section className="nf-section"><h4>{title}</h4><div className="nf-card">{children}</div>
    {note && <p className="mp-note">{note}</p>}
  </section>;
}

function Segments<Value extends string>({ label, values, current, pick, text }: {
  label: string; values: readonly Value[]; current: string; pick: (value: Value) => void; text: (value: Value) => string;
}) {
  return <div className="vc-seg" role="radiogroup" aria-label={label}>
    {values.map(value => <Button key={value} role="radio" aria-checked={value === current} data-value={value} onClick={() => pick(value)}>{text(value)}</Button>)}
  </div>;
}

function Check({ label, hint, checked, disabled, change }: {
  label: string; hint: string; checked: boolean; disabled?: boolean; change: (value: boolean) => void;
}) {
  return <><label className="mp-check">
    <Input type="checkbox" checked={checked} disabled={disabled} onChange={event => change(event.currentTarget.checked)} />
    <span> {label}</span>
  </label><small>{hint}</small></>;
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
  const today = status?.today;
  async function save(patch: VoicePatch) {
    if (busy.current) return;
    busy.current = true;
    try { await source.save(patch); setMessage(t('voice.settings.saved')); }
    catch (error) { setMessage(t('voice.settings.failed', { error: String((error as Error).message) })); }
    finally { await refresh(); busy.current = false; }
  }

  return <>
    <p>{t('voice.settings.intro')}</p>
    {settings && value && <>
      <OpenRouterSettings source={source} t={t} keys={value.keys} voice={status} refresh={refresh} onMessage={setMessage} />
      <Section title={t('voice.settings.models.title')}>
        {modelFields.map(([key, label]) => <label className="mp-field" key={key}>
          <span>{t(label)}</span>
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
      <Section title={t('voice.settings.limits.title')} note={t('voice.settings.limits.note')}>
        {([['maxCallMinutes', 'voice.settings.limits.call'], ['dailyLimitMinutes', 'voice.settings.limits.daily']] as const)
          .map(([key, label]) => <label className="mp-field" key={key}><span>{t(label)}</span>
            <Input type="number" min={1} step={1} key={settings[key]} defaultValue={settings[key]} onBlur={event => {
              const input = event.currentTarget;
              const entered = Number(input.value);
              input.value = String(settings[key]);
              if (Number.isInteger(entered) && entered !== settings[key]) void save({ [key]: entered });
            }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
          </label>)}
        <small className="vc-today">{t('voice.settings.limits.today', {
          minutes: String(Math.round(today.callSeconds / 60)), stt: String(Math.round(today.sttSeconds / 60)), chars: today.ttsChars.toLocaleString(),
        })}</small>
      </Section>
      <Section title={t('voice.settings.turn.title')}>
        <small>{t('voice.settings.turn.hint')}</small>
        {/* i18n-dynamic: voice.settings.turn. */}
        <Segments label={t('voice.settings.turn.label')} values={['short', 'standard', 'long']} current={settings.turnHold}
          pick={turnHold => void save({ turnHold })} text={value => t(`voice.settings.turn.${value}`)} />
        {/* i18n-dynamic: voice.settings.turn. */}
        <p className="mp-note vc-est" role="status">{t(`voice.settings.turn.est.${settings.turnHold}`)}</p>
        <small>{t('voice.settings.turn.tail')}</small>
      </Section>
      <Section title={t('voice.settings.barge.title')}>
        <Check label={t('voice.settings.barge.label')} hint={t('voice.settings.barge.hint')} checked={settings.bargeIn}
          disabled={!settings.echoCancellation} change={bargeIn => void save({ bargeIn })} />
      </Section>
      <Section title={t('voice.settings.wait.title')}>
        <Check label={t('voice.settings.wait.ack')} hint={t('voice.settings.wait.ackHint')} checked={settings.ackPhrase !== false}
          change={ackPhrase => void save({ ackPhrase })} />
        <Check label={t('voice.settings.wait.narration')} hint={t('voice.settings.wait.narrationHint')} checked={settings.narration !== false}
          change={narration => void save({ narration })} />
      </Section>
      <Section title={t('voice.settings.sounds.title')}>
        {/* i18n-dynamic: voice.settings.sounds. */}
        <Segments label={t('voice.settings.sounds.label')} values={['off', 'few', 'all']} current={settings.sounds}
          pick={sounds => void save({ sounds })} text={value => t(`voice.settings.sounds.${value}`)} />
        <small>{t('voice.settings.sounds.hint')}</small>
      </Section>
      <Section title={t('voice.settings.audio.title')} note={t('voice.settings.audio.permission')}>
        <Check label={t('voice.settings.audio.echo')} hint={t('voice.settings.audio.echoHint')} checked={settings.echoCancellation}
          change={echoCancellation => void save({ echoCancellation })} />
      </Section>
      <p className="mp-note vc-nextcall">{t('voice.settings.nextCall')}</p>
    </>}
    <p className="mp-state vc-status" role="status">{value?.error ? t('voice.settings.loadFailed', { error: value.error }) : message}</p>
  </>;
}
