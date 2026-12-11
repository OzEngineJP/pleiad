// 通話の設定（prefs.json の voice。設定 › 通話）。値の検査と既定。キーは含めない（OpenRouter のキーはホストの秘密の置き場だけ。docs/specs/web.md「キー」）。
// 設定の一覧（core/ops/settings.mjs の defineSetting）と、通話の開始（core/voice/host.mjs）が同じ normalize を通る。
// 1 回・1 日の上限、話の区切り、割り込み、待っている間の声、マイクの処理は製品の中で決めた値に固定する（設定には出さない）。
// 前の版の設定ファイルに残ったそれらの値は、読むときに捨てる（ファイルは壊さない・消さない）。

export const CALL_LIMIT_MINUTES = 30;    // 1 回の通話の長さの上限（分）。超えたら終える
export const DAILY_LIMIT_MINUTES = 120;  // 1 日（この PC の日付）の通話の長さの上限（分）。超えたら始められない

export const DEFAULTS = Object.freeze({
  sttModel: 'microsoft/mai-transcribe-2',               // 聞き取り。日本語の文字誤り 0.5%・往復 0.4〜0.5 秒。混む時間帯は 429 が出るので予備を持つ
  sttFallbackModel: 'assemblyai/universal-3-5-pro',     // 429 のときの予備（空にすると予備なし）
  ttsModel: 'qwen/qwen3-tts-1.7b',                      // 読み上げ。日本語の声（ono_anna）があり ZDR の提供元（Together）がある。PCM 24kHz、最初の音まで約 1.3 秒
  ttsVoice: 'ono_anna',
  language: 'auto',                                     // auto は画面の言語（ja・en）。聞き取りの言語の指定
  callPages: true,                                      // 終わった通話をページに残す（この PC › 通話の記録。core/call/pages.mjs）
});

/** 区切り（まとめ待ち）の長さ（ms）。最後の声から数える。標準は考えながら話す人が 1 通にまとまる長さ（docs/specs/web.md「まとめ待ち」） */
export const TURN_HOLD_MS = 1200;
/** 話して読み上げを止める（マイクのエコー除去・ノイズ抑制・自動音量は、録音の側 web/voice/capture.mjs でいつも入れる） */
export const BARGE_IN = true;
/** 受け取りの一言・待ちの実況はいつも入れる */
export const ACK_PHRASE = true;
export const NARRATION = true;

export class VoiceSettingsError extends Error {
  constructor(code, detail) { super(`${code}${detail ? `: ${detail}` : ''}`); this.name = 'VoiceSettingsError'; this.code = code; this.detail = detail; }
}

/**
 * 使えなくなった読み上げのモデル。保存された値（設定を 1 度でも変えると全部の欄が保存される）にあれば既定へ移す。
 * grok-voice-tts-1.0 は ZDR（保存しない提供元だけ）の提供元が無く、ZDR を強制した OpenRouter（Plus を含む）で 404 になる。
 * gemini-3.8-flash-tts も Plus の本番（ワークスペースの ZDR のガードレール）で 404 になった（どちらも 2026-12-02）
 */
export const RETIRED_TTS_MODELS = Object.freeze(['x-ai/grok-voice-tts-1.0', 'google/gemini-3.8-flash-tts']);

/** 声の名前が決まっているモデルの声（OpenRouter の supported_voices）。ほかのモデルの声（grok の eve・Gemini の Kore など）が残っていたら既定の声にする。日本語の声は ono_anna */
export const TTS_VOICES = Object.freeze({
  'qwen/qwen3-tts-1.7b': Object.freeze(['vivian', 'serena', 'uncle_fu', 'dylan', 'eric', 'ryan', 'aiden', 'ono_anna', 'sohee']),
});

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
  text('sttModel', MODEL);
  text('sttFallbackModel', MODEL, true);
  text('ttsModel', MODEL);
  text('ttsVoice', VOICE);
  // 使えなくなったモデルは既定へ移す（書くときも断らない。保存済みの全部の欄を重ねて書くので、断ると通話の設定が変えられなくなる）
  if (RETIRED_TTS_MODELS.includes(out.ttsModel)) out.ttsModel = DEFAULTS.ttsModel;
  const voices = TTS_VOICES[out.ttsModel];
  if (voices) {
    const known = voices.find((v) => v.toLowerCase() === out.ttsVoice.toLowerCase());
    out.ttsVoice = known ?? (out.ttsModel === DEFAULTS.ttsModel ? DEFAULTS.ttsVoice : voices[0]);
  }
  if (Object.hasOwn(src, 'language') && src.language !== undefined) {
    if (src.language === 'auto' || (typeof src.language === 'string' && LANG.test(src.language))) out.language = src.language; else bad('language', 'format');
  }
  if (Object.hasOwn(src, 'callPages') && src.callPages !== undefined) {
    if (typeof src.callPages === 'boolean') out.callPages = src.callPages; else bad('callPages', 'format');
  }
  return out;
}

/** 聞き取りの言語（ISO-639-1）。auto は画面の言語 */
export const languageOf = (settings, uiLang) => (settings.language === 'auto' ? (uiLang === 'en' ? 'en' : 'ja') : settings.language.split('-')[0]);
