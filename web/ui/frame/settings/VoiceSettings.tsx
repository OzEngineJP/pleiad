import { useEffect, useRef, useState } from 'react';
import { DEFAULTS, LOCAL_QWEN, LOCAL_STT_2B, LOCAL_STT_NANO, QWEN_VOICES, TTS_VOICES, type normalizeVoiceSettings } from '../../../../core/voice/settings.mjs';
import { shellPassesVoice } from '../../../remote-shell.mjs';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { Button } from '../../components/Button';
import { DelayedWait } from '../../components/DelayedWait';
import { DatabaseSelect as Select } from '../../components/WorkspaceDatabaseControls';
import { SettingRow } from '../../patterns/SettingRow';
import { useSettingChanges } from '../../patterns/SettingSave';
import { useShows } from '../../patterns/useShows';
import type { Translate } from '../types';
import { OpenRouterSettings, useDeviceSettingsPage } from './OpenRouterSettings';

const PROGRESS_MS = 1000;
type Defaults = ReturnType<typeof normalizeVoiceSettings>;
type Settings = { [Key in keyof Defaults]: Defaults[Key] extends string ? string : Defaults[Key] extends boolean ? boolean : number };
type VoicePatch = { [Key in keyof Settings]?: Settings[Key] | null };
export function VoiceSettings({ source, t, focusReply }: { focusReply?: boolean; source: ReturnType<typeof createDeviceSettings>['voice']; t: Translate }) {
  const changes = useSettingChanges();
  const shows = useShows();
  const localModels = shows('voice.localModels');
  const callSummary = shows('voice.callSummary');
  const [message, setMessage] = useState('');
  const [retrying, setRetrying] = useState(false);
  const busy = useRef(false);
  const { value, refresh } = useDeviceSettingsPage(source, () =>
    source.read().then(status => ({ status, error: '' }), error => ({ status: null, error: String(error?.message || error) })), source.unavailable === undefined);
  const keyPage = useDeviceSettingsPage(source.keys, () => source.keys.listKeys().catch(() => null), source.unavailable === undefined);
  const keys = keyPage.value;
  const reply = useRef<HTMLDivElement>(null);
  const [replyFocused, setReplyFocused] = useState(false);
  const showReply = !!keys && !!value?.status;
  useEffect(() => {
    if (!focusReply || !showReply) return;
    reply.current?.focus({ preventScroll: true });
    reply.current?.scrollIntoView({ block: 'center' });
  }, [focusReply, showReply]);
  const selectedKey = keys?.uses?.['call:reply'];
  const plus = selectedKey === 'plus' ? keys?.plus : null;
  const limit = plus?.callFallback?.reason === 'limit';
  const resetAt = plus?.callFallback?.resetAt;
  const unavailable = plus ? !plus.signedIn || plus.status !== 'plus' || plus.state === 'maintenance' || !!plus.callFallback : !selectedKey;
  const tts = value?.status?.tts;
  const stt = value?.status?.stt;
  const preparing = !!tts?.preparing || !!stt?.preparing;
  useEffect(() => {
    if (!preparing) return;
    const timer = setTimeout(() => void refresh(), PROGRESS_MS);
    return () => clearTimeout(timer);
  }, [value, refresh, preparing]);
  if (source.unavailable !== undefined) return <p className="mp-note">{source.unavailable}</p>;
  // 通話の音声を運べない古いモバイルのアプリ。PC 側の設定では直らないので、どこを直すかを先頭に出す（web/remote-shell.mjs）
  const appUpdate = shellPassesVoice() ? null : <p className="mp-note">{t('voice.settings.appUpdate')}</p>;
  const waiting = <DelayedWait label={t('pending.loading')}><span className="history-line" aria-hidden="true" /></DelayedWait>;
  // 読めるまでは待ちの動きだけ出す（空のページにしない）
  if (value === undefined) return <>{appUpdate}{waiting}</>;
  const status = value.status;
  const settings: Settings | undefined = status?.settings && { ...status.settings };
  for (const job of changes.jobs) {
    if (settings && job.row?.startsWith('voice.') && !job.error) Object.assign(settings, { [job.row.slice('voice.'.length)]: job.value });
  }
  const selected = settings?.ttsModel === LOCAL_QWEN;
  const useQwen = selected && tts?.supported;
  // クラウドのホストの通話は Qwen3-TTS で読む。候補は Qwen の話者で、値は PC の声と別の欄（cloudVoice）
  const cloud = !!tts?.cloud;
  const voiceKey = cloud ? 'cloudVoice' : selected && !useQwen ? 'supertonicVoice' : 'ttsVoice';
  const failed = selected && tts && (!tts.supported || tts.phase === 'failed');
  const reason = !tts?.supported ? t('voice.settings.models.unavailable')
    : tts.reason === 'space' ? t('voice.settings.models.space')
    : tts.reason === 'memory' ? t('voice.settings.models.memory')
    : tts.reason === 'checksum' ? t('voice.settings.models.checksum')
    : tts.reason === 'fallback' ? t('voice.settings.models.fallbackFailed')
    : tts.reason === 'download' ? t('voice.settings.models.network') : t('voice.settings.models.startFailed');
  // 聞き取りのモデル（2B）。標準の Nano はいつも使えるので、読めないあいだは Nano で聞き取る。行は GPU が使えるとき（または高精度を選択中）だけ出す
  const sttAuto = settings?.sttModel === DEFAULTS.sttModel;
  const sttSelected = settings?.sttModel === LOCAL_STT_2B || (sttAuto && !!stt?.supported);
  const sttValue = sttAuto ? (stt?.supported ? LOCAL_STT_2B : LOCAL_STT_NANO) : settings?.sttModel;
  const sttFailed = sttSelected && stt && (!stt.supported || stt.phase === 'failed');
  const sttReason = !stt?.supported ? t('voice.settings.models.unavailable')
    : stt.reason === 'space' ? t('voice.settings.models.space')
    : stt.reason === 'memory' ? t('voice.settings.models.memory')
    : stt.reason === 'checksum' ? t('voice.settings.models.checksum')
    : stt.reason === 'download' ? t('voice.settings.models.network') : t('voice.settings.models.sttStartFailed');
  async function retry() {
    setRetrying(true);
    try { await refresh(); } finally { setRetrying(false); }
  }
  async function save(patch: VoicePatch) {
    if (changes.stopped || changes.jobs.length) {
      await source.save(patch).then(() => refresh(), () => {});
      return;
    }
    if (busy.current) return;
    busy.current = true;
    try { await source.save(patch); setMessage(t('voice.settings.saved')); }
    catch (error) { setMessage(t('voice.settings.failed', { error: String((error as Error).message) })); }
    finally { await refresh(); busy.current = false; }
  }

  return <>
    {appUpdate}
    {settings && <>
      <section className="nf-section"><div className="nf-card">
        <SettingRow item="voice" saveKey="voice.language" className="nf-row" label={t('voice.settings.models.language')}>
          <Select aria-label={t('voice.settings.models.language')} value={settings.language === 'ja' || settings.language === 'en' ? settings.language : 'auto'}
            onChange={event => void save({ language: event.currentTarget.value })}>
            <option value="auto">{t('voice.settings.models.auto')}</option>
            <option value="ja">{t('voice.settings.models.ja')}</option>
            <option value="en">{t('voice.settings.models.en')}</option>
          </Select>
        </SettingRow>
        {(stt?.supported || sttSelected) && <SettingRow item="voice.localModels" className="nf-row" label={t('voice.settings.models.sttEngine')}>
          <Select aria-label={t('voice.settings.models.sttEngine')} value={sttValue}
            onChange={event => void save({ sttModel: event.currentTarget.value })}>
            <option value={LOCAL_STT_NANO}>{t('voice.settings.models.sttStandard')}</option>
            <option value={LOCAL_STT_2B}>{stt?.downloadBytes
              ? t('voice.settings.models.sttDownload', { size: `${(stt.downloadBytes / 1e9).toFixed(1)} GB` })
              : t('voice.settings.models.sttHigh')}</option>
          </Select>
        </SettingRow>}
        {localModels && sttSelected && stt?.supported && stt.preparing && <p className="mp-state vc-status" role="status">
          {stt.percent != null && t('voice.settings.models.progress', { model: 'Cohere Transcribe 2.0', percent: stt.percent })}
          {' '}{t('voice.settings.models.sttFallback')}
        </p>}
        {localModels && sttFailed && <div role="alert">
          <p className="mp-note">{sttReason} {t('voice.settings.models.sttFallback')}</p>
          <Button className="btn" onClick={() => void save({ sttModel: LOCAL_STT_2B })}>
            {stt.supported ? t('pending.retry') : t('voice.settings.models.recheck')}
          </Button>
        </div>}
        {(tts?.supported || selected) && <SettingRow item="voice.localModels" className="nf-row" label={t('voice.settings.models.engine')}>
          <Select aria-label={t('voice.settings.models.engine')} value={settings.ttsModel}
            onChange={event => void save({ ttsModel: event.currentTarget.value })}>
            <option value={DEFAULTS.ttsModel}>{t('voice.settings.models.standard')}</option>
            <option value={LOCAL_QWEN}>{tts?.downloadBytes ? t('voice.settings.models.download') : 'Qwen3-TTS 1.7B'}</option>
          </Select>
        </SettingRow>}
        {localModels && tts?.supported && !selected && tts.fallbackBytes > 0 && <p className="mp-note">
          {t('voice.settings.models.extra', { mb: Math.ceil(tts.fallbackBytes / 1_000_000) })}
        </p>}
        {localModels && useQwen && tts.preparing && (tts.percent != null || tts.phase !== 'fallback') && <p className="mp-state vc-status" role="status">
          {tts.percent != null && t('voice.settings.models.progress', { model: tts.phase === 'fallback' ? 'Supertonic 3' : 'Qwen3-TTS', percent: tts.percent })}
          {' '}{tts.phase !== 'fallback' && t('voice.settings.models.fallback')}
        </p>}
        {localModels && failed && <div role="alert">
          <p className="mp-note">{reason} {tts.reason !== 'fallback' && t('voice.settings.models.fallback')}</p>
          <Button className="btn" onClick={() => void save({ ttsModel: LOCAL_QWEN })}>
            {tts.supported ? t('pending.retry') : t('voice.settings.models.recheck')}
          </Button>
        </div>}
        <SettingRow item="voice" saveKey={'voice.' + voiceKey} className="nf-row" label={t('voice.settings.models.voice')}>
          <Select aria-label={t('voice.settings.models.voice')} value={settings[voiceKey]}
            onChange={event => void save({ [voiceKey]: event.currentTarget.value })}>
            {(cloud || useQwen ? QWEN_VOICES : TTS_VOICES).map(voice => <option key={voice} value={voice}>{voice}</option>)}
          </Select>
        </SettingRow>
        {localModels && useQwen && <p className="mp-note">
          <a className="md-link" target="_blank" rel="noopener noreferrer" href="https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice">Qwen3-TTS</a>
          {' · '}<a className="md-link" target="_blank" rel="noopener noreferrer" href="https://huggingface.co/sakasegawa/Qwen3-TTS-12Hz-1.7B-CustomVoice-GGUF">GGUF Q8_0 · sakasegawa</a>
          {' · '}<a className="md-link" target="_blank" rel="noopener noreferrer" href="https://www.apache.org/licenses/LICENSE-2.0">Apache License 2.0</a>
        </p>}
        {localModels && <p className="mp-note">{t('voice.settings.models.tts')} · <a className="md-link" target="_blank" rel="noopener noreferrer"
          href="https://huggingface.co/Supertone/supertonic-3/blob/3cadd1ee6394adea1bd021217a0e650ede09a323/LICENSE#L174">{t('voice.settings.models.restrictions')}</a></p>}
      </div></section>
      {keys && <>
        {unavailable && <p className="mp-note" role="status">
          <span aria-hidden="true">⚠ </span>{limit
            ? t('apiKeys.call.limit', { date: resetAt ? new Date(resetAt).toLocaleDateString() : t('apiKeys.call.nextMonth') })
            : t('apiKeys.call.missing')}{' '}
          <a className="md-link" href="#call-reply-key" onClick={event => {
            event.preventDefault();
            reply.current?.focus();
          }}>{t('apiKeys.call.choose')}</a>
        </p>}
        <div id="call-reply-key" tabIndex={-1} ref={reply} aria-label={t('apiKeys.call.title')} role="group"
          onFocus={() => setReplyFocused(true)} onBlur={() => setReplyFocused(false)}
          style={focusReply || replyFocused ? { outline: 'var(--ring-width) solid var(--line-focus)', outlineOffset: 'var(--ring-inset)', borderRadius: 'var(--r-m)' } : undefined}>
          <OpenRouterSettings call source={source.keys} keys={keys} refresh={keyPage.refresh} t={t} />
        </div>
      </>}
      {/* 終わったチャンネルの通話を「この PC › 通話の記録」のページに残すか（web/call/pages.mjs・core/call/pages.mjs） */}
      <section className="nf-section"><div className="nf-card">
        {/* 音声入力の文字を整える（core/voice/dictate-polish.mjs）。通話の返事のキーを使うので、選んでいなければ押せない */}
        {keys && <SettingRow item="voice" saveKey="voice.polishDictation" className="nf-row" label={t('voice.settings.polishDictation')}
          description={selectedKey ? t('voice.settings.polishDictationHint') : t('voice.settings.polishDictationNoKey')}
          toggle={{ checked: !!selectedKey && settings.polishDictation !== false, disabled: !selectedKey,
            onChange: next => void save({ polishDictation: next }) }} />}
        <SettingRow item="voice" saveKey="voice.callPages" className="nf-row" label={callSummary ? t('voice.settings.callSummary') : t('voice.settings.callPages')}
          description={callSummary ? t('voice.settings.callSummaryHint') : t('voice.settings.callPagesHint')}
          toggle={{ checked: settings.callPages !== false, onChange: next => void save({ callPages: next }) }} />
      </div></section>
    </>}
    <p className="mp-state vc-status" role="status">{settings ? message : t('voice.settings.loadFailed', { error: value.error || t('app.noReply') })}</p>
    {/* 読めなかったときは、その場でやり直せるようにする（空のページのまま残さない） */}
    {!settings && (retrying ? waiting : <div role="alert"><Button className="btn" onClick={() => void retry()}>{t('pending.retry')}</Button></div>)}
  </>;
}
