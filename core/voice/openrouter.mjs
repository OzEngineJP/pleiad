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
