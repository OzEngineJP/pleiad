// エージェントの実行を縛る上限の台帳（Issue #583）。時間とトークンの上限はここだけで定義し、使う側は import する。
//
// 各項目は limit(名前, 値, { protects, shown, lastResort }) で書く。
//   protects   … 何を守るか（この上限が無いと何が起きるか）
//   shown      … 本人（走っているエージェント）に実行の予算（core/execution-budget.mjs）の文で見せるか。見せるものは試験で出ることを確かめる
//   lastResort … 最後の歯止めか（設定や別の仕組みが先に効き、これは超えたときの最後の止め。値にゆとりを持たせる）
// 台帳の外でこの名前を定義すると tests/lint-magic-numbers.mjs が落とす。ここに無い名前付きの定数（待ち・表示・入力の整形など）は、使う側に置いたままでよい。
// このモジュールは何も import しない（web のバンドルにも core にも、どこからでも読める）。

/** 名前 → { value, protects, shown, lastResort }（試験と lint が読む） */
export const LEDGER = {};

function limit(name, value, { protects, shown, lastResort }) {
  LEDGER[name] = Object.freeze({ value, protects, shown, lastResort });
  return value;
}

// ---- 時間 ----------------------------------------------------------------------------------

/** ルーティンの承認待ちの既定（分）。承認依頼ごとに askedAt から数える。全体の期限ではない */
export const APPROVAL_TIMEOUT_DEFAULT_MIN = limit('APPROVAL_TIMEOUT_DEFAULT_MIN', 30, {
  protects: '無人のルーティンが人の承認を待ったまま止まり続けないこと', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: true, lastResort: false,
});
/** ルーティンの承認待ちに設定できる最大（分） */
export const APPROVAL_TIMEOUT_MAX_MIN = limit('APPROVAL_TIMEOUT_MAX_MIN', 24 * 60, {
  protects: '承認待ちの設定が無期限に近い値にならないこと', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: false, lastResort: true,
});
/** 内部呼び出し 1 回の上限（SDK・RPC の待ちを含む全体）。呼び出し側の timeoutMs が優先 */
export const INTERNAL_TIMEOUT_MS = limit('INTERNAL_TIMEOUT_MS', 10 * 60_000, {
  protects: '心拍・記憶の整理・要約などの内部呼び出しが、どこかで止まったままにならないこと', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: true, lastResort: true,
});
/** 中断した後、部分的な使用量を拾うためにだけ待つ猶予 */
export const ABORT_GRACE_MS = limit('ABORT_GRACE_MS', 2_000, {
  protects: '中断した内部呼び出しの使用量を取りこぼさないこと（待つのはこの間だけ）', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: false, lastResort: false,
});
/** 普通の会話の長いコマンドを、その会話自身へ知らせるまでの分（止めない）。環境変数 PLEIAD_SESSION_COMMAND_MINUTES で変えられる */
export const SESSION_COMMAND_MINUTES = limit('SESSION_COMMAND_MINUTES', 5, {
  protects: '長いコマンドを待ち続けて、会話が黙ったまま過ぎないこと（経過を知らせるだけで止めない）', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: false, lastResort: false,
});
/** pleiad_shell の裏のジョブが止められるまで */
export const JOB_TIMEOUT_MS = limit('JOB_TIMEOUT_MS', 24 * 60 * 60_000, {
  protects: '裏のジョブが終わらないまま残り続けないこと', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: false, lastResort: true,
});

// ---- トークン（自動圧縮） --------------------------------------------------------------------

