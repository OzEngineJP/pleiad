// tests/unit/heavy-lock.mjs の試験用: tests/lib/test-env.mjs を読んだ後の、重い処理の鍵の環境変数。
// PLEIAD_ の変数は scrub で消えるので、消える前に控えた inheritedLockEnv が値を持つか、process.env からは消えているかを見る。
import * as testEnv from "../test-env.mjs";

console.log(JSON.stringify({
  inherited: testEnv.inheritedLockEnv,
  after: { held: process.env.PLEIAD_HEAVY_LOCK_HELD ?? null, dir: process.env.PLEIAD_LOCK_DIR ?? null, slots: process.env.PLEIAD_LOCK_SLOTS ?? null },
}));
await testEnv.cleanupTestData();
