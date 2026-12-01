// tests/run.mjs が、全部の試験（など重い流し方）の前に、重い処理の鍵（scripts/heavy-lock.mjs）を取る口。
// 手元の PC で子が何人も試験を流しても、PC が極端に重くならないように、同時に走る重い処理を枠（既定 3）で絞る。
// 取るか取らないかの判定は runner-plan.mjs の lockPlan（CI・--no-lock・鍵を持つ道具から起こされた・小さな流し方は取らない）。
//
// 二重に取らない: scripts/heavy-lock.mjs が起こした子には PLEIAD_HEAVY_LOCK_HELD=1 が渡るので、取らない。
//   古い temporary/locks/with-lock.mjs はこの変数を渡さないので、祖先のプロセスが枠を持っていないかも見る（巻かれた `npm test` の中で、もう 1 つ枠を取りに行って止まり合わないため）。
import path from 'node:path';
import { acquireHeavyLock, heldByAncestor, resolveLockDir, slotsFromEnv, PERF_RE } from '../../scripts/heavy-lock.mjs';
import { lockPlan } from './runner-plan.mjs';

const PERF_WORDS = new RegExp(PERF_RE.source, 'gi');

/**
 * 鍵の持ち主として残す名前（owner.json の command・待ちの表示）。
 * 古い道具は、command が PERF_RE（性能の計測）に当たると独占の持ち主と見なす。run.mjs は独占ではないので、当たる語は崩す。
 */
export function ownerLabel({ argv = [], root = process.cwd() } = {}) {
  const args = argv.map(String).join(' ').replace(PERF_WORDS, (w) => `${w.slice(0, 4)}…${w.slice(-2)}`);
  return `node tests/run.mjs${args ? ` ${args}` : ''} (${path.basename(root)})`;
}

// 取らない理由のうち、表示するもの（CI・小さな流し方・鍵を持つ道具からの子は黙る。出力を増やさない）
const NONE_SAID = {
  'no-lock': '  --no-lock: 重い処理の鍵を取らない',
};

/**
 * 必要なら鍵を取る（空くまで待つ）。{ release, plan, ... } を返す。release は何度呼んでもよい（終わりのときにも自動で外れる）。
 * inherited は、tests/lib/test-env.mjs の inheritedLockEnv（PLEIAD_ の環境変数は scrub されるので、その前に控えたもの）。
 * acquire・ancestor は試験用の差し替え。
 */
export async function lockForRun({ args, argv = [], filtered, sumMs = 0, root = process.cwd(), env = process.env, inherited = {}, log = console.log, acquire = acquireHeavyLock, ancestor = heldByAncestor, waitMin, pollMs, signals = true } = {}) {
  const plan = lockPlan({ args, filtered, sumMs, env, held: inherited.held });
  const none = { release() {}, plan, taken: false, ok: false };
  if (!plan.lock) {
    if (NONE_SAID[plan.why]) log(NONE_SAID[plan.why]);
    return none;
  }

  const dir = resolveLockDir({ env: { PLEIAD_LOCK_DIR: inherited.dir } });
  const slots = slotsFromEnv({ PLEIAD_LOCK_SLOTS: inherited.slots });
  try {
    const owner = ancestor({ dir, slots });
    if (owner) {
      log(`  重い処理の鍵: 親の pid=${owner.pid}（枠 ${owner.slot}）がすでに持っているので取らない（鍵を持つ道具から巻かれている）`);
      return { ...none, plan: { lock: false, why: 'ancestor' }, owner };
    }
  } catch { /* プロセス表が読めなくても、鍵は取れる（二重に取る恐れが残るだけ） */ }

  const command = ownerLabel({ argv, root });
  const t0 = Date.now();
  const got = await acquire({ dir, slots, command, exclusive: false, cwd: root, waitMin, pollMs, signals, note: log });
  const waited = Math.round((Date.now() - t0) / 60_000);
  if (got.ok) log(`  重い処理の鍵を取った: 共有 slot ${got.lock.heldSlots().join(',')}${waited ? `（${waited} 分待った）` : ''}（理由: ${plan.why}。外すなら --no-lock）`);
  else log(`  重い処理の鍵: ${waited} 分待っても取れなかったので、鍵なしで走らせる（history.log に記録した）`);
  return { release: got.release, plan, taken: true, ok: got.ok, waitedMs: got.waitedMs, lock: got.lock };
}
