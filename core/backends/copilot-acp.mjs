import { AcpClient } from './acp-client.mjs';
import { cliCommand } from '../cli-installation.mjs';

export const MAX_COPILOT_FRAME_BYTES = 64 * 1024 * 1024;

/**
 * Copilot CLI（`copilot --acp --stdio`）の ACP の口。共通の実装は core/backends/acp-client.mjs で、ここは Copilot 固有の差だけ:
 *   initialize の clientCapabilities._meta['github.com/copilot'].interactive = true（人と対話するクライアントとして承認を聞く。
 *   これが無いと Copilot は自動化として扱う）、上限を超えた行を捨てたときの知らせ（onDrop）、
 *   断られた理由の構造化した印（authRequired: ログインが要る / logoutExternal: Copilot の管理外のログインで外せない）
 * args: --acp・--stdio の後ろに付けるサーバーのオプション（--excluded-tools・--disable-mcp-server・--no-auto-update）
 * held: 保持役の子に載せた CLI の口（core/backends/acp-held.mjs）。adopt: 付け直し（{ promptId }。initialize を送らない）
 */
export class CopilotAcp extends AcpClient {
  constructor({ command = cliCommand('copilot'), args = [], cwd, env, onUpdate = () => {}, onResponse = () => {}, onRequest,
    onGone = () => {}, onDrop = ({ bytes }) => console.error(`  copilot: dropped an oversize ACP line (${bytes} bytes)`), timeoutMs = 30_000, held = null, adopt = null } = {}) {
    super({
      label: 'Copilot',
      args: ['--acp', '--stdio', ...args],
      command, cwd, env, timeoutMs, held, adopt,
      clientCapabilities: { _meta: { 'github.com/copilot': { interactive: true } } },
      onUpdate, onResponse, onRequest, onGone, onDrop,
      maxFrameBytes: MAX_COPILOT_FRAME_BYTES,
      decorateError: (reject, { error }) => {
        const text = [error?.message, error?.data?.details, error?.data?.message, error?.data?.error]
          .filter(value => typeof value === 'string').join(' ');
        if (/authentication required|not authenticated|please authenticate|unauthorized/i.test(text)) reject.authRequired = true;
        if (/not managed by copilot/i.test(text)) reject.logoutExternal = true;
      },
    });
    this.args = args;
  }
}
