// Pleiad Plus にログイン済みのホスト（偽の Plus と話す）。ページ・データベースは Plus のログインが要るので、
// それらの画面の試験（tests/browser/sidebar-rail.mjs・workspace-app.mjs など）がこれで立てる。
// ログインのページは実ブラウザーを使わず、外へ開く URL を記録して fetch で辿る（偽の Plus が redirect_uri へ 302 する）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakePlus } from './fake-plus.mjs';
import { installPlusPlace } from './plus-place.mjs';
import { startServer } from './server.mjs';
import { open } from './ws-client.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const PLUS_ACCOUNT = {
  uid: 'user-1', email: 'user@example.com', provider: 'google.com', status: 'plus', plan: { name: 'Pleiad Plus' },
  limits: { hosts: 3, creditsPerMonth: 500, syncBytes: 100 }, usage: { credits: 120, resetAt: '2026-11-01T00:00:00+09:00' }, sync: { enabled: false },
};

/**
 * 偽の Plus とホストを起こす。signedIn（既定は true）なら Plus にログインして返す。
 * 返り値は startServer と同じ形（port・token・stop）に、plus（偽の Plus）と signIn / signOut を足したもの。
 */
export async function startPlusHost({ dataDir, env = {}, signedIn = true, account = PLUS_ACCOUNT, plusOptions = {}, prepare, ...options } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const plus = await startFakePlus(plusOptions);
  const place = installPlusPlace(plus, path.join(dataDir, 'plus-place'));
  prepare?.(plus);   // ホストが起動してすぐ呼ぶ口と名簿は、起動の前に用意する
  const capture = path.join(dataDir, 'plus-external.log');
  const server = await startServer({
    ...options, dataDir, entry: path.join(ROOT, 'tests', 'lib', 'plus-main-port.mjs'),
    env: { PLEIAD_PLUS_API: plus.url, PLEIAD_PLUS_COLLAB_URL: plus.url.replace(/^http/, 'ws') + '/collab',
      PLUS_EXTERNAL_CAPTURE: capture, PLEIAD_OS_OPEN: 'dry', ...env },
  });
  let seen = 0;
  const nextExternal = async () => {
    for (const end = Date.now() + 10_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) {
      const lines = fs.existsSync(capture) ? fs.readFileSync(capture, 'utf8').trim().split('\n').filter(Boolean) : [];
      if (lines.length > seen) { seen = lines.length; return lines.at(-1); }
    }
    throw new Error('Plus のログインの URL が外へ開かれない');
  };
  async function signIn(next = account) {
    if (server.signedIn) return;
    const admin = await open({ port: server.port, token: server.token });
    try {
      plus.state.accounts[next.uid] = next;
      await admin.cmd('plusLogin');
      await fetch(await nextExternal(), { redirect: 'follow' }).catch(() => {});
      for (let i = 0; i < 150; i++) {
        if ((await admin.cmd('plusStatus')).signedIn) { server.signedIn = true; return; }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error('Plus のログインが終わらない');
    } finally { admin.close(); }
  }
  async function signOut() {
    const admin = await open({ port: server.port, token: server.token });
    try { await admin.cmd('plusLogout'); server.signedIn = false; } finally { admin.close(); }
  }
  const stop = server.stop.bind(server);
  server.stop = async () => { try { await stop(); } finally { place.close(); await plus.close(); } };
  server.plus = plus;
  server.plusPlace = place;
  server.signedIn = false;
  server.signIn = signIn;
  server.signOut = signOut;
  if (signedIn) await signIn();
  return server;
}
