// 履歴に残さない内部呼出し（Issue #180。core/internal-call.mjs）のための、呼出しごとの使い捨てホーム管理と ACP 使用量の換算。
// Antigravity・Grok・Devin・OpenCode の 4 バックエンドが共通で使う（各 CLI に履歴を残さない旗が無いため、
// 呼出しごとに一時フォルダーの下へ `<pid>-<乱数>` の置き場を作り、利用者の履歴・設定・DB から分離する）。
// Pleiad が強制終了して片付けられなかった分は、次の呼出しの前に、名前の pid が生きていないものだけを消す。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** 消すときに Windows で子が閉じきる前の EBUSY・EPERM をやり直す回数（fs.rm の maxRetries） */
const RM_RETRIES = 5; // wait: CLI の子が閉じた直後のファイル掴みを、fs.rm の retryDelay（100 ms）の間隔で待つ

const NAME = /^(\d+)-[0-9a-f]+$/;

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
}

/** 呼出し 1 回分の使い捨てホームのパスを割り当てる（`<root>/<pid>-<乱数>`） */
export function allocateInternalHome(root) {
  return path.join(root, `${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
}

/** 使い捨ての場所を消す（消せなければ false。次の sweepInternal に回す） */
export async function removeHome(home) {
  if (!home) return false;
  try { await fs.promises.rm(home, { recursive: true, force: true, maxRetries: RM_RETRIES }); return true; } catch { return false; }
}

/** 前の Pleiad が残した使い捨ての場所を消す（名前の pid が生きていないものだけ。自分の pid の分は走っている呼出しなので消さない） */
export async function sweepInternal(root) {
  let names = [];
  try { names = await fs.promises.readdir(root); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    const m = NAME.exec(name);
    if (!m) continue;
    const pid = Number(m[1]);
    if (pid === process.pid || alive(pid)) continue;
    if (await removeHome(path.join(root, name))) removed++;
  }
  return removed;
}

/**
 * ACP の prompt の返り（usage）を、internal-call の形（入力はキャッシュ読みを含む・出力は考えた分を含む）にする。
 * agy 1.5.24・Devin 3000.14 の実測では totalTokens = inputTokens + outputTokens で、outputTokens が thoughtTokens を含み、
 * inputTokens が cachedReadTokens を含む。別々に数える版（total が input + output より大きい）でも二重に数えないよう、
 * total の余りで見分けて足す。料金は返らなければ null（0 にしない）
 */
export function acpPromptUsage(u) {
  if (!u || typeof u !== 'object') return null;
  const n = (v) => (Number.isFinite(v) ? v : 0);
  const input = n(u.inputTokens ?? u.input_tokens);
  const output = n(u.outputTokens ?? u.output_tokens);
  const thought = n(u.thoughtTokens ?? u.reasoning_tokens);
  const cached = n(u.cachedReadTokens ?? u.cache_read_input_tokens ?? u.cachedTokens);
  const cacheCreate = n(u.cachedWriteTokens ?? u.cache_creation_input_tokens);
  const totalRaw = u.totalTokens ?? u.total_tokens;
  const total = Number.isFinite(totalRaw) ? totalRaw : input + output;
  const extra = total - input - output;
  const thoughtApart = thought > 0 && extra >= thought;
  const cachedApart = cached > 0 && extra - (thoughtApart ? thought : 0) >= cached;
  const costUsd = Number.isFinite(u.costUsd) ? u.costUsd : Number.isFinite(u.total_cost_usd) ? u.total_cost_usd : null;
  return {
    inputTokens: input + (cachedApart ? cached + cacheCreate : 0),
    outputTokens: output + (thoughtApart ? thought : 0),
    cachedTokens: cached + cacheCreate,
    costUsd,
  };
}
