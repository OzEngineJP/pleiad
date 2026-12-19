import fs from "node:fs";
import { testDataDir, testDataOwned } from "../test-env.mjs";

export const name = "fx-data-delete";
export const title = "試験用: 共有の一時フォルダーを消す";

export default function () {
  if (!testDataOwned) throw new Error("試験用の一時フォルダーが必要");
  fs.rmdirSync(testDataDir);
}
