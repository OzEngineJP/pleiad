// Antigravity の発言の前に足す指示を、要る回だけ送る（core/backends/antigravity-context.mjs の instructionsDue・instructionsSettled）。
// 判定の関数はここで直接、ターンをまたぐ動きはバックエンドを読み込むと置き場の掃除が走るので、置き場を分けた別プロセス（tests/lib/agy-instruction-resend-worker.mjs）で回す
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ROOT } from "../lib/server.mjs";
import { INSTRUCTIONS_RESEND_TURNS, instructionsDue, instructionsSettled } from "../../core/backends/antigravity-context.mjs";

export const name = "antigravity-instruction-resend";
export const title = "antigravity: 発言の前の指示は、未送信・変更・圧縮の後・10 ターン目にだけ送り、正常に終えたターンだけ確定する";

export default async function (t) {
  const s = "conv-1";
  t.ok("記録の無い agy には送る", instructionsDue(null, { sessionId: s, hash: "h1" }) === true);
  t.ok("足す指示が無ければ送らない", instructionsDue(null, { sessionId: s, hash: null }) === false);
  const sent = instructionsSettled(null, { sessionId: s, hash: "h1", sent: true });
  t.ok("送ったターンの後は数え直す", sent.since === 0 && sent.hash === "h1", JSON.stringify(sent));
  t.ok("同じ内容は次のターンに送らない", instructionsDue(sent, { sessionId: s, hash: "h1" }) === false);
  t.ok("内容が変われば送る", instructionsDue(sent, { sessionId: s, hash: "h2" }) === true);
  t.ok("会話が変われば送る", instructionsDue(sent, { sessionId: "conv-2", hash: "h1" }) === true);
  let state = sent;
  const dues = [];
  for (let i = 1; i <= INSTRUCTIONS_RESEND_TURNS; i++) {
    const due = instructionsDue(state, { sessionId: s, hash: "h1" });
    dues.push(due);
    state = instructionsSettled(state, { sessionId: s, hash: "h1", sent: due });
  }
  t.ok(`送ってから ${INSTRUCTIONS_RESEND_TURNS} ターン目にだけ送り直す`, dues.slice(0, -1).every((d) => !d) && dues.at(-1) === true && state.since === 0, JSON.stringify(dues));
  const empty = instructionsSettled(sent, { sessionId: s, hash: null, sent: false });
  t.ok("指示が無くなったターンの後に戻れば送る", instructionsDue(empty, { sessionId: s, hash: "h1" }) === true, JSON.stringify(empty));

  const { stdout } = await promisify(execFile)(process.execPath, [path.join(ROOT, "tests/lib/agy-instruction-resend-worker.mjs")], { timeout: 180_000 });
  let checks = [];
  try { checks = JSON.parse(stdout); } catch { t.ok("worker の結果が読める", false, stdout.slice(0, 500)); return; }
  t.ok("worker の判定が揃う", checks.length >= 18, `${checks.length} 件`);
  for (const c of checks) t.ok(c.label, c.pass, c.detail);
}
