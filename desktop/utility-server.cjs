'use strict';
// utilityProcess のサーバーの包み。中のプロセスを起こし直しても、main の橋（秘密・ファイル・常駐など）と 'exit' の見張りは包みに付いたまま残る
// （名前付きパイプの desktop/server-link.cjs と同じ考え方）。落ちたプロセスの受け手はここで外し、遅れて届く知らせも流さない。
// 起こし直すかどうかは desktop/server-restart.cjs の createUtilityRestarter と main.cjs が決める。
const { EventEmitter } = require('node:events');

/**
 * @param {object} options
 * @param {(boot: { port?: number, token?: string }) => object} options.fork  utilityProcess を 1 つ起こす。起こし直しでは前のポートとトークンが届く
 * @param {(text: string) => void} [options.onStderr]
 * 'message'(message)・'exit'(code) を出す。pid は落ちた後も最後のプロセスの値を残す（消えたかを確かめるため）
 */
function createUtilityServer({ fork, onStderr = () => {}, log = () => {} }) {
  let child = null, pid = null, exitCode = null;
  const server = new EventEmitter();

  function start(boot = {}) {
    if (child) throw new Error('the utility process is already running');
    const current = fork(boot);
    child = current;
    pid = current.pid ?? null;
    exitCode = null;
    const onSpawn = () => { pid = current.pid ?? pid; };
    const onMessage = message => server.emit('message', message);
    const onExit = code => {
      current.off('spawn', onSpawn);
      current.off('message', onMessage);
      current.off('exit', onExit);
      child = null;
      exitCode = code ?? null;
      server.emit('exit', code);
    };
    current.on('spawn', onSpawn);
    current.on('message', onMessage);
    current.on('exit', onExit);
    // V8 の致命的なエラー（メモリ不足など）。受け手が無いと main ごと落ちる。この後に 'exit' が届く
    current.on('error', (type, location) => log(`utility process error: ${type?.message ?? type} ${location ?? ''}`.trim()));
    // サーバーは出力を logs\server.log へ向けるので、ここにはほぼ来ない。トークン付きの URL を出さないよう、読み捨てる
    current.stdout?.on('data', () => {});
    current.stderr?.on('data', data => onStderr(data.toString()));
  }

  Object.assign(server, {
    start,
    /** 動いているプロセスへ送る。居なければ捨てて false */
    postMessage(message) { if (!child) return false; child.postMessage(message); return true; },
    kill() { return child?.kill() ?? false; },
  });
  return Object.defineProperties(server, {
    running: { get: () => child !== null },
    pid: { get: () => pid },
    exitCode: { get: () => exitCode },
  });
}

module.exports = { createUtilityServer };
