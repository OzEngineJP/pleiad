export const DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
/** 旧キー設定との互換用。PLEIAD_VOICE_API はテストの偽物用（本物へは送らない。tests/lib/server.mjs が既定で閉じたポートを向ける） */
export const voiceBaseUrl = (env = process.env) => (env.PLEIAD_VOICE_API || DEFAULT_BASE_URL).replace(/\/+$/, '');

export class VoiceHttpError extends Error {
  /** @param {string} message @param {'timeout'|'permanent'|'transient'} kind */
  constructor(message, kind, { status = null, retryAfter = null, code = null, resetAt = null, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'VoiceHttpError';
    this.kind = kind;
    this.status = status;
    this.retryAfter = retryAfter;
    this.code = code;
    this.resetAt = resetAt;
    this.rateLimited = status === 429 && code !== 'credit_exhausted';
  }
}
