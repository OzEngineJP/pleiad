// 試験用: 自分の置き場を指したまま core/store.mjs を読み、その置き場を消す（antigravity-passive と同じ形）。
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const name = "fx-data-take";
export const title = "試験用: 自分の置き場を指して store を読み、消す";

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pleiad-fx-data-"));
  const saved = process.env.AGENT_HOST_DATA;
  process.env.AGENT_HOST_DATA = dir;
  try {
    await import("../../../core/store.mjs");
    t.ok("store を読んだ", true);
  } finally {
    process.env.AGENT_HOST_DATA = saved;
    await fs.rm(dir, { recursive: true, force: true });
  }
}
