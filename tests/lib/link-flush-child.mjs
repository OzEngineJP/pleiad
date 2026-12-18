// flush の試験用の接続の子の身代わり。carry を覚え、url の無い open（読み切りの合図）を受けた印を書いてから、解放のファイルができるまで fail を送らない。引数: パイプ名・秘密・gate のパス
import net from 'node:net';
import fs from 'node:fs';
import { LINK_VERSION, controlLine, parseControl } from '../../core/chrome/link-wire.mjs';

const [pipe, secret, gate] = process.argv.slice(2);
let carry = null;

function waitReleaseThenAnswer(socket, gen) {
  fs.writeFileSync(`${gate}.seen`, String(gen));
  const timer = setInterval(() => {
    if (!fs.existsSync(`${gate}.release`)) return;
    clearInterval(timer);
    socket.write(controlLine('fail', { status: 0, code: 'EINVAL', gen }));
  }, 5);
  timer.unref?.();
}

net.createServer(socket => {
  let buf = '';
  socket.on('error', () => {});
  socket.on('data', chunk => {
    buf += chunk.toString('utf8');
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      const control = parseControl(Buffer.from(line));
      if (!control) continue;
      if (control.name === 'hello' && control.value?.secret === secret) {
        socket.write(controlLine('welcome', { v: LINK_VERSION, phase: 'idle', gen: 0, firstId: 1000, sessions: [], carry, carryInvalid: false }));
      } else if (control.name === 'carry') {
        carry = control.value?.carry ?? null;
      } else if (control.name === 'open' && typeof control.value?.url !== 'string') {
        waitReleaseThenAnswer(socket, Number(control.value?.gen) || 0);
      } else if (control.name === 'quit') {
        process.exit(0);
      }
    }
  });
}).listen(pipe);
process.stdin.on('end', () => process.exit(0));
process.stdin.resume();
