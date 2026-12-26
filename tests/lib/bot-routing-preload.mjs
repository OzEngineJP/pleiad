// 試験の子プロセスだけで、fake の使用量・インストール状態・候補の確認失敗を再現する。
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';

globalThis.botRoutingFault = name => existsSync(process.env.PLEIAD_BOT_FAULT + name);
registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    if (!url.endsWith('/core/server.mjs') && !url.endsWith('/core/cli-installation.mjs')) return result;
    const source = String(result.source)
      .replace(/export function installation\(.*\) \{/, `$&
        if (id === 'fake' && globalThis.botRoutingFault('missing')) return { installed: false };`)
      .replace(/async function confirmRoutingTarget\(.*\) \{/, `$&
        if (target.model === 'smart' && globalThis.botRoutingFault('throw')) throw new Error('temporary read error');`)
      .replace(/(async function routeBotSession\b[\s\S]*?const usage = routingUsage.snapshot\(\);)/, `$&
        if (globalThis.botRoutingFault('expired')) usage.fake = { available: true, loginExpired: true };`);
    return { ...result, source };
  },
});
