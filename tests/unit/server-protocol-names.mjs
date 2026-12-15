import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { incomingCommand } from '../../core/protocol.mjs';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

export const name = 'server-protocol-names';
export const title = '受信する操作名の新旧16対で入力検査・応答・審査モードの制限が一致する';

const commands = [
  'plyInstructions', 'setPlyInstructions',
  'listPlyMcp', 'readPlyMcp', 'savePlyMcp', 'deletePlyMcp', 'renamePlyMcp', 'importPlyMcp', 'setPlyMcpSettings',
  'plyHooks', 'readPlyHook', 'savePlyHook', 'removePlyHook', 'togglePlyHook', 'plyHookPreview', 'repairPlyHooks',
];

export default async function (t) {
  for (const unknown of ['pleiadUnknown', 'PleiadHooks', 'apPleiadTurnSettingsNow', 'constructor', ['plyHooks'], null]) {
    t.ok(`未定義の名前や文字列以外は受け付けない ${JSON.stringify(unknown)}`, incomingCommand(unknown) === null);
  }
  for (const review of [false, true]) {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-protocol-'));
    let host, client;
    try {
      // 審査モードは空のデータ置き場で起動する。
      host = await startServer({ env: { PLEIAD_DATA: dataDir, PLEIAD_BACKENDS: 'fake', PLEIAD_REVIEW: review ? '1' : '0' } });
      t.ok(`${review ? '審査' : '通常'}モードの保存先は専用の一時フォルダー`,
        host.dataDir === dataDir && (await fs.readdir(dataDir)).length > 0);
      client = await open(host);
      for (const old of commands) {
        const current = old.replace('ply', 'pleiad').replace('Ply', 'Pleiad');
        if (review) {
          for (const command of [old, current]) {
            const error = await client.cmd(command).catch(e => e);
            t.ok(`審査モードで拒否 ${command}`, error?.code === 'REVIEW_MODE');
          }
          continue;
        }
        t.ok(`${current} は ${old} と同じ操作`, incomingCommand(current) === old && incomingCommand(old) === old);
        if (old === 'plyHookPreview' || old === 'listPlyMcp') {
          const result = await client.cmd(old);
          t.ok(`${current} の応答が従来と同じ`, isDeepStrictEqual(await client.cmd(current), result));
        }
        if (old === 'plyHookPreview') continue; // 操作一覧を通さず直接応答する
        const invalid = command => client.cmd(command, []).then(() => null, e => e);
        const a = await invalid(old), b = await invalid(current);
        t.ok(`${current} も配列の引数を拒否`, a?.code === 'INVALID' && b?.code === 'INVALID' && isDeepStrictEqual(a.issues, b.issues));
      }
    } finally {
      client?.close();
      await host?.stop();
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  }
}
