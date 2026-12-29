// 通話の設定（prefs.json の voice。設定 › 通話）。値の検査と既定。
// 設定の一覧（core/ops/settings.mjs の defineSetting）と、通話の開始（core/voice/host.mjs）が同じ normalize を通る。
// 1 回・1 日の上限、話の区切り、割り込み、待っている間の声、マイクの処理は製品の中で決めた値に固定する（設定には出さない）。
// 前の版の設定ファイルに残ったそれらの値は、読むときに捨てる（ファイルは壊さない・消さない）。

export const CALL_LIMIT_MINUTES = 30;    // 1 回の通話の長さの上限（分）。超えたら終える
export const DAILY_LIMIT_MINUTES = 120;  // 1 日（この PC の日付）の通話の長さの上限（分）。超えたら始められない

export const LOCAL_QWEN = 'local/qwen3-tts-1.7b-q8_0';
// 聞き取りのモデル。既定（STT_DEFAULT）は、対応する GPU のある PC で Cohere Transcribe 2.0（2B）、
// それ以外の PC で PC の中の Cohere Transcribe 2 Nano（CPU）で聞く。LOCAL_STT_NANO は標準の Nano を選び切る値、LOCAL_STT_2B は 2B を選ぶ値。
// 量子化は含めない（stt-model.mjs で替える）
export const LOCAL_STT_NANO = 'local/cohere-transcribe-2-nano';
export const LOCAL_STT_2B = 'local/cohere-transcribe-2.0';
// 前の版の標準の値。既定（おまかせ）として読み、状態の標準のモデルの名前に使う
export const STT_DEFAULT = 'cohere/transcribe-2-nano';
export const QWEN_VOICES = Object.freeze(['ono_anna', 'aiden', 'dylan', 'eric', 'ryan', 'serena', 'sohee', 'uncle_fu', 'vivian']);

export const DEFAULTS = Object.freeze({
  ttsModel: 'supertone/supertonic-3',
  ttsVoice: 'M2',
  supertonicVoice: 'M2',
  cloudVoice: QWEN_VOICES[0],                           // クラウドのホストの通話で読む声（Qwen3-TTS の話者）。PC の声（ttsVoice）とは別に持つ
  sttModel: STT_DEFAULT,
  language: 'auto',                                     // auto は画面の言語（ja・en）。聞き取りの言語の指定
  callPages: true,                                      // 終わった通話をページに残す（この PC › 通話の記録。core/call/pages.mjs）
  polishDictation: true,                                // 音声入力の文字を整える（core/voice/dictate-polish.mjs。通話の返事のキーを選んでいる人だけ動く）
});

/** 区切り（まとめ待ち）の長さ（ms）。最後の声から数える。標準は考えながら話す人が 1 通にまとまる長さ（docs/specs/web.md） */
export const TURN_HOLD_MS = 1200;
/** 話して読み上げを止める（マイクのエコー除去・ノイズ抑制・自動音量は、録音の側 web/voice/capture.mjs でいつも入れる） */
export const BARGE_IN = true;
/** 受け取りの一言・待ちの実況はいつも入れる */
export const ACK_PHRASE = true;
export const NARRATION = true;

export class VoiceSettingsError extends Error {
  constructor(code, detail) { super(`${code}${detail ? `: ${detail}` : ''}`); this.name = 'VoiceSettingsError'; this.code = code; this.detail = detail; }
}

// voice.bin の話者番号順。日本語と英語で共通。
export const TTS_VOICES = Object.freeze(['F1', 'F2', 'F3', 'F4', 'F5', 'M1', 'M2', 'M3', 'M4', 'M5']);

const MODEL = /^[a-z0-9][a-z0-9._-]*\/[A-Za-z0-9._:-]{1,80}$/;
const VOICE = /^[A-Za-z0-9._ -]{1,40}$/;
const LANG = /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/;

/**
 * 保存されている値（欠けた欄・壊れた欄を含む）を、検査して全部の欄がそろった形にする。
 * strict: false（読むとき）は、不正な欄と前の版の廃止した欄を既定に戻す。strict: true（書くとき）は VoiceSettingsError で断る
 */
export function normalizeVoiceSettings(raw, { strict = false } = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = { ...DEFAULTS };
  const bad = (key, why) => { if (strict) throw new VoiceSettingsError('invalid', `${key}: ${why}`); };
  for (const key of Object.keys(src)) if (strict && !Object.hasOwn(DEFAULTS, key)) bad(key, 'unknown');
  const text = (key, ok, allowEmpty = false) => {
    if (!Object.hasOwn(src, key) || src[key] === undefined) return;
    const v = src[key];
    if (typeof v === 'string' && ((allowEmpty && v === '') || ok.test(v))) out[key] = v;
    else bad(key, 'format');
  };
  text('ttsModel', MODEL);
  text('ttsVoice', VOICE);
  text('supertonicVoice', VOICE);
  const standard = value => TTS_VOICES.find(v => v === value.toUpperCase());
  if (out.ttsModel === LOCAL_QWEN) {
    const speaker = QWEN_VOICES.find(v => v === out.ttsVoice.toLowerCase());
    if (!speaker && src.ttsVoice !== undefined) bad('ttsVoice', 'unknown');
    out.ttsVoice = speaker ?? QWEN_VOICES[0];
    const fallback = standard(out.supertonicVoice);
    if (!fallback) bad('supertonicVoice', 'unknown');
    out.supertonicVoice = fallback ?? DEFAULTS.ttsVoice;
  } else {
    // 旧クラウド値からローカル版の取得を始めない。
    out.ttsModel = DEFAULTS.ttsModel;
    out.ttsVoice = standard(out.ttsVoice) ?? DEFAULTS.ttsVoice;
    out.supertonicVoice = out.ttsVoice;
  }
  text('cloudVoice', VOICE);
  const cloudSpeaker = QWEN_VOICES.find(v => v === out.cloudVoice.toLowerCase());
  if (!cloudSpeaker) bad('cloudVoice', 'unknown');
  out.cloudVoice = cloudSpeaker ?? QWEN_VOICES[0];
  text('sttModel', MODEL);
  if (out.sttModel !== LOCAL_STT_NANO && out.sttModel !== LOCAL_STT_2B) out.sttModel = DEFAULTS.sttModel;
  if (Object.hasOwn(src, 'language') && src.language !== undefined) {
    if (src.language === 'auto' || (typeof src.language === 'string' && LANG.test(src.language))) out.language = src.language; else bad('language', 'format');
  }
  for (const key of ['callPages', 'polishDictation']) {
    if (!Object.hasOwn(src, key) || src[key] === undefined) continue;
    if (typeof src[key] === 'boolean') out[key] = src[key]; else bad(key, 'format');
  }
  return out;
}

/** 聞き取りの言語（ISO-639-1）。auto は画面の言語 */
export const languageOf = (settings, uiLang) => (settings.language === 'auto' ? (uiLang === 'en' ? 'en' : 'ja') : settings.language.split('-')[0]);
