import { VoiceHttpError } from './openrouter.mjs';
import { createEvenChunker } from './pcm.mjs';
import { DEFAULTS } from './settings.mjs';

export const CLOUD_TTS_MODEL = 'qwen/qwen3-tts-1.7b';
const FIRST_MS = 6000;
const IDLE_MS = 10_000;

function acceptsPcm(type) {
  const [mime, ...params] = (type ?? '').toLowerCase().split(';').map(s => s.trim());
  if (!['audio/pcm', 'audio/x-pcm', 'application/octet-stream'].includes(mime)) return false;
  return params.every(param => {
    const [key, value] = param.split('=').map(s => s.trim().replace(/^"|"$/g, ''));
    if (key === 'rate' || key === 'sample_rate') return value === '24000';
    if (key === 'channels') return value === '1';
    if (key === 'format') return value === 's16le';
    return true;
  });
}

// 通話ごとに、認証済みの画面から得た利用者を固定する。券は文ごとに取得する。
// voice() は文ごとに呼ぶ（設定で声を替えると、次の文から効く）。
export function createCloudTts({ connection, actor, voice = () => DEFAULTS.cloudVoice, fetch = globalThis.fetch, firstMs = FIRST_MS, idleMs = IDLE_MS }) {
  function plus() {
    const client = connection();
    if (!client?.cloud || !client.tenantId || !actor?.actorUid) throw new VoiceHttpError('cloud voice unavailable', 'permanent');
    return client;
  }

  async function generate({ text }, signal, notify) {
    const client = plus();
    const timeout = new AbortController();
    const joined = AbortSignal.any([signal, timeout.signal]);
    let timer, reader;
    const arm = ms => {
      clearTimeout(timer);
      timer = setTimeout(() => timeout.abort(), ms);
    };
    const cancel = () => { void reader?.cancel().catch(() => {}); };
    joined.addEventListener('abort', cancel, { once: true });
    arm(firstMs);
    try {
      const speaker = await voice();
      for (let retry = false; ; retry = true) {
        joined.throwIfAborted();
        const auth = await client.authorization(CLOUD_TTS_MODEL, joined, {
          tenantId: client.tenantId, actorUid: actor.actorUid, actorProofRef: actor.actorProofRef, purpose: 'voice',
        });
        joined.throwIfAborted();
        const response = await fetch(new URL('/v2/proxy/voice/audio/speech', client.url), {
          method: 'POST', signal: joined, redirect: 'error',
          headers: { ...auth.headers, authorization: 'Bearer ' + auth.key, 'content-type': 'application/json' },
          body: JSON.stringify({ model: CLOUD_TTS_MODEL, input: text, voice: speaker, response_format: 'pcm' }),
        });
        if (!response.ok) {
          const { status } = response;
          const code = (await response.json().catch(() => null))?.error?.code;
          if (!retry && status === 401 && code === 'ticket_expired') continue;
          throw new VoiceHttpError('speech rejected', 'permanent', { status,
            code: status === 429 && code === 'credit_exhausted' ? code : null });
        }
        reader = response.body?.getReader();
        if (!reader || !acceptsPcm(response.headers.get('content-type'))) throw new VoiceHttpError('invalid PCM', 'permanent');
        const even = createEvenChunker();
        let bytes = 0;
        while (true) {
          joined.throwIfAborted();
          const { value, done } = await reader.read();
          joined.throwIfAborted();
          if (done) break;
          bytes += value.length;
          const pcm = even(value);
          if (pcm.length) {
            arm(idleMs);
            notify({ pcm });
          }
        }
        if (!bytes || bytes % 2) throw new VoiceHttpError('incomplete PCM', 'permanent');
        return { streamed: true, retried: retry };
      }
    } catch (error) {
      if (timeout.signal.aborted) throw new VoiceHttpError('speech timeout', 'timeout');
      if (error instanceof VoiceHttpError) throw error;
      if (error?.code === 'credit_exhausted') throw new VoiceHttpError('speech rejected', 'permanent', { code: error.code });
      throw new VoiceHttpError('speech interrupted', 'transient');
    } finally {
      clearTimeout(timer);
      joined.removeEventListener('abort', cancel);
      cancel();
    }
  }
  generate.prepare = () => { plus(); };
  return generate;
}
