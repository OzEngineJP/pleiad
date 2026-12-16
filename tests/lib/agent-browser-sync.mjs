import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function agentBrowser(base) {
  // agent-browser が起こすデーモンが出力の口を握り続けることがある（Windows）。出力はパイプでなくファイルへ書かせて読む
  const abOut = path.join(base, 'ab-out.txt');
  return (...args) => {
    const fd = fs.openSync(abOut, 'w');
    try { execFileSync(process.env.AGENT_BROWSER_BIN || 'agent-browser', args, { windowsHide: true, stdio: ['ignore', fd, fd], timeout: 60_000 }); }
    catch (error) {
      // 要素の再描画によるクリック失敗を呼び出し側が判別できるようにする。
      error.stderr = fs.readFileSync(abOut, 'utf8');
      throw error;
    } finally { fs.closeSync(fd); }
    return fs.readFileSync(abOut, 'utf8');
  };
}
