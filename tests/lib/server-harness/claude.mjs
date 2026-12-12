import { readFileSync } from 'node:fs';
import { backend, setClaudeSdkForTest } from '../../../core/backends/claude.mjs';

// HTTP の設定はターンの終了時に消えるため、SDK が受け取った時点で記録する。
export async function claudeServers({ extra = [], ...args }) {
  let sdk, http, checked = false;
  const restore = setClaudeSdkForTest({
    executable: () => 'claude-fake',
    query({ prompt, options }) {
      const file = options.extraArgs['mcp-config'];
      sdk = options.mcpServers;
      http = JSON.parse(readFileSync(file, 'utf8')).mcpServers;
      return {
        close() {},
        async initializationResult() { return {}; },
        async mcpServerStatus() {
          checked = true;
          return [...Object.keys(sdk), ...Object.keys(http), ...extra].map(name => ({ name }));
        },
        async *[Symbol.asyncIterator]() {
          for await (const _ of prompt) {
            yield { type: 'result', subtype: 'success', num_turns: 1, session_id: 'fixture' };
            break;
          }
        },
      };
    },
  });
  try {
    await backend.runTurn({ prompt: 'fixture', cwd: process.cwd(), mode: 'default', locale: 'ja',
      emit() {}, signal: new AbortController(), control: {}, hostSessionId: 'fixture', ...args });
    return { sdk, http, checked };
  } finally { restore(); }
}
