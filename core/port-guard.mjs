// インストール前後のサーバーが使う保持役 v1 の子。新しいサーバーはデータ置き場の鍵を
// 取ってからつなぐ（先につなぐと、まだ終了処理中のサーバーを保持役から追い出す）。
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { holderLink } from './holder/link.mjs';
import { LOCK_FILE } from './data-lock.mjs';

const KIND = 'port-guard';
const CHILD = fileURLToPath(new URL('./port-guard-child.mjs', import.meta.url));
// 負荷が高いときの子の起動と、ポートを取り直す時間を見込む。main の終了待ち（30 秒）に後始末の時間を残す。
const PREPARE_MS = 10_000;
const HOLD_MS = 5_000;
const log = step => console.warn('[update] port guard failed:', step);
const write = (holder, id, message) => holder.write(id, JSON.stringify(message) + '\n');

function exchange(holder, id, message, expected, timeoutMs) {
  return new Promise(resolve => {
    const finish = result => {
      clearTimeout(timer);
      holder.off('out', output);
      holder.off('exit', exit);
      holder.off('disconnect', finish);
      resolve(result?.type === expected ? result : null);
    };
    const exit = frame => { if (frame.id === id) finish(null); };
    const output = frame => {
      if (frame.id !== id) return;
      let reply;
      try { reply = JSON.parse(frame.line); } catch { return; }
      holder.ack(id, frame.seq);
      if (reply?.type === expected) finish(reply);
    };
    const timer = timeoutMs == null ? null : setTimeout(finish, timeoutMs);
    holder.on('out', output);
    holder.on('exit', exit);
    holder.on('disconnect', finish);
    if (!write(holder, id, message)) finish(null);
  });
}

export async function prepareGuard({ dataDir, root, key, port, paths, requestId }) {
  let holder;
  try { holder = await holderLink({ dataDir, root, launch: false }); }
  catch (error) { if (error.code !== 'HOLDER_NONE') log('connect'); return null; }
  if (!holder.liveChildren.size) return null;
  const id = KIND + '-' + randomUUID();
  if (!holder.spawn({ id, command: process.execPath, args: [CHILD], cwd: path.dirname(CHILD),
    env: { SystemRoot: process.env.SystemRoot ?? '' }, policy: 'none', label: { kind: KIND, port, requestId } })) {
    log('spawn');
    return null;
  }
  const cancel = () => write(holder, id, { type: 'cancel' });
  const ready = await exchange(holder, id, { type: 'prepare', root, key, port, paths,
    oldPid: process.pid, lockFile: path.join(dataDir, LOCK_FILE) }, 'ready', PREPARE_MS);
  if (!ready) { cancel(); log('prepare'); return null; }
  return {
    async hold() {
      const reply = await exchange(holder, id, { type: 'hold' }, 'holding', HOLD_MS);
      if (!reply) { cancel(); log('listen'); }
      return reply?.at;
    },
  };
}

export async function takeGuard({ dataDir, root, port, server, listening }) {
  let holder;
  try { holder = await holderLink({ dataDir, root, launch: false }); }
  catch (error) { if (error.code !== 'HOLDER_NONE') log('connect'); return; }
  const child = holder.welcome.children.find(c => c.alive && c.label?.kind === KIND && c.label.port === port);
  if (!child) return;
  const { id } = child;
  const cleanup = () => {
    holder.off('exit', exit);
    holder.off('disconnect', cleanup);
  };
  const exit = frame => {
    if (frame.id !== id) return;
    cleanup();
    holder.release(id);
  };
  holder.on('exit', exit);
  holder.on('disconnect', cleanup);
  try { await holder.attach(id); }
  catch (error) { cleanup(); throw error; }
  write(holder, id, { type: 'release' });
  await listening;
  // 待ち受けを待っていた間に番が終わっていれば、もう exit は届かない。
  if (!holder.connected || !holder.liveChildren.has(id)) return;
  if (server.address()?.port !== port) { write(holder, id, { type: 'cancel' }); return; }
  const confirm = socket => {
    if (socket.remoteAddress === '127.0.0.1') write(holder, id, { type: 'accepted', port: socket.remotePort });
  };
  server.on('connection', confirm);
  try {
    // 重い起動処理の後は connection より先にタイマーが動き得る。期限は別プロセスの番だけが持つ。
    const reply = await exchange(holder, id, { type: 'listening' }, 'sent');
    if (!reply) { log('forward'); return; }
    holder.label(id, { kind: 'draining' });
    const { held, forwarded, gone } = reply;
    return { requestId: child.label.requestId, held, forwarded, gone };
  } finally { server.off('connection', confirm); }
}
