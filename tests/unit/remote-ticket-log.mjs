// ホストの側（core/remote/connector.mjs）が中継の券を取れないときのログ。理由（status と code）を 1 行残し、
// 同じ理由が続く間は増やさない。券の api は偽物で、中継は誰も待っていないループバックの口を指す。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRemoteHost } from '../../core/remote/connector.mjs';
import { createPlusLink } from '../../core/remote/plus-link.mjs';
import { plainCipher } from '../../core/secret-store.mjs';

export const name = 'remote-ticket-log';
export const title = 'ホストの券の失敗のログ: 理由を 1 行残し、同じ理由の間は増やさない';

async function until(check, ms = 5000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise(r => setTimeout(r, 10));
  return check();
}

export default async function (t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-ticket-log-'));
  const logs = [];
  const remote = createRemoteHost({ dataDir, cipher: plainCipher, target: () => ({ host: '127.0.0.1', port: 1 }), token: 'tok', env: {}, backoff: { minMs: 5, maxMs: 10 }, log: line => logs.push(line) });
  let failure = { status: 500, code: 'internal' };
  let asked = 0;
  const issuer = {
    async issue() {
      asked++;
      // 本文に券や uid に当たる物が混ざっても、ログへは出ない
      if (failure) throw Object.assign(new Error('secret-ticket uid=user-secret'), failure);
      return { relay: 'relay-ticket-secret' };
    },
  };
  const link = createPlusLink({ session: { getIdToken: async () => 'id-token-secret' }, verifier: {}, issuer, remote });
  link.update({ enabled: true, signedIn: true, uid: 'user-1', accountStatus: 'plus', connect: true, hostState: 'registered', relayUrl: 'http://127.0.0.1:1', limits: { devicesPerHost: 5 } });
  const lines = () => logs.filter(line => line.includes('ticket failed'));
  const more = async n => { const from = asked; return until(() => asked >= from + n); };
  try {
    await remote.setSettings({ enabled: true, hostName: 'ticket-desk', plusConnect: true });
    await remote.setPlusProvider(link.provider);
    await more(4);
    t.ok('券が取れない理由を 1 行残し、同じ理由の間は増やさない',
      lines().length === 1 && lines()[0] === 'remote host: ticket failed status=500 code=internal', JSON.stringify(lines()));

    // 中継の切断の理由に包み直す断り（503）でも、status と code が残る
    failure = { status: 503, code: 'unavailable' };
    await more(4);
    t.ok('理由が変われば 1 行足す', lines().length === 2 && lines()[1] === 'remote host: ticket failed status=503 code=unavailable', JSON.stringify(lines()));

    // 券が取れた後にまた失敗したら、同じ理由でも書く
    failure = null;
    await more(2);
    failure = { status: 503, code: 'unavailable' };
    await more(4);
    t.ok('一度取れた後の失敗は、同じ理由でも書く', lines().length === 3, JSON.stringify(lines()));

    failure = { code: 'not a code: relay-ticket-secret' };
    await more(4);
    t.ok('決まった形でない code と本文は出さない', lines().at(-1) === 'remote host: ticket failed status=- code=-' && !logs.join('\n').includes('secret'), JSON.stringify(lines()));
  } finally {
    await remote.setSettings({ enabled: false }).catch(() => {});
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }
}
