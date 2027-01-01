// 試験の子プロセスだけで、fake の使用量・インストール状態・候補の確認失敗を再現する。
import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';

globalThis.botRoutingFault = name => existsSync(process.env.PLEIAD_BOT_FAULT + name);
globalThis.botRoutingReset = model => globalThis.botRoutingFault('reset-' + model) ? readFileSync(process.env.PLEIAD_BOT_FAULT + 'reset-' + model, 'utf8') : null;
registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    // 指定のモデルだけは LIMIT_TURN を断らずに受ける（accept-<モデル>。枠の残っている接続先の代わり）。
    // 断るときの解除の時刻をモデルごとに替える（reset-<モデル> の中身。Unix ミリ秒。接続先ごとに違う解除の時刻の代わり）
    if (url.endsWith('/core/backends/fake.mjs')) return { ...result, source: String(result.source)
      .replace("text.startsWith('limit ') || limitTurn)", "text.startsWith('limit ') || limitTurn && !globalThis.botRoutingFault('accept-' + model))")
      .replace('const raw = limitTurn ??', 'const raw = globalThis.botRoutingReset(model) ?? limitTurn ??') };
    // 上限の最短の保留（MIN_HOLD_MS）を短くする（PLEIAD_BOT_MIN_HOLD。解除の後に続ける試験が、1 分待たずに済む）
    if (url.endsWith('/core/slot-limits.mjs') && process.env.PLEIAD_BOT_MIN_HOLD) return { ...result, source: String(result.source)
      .replace('MIN_HOLD_MS = 60_000', `MIN_HOLD_MS = ${Number(process.env.PLEIAD_BOT_MIN_HOLD)}`) };
    if (!url.endsWith('/core/server.mjs') && !url.endsWith('/core/cli-installation.mjs')) return result;
    const source = String(result.source)
      // 同じ fake の中の切り替えでも会話を作り直させる（new-session。アカウントの違う接続先の代わり）
      .replace('const retarget = meta?.backend === backend.id', "const retarget = !globalThis.botRoutingFault('new-session') && meta?.backend === backend.id")
      .replace(/export function installation\(.*\) \{/, `$&
        if (id === 'fake' && globalThis.botRoutingFault('missing')) return { installed: false };`)
      .replace(/async function confirmRoutingTarget\(.*\) \{/, `$&
        if (target.model === 'smart' && globalThis.botRoutingFault('throw')) throw new Error('temporary read error');`)
      .replace(/(async function routeBotSession\b[\s\S]*?const usage = routingUsage.snapshot\(\);)/, `$&
        if (globalThis.botRoutingFault('expired')) usage.fake = { available: true, loginExpired: true };`);
    return { ...result, source };
  },
});