/** bot の文脈を組み立て直す位置（トークン）。設定では変えない固定の値 */
export const COMPACTION_MIN_TOKENS = limit('COMPACTION_MIN_TOKENS', 150_000, {
  protects: 'bot の会話の文脈が育ちすぎないこと（ターンの頭で組み立て直す）', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: true, lastResort: false,
});
/** bot の安全網の余白。組み立て直しの位置 + これで CLI が途中で圧縮する（既定で 15 万 + 5 万 = 20 万） */
export const BOT_COMPACT_MARGIN = limit('BOT_COMPACT_MARGIN', 50_000, {
  protects: '1 ターンの途中で文脈が伸びても、CLI が圧縮して続けられること', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: true, lastResort: true,
});
/** 委譲の子の自動圧縮の空き（トークン）。圧縮の位置 = 固定の部分 + これ */
export const DELEGATED_HEADROOM = limit('DELEGATED_HEADROOM', 100_000, {
  protects: '委譲の子が、固定の部分を除いた作業の分だけ文脈を使えること', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: true, lastResort: false,
});
/** 委譲の子の圧縮の位置の下限。窓の下限 10 万 − 余白 3.3 万 = 6.7 万を切り上げた値 */
export const DELEGATED_TOKENS_MIN = limit('DELEGATED_TOKENS_MIN', 70_000, {
  protects: '圧縮の位置が下がりすぎて、固定の部分だけで毎回圧縮にならないこと', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: false, lastResort: true,
});
/** 固定の部分（最初のリクエストの文脈）をまだ 1 度も測っていないときの見積もり（実測 2026-10-08: 7.1 万〜7.2 万） */
export const DEFAULT_CONTEXT_BASE = limit('DEFAULT_CONTEXT_BASE', 70_000, {
  protects: '測っていない子でも、圧縮の位置を決められること', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: false, lastResort: false,
});
/** Claude Code の CLAUDE_CODE_AUTO_COMPACT_WINDOW。閾値は 窓 − 余白（実測） */
export const AUTO_COMPACT_WINDOW_MARGIN = limit('AUTO_COMPACT_WINDOW_MARGIN', 33_000, {
  protects: 'CLI の圧縮の閾値（窓 − 余白）を、選んだ位置に合わせること', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: false, lastResort: false,
});
export const AUTO_COMPACT_WINDOW_MIN = limit('AUTO_COMPACT_WINDOW_MIN', 100_000, {
  protects: 'CLI が受け付ける窓の下限', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: false, lastResort: true,
});
export const AUTO_COMPACT_WINDOW_MAX = limit('AUTO_COMPACT_WINDOW_MAX', 1_000_000, {
  protects: 'CLI が受け付ける窓の上限', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: false, lastResort: true,
});
/** モデルの長さが分からないとき（Codex の最初のターンの前など）の、選べる位置の上限と、走らせるときに丸める上限 */
export const CONTEXT_LIMIT_UNKNOWN_CAP = limit('CONTEXT_LIMIT_UNKNOWN_CAP', 400_000, {
  protects: '長さの分からないモデルで、圧縮の位置が実際の長さを超えないこと', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: false, lastResort: true,
});
/** 会話ごとに選べる圧縮の位置として保存してよい上限（互換の接続先のコンテキスト長の上限と同じ） */
export const CONTEXT_LIMIT_MAX = limit('CONTEXT_LIMIT_MAX', 10_000_000, {
  protects: '壊れた値や桁違いの値が、圧縮の位置として保存されないこと', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: false, lastResort: true,
});

// ---- トークン（夜の整理） ---------------------------------------------------------------------

/** 夜の整理の 1 回の呼び出しに渡す既存の記憶の合計の上限（トークン） */
export const NIGHTLY_MEMORY_TOKENS = limit('NIGHTLY_MEMORY_TOKENS', 12_000, {
  protects: '夜の整理の入力が、既存の記憶で埋まらないこと', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: false, lastResort: false,
});
/** 夜の整理で「いつも」に使う記憶の枠（トークン）。作業場所に合う記憶にも枠を残す */
export const NIGHTLY_ALWAYS_TOKENS = limit('NIGHTLY_ALWAYS_TOKENS', 400, {
  protects: '「いつも」の記憶が、作業場所に合う記憶の枠を食わないこと', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: false, lastResort: false,
});
/** 夜の整理の 1 回の入力全体の目安（トークン。指示・人の発言・既存の記憶の合計） */
export const NIGHTLY_INPUT_TOKENS = limit('NIGHTLY_INPUT_TOKENS', 40_000, {
  protects: '夜の整理の入力が大きくなりすぎないこと（記憶の分はこの残りに収める。強制の打ち切りではない）', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: false, lastResort: false,
});
/** 夜の整理 1 回の実行（呼び出しは 5 回まで）で付け直せる記憶の段の数 */
export const NIGHTLY_TIER_CHANGES = limit('NIGHTLY_TIER_CHANGES', 20, {
  protects: 'AI の判断で記憶の段が大量に書き換わらないこと', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない。本人に見せる文は web/locales の budget）
  shown: false, lastResort: true,
});

// ---- 委譲（子の数・深さ） -----------------------------------------------------------------------
// 件数・深さの上限は 2026-09-27・10-09 に外した（通常の使い方では当たらず、当たると仕事が止まるため）。ここで置くのは、AI の暴走（子が子を無限に作る・
// 1 会話から止まらずに作り続ける）だけを止める最後の歯止め。値は実データの最大に余裕を足したもの（根拠は PR #583 の委譲の上限の PR）。

/** 1 つの会話が同時に持てる、動いている（待ち・実行・停止中）子の数 */
export const MAX_ACTIVE_CHILDREN = limit('MAX_ACTIVE_CHILDREN', 400, {
  protects: '1 つの会話から子が止まらずに作られ続け、端末とアカウントの枠を使い切らないこと', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない）
  shown: false, lastResort: true,
});
/** 委譲の深さ（会話から数えた子・孫・ひ孫の段数）。子の深さは 1 */
export const MAX_DELEGATION_DEPTH = limit('MAX_DELEGATION_DEPTH', 8, {
  protects: '子が子を作る鎖が止まらずに伸び続けないこと', // i18n-ignore: 台帳の説明（開発者向け。画面には出ない）
  shown: false, lastResort: true,
});
