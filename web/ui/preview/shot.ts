// 送るときに添える PNG（書き込みとコメントの札を重ねた、プレビューの表示）を、開いているプレビューに頼んで作ってもらう。
// プレビューは右パネルのページ（iframe）やプレビューの窓（別の文書）にもあるので、同じ文書の中にいれば直接、
// 別の文書なら同じ origin の BroadcastChannel で頼む。開いているプレビューが無ければ null（添付は付けず、文だけ送る）。
// 読み込み時にブラウザーのグローバルを触らない（Node の試験から import される）。

import type { InkItem } from './ink';
export type Shot = { blob: Blob; width: number; height: number };
export type ShotAsk = { view: string; items: InkItem[] };
type Run = (ask: ShotAsk) => Promise<Shot | null>;
type Ask = ShotAsk & { type: 'ask'; reqId: string; scope: string; fid: string };
type Ans = { type: 'ans'; reqId: string; ok: boolean; blob?: Blob; width?: number; height?: number };

const providers = new Map<string, Set<Run>>();
const pending = new Map<string, (shot: Shot | null) => void>();
const keyOf = (scope: string, fid: string) => `${scope}|${fid}`;
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('pleiad-preview-shot') : null;

/** 開いているプレビューが、その会話・ファイルの PNG を作れるように登録する。返す関数で外す */
export function registerShot(scope: string, fid: string, run: Run) {
  const key = keyOf(scope, fid);
  let set = providers.get(key);
  if (!set) providers.set(key, set = new Set());
  set.add(run);
  return () => {
    set!.delete(run);
    if (!set!.size) providers.delete(key);
  };
}

channel?.addEventListener('message', async ({ data }: MessageEvent<Ask | Ans>) => {
  if (data?.type === 'ans') {
    const done = pending.get(data.reqId);
    if (!done) return;
    pending.delete(data.reqId);
    done(data.ok && data.blob ? { blob:data.blob, width:data.width ?? 0, height:data.height ?? 0 } : null);
    return;
  }
  if (data?.type !== 'ask') return;
  const set = providers.get(keyOf(data.scope, data.fid));
  if (!set?.size) return;
  let shot: Shot | null = null;
  for (const run of set) {
    try { shot = await run(data); if (shot) break; } catch { shot = null; }
  }
  const answer: Ans = shot
    ? { type:'ans', reqId:data.reqId, ok:true, blob:shot.blob, width:shot.width, height:shot.height }
    : { type:'ans', reqId:data.reqId, ok:false };
  channel?.postMessage(answer);
});

/** その会話・ファイルの PNG を、開いているプレビューに頼んで作る。作れなければ（開いていない・時間切れ）null */
export async function requestShot(scope: string, fid: string, ask: ShotAsk, timeoutMs = 5000): Promise<Shot | null> {
  const local = providers.get(keyOf(scope, fid));
  if (local?.size) {
    for (const run of local) {
      try { const shot = await run(ask); if (shot) return shot; } catch { /* 次の持ち主・別の文書へ */ }
    }
  }
  if (!channel) return null;
  return new Promise(resolve => {
    const reqId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const timer = setTimeout(() => { pending.delete(reqId); resolve(null); }, timeoutMs);
    pending.set(reqId, shot => { clearTimeout(timer); resolve(shot); });
    channel.postMessage({ type:'ask', reqId, scope, fid, view:ask.view, items:ask.items });
  });
}
