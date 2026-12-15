// デスクトップのクラウドのホスト（core/plus/cloud-desktop.mjs）と、クラウドホストの自動承認。
// 名簿の外は隠す。404 は「まだ起こしていない」で行を出す。中継の URL と鍵は画面へ渡さない。unknown は起こさない。
import { cloudDelay, cloudForScreen, cloudFromApi, nextCloudAction, personalTenantId } from '../../core/plus/cloud-desktop.mjs';
import { BOOT_ENV_NAMES, bootEnv, takeBootEnv } from '../../core/boot-env.mjs';
import { cloudDesktopAutoApprove } from '../../core/remote/connector.mjs';

export const name = 'cloud-desktop';
export const title = 'デスクトップのクラウドのホスト（見えるか・次の一手・自動承認）';

const TENANT = '11111111-1111-4111-8111-111111111111';
const HOST = 'abcdefghijklmnopqrstuvwxyz';
const KEY = 'A'.repeat(43);
const RELAY = 'https://relay.example.test';

const running = { state: 'running', relayHostId: HOST, relayHostKey: KEY, relayUrl: RELAY };

export default async function (tAssert) {
  const ok = (label, cond, detail) => tAssert.ok(label, cond, detail);
  ok('個人のワークスペースの id だけ通す', personalTenantId({ tenants: [{ kind: 'org', id: TENANT }, { kind: 'personal', id: TENANT, own: true }] }) === TENANT
    && personalTenantId([{ kind: 'personal', id: 'nope', own: true }]) === null
    && personalTenantId([{ kind: 'personal', id: TENANT }]) === null
    && personalTenantId(null) === null);

  ok('Plus に入っていなければクラウドのまとまりは出さない',
    cloudFromApi({ signedIn: false, accountStatus: 'plus' }).visible === false
    && cloudFromApi({ signedIn: true, accountStatus: 'free' }).visible === false
    && cloudFromApi({ signedIn: true, accountStatus: null }).visible === false);

  const pending = cloudFromApi({ signedIn: true, accountStatus: 'plus', status: 403, code: 'cloud_hosts_pending', body: { error: { code: 'cloud_hosts_pending' } } });
  ok('名簿の外（403）は隠す', pending.visible === false && pending.pending === true);
  ok('理由が cloud_hosts_pending の本体も隠す',
    cloudFromApi({ signedIn: true, accountStatus: 'plus', status: 429, code: 'http', body: { state: 'stopped', reason: 'cloud_hosts_pending' } }).visible === false);

  const absent = cloudFromApi({ signedIn: true, accountStatus: 'plus', status: 404, code: 'not_found', body: { error: { code: 'not_found' } } });
  ok('行がまだ無い（404）は、止まっているホストとして出す', absent.visible === true && absent.state === 'stopped' && absent.reason === null && !absent.relayHostId);

  const up = cloudFromApi({ signedIn: true, accountStatus: 'plus', status: 200, body: running });
  ok('動いているホストは中継の材料を main に残す', up.state === 'running' && up.relayHostId === HOST && up.relayHostKey === KEY && up.relayUrl === RELAY);
  ok('WebSocket の中継 URL でも接続できる', nextCloudAction(cloudFromApi({ signedIn: true, accountStatus: 'plus', body: { ...running, relayUrl: 'wss://relay.example.test' } })).action === 'open');
  const screen = cloudForScreen(up);
  ok('画面へは中継の URL と鍵を渡さない', screen.visible === true && screen.state === 'running' && !('relayHostId' in screen) && !('relayHostKey' in screen) && !('relayUrl' in screen) && !('pending' in screen));
  ok('隠すときは画面にも出さない', cloudForScreen(pending).visible === false && !('pending' in cloudForScreen(pending)));

  const full = cloudFromApi({ signedIn: true, accountStatus: 'plus', status: 429, code: 'http', body: { state: 'stopped', reason: 'capacity', retryAt: '2026-12-02T00:00:00.000Z' } });
  ok('空きが無いときは理由を残し、中継は付けない', full.visible === true && full.state === 'stopped' && full.reason === 'capacity' && !full.relayHostId);
  ok('理由がある起動中は中継を付けない', !cloudFromApi({ signedIn: true, accountStatus: 'plus', body: { ...running, reason: 'capacity' } }).relayHostId);
  ok('鍵の形が違えば中継を付けない', !cloudFromApi({ signedIn: true, accountStatus: 'plus', body: { ...running, relayHostKey: 'short' } }).relayHostId);
  ok('ネットの失敗は、やり直せる行として出す',
    (c => c.visible && c.state === 'unknown' && c.reason === 'network')(cloudFromApi({ signedIn: true, accountStatus: 'plus', code: 'network' })));

  const now = Date.parse('2026-12-02T00:00:00.000Z');
  ok('止まっていて理由が無ければ 2 回まで起こす',
    nextCloudAction(absent, { wakes: 0, now }).action === 'wake'
    && nextCloudAction(absent, { wakes: 1, now }).action === 'wake'
    && nextCloudAction(absent, { wakes: 2, now }).reason === 'stopped');
  ok('起動中は待って、間隔は 1 秒から 10 秒',
    nextCloudAction({ visible: true, state: 'starting', retryAt: '2026-12-02T00:00:03.000Z' }, { now }).action === 'wait'
    && cloudDelay('2026-12-02T00:00:03.000Z', now) === 3000
    && cloudDelay('2026-12-02T00:00:00.100Z', now) === 1000
    && cloudDelay('2026-12-02T00:01:00.000Z', now) === 10_000
    && cloudDelay(null, now) === 1500);
  const retrying = { visible: true, state: 'stopped', reason: null, retryAt: '2026-12-02T00:00:07.000Z' };
  ok('止まっていて retryAt が先なら、その時刻まで起こしを送り直さず待つ（間隔は 1〜10 秒の範囲）',
    nextCloudAction(retrying, { wakes: 0, now }).action === 'wait' && nextCloudAction(retrying, { wakes: 0, now }).waitMs === 7000
    && nextCloudAction({ ...retrying, retryAt: '2026-12-02T00:05:00.000Z' }, { now }).waitMs === 10_000);
  ok('retryAt を過ぎた・無い・読めない止まりは、今までどおり起こす',
    nextCloudAction(retrying, { wakes: 0, now: Date.parse('2026-12-02T00:00:07.000Z') }).action === 'wake'
    && nextCloudAction({ ...retrying, retryAt: null }, { now }).action === 'wake'
    && nextCloudAction({ ...retrying, retryAt: 'not-a-date' }, { now }).action === 'wake');
  ok('動いていれば開く材料を返す', nextCloudAction(up, { now }).action === 'open' && nextCloudAction(up, { now }).hostId === HOST);
  ok('中継が無ければ開かない', nextCloudAction({ visible: true, state: 'running' }, { now }).action === 'fail');
  ok('unknown は起こさない', nextCloudAction({ visible: true, state: 'unknown', reason: 'network' }, { wakes: 0, now }).action === 'fail');
  ok('空きが無いときはその理由で止める', nextCloudAction(full, { wakes: 0, now }).reason === 'capacity');
  ok('見えないホストは隠す', nextCloudAction(pending, { now }).action === 'hide');

  ok('クラウドのホストだけ、利用者の端末を自動で受ける',
    cloudDesktopAutoApprove('uid-1', 'cloud') === true
    && cloudDesktopAutoApprove('', 'cloud') === false
    && cloudDesktopAutoApprove('uid-1', 'desktop') === false
    && cloudDesktopAutoApprove('uid-1', undefined) === false);

  const prevBoot = Object.fromEntries(BOOT_ENV_NAMES.map(k => [k, { taken: bootEnv(k), env: process.env[k] }]));
  try {
    process.env.PLEIAD_KIND = 'cloud';
    takeBootEnv();
    ok('takeBootEnv で process.env から消えたあとも、クラウドのホストは自動で受ける',
      process.env.PLEIAD_KIND === undefined && cloudDesktopAutoApprove('uid-1') === true && cloudDesktopAutoApprove('') === false);
  } finally {
    for (const k of BOOT_ENV_NAMES) {
      if (prevBoot[k].taken !== undefined) process.env[k] = prevBoot[k].taken;
      else delete process.env[k];
    }
    takeBootEnv();
    for (const k of BOOT_ENV_NAMES) {
      if (prevBoot[k].env !== undefined) process.env[k] = prevBoot[k].env;
      else delete process.env[k];
    }
  }
}
