import { postOpenRouter } from '../delegation-judges.mjs';
import { SILENT_MARK } from './silence.mjs';

const PLUS_CALL_PATH = '/v1/call/reply';
// 同じモデルでプロンプトを保存しない提供元を測り、1 番手は日本語の自然さと言い切りの少なさ、2 番手は速さ・日本語・料金の釣り合いで選んだ。
const CALL_REPLY = {
  model: 'deepseek/deepseek-v4.1-flash-1017',
  reasoning: { effort: 'none', exclude: true },
  provider: { order: ['fireworks', 'baseten'], allow_fallbacks: true, data_collection: 'deny' },
  max_tokens: 768,
};

// 上限は支払い先ごとに覚える。モデルの一時停止は次の発言で再試行する。
export function createCallRoutes({ apiKeys, plusKeyInfo, changed }) {
  const resets = new Map();
  const unavailable = new Set();
  function scheduleReset(key, date) {
    if (!(Date.parse(date) > Date.now()) || resets.get(key) === date) return;
    resets.set(key, date);
    const refresh = () => {
      if (resets.get(key) !== date) return;
      const left = Date.parse(date) - Date.now();
      if (left > 0) return setTimeout(refresh, Math.min(left, 2_147_483_647)).unref();
      resets.delete(key);
      changed();
    };
    refresh();
  }
  function limit(key, info) {
    // 個人の日時は画面の更新にだけ使う。利用枠の判定はキー管理に任せる。
    if (!key) {
      if (!info?.limitReached || Date.parse(info.resetAt) <= Date.now()) return;
      scheduleReset(key, info.resetAt);
      return { reason: 'limit', resetAt: info.resetAt };
    }
    const resetAt = resets.get(key);
    if (Date.parse(resetAt) > Date.now()) return { reason: 'limit', resetAt };
  }
  return {
    clear() { resets.clear(); unavailable.clear(); },
    settings(workspaceId, info) {
      const key = workspaceId ?? null;
      return limit(key, info) ?? (unavailable.has(key) ? { reason: 'key', resetAt: null } : undefined);
    },
    async route(billing) {
      const endpoint = await apiKeys.useEndpoint('call:reply', billing);
      if (!endpoint) return { fallback: { reason: 'key', resetAt: null } };
      if (endpoint.kind !== 'plus') return { endpoint };
      const key = endpoint.tenantId ?? null;
      const fallback = limit(key, key ? null : await plusKeyInfo());
      return {
        endpoint, fallback,
        displayFallback: fallback ?? (unavailable.has(key) ? { reason: 'key', resetAt: null } : undefined),
        noteLimit(date) {
          if (!key) endpoint.noteCredit(date);
          scheduleReset(key, date);
          changed();
        },
        modelAvailable(ok) {
          if (ok === !unavailable.has(key)) return;
          if (ok) unavailable.delete(key); else unavailable.add(key);
          changed();
        },
      };
    },
  };
}

export async function callReply({ endpoint, prompt, signal, fetchImpl = fetch }) {
  const body = { ...CALL_REPLY, stream: true, messages: [{ role: 'user', content: prompt }] };
  const path = endpoint.kind === 'plus' ? PLUS_CALL_PATH : '/v1/chat/completions';
  const response = await postOpenRouter(endpoint, endpoint.baseUrl + path, body, fetchImpl, 60_000, signal);
  // 最初の文字までの失敗だけは、同じ発言をエージェントでやり直せる。
  const source = deltas(response.body);
  let first = await source.next();
  return {
    [Symbol.asyncIterator]() { return this; },
    next() {
      if (!first) return source.next();
      const result = first;
      first = null;
      return Promise.resolve(result);
    },
    return() { return source.return(); },
  };
}

async function* deltas(body) {
  let buffer = '', prefix = '', started = false;
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    if (buffer.length > 262144) throw new Error('bad_response');
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      if (!data) continue;
      const event = JSON.parse(data);
      if (event.error) throw new Error('upstream_error');
      const delta = event.choices?.[0]?.delta?.content;
      if (!delta) continue;
      if (started) yield delta;
      else {
        prefix += delta;
        const text = prefix.trimStart();
        if (text.startsWith(SILENT_MARK)) return;
        if (SILENT_MARK.startsWith(text)) continue;
        started = true;
        yield text;
      }
    }
  }
  throw new Error('incomplete_stream');
}
