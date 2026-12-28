// 組織のクラウドが止まっている間の、画面から呼ぶ op の扱いを 1 つに決める窓口。
// 扱いの持ち主は各 op の defineOp の whenStopped（言葉と読み方は web/stopped-when.mjs）。
// web/ の生のファイルは core/ を読めないので、op ごとの欄は scripts/generate-stopped-ops.mjs が写した
// web/stopped-ops.generated.mjs から引く（古ければ tests/unit/stopped-ops.mjs が落とす）。
import { STOPPED_MESSAGE_KEYS, treatmentOf } from './stopped-when.mjs';
import { STOPPED_OPS, WAKING_QUERIES } from './stopped-ops.generated.mjs';

// 画面から呼ぶ op は全部この表にある。無い名前（古いホスト・まだ無い op）は書き込みとみなして起こす（起こして届けるのが書く op の既定）
const UNLISTED = 'wake';

/** op をこの呼び方（引数 args と transport の options）で呼んだとき、止まったクラウドに対する扱い（STOPPED_TREATMENTS の 1 つ） */
export function stoppedTreatment(op, args, options) {
  return treatmentOf(Object.hasOwn(STOPPED_OPS, op) ? STOPPED_OPS[op] : UNLISTED, args, options);
}

const queries = new Set(WAKING_QUERIES);
/** 起こす扱いの op が、読むだけのものか（人の操作でない読み直しでも呼ばれるので、起こすかは呼んだ時の様子で決める） */
export function isWakingQuery(op) { return queries.has(op); }

/** 止まっている間は使えない扱いのとき、画面に出す文言の鍵（それ以外は null） */
export function stoppedMessageKey(treatment) {
  return STOPPED_MESSAGE_KEYS[treatment] ?? null;
}
