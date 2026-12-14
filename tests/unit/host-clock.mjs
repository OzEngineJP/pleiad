// ホストの時計と言語は、ホストの OS の時刻帯（TZ）と起動時の言語（PLEIAD_SYSTEM_LOCALE）で決まる。
// 組織のクラウドのホストはコンテナで、何も渡さなければ UTC・英語になる。Plus が日本の時刻帯と言語を渡す前提で、
// 「17:00 に」・bot に見せる今・記憶の夜の学習・時刻帯を持たないルーティンが、渡された時刻帯どおりに動くことを固定する。
// （時刻帯の読み方は 1 か所＝OS の時刻帯。処理ごとに引数で回す形にしない。Plus 側は services/cloud-runner/docker.mjs が TZ を渡す）
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const name = "host-clock";
export const title = "クラウドのホストの時計・言語: TZ と PLEIAD_SYSTEM_LOCALE のとおりに「17:00」「今」「夜の学習」「ルーティンの時刻帯」が動く";

const probe = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lib", "host-clock-probe.mjs");
const run = (env) => JSON.parse(execFileSync(process.execPath, [probe], {
  encoding: "utf8",
  env: { ...process.env, PLEIAD_LOCALE: "", ...env },
}));

export default async function (t) {
  const utc = run({ TZ: "UTC", PLEIAD_SYSTEM_LOCALE: "en" });
  const tokyo = run({ TZ: "Asia/Tokyo", PLEIAD_SYSTEM_LOCALE: "ja" });

  // 基準は 2026-12-14 09:30 JST（= 00:30 UTC）。UTC のホストは日本の利用者から見て 9 時間ずれる（これが直す前の姿）
  t.ok("UTC のホスト: 「17:00 に」は日本の 02:00（翌日）、bot に見せる今は 00:30 +00:00、夜の学習は日本の 11:00",
    utc.seventeen === "2026-12-14T17:00:00.000Z" && utc.now.startsWith("2026-12-14 00:30 +00:00") && utc.learn === "2026-12-14T02:00:00.000Z", JSON.stringify(utc));
  t.ok("UTC のホスト: 時刻帯を持たないルーティンは UTC、言語は英語", utc.zone === "UTC" && utc.locale === "en");

  t.ok("Asia/Tokyo のホスト: 「17:00 に」は日本の 17:00", tokyo.seventeen === "2026-12-14T08:00:00.000Z", tokyo.seventeen);
  t.ok("Asia/Tokyo のホスト: bot に見せる今は日本の時刻（+09:00）で、朝は朝", tokyo.now.startsWith("2026-12-14 09:30 +09:00"), tokyo.now);
  t.ok("Asia/Tokyo のホスト: 今日の別の時刻は日付なしの 21:30", tokyo.today === "21:30", tokyo.today);
  t.ok("Asia/Tokyo のホスト: 記憶の夜の学習（02:00）は日本の 02:00（次は 12/15 02:00 JST = 12/14 17:00 UTC）", tokyo.learn === "2026-12-14T17:00:00.000Z", tokyo.learn);
  t.ok("Asia/Tokyo のホスト: 時刻帯を持たないルーティンは Asia/Tokyo で動く", tokyo.zone === "Asia/Tokyo", tokyo.zone);
  // 利用者は Asia/Tokyo。ホストが UTC でも日本でも、利用者が時刻帯を決めたルーティンは日本の 09:00（= 00:00 UTC。基準 09:30 JST の後なので翌日 12/15）
  t.ok("ホスト UTC・利用者 Asia/Tokyo: 時刻帯を決めたルーティンは日本の 09:00 に動く（ホストの時刻帯に引きずられない）",
    utc.userRoutine === "2026-12-15T00:00:00.000Z" && tokyo.userRoutine === utc.userRoutine, `${utc.userRoutine} / ${tokyo.userRoutine}`);
  t.ok("ホスト UTC・利用者 Asia/Tokyo: 時刻帯の無いルーティンは、UTC のホストでは UTC の 09:00（日本の 18:00）、日本のホストでは日本の 09:00",
    utc.zonelessRoutine === "2026-12-14T09:00:00.000Z" && tokyo.zonelessRoutine === "2026-12-15T00:00:00.000Z", `${utc.zonelessRoutine} / ${tokyo.zonelessRoutine}`);
  t.ok("PLEIAD_SYSTEM_LOCALE=ja のホストは日本語で文面を作る", tokyo.locale === "ja", tokyo.locale);
}
