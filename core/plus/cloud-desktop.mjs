// デスクトップの「設定 › リモート › ほかの PC」が、Plus のクラウドのホストをどう扱うか。
// 画面に出してよいか、画面へ渡してよい欄、開くループの次の一手。中継の URL とホストの鍵は main の中だけ。
//
// 名簿の外かどうかは、起こす前には分からない（見るだけの GET は名簿を見ない。404 は「まだ行が無い」）。
// 起こしたときの 403 cloud_hosts_pending だけが名簿の外。見るためだけに起こさない。

import { ownPersonalTenant } from '../../web/workspace-key.mjs';

const HOST_ID = /^[a-z2-7]{26}$/;
const HOST_KEY = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const STATES = new Set(['stopped', 'starting', 'stopping', 'running', 'unknown']);
const WAIT_MIN_MS = 1000;
const WAIT_MAX_MS = 10_000;

/** 自分の個人のワークスペースの id。無ければ null（クラウドのホストは自分の個人に付く。guest として入った他人の個人ではない） */
export function personalTenantId(tenants) {
  const id = ownPersonalTenant(tenants)?.id;
  return UUID.test(id ?? '') ? id : null;
}

function hidden(pending = false) {
  return { visible: false, state: null, reason: null, ...(pending ? { pending: true } : {}) };
}

/** Plus の応答（成功の JSON か、PlusError の status・code・body）から、main が持つクラウドの状態を作る */
export function cloudFromApi({ status = null, code = null, body = null, signedIn = false, accountStatus = null } = {}) {
  if (!signedIn || accountStatus !== 'plus') return hidden();
  const reason = typeof body?.reason === 'string' && body.reason ? body.reason : null;
  const pending = status === 403 && (code === 'cloud_hosts_pending' || reason === 'cloud_hosts_pending')
    || code === 'cloud_hosts_pending' || reason === 'cloud_hosts_pending';
  if (pending) return hidden(true);
  const state = STATES.has(body?.state) ? body.state : null;
  if (state) return shape(body, state, reason);
  if (status === 404 || code === 'not_found') return { visible: true, state: 'stopped', reason: null };
  return { visible: true, state: 'unknown', reason: typeof code === 'string' && code ? code : 'unavailable' };
}

function shape(body, state, reason) {
  const out = {
    visible: true,
    state,
    reason,
    retryAt: typeof body?.retryAt === 'string' ? body.retryAt : null,
  };
  if (state === 'running' && !reason && HOST_ID.test(body?.relayHostId ?? '')
    && HOST_KEY.test(body?.relayHostKey ?? '') && /^(?:https?|wss?):\/\//.test(body?.relayUrl ?? '')) {
    out.relayHostId = body.relayHostId;
    out.relayHostKey = body.relayHostKey;
    out.relayUrl = body.relayUrl;
  }
  return out;
}

/** 画面へ渡す分。中継の URL とホストの鍵は落とす */
export function cloudForScreen(cloud) {
  if (!cloud?.visible) return { visible: false };
  const screen = {
    visible: true,
    state: cloud.state ?? 'unknown',
    reason: typeof cloud.reason === 'string' ? cloud.reason : null,
    stopped: cloud.state === 'stopped',
  };
  if (typeof cloud.lastConnectedAt === 'string' && cloud.lastConnectedAt) screen.lastConnectedAt = cloud.lastConnectedAt;
  return screen;
}

/** 起動待ちの間隔。retryAt が無ければ 1.5 秒。1 秒より短くせず、10 秒より長くしない */
export function cloudDelay(retryAt, now = Date.now()) {
  const at = Date.parse(retryAt ?? '');
  const wait = Number.isFinite(at) ? at - now : 1500;
  return Math.max(WAIT_MIN_MS, Math.min(WAIT_MAX_MS, wait));
}

/**
 * 開くループの次の一手。wakes は、この開きで既に起こした回数。
 * 止まっていて理由が無ければ 2 回まで起こす。unknown は起こさない。
 * 止まっていて retryAt が先なら、その時刻まで起こしを送り直さず待つ（Plus が「この時刻まで待って」と返したとき）。
 */
export function nextCloudAction(cloud, { wakes = 0, now = Date.now() } = {}) {
  if (!cloud?.visible) return { action: 'hide' };
  if (cloud.state === 'running' && !cloud.reason && cloud.relayHostId && cloud.relayHostKey && cloud.relayUrl) {
    return { action: 'open', hostId: cloud.relayHostId, hostPublicKey: cloud.relayHostKey, relayUrl: cloud.relayUrl };
  }
  if (cloud.state === 'starting' || cloud.state === 'stopping') return { action: 'wait', waitMs: cloudDelay(cloud.retryAt, now) };
  if (cloud.state === 'stopped' && !cloud.reason && wakes < 2) {
    if (Date.parse(cloud.retryAt ?? '') > now) return { action: 'wait', waitMs: cloudDelay(cloud.retryAt, now) };
    return { action: 'wake' };
  }
  if (cloud.state === 'stopped' && !cloud.reason) return { action: 'fail', reason: 'stopped' };
  return { action: 'fail', reason: cloud.reason || 'unavailable' };
}
