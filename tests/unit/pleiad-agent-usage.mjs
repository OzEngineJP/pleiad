// Pleiad Agent の中継（core/backends/pleiad-agent.mjs の liveEvents）が、使用量にキャッシュの読みと書き込みの両方を数える。
// 子のプロセスも LLM も呼ばない（usage.recorded の出来事を直接渡す）。
import { liveEvents } from '../../core/backends/pleiad-agent.mjs';

export const name = 'pleiad-agent-usage';
export const title = 'Pleiad Agent の使用量: キャッシュの読みと書き込みを cachedTokens に数える';

export default async function (t) {
  const out = [];
  const handle = liveEvents(event => out.push(event), 'user');
  handle({ type: 'usage.recorded', inputTokens: 10, outputTokens: 2, cacheReadTokens: 30, cacheWriteTokens: 5, costUsd: 0.01 });
  handle({ type: 'usage.recorded', inputTokens: 4, outputTokens: 1, cacheWriteTokens: 7, costUsd: 0.02 });
  handle({ type: 'usage.recorded', inputTokens: 1, outputTokens: 1, costUsd: 0 });
  const last = out.filter(e => e.type === 'usage').at(-1);
  t.ok('キャッシュの読み 30 + 書き込み 5 + 7 を cachedTokens に数える', last?.cachedTokens === 42, JSON.stringify(last));
  t.ok('入力・出力・費用は今までどおり足す', last?.inputTokens === 15 && last.outputTokens === 4 && last.costUsd === 0.03, JSON.stringify(last));
}
