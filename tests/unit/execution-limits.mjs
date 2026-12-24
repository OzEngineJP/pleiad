// 実行の上限の台帳（core/execution-limits.mjs）。各項目に「何を守るか・本人に見せるか・最後の歯止めか」があり、
// 台帳の名前と値が export と一致し、使う側（元のモジュール）の再エクスポートが同じ値であること。
import * as ledger from '../../core/execution-limits.mjs';
import * as internalCall from '../../core/internal-call.mjs';
import * as routineStore from '../../core/routines/store.mjs';
import * as sessionCommands from '../../core/session-commands.mjs';
import * as shellBridge from '../../core/shell-bridge.mjs';
import * as nightly from '../../core/memory/nightly.mjs';
import * as compaction from '../../core/compaction-settings.mjs';

export const name = 'execution-limits';
export const title = '実行の上限の台帳: 各項目に説明があり、使う側が同じ値を読む';

export default function (t) {
  const entries = Object.entries(ledger.LEDGER);
  t.ok('台帳に項目がある', entries.length > 0, `${entries.length} 件`);

  const bad = entries.filter(([key, row]) => ledger[key] !== row.value
    || !Number.isFinite(row.value) || row.value <= 0
    || typeof row.protects !== 'string' || row.protects.trim().length < 5
    || typeof row.shown !== 'boolean' || typeof row.lastResort !== 'boolean').map(([key]) => key);
  t.ok('各項目に値・何を守るか・見せるか・歯止めかがあり、名前と export が一致する', bad.length === 0, bad.join(', '));

  const exported = Object.keys(ledger).filter((key) => key !== 'LEDGER' && !ledger.LEDGER[key]);
  t.ok('台帳に載らない上限を export していない', exported.length === 0, exported.join(', '));

  const users = { INTERNAL_TIMEOUT_MS: internalCall, ABORT_GRACE_MS: internalCall, APPROVAL_TIMEOUT_DEFAULT_MIN: routineStore, APPROVAL_TIMEOUT_MAX_MIN: routineStore,
    SESSION_COMMAND_MINUTES: sessionCommands, JOB_TIMEOUT_MS: shellBridge, NIGHTLY_MEMORY_TOKENS: nightly, NIGHTLY_INPUT_TOKENS: nightly, NIGHTLY_TIER_CHANGES: nightly };
  for (const key of Object.keys(ledger.LEDGER).filter((k) => /COMPACT|DELEGATED|CONTEXT_LIMIT|AUTO_COMPACT|REBUILD/.test(k) && k !== 'DEFAULT_CONTEXT_BASE')) users[key] = compaction;
  const mismatch = Object.entries(users).filter(([key, mod]) => mod[key] !== ledger[key]).map(([key]) => key);
  t.ok('使う側の再エクスポートが台帳と同じ値', mismatch.length === 0, mismatch.join(', '));

  // 既存の値を変えていない（#583 の台帳化は、場所を移すだけ）
  t.ok('値が今までと同じ', ledger.INTERNAL_TIMEOUT_MS === 600_000 && ledger.APPROVAL_TIMEOUT_DEFAULT_MIN === 30 && ledger.SESSION_COMMAND_MINUTES === 5
    && ledger.COMPACTION_MIN_TOKENS === 150_000 && ledger.BOT_REBUILD_TOKENS === 450_000 && ledger.BOT_COMPACT_MARGIN === 50_000 && ledger.DELEGATED_HEADROOM === 100_000 && ledger.NIGHTLY_INPUT_TOKENS === 40_000 && ledger.NIGHTLY_MEMORY_TOKENS === 12_000);
}
