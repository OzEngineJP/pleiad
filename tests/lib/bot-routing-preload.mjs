// 試験の子プロセスだけで、fake の使用量・インストール状態・候補の確認失敗を再現する。
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';

globalThis.botRoutingFault = name => existsSync(process.env.PLEIAD_BOT_FAULT + name);
registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    // 指定のモデルだけは LIMIT_TURN を断らずに受ける（accept-<モデル>。枠の残っている接続先の代わり）
    if (url.endsWith('/core/backends/fake.mjs')) return { ...result, source: String(result.source)
      .replace("text.startsWith('limit ') || limitTurn)", "text.startsWith('limit ') || limitTurn && !globalThis.botRoutingFault('accept-' + model))") };
    // 上限の最短の保留（MIN_HOLD_MS）を短くする（PLEIAD_BOT_MIN_HOLD。解除の後に続ける試験が、1 分待たずに済む）
    if (url.endsWith('/core/slot-limits.mjs') && process.env.PLEIAD_BOT_MIN_HOLD) return { ...result, source: String(result.source)
      .replace('MIN_HOLD_MS = 60_000', `MIN_HOLD_MS = ${Number(process.env.PLEIAD_BOT_MIN_HOLD)}`) };
    if (!url.endsWith('/core/server.mjs') && !url.endsWith('/core/cli-installation.mjs')) return result;
    const source = String(result.source)
      // 同じ fake の中の切り替えでも会話を作り直させる（new-session。アカウントの違う接続先の代わり）
      .replace('const retarget = meta?.backend === backend.id', "const retarget = !globalThis.botRoutingFault('new-session') && meta?.backend === backend.id")
      // tiny の枠の記録を見ないことにする（free-tiny。行き来が終わらないときに試験が抜ける口）
      .replace(/function botSlotBlocked\(backend, model, account\) \{/, `$&
        if (model === 'tiny' && globalThis.botRoutingFault('free-tiny')) return null;`)
      .replace(/export function installation\(.*\) \{/, `$&
        if (id === 'fake' && globalThis.botRoutingFault('missing')) return { installed: false };`)
      .replace(/async function confirmRoutingTarget\(.*\) \{/, `$&
        if (target.model === 'smart' && globalThis.botRoutingFault('throw')) throw new Error('temporary read error');`)
      .replace(/(async function routeBotSession\b[\s\S]*?const usage = routingUsage.snapshot\(\);)/, `$&
        if (globalThis.botRoutingFault('expired')) usage.fake = { available: true, loginExpired: true };`);
    return { ...result, source };
  },
});
