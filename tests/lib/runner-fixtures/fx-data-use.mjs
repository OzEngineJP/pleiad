// 試験用: 前の suite（fx-data-take）の後で、store の置き場がこのプロセスの置き場のまま残っているかを見る。
import fs from "node:fs";

export const name = "fx-data-use";
export const title = "試験用: store の置き場が残っている";

export default async function (t) {
  const { dataDir } = await import("../../../core/store.mjs");
  t.ok("store の置き場は、このプロセスの置き場", dataDir === process.env.AGENT_HOST_DATA && fs.existsSync(dataDir), dataDir);
}
