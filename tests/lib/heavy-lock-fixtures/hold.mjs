// tests/unit/heavy-lock.mjs の試験用: 鍵の道具に巻かれて、鍵を持つ間だけ生きる処理。
//   node hold.mjs <marker> [何でも]   <marker> に { pid, held（環境変数 PLEIAD_HEAVY_LOCK_HELD）, rest } を書き、<marker>.stop ができる（か 60 秒たつ）まで待って終わる
import fs from "node:fs";

const [marker, ...rest] = process.argv.slice(2);
fs.writeFileSync(`${marker}.tmp`, JSON.stringify({ pid: process.pid, held: process.env.PLEIAD_HEAVY_LOCK_HELD ?? null, rest }));
fs.renameSync(`${marker}.tmp`, marker);
const t0 = Date.now();
const timer = setInterval(() => {
  if (fs.existsSync(`${marker}.stop`) || Date.now() - t0 > 60_000) { clearInterval(timer); process.exit(0); }
}, 50);
