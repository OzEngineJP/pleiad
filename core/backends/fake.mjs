// テスト用のバックエンド。LLM もネットワークも使わない。
//
// これがあると core/server.mjs 全体（コマンドの往復・承認の保留・実行中一覧・履歴）を
// **数秒で・使用量ゼロで**テストできる。v1 では unit テストが「core/ を読み込まない」
// ことで SDK を避けていたので、server.mjs のロジックは e2e（本物の LLM）でしか触れなかった。
//
// セッションはプロセス内のメモリだけに持つ。サーバを落とせば消えるが、
// テストは1プロセスの寿命の中で完結するので足りる（起こし直しの後の続きを試すときだけ PLEIAD_FAKE_STATE_DIR で控える。ファイル末尾）。
//
// 台本は prompt の先頭で選ぶ:
//   "echo:<文字>"  … text.delta を数回 -> turnResult
//   "tool"         … tool.start / tool.result を挟む
//   "ask"          … askPermission（kind:"tool"）を呼び、結果を本文にする
//   "ask-slow"     … "ask" の後、中断されるまで走り続ける（承認の前後で状態が変わるのを測る）
//   "ask-later"    … 約 20 秒（PLEIAD_FAKE_ASK_LATER_MS で変える）待ってから "ask" と同じ承認を求める。送ってすぐアプリを閉じ、通知（前面サービス）が来るのを試す台本
//   "outlives:<json>" … ターンが終わっても残る承認（outlivesTurn）を出す／その handle を操る（update・settle・result）。tests/unit/server-permission-update.mjs
//   "question"     … askPermission（kind:"question"）を呼び、回答を本文にする
//   "slow"         … 中断されるまで待つ
//   "pre-hold:<ゲート>" … プロンプトを渡す前の接続・準備に当たる区間で、ゲートが開くまで待つ（Devin が session/prompt の前に待つ形）。
//                    待っている間に中断されたら、渡さないまま（履歴にも残さず）aborted で終わる。ゲートが開けば普通に渡して返す
//   "switch …" … 安全装置でモデルが切り替わった（modelSwitch: switched。Fable 5.2 → Opus 4.8）後、いつもの echo で返答する。
//                    "switch-stop …" は切り替え先が無く応答が止まった形（modelSwitch: stopped）で、本文は返さずターンが終わる（switched は履歴にも切り替えの行として残る。stopped は残らない）
//   "fail"         … 失敗で終わる（outcome: error。離れた端末への「失敗」の通知を測る）
//   "fail-api"     … 合成の API エラーの発言（text.end に apiError の印だけ）が流れて失敗する（touched にならない。仕事前の失敗として任せ直せる）
//   "fail-auth"    … ログインの期限切れ（401）で失敗する（Claude と同じ kind: 'auth'・pristine: true）。
//                    "fail-auth tool" はツールを 1 回動かしてから失敗する（pristine: false）
//   "fail-model"   … 選んだモデルを断られて失敗する（kind: 'model'・pristine: true）。モデル名が rejected- で始まるときは、台本によらずどのターンも同じ断り方をする
//   "limit <resetsAt>" … 指定時刻に解ける使用量の上限（ISO または Unix ミリ秒）。発言を受け取ってから断る（Claude が CLI に渡した発言を API が 429 で断る形）
//                    本文のどこかの LIMIT_TURN:<Unix ミリ秒> も同じ上限で断る（echo:・ply:・steps: の台本には効かない。委譲の子の結果に入れると、その完了通知で始まる親のターンが断られる）
//   "retry-wait <limit|error> <秒|none> gate:<名前> <本文>" … 再試行の待ち（OpenCode の session.status の retry を写した activity retrying と同じ形）を出し、
//                    ゲートが開いたら running に戻って本文を返す。<秒> は次の再試行までの秒（none は時刻が分からない待ち）。待ちの間に中断されたら aborted
//   "whoami"       … 渡されたアカウント（account）の id の指紋を本文にする。無ければ account:none
//   "deleted-natives" … このプロセスで deleteSession に渡されたネイティブの id と、今あるネイティブの会話の id を JSON（{ deleted, live }）で本文にする
//                    （送った会話の削除がネイティブの会話を消さないことの検査）
//   "context:<json>" … pleiad_context（contextRuntime）のツールを { name, arguments } で 1 回呼び、返りを本文にする
//   "computer:<json>" … pleiad_computer（computerRuntime）のツールを { name, arguments }（配列なら順に）呼び、返りを本文にする。tool.result には印の行から作った images と computer を付ける
//   "computer-hold:<json>" … "computer:" の後、中断されるまで走り続ける（ロックを持ったままのターン）。"computer-instructions" は pleiad_computer の指示文を返す
//   "browser:<json>" … pleiad_browser（browserRuntime）のツールを { name, arguments }（配列なら順に）呼び、返りを本文にする。
//                     渡っていなければ "browser: unavailable"。"browser-instructions" は渡った内蔵ブラウザーの指示文を返す
//   "control:<json>" … pleiad_control（controlRuntime。Pleiad の操作の一覧）のツールを { name, arguments }（配列なら順に）呼び、返りを本文にする。渡っていなければ "control: unavailable"。
//   "shell:<json>"   … pleiad_shell（shellRuntime）のツールを同じ形で呼ぶ。渡っていなければ "shell: unavailable"。"shell-info" は渡った口（nativeOff・指示文）
//                     "control-info" は渡った接続の url・指示文・会話のシェルへ渡す環境変数の名前とトークンを JSON で返す
//   "compact"      … 文脈の圧縮（Claude の activity compacting と同じ形）を流す
//   "bg-shell <本文>" … 本文で返答した後、終わらない裏のコマンド（Claude の local_bash）を抱えて phase: waiting で待つ。
//                    stopBackground で止めると main が再開して一言返し、ターンが終わる。
//                    "bg-shell gate:<名前> <本文>" はゲートが開いたら裏のコマンドが終わり、main が再開して「裏のコマンドが終わった」と返す
//                    "bg-shell output:<パス> …" は裏のコマンドの出力ファイルをそのパスにする（gate: と並べられる。ファイルは試験が書く）
//   "term <本文>"  … 本文で返答して終わり、ターンの外に端末（Codex の unified_exec と同じ kind: terminal）を残す
//   "history-ioerr <回数> <本文>" … 本文で返答して終わり、その後のこの会話の getMessages を <回数> だけ Codex と同じ
//                    `(code: 1546) disk I/O error` で失敗させる（止めたばかりのターン用の app-server とぶつかった形。core/history-retry.mjs）
//   "hook-follow <本文>" … 本文で返答した後、Stop フックに止められて続けた形（ToolSearch と load_skill を呼んで「ナレッジ化対象なし」）。
//                    続きの発言には Claude の履歴と同じ stopHookFollowUp を付ける
//   "steps:<json>" または "steps:@<json ファイルの絶対パス>" … ツールと本文を台本どおりに並べる。{"steps":[{"tool":"Grep","input":{…},"result":"…","error":false,"ms":600,"ask":false},{"text":"…"}]}
//                    ms は結果を返すまでの時間、ask はツールを始めたあと承認（kind:"tool"）を待つ（computerApp を添えるとアプリの承認）、images・computer は pleiad_computer の結果の画像と印、text は本文を書く（前のツールは同じ発言に入る）、newMessage は発言の切れ目（text.end）だけを出す、contextWindow はその使用量の出来事を出す、
//                    gate はその名前のゲートが開くまで台本を止める（画面を開く・測るまで子の流れを進めない検査用。中断されたら抜ける）。台本の外側に finalContextWindow:false があると、終わりの固定の文脈量を出さない
//   "bg <本数> gate:<名前>" … "bg" の時間指定の代わりに、ゲート（下の「ゲート」）が開いたときに裏の子が順に終わる（実時間で待たない）。
//                    末尾に " say:<本文>" を付けると、最初の一言（既定は「裏で n 本を動かした」）を本文にできる（スレッドの途中経過に出る長さの一言が要る検査用）
//   "held:<台本>"  … <台本>（上のどれか）を別プロセスの偽の CLI（fake-agent.mjs）で走らせ、保持役（core/holder/）の子に載せる。サーバーを入れ替えても CLI は走り続け、
//                    新しいサーバーが記録を再生して続きを受ける（無停止の更新 2b-5。fake-held.mjs。AGENT_HOST_DATA と PLEIAD_RUNTIME_ROOT が要る）
//   "notes:" / "instructions:" … Pleiad が足した notes（記憶・末尾）／ botInstructions（人格）を JSON で返す（bot の会話の検査用）
//   それ以外        … prompt をそのまま echo
// 審査モード（PLEIAD_REVIEW=1）で通すのは echo:・ask・ask-later・question・fail だけ（core/review-mode.mjs の fakeScriptAllowed）。
// ほかの台本（steps:・control:・computer:・browser:・context:・held:・bg-shell・term など）は台本として読まず、言葉をそのまま返す
// 行頭の <pleiad-channel> などの包み（bot の会話。core/system-messages.mjs の splitLeadingNotes）は外してから台本を選ぶ（scriptOf）。
// 環境変数: PLEIAD_FAKE_USAGE=1 … ターンの終わりに固定の usage を流す／PLEIAD_FAKE_SLOW_STEER=1 … "slow" が途中送信を受ける／
//   PLEIAD_FAKE_MODELS=<JSON のファイル> … モデルの一覧（models()）を毎回そのファイルから読む（縮小・{refresh}の出し分けは fakeModels のコメント）
//   PLEIAD_FAKE_QUOTA=<JSON のファイル> … 使用枠（usage()。{ windows: [{ label, usedPercent, resetsAt, minutes }] }）を毎回そのファイルから読む。
//   指定が無いと usage() を持たない（使用量の上限の再開が、解除時刻の分からない上限の空きを確かめる検査用）
//   PLEIAD_FAKE_LOGIN_MS=<ms> … ログイン（auth.login）が終わるまでの時間（既定 0）。その間は pending で、auth.cancel でやめられる（［やめる］の確認用）
//   PLEIAD_FAKE_LOGIN_FAIL=timeout|<文> … 待ち終えたログインを、時間切れ（code: TIMEOUT）またはその文の失敗にする（カードの中の一文の確認用）
//   PLEIAD_FAKE_SUBAGENTS=<JSON のファイル> … { "<sessionId>": [{ id, toolUseId, status, startedAt, endedAt }] }。記録にだけ在る会話（種を置いた会話）の
//   過去のサブエージェントを引けるようにする（作業ダイアログの過去の一覧の検査用。tests/browser/history-window-seed.mjs）。ターンで生んだ子が在る会話ではそちらを使う
//   PLEIAD_FAKE_LIST_GATE=<名前> … ネイティブの会話一覧（listSessions）を、その名前のゲートが開くまで待たせる（再起動のあとの冷えた一覧を試す）
//
// ゲート（実時間でなく、テストが終わりを決める待ち。server は別プロセスなので、実体は PLEIAD_FAKE_GATE_DIR のディレクトリのファイル）:
//   <dir>/<名前> が在れば開いている。テストが作る（tests/lib/fake-gate.mjs の open）。"bg <本数> gate:<名前>"・途中送信の本文の "HOLD_CONFIRM:<名前>"・steps: 台本の {"gate":"名前"} が待つ。
//   fake は読むだけで、ファイルを書かない。ゲートを待っている間に中断されたら、開かないままでも抜ける
//   PLEIAD_FAKE_GATE_DIR が無いのにゲートを使うと、黙って固まらずにエラーにする
//   fake からテストへの合図は server の標準出力の 1 行（SIGNAL_PREFIX + 名前。テストは startServer の tail で待つ）。途中送信を DECLINE_STEER で受理しなかったとき steer-declined を出す
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { covered, impossible } from "./contract.mjs";
import { undelivered } from "./undelivered.mjs";
import { classifySystemMessages } from "../system-messages.mjs";
import { isReviewMode, fakeScriptAllowed } from "../review-mode.mjs";
import { runHeld, driveHeld } from "./fake-held.mjs";
import { computerDisplay, computerToolInput } from "../computer-use/display.mjs";
import { AGENT_TRAITS } from './agent-marks.mjs';

const sessions = new Map();   // sessionId -> { sessionId, title, cwd, createdAt, lastModified, tag, messages, subagents }
const deletedNatives = [];    // deleteSession に渡された id（台本 "deleted-natives"）
const outlivesWaits = new Map();   // 会話 id → { handle, result }（台本 "outlives:"）
const auth = { loggedIn: false, account: null, pending: null };
// 台本 "bg-shell" の止め口（Pleiad の会話 id -> taskId -> 止める関数）と、台本 "term" が残した端末（会話 id -> 端末の一覧）
const shells = new Map();
const terminals = new Map();
let host = null;   // attachHost で受け取る server の口（ターンの外の background）

const now = () => Date.now();
const iso = () => new Date().toISOString();
const wait = (ms) => new Promise((r) => setTimeout(r, ms).unref?.());
// 台本 "ask-later" の待ち。中断されたら true
const ASK_LATER_MS = Number(process.env.PLEIAD_FAKE_ASK_LATER_MS ?? 20_000);
const sleepUnlessAborted = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve(true);
  const onAbort = () => { clearTimeout(timer); resolve(true); };
  const timer = setTimeout(() => { signal?.removeEventListener?.("abort", onAbort); resolve(false); }, ms);
  timer.unref?.();
  signal?.addEventListener?.("abort", onAbort, { once: true });
});

const GATE_DIR = process.env.PLEIAD_FAKE_GATE_DIR || null;
const GATE_POLL_MS = 20;
const gateFile = (name) => {
  if (!GATE_DIR) throw new Error("fake: PLEIAD_FAKE_GATE_DIR is not set");
  if (!/^[\w.-]+$/.test(name)) throw new Error(`fake: bad gate name: ${name}`);
  return path.join(GATE_DIR, name);
};
/** ゲートが開くのを待ち、開いたら onOpen を 1 回呼ぶ。待つのをやめる関数を返す */
function watchGate(name, onOpen) {
  const file = gateFile(name);
  if (fs.existsSync(file)) { onOpen(); return () => {}; }
  const timer = setInterval(() => { if (fs.existsSync(file)) { clearInterval(timer); onOpen(); } }, GATE_POLL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
/** ゲートが開くか aborted が解けるまで待つ */
const gateWait = (name, aborted) => new Promise((resolve) => {
  const stop = watchGate(name, resolve);
  aborted?.then(() => { stop(); resolve(); });
});
/** テストへの合図。server の標準出力に 1 行出すだけ（startServer が直近の行を持つ）。ファイルは書かない */
const SIGNAL_PREFIX = "fake-signal: ";
const announce = (name) => console.log(`  ${SIGNAL_PREFIX}${name}`);

// 何も選んでいない会話は default から始める（isDefault）。本物のエージェントは Bypass から始まる（web/mode-defaults.mjs）が、
// 試験の会話は承認を確かめるものが多いので、聞く側から始める
const MODES = {
  default: { label: "都度確認", short: "都度", note: "全部聞く",     scope: "workspace", autonomy: "ask",   enforced: false, isDefault: true },
  auto:    { label: "auto",     note: "聞かずに進む", scope: "workspace", autonomy: "never", enforced: false },
  // 操作の一覧の権限を会話の承認モードごとに確かめる。読み取り専用と、確認なし・制限なし（Claude の bypass 相当）
  plan:    { label: "plan",     note: "読むだけ",     scope: "readonly",  autonomy: "ask",   enforced: false },
  bypass:  { label: "bypass",   note: "全部通す",     scope: "full",      autonomy: "never", enforced: false },
};

// 画面の確かめ用に、本物と同じ形（版付きの名前・モデルごとの段と既定・既定がどれに当たるか）を持たせる。
// tiny は段を選べないモデル（Claude の Haiku に当たる）
const MODELS = {
  "":     { label: "既定に従う", note: "テスト用の既定", resolvesTo: "smart", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
  fast:   { label: "Fast 2.1",  note: "速い", efforts: ["low", "medium", "high"], defaultEffort: "low" },
  smart:  { label: "Smart 3.5", note: "賢い", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
  tiny:   { label: "Tiny 1.0",  note: "軽い。段を選べない", efforts: [], defaultEffort: null },
};

/**
 * PLEIAD_FAKE_MODELS=<JSON ファイル> … models() の一覧を毎回そのファイルから読む（一覧の縮小・取り直しの検査用。指定が無ければ MODELS）。
 *   { "models": {id: 行} }                        … 常にこれ
 *   { "normal": {id: 行}, "refreshed": {id: 行} } … { refresh: true } の呼び出しは refreshed、それ以外は normal
 * 行は { label?, note?, efforts?, defaultEffort? }。""（既定）の行は MODELS のものを常に足す。
 * 呼び出しは <ファイル>.calls に normal/refresh の行を足して記録する（取り直しが走ったかどうかの検査用）
 */
function fakeModels(refresh) {
  const file = process.env.PLEIAD_FAKE_MODELS;
  if (!file) return MODELS;
  try { fs.appendFileSync(`${file}.calls`, refresh ? "refresh\n" : "normal\n"); } catch { /* 記録用。失敗しても一覧は返す */ }
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const table = raw?.normal !== undefined || raw?.refreshed !== undefined
      ? (refresh ? raw.refreshed : raw.normal)
      : (raw?.models ?? raw);
    const out = { "": MODELS[""] };
    for (const [id, row] of Object.entries(table ?? {})) out[id] = { label: id, efforts: [], defaultEffort: null, ...row };
    return out;
  } catch { return MODELS; }
}

const TOOL_HINTS = {
  fake_shell: { label: "実行", shape: "shell" },
  fake_write: { label: "書く", shape: "write" },
};

/** 会話のサブエージェント。ターンで生んだ分があればそれ、無ければ PLEIAD_FAKE_SUBAGENTS の種（毎回読む） */
function subagentsOf(sessionId) {
  const own = sessions.get(sessionId)?.subagents;
  if (own?.length) return own;
  try { return (JSON.parse(fs.readFileSync(process.env.PLEIAD_FAKE_SUBAGENTS ?? "", "utf8"))[sessionId] ?? []).map((a) => ({ messages: [], ...a })); } catch { return own ?? []; }
}

// PLEIAD_FAKE_NATIVE_SESSIONS=<JSON のファイル> … [{ sessionId, cwd?, title?, tag?, lastModified? }]。起動時に読み、
// Pleiad の記録（sidecar）の無いネイティブの会話として置く（会話の側の tag。上位 limit 件に入らない古い会話の状態の検査用。
// tests/unit/server-status-rename-all.mjs）
try {
  for (const row of JSON.parse(fs.readFileSync(process.env.PLEIAD_FAKE_NATIVE_SESSIONS ?? '', 'utf8'))) {
    if (!row?.sessionId) continue;
    const at = row.lastModified ?? now();
    sessions.set(row.sessionId, { sessionId: row.sessionId, title: row.title ?? null, cwd: row.cwd ?? null, createdAt: new Date(at).toISOString(),
      lastModified: at, tag: row.tag ?? null, messages: [], subagents: [] });
  }
} catch { /* 指定が無い・読めないときは置かない */ }

function ensure(sessionId, cwd) {
  let s = sessions.get(sessionId);
  if (!s) {
    s = { sessionId, title: null, cwd: cwd ?? null, createdAt: iso(), lastModified: now(), tag: null, messages: [], subagents: [] };
    sessions.set(sessionId, s);
  }
  if (cwd && !s.cwd) s.cwd = cwd;
  return s;
}

function push(s, msg) {
  const m = { uuid: crypto.randomUUID(), at: iso(), ...msg };
  s.messages.push(m);
  s.lastModified = now();
  return m;
}

/** 本文を数回に分けて流す。ライブ表示（text.delta の積み上げ）を実際に通す。 */
async function say(emit, text, uuid) {
  emit({ type: "activity", state: "writing" });
  const chunks = String(text).match(/[\s\S]{1,8}/g) ?? [];
  for (const c of chunks) {
    emit({ type: "text.delta", text: c });
    await wait(1);
  }
  emit({ type: "text.end", ...(uuid ? { uuid } : {}) });
}

// main が途中送信を受けてから本文を返すまで（phase: active の間）。テストでこの間に次の送信を重ねるときに延ばす
const STEER_LATENCY_MS = Number(process.env.PLEIAD_FAKE_STEER_LATENCY_MS) || 300;
// 途中送信を「受理」してから「渡った」までの間を作る（ミリ秒）。指定したときだけ steerConfirms を立て、
// 本物（claude / codex）と同じ pending → userMessage.delivered の順で流す。画面の確認とテスト用
const STEER_CONFIRM_MS = Number(process.env.PLEIAD_FAKE_STEER_CONFIRM_MS) || 0;
// 1 のとき、台本 "slow" のターンも途中送信（control.steer）を受ける（bot への書き足しの検査用。既存のテストの挙動を変えないため既定は受けない）
const SLOW_STEER = process.env.PLEIAD_FAKE_SLOW_STEER === "1";
// SLOW_STEER のとき、途中送信を受けられるようになるまでの間（ミリ秒。既定は 0 = すぐ）
const SLOW_READY_MS = Number(process.env.PLEIAD_FAKE_SLOW_READY_MS) || 0;
// 1 のとき、ターンの終わりに固定の usage（入力 1000・出力 200・キャッシュ読み出し 900）を流す。既存のテストの usage.json を変えないため既定は流さない
const FAKE_USAGE = process.env.PLEIAD_FAKE_USAGE === "1";
// 心拍の安いモデルの台本（core/brain/pulse.mjs が聞く <pleiad-pulse> の返事）。ファイルは毎回読み直す（確かめる側が途中で差し替えられる）
let pulseCalls = 0;
function nextPulseAnswer() {
  let list = [];
  try { list = JSON.parse(fs.readFileSync(process.env.PLEIAD_FAKE_PULSE ?? '', 'utf8')); } catch { /* 台本が無ければ何もしない返事 */ }
  const answer = Array.isArray(list) && list.length ? list[Math.min(pulseCalls, list.length - 1)] : { do: 'none' };
  pulseCalls++;
  return typeof answer === 'string' ? answer : JSON.stringify(answer);
}

/**
 * 通話の確認用の返事（環境変数 PLEIAD_FAKE_VOICE_REPLY）。本文が when と一致したら、steps: の台本（steps）か、そのままの台本（script。"bg 1 14" など）にして返す。
 * ファイルは 1 つの { when, steps | script } か、その配列（発言ごとに別の台本）。通知など本文に可変の部分があるときは when の代わりに prefix で前方一致。無ければ null
 */
function voiceReplyFor(text) {
  const file = process.env.PLEIAD_FAKE_VOICE_REPLY;
  if (!file) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const spec = (Array.isArray(parsed) ? parsed : [parsed]).find((x) =>
      x.prefix ? text.trim().startsWith(x.prefix) : text.trim() === x.when);
    if (!spec) return null;
    return typeof spec.script === "string" ? spec.script : `steps:${JSON.stringify({ steps: spec.steps })}`;
  } catch { return null; }
}

// bot の会話の user の行の先頭に付く包み（core/system-messages.mjs の LEADING_TAGS と同じ）。台本の接頭辞はこれを外してから判定する。
// <pleiad-channel> は中身が発言なので、@名前 の呼びかけを除いて台本として読む（"@Owl echo:やった"）。記憶・スレッドの履歴・中断の文は台本ではない
const LEADING_WRAPPER = /^\s*<(pleiad-interruption|pleiad-memory-core|pleiad-bot-recent|pleiad-turn-context|pleiad-inner|pleiad-channel-thread|pleiad-channel)(?=[\s>])[^>]*>([\s\S]*?)<\/\1>\s*/;
// 聞こえただけの投稿（heard="true"）は、台本が "chime:<文字>" なら echo のように話し、ほかは黙る（文章なしで終える）
export function scriptOf(prompt) {
  let rest = String(prompt ?? "");
  let said = null;
  let heard = false;
  for (let hit; (hit = LEADING_WRAPPER.exec(rest));) {
    rest = rest.slice(hit[0].length);
    if (hit[1] === "pleiad-channel") { said = hit[2]; heard = /^<pleiad-channel\b[^>]*\sheard="true"/.test(hit[0]); }
    // 心拍から自分で起きたターン: 本文の「理由: …」を台本にする（"echo:こんにちは" なら話す。何も無ければ黙る）
    // 予約した時刻に起きたターン（kind="wake"）: 最初の予約のメモを台本にする
    else if (hit[1] === "pleiad-inner") { const why = /(?:理由|Reason|予約のメモ|Note of the reservation for [^:]*): (.*)/.exec(hit[2])?.[1]; if (why) said = why; }
  }
  const script = rest.trim() || (said ?? "").replace(/^\s*(?:@\S+\s+)+/, "").trim();
  if (heard && !rest.trim()) return script.startsWith("chime-steps:") ? `steps:${script.slice(12)}` : script.startsWith("chime:") ? `echo:${script.slice(6)}` : "echo:";
  return script;
}

/**
 * 台本 "bg [本数] [秒]"。Claude のバックグラウンド subagent と同じ形のイベントを流す（docs/specs/host.md）。
 * main は先に返答し、phase: waiting で裏の完了を待つ。完了ごとに main が再開して一言返す。
 * 秒の代わりに "gate:<名前>" を書くと、時間でなくゲートが開いたときに（開くまでの間の途中送信には答えながら）本数ぶんが順に終わる。
 * 待っている間の途中送信（control.steer）には、main がその場で答える。
 * 中断されたら true（呼び出し側はそこで終わる）。
 */
async function background(text, { s, out, emit, signal, control, runtimeReply }) {
  const [, nArg, secArg, option] = text.split(/\s+/);
  const lead = /\ssay:([\s\S]+)$/.exec(text)?.[1]?.trim() || null;   // 最初の一言（既定は「裏で n 本を動かした」）
  const n = Math.max(1, Math.min(5, Math.floor(Number(nArg)) || 2));
  const gate = /^gate:(.+)$/.exec(secArg ?? "")?.[1] ?? null;
  const total = gate ? 0 : Math.max(0.2, Number(secArg) || 6) * 1000;
  const live = Array.from({ length: n }, (_, i) => ({ id: `fake-task-${i + 1}`, kind: "agent", label: `サブエージェント ${i + 1}` }));
  // Claude と同じく、委譲ツールを呼んでからサブエージェントが生まれる。server は見出しを tool_use id で引く
  for (const x of live) {
    const call = crypto.randomUUID();
    emit({ type: "tool.start", id: call, name: "Agent", input: { description: x.label } });
    // status / startedAt / endedAt は getSubagentState が返す（Claude は SDK の task_* から取る）
    x.agent = { id: `fake-agent-${crypto.randomUUID().slice(0, 8)}`, toolUseId: call,
      status: "running", startedAt: iso(), endedAt: null,
      messages: [{ uuid: crypto.randomUUID(), role: "assistant", text: `${x.label} を始めた`, at: iso() }] };
    s.subagents.push(x.agent);
    emit({ type: "tool.result", id: call, text: "裏で始めた", isError: false, truncated: false });
  }
  const inbox = [];
  let wake = null;
  let done = false;
  const poke = () => { const w = wake; wake = null; w?.(); };
  const aborted = new Promise((resolve) => {
    if (signal?.signal?.aborted) return resolve();
    signal?.signal?.addEventListener?.("abort", () => { resolve(); poke(); }, { once: true });
  });
  if (control) {
    // 受け取るのは outbox の item（{ id, args }）。既定では steerConfirms を立てない＝受理した時点で
    // 渡ったものとして扱う（画面に「まだ渡っていない」の一言を出さない）
    if (STEER_CONFIRM_MS) control.steerConfirms = true;
    control.steer = async (item) => {
      if (done || signal?.signal?.aborted) return false;
      // テスト用: 完了通知（core/server.mjs の steerNotice。id が task-notice-）と追加指示（steerInstruction。id が task-send-）の
      // 本文に DECLINE_STEER があれば受理しない（Claude が入力を閉じた終わり際のように、受理できずに空いてからの新しいターンへ回る形）。
      // THROW_STEER なら例外（結果不明）
      if (/^task-(notice|send)-/.test(String(item?.id ?? "")) && String(item?.args?.prompt ?? "").includes("DECLINE_STEER")) { announce("steer-declined"); return false; }
      if (String(item?.id ?? "").startsWith("task-send-") && String(item?.args?.prompt ?? "").includes("THROW_STEER")) throw new Error("steer failed");
      inbox.push({ id: item?.id ?? null, text: String(item?.args?.prompt ?? "") });
      control.persistSteer?.();
      poke();
      return true;
    };
    control.onReady?.();
  }
  // turnResult は出さない。claude と同じく、ターン（query）の終わりに 1 回だけ（runTurn の最後）
  const reply = async (said) => {
    const m = { uuid: crypto.randomUUID(), role: "assistant", text: said };
    await say(emit, m.text, m.uuid);
    push(s, m);
  };

  let gateOpen = !gate;
  const stopGate = gate ? watchGate(gate, () => { gateOpen = true; poke(); }) : () => {};
  const shown = () => live.map(({ agent, ...x }) => ({ ...x }));
  if (option === "auto-compact") {
    emit({ type: "compaction", phase: "start", trigger: "auto" });
    emit({ type: "compaction", phase: "complete", trigger: "auto", beforeTokens: 182_000, afterTokens: 21_000 });
  }
  emit({ type: "background", tasks: shown() });
  await reply(lead ?? `裏で ${n} 本を動かした`);
  const started = Date.now();
  let finished = 0;
  emit({ type: "phase", state: "waiting" });
  try {
    while (live.length) {
      if (signal?.signal?.aborted) {
        for (const x of live) Object.assign(x.agent, { status: "stopped", endedAt: iso() });
        emit({ type: "turnResult", outcome: "aborted" });
        return true;
      }
      if (inbox.length) {
        const { id: steeredId, text: said } = inbox.shift();
        if (STEER_CONFIRM_MS) {
          // 本文の HOLD_CONFIRM:<ゲート> は、ゲートが開くまで「渡った」を出さない（受理してから渡るまでの間を、テストが好きなだけ見られる）。名前が不正ならエラー
          const hold = /(?:^|\s)HOLD_CONFIRM:(\S+)/.exec(said)?.[1];
          if (hold) await gateWait(hold, aborted);
          await Promise.race([wait(STEER_CONFIRM_MS), aborted]);
          if (signal?.signal?.aborted) continue;
          // テスト用: 本文の DROP_STEER は読まれずに捨てられた合図（userMessage.dropped）、SILENT_STEER は合図を出さず読みもしない
          if (said.includes("DROP_STEER")) { emit({ type: "userMessage.dropped", messageId: steeredId }); continue; }
          if (said.includes("SILENT_STEER")) continue;
          emit({ type: "userMessage.delivered", messageId: steeredId });
        }
        push(s, { role: "user", text: said, ...(steeredId ? { messageId: steeredId } : {}) });
        emit({ type: "phase", state: "active" });
        emit({ type: "activity", state: "thinking" });
        // 本物は受け取ってから本文が出るまで 1 秒近くかかる。すぐ返すと、server が送信済み（userMessage）を
        // 配るより先に本文が流れ、画面で順序が入れ替わる
        await wait(STEER_LATENCY_MS);
        await reply(await runtimeReply(said) ?? `受け取った: ${said}`);
        emit({ type: "phase", state: "waiting" });
        continue;
      }
      if (!gateOpen) {
        await Promise.race([new Promise((resolve) => { wake = resolve; }), aborted]);
        continue;
      }
      const left = started + total * (finished + 1) / n - Date.now();
      if (left > 0) {
        await Promise.race([wait(left), new Promise((resolve) => { wake = resolve; }), aborted]);
        continue;
      }
      const task = live.shift();
      finished += 1;
      Object.assign(task.agent, { status: "completed", endedAt: iso() });
      emit({ type: "background", tasks: shown() });
      emit({ type: "phase", state: "active" });
      emit({ type: "activity", state: "thinking" });
      await reply(`${task.label} が終わった`);
      if (live.length) emit({ type: "phase", state: "waiting" });
    }
  } finally {
    done = true;
    stopGate();
  }
  // 発言は都度履歴に積んだ。runTurn の最後で二重に積まないよう空にしておく
  out.text = "";
  out.toolCalls = null;
  return false;
}

/**
 * 台本 "bg-shell <本文>"。Claude で、裏へ回ったコマンドが終わらないまま main が返答を終えた形
 * （local_bash の完了通知が来ないので、入力を閉じられずターンが続く）。本文で返答し、phase: waiting で待つ。
 * stopBackground（Query.stopTask に当たる）で止めると、完了通知で main が再開して一言返し、ターンが終わる。
 * "bg-shell gate:<名前> <本文>" は、ゲートが開いたら裏のコマンドが終わる（長い試験が裏で終わった形）。完了通知で main が再開して一言返す。
 * "bg-shell output:<パス> …" は、裏のコマンドの出力ファイル（Claude の tracker が拾う outputFile）をそのパスにする。書くのは試験の側
 * "active-shell" は報告せず、main が結果を待っている形（phase: active）。
 * 中断されたら true。
 */
async function hangingShell(text, { s, out, emit, signal, keys }) {
  const reported = !text.startsWith("active-shell");
  const opts = text.match(/^bg-shell((?:\s+(?:gate|output):\S+)*)/)?.[1] ?? "";
  const gate = opts.match(/gate:([\w.-]+)/)?.[1] ?? null;
  const outputFile = opts.match(/output:(\S+)/)?.[1] ?? null;
  const body = text.replace(/^bg-shell(?:\s+(?:gate|output):\S+)*\s*/, "");
  const task = { id: `fake-shell-${crypto.randomUUID().slice(0, 8)}`, kind: "shell", label: "cat >> /dev/null", waitable: true, ...(outputFile ? { outputFile } : {}) };
  let stopped = false, finished = false, wake = null;
  const poke = () => { const w = wake; wake = null; w?.(); };
  const stop = () => { stopped = true; poke(); };
  for (const key of keys) { if (!shells.has(key)) shells.set(key, new Map()); shells.get(key).set(task.id, stop); }
  signal?.signal?.addEventListener?.("abort", poke, { once: true });
  const stopGate = gate ? watchGate(gate, () => { finished = true; poke(); }) : () => {};
  try {
    emit({ type: "tool.start", id: task.id, name: "Bash", input: { command: task.label, run_in_background: true } });
    emit({ type: "tool.result", id: task.id, text: "launched", commandBackground: true, nativeTaskId: task.id });
    emit({ type: "background", tasks: [task] });
    if (reported) {
      const report = { uuid: crypto.randomUUID(), role: "assistant", text: body || "終わった" };
      await say(emit, report.text, report.uuid);
      push(s, report);
      emit({ type: "phase", state: "waiting" });
    } else emit({ type: "phase", state: "active" });
    while (!stopped && !finished && !signal?.signal?.aborted) await new Promise((resolve) => { wake = resolve; });
    if (signal?.signal?.aborted) { emit({ type: "turnResult", outcome: "aborted" }); return true; }
    emit({ type: "background", tasks: [] });
    emit({ type: "phase", state: "active" });
    const resumed = { uuid: crypto.randomUUID(), role: "assistant", text: stopped ? "裏のコマンドが止められた" : "裏のコマンドが終わった" };
    await say(emit, resumed.text, resumed.uuid);
    push(s, resumed);
  } finally {
    stopGate();
    emit({ type: "task.command", id: task.id, state: stopped || !finished ? "stopped" : "completed" });
    for (const key of keys) { shells.get(key)?.delete(task.id); if (!shells.get(key)?.size) shells.delete(key); }
  }
  out.text = "";
  out.toolCalls = null;
  return false;
}

export const backend = {
  id: "fake",
  label: "Fake (test)",
  description: "テスト用のダミー。LLM は呼ばない",
  // 使用枠は PLEIAD_FAKE_QUOTA の JSON を返す（環境変数が無ければ口ごと無い。印 usage も同じ条件で切り替わる）
  get usage() {
    if (!process.env.PLEIAD_FAKE_QUOTA) return undefined;
    return async () => {
      try { return JSON.parse(fs.readFileSync(process.env.PLEIAD_FAKE_QUOTA, 'utf8')); } catch { return { windows: [], message: 'no quota file' }; }
    };
  },

  // 出し分けの経路を全部通せるように、hostTools 以外は持てることにする。
  // hostTools だけ false なのは、AI 側から present / set_status を呼ぶ口が無い
  // バックエンド（codex）と同じ形を、テストでも踏むため。
  capabilities: {
    compact: true,
    autoCompactWindow: true,   // 委譲の子だけ渡る自動圧縮の窓（runArgs.autoCompactWindow）。台本 compact-window が値を返す
    title: true,
    tag: true,
    fork: true,
    forkMessage: true,
    // 同じ会話での巻き戻し（core/conversations.mjs の rewind）。FAKE_REWIND で形を切り替える:
    //   resumeAt（既定）… Claude と同じ。次のターンが drops の手前で切る / reject … 次のターンが拒否する（ホスト管理へ落とす経路） /
    //   thread … Codex と同じ。rewind() が今すぐ切る / off … 巻き戻す口が無い（Antigravity と同じ。ホスト管理）
    get rewind() { const v = process.env.FAKE_REWIND; return v === 'off' ? impossible('試験用に巻き戻しの口を無くしている', 'design') : v === 'thread' ? 'thread' : 'resumeAt'; }, // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    subagents: true,
    // FAKE_LIVE=off でターンの途中切り替えの口が無いエージェントにする（Codex・OpenCode と同じ形）
    get liveModel() { return process.env.FAKE_LIVE === 'off' ? impossible('試験用に途中切り替えを無くしている', 'design') : true; }, // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    get liveMode() { return process.env.FAKE_LIVE === 'off' ? impossible('試験用に途中切り替えを無くしている', 'design') : true; }, // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    get liveEffort() { return process.env.FAKE_LIVE === 'off' ? impossible('試験用に途中切り替えを無くしている', 'design') : true; }, // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    hostTools: covered,
    plyAgents: true,
    plyInstructions: true,
    alwaysAllow: true,
    login: true,
    logout: true,
    // Claude と同じく会話ごとのアカウントを受け取れることにする（server の配線と画面をテストで通すため）
    // アカウント（Claude の台帳を共有する形）。試験が FAKE_ACCOUNTS=off で「アカウントを持てないエージェント」にする
    get accounts() { return process.env.FAKE_ACCOUNTS === 'off' ? impossible('試験用にアカウントを無効にしている', 'design') : 'token'; }, // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    // 入力欄の `!` は Claude と同じく Pleiad がホストで走らせる。渡した行は発言として履歴に残す（Claude の transcript と同じ形）
    shell: 'host',
    plyShell: true,
    nativeShellOff: true,
    nativeMcpOff: true,
    approvals: 'interactive',
    mcpApproval: 'agent',
    compatEndpoints: impossible('試験用の身代わりは互換の接続先を持たない', 'design'), // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    promptSuggestions: covered,
    // 内部呼出し（Issue #180。host.internalCall）。FAKE_INTERNAL=off で「分離して呼べないエージェント」にする
    get internalCall() { return process.env.FAKE_INTERNAL === 'off' ? impossible('試験用に内部呼出しを止めている', 'design') : 'ephemeral'; }, // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    plyContext: 'turn',
    steer: true,
    handover: true,          // 台本 held: のターンを保持役に載せる（試験用）
    // pleiad_computer の渡し方（テストが環境変数で切り替える。FAKE_COMPUTER_USE=off で対応しない）
    get computerUse() {
      if (process.env.FAKE_COMPUTER_USE === 'off') return impossible('試験用にコンピューターの操作を無効にしている', 'design'); // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
      return { images: process.env.FAKE_COMPUTER_IMAGES === 'path' ? 'path' : 'inline', waitSliceMs: Number(process.env.FAKE_COMPUTER_SLICE_MS) > 0 ? Number(process.env.FAKE_COMPUTER_SLICE_MS) : null };
    },
    // runArgs の配達物は台本で全部確かめられるよう、全部受け取ることにする
    browser: true, plyControl: true, secrets: true, visualize: true, hooks: true,
    // 使用枠の口は PLEIAD_FAKE_QUOTA を渡したときだけ持つ（上の usage）
    get usage() { return process.env.PLEIAD_FAKE_QUOTA ? true : impossible('試験用の身代わりは、使用枠のファイルを渡されたときだけ使用枠を持つ', 'design'); }, // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
  },
  // 性質（能力ではない）。fake は「渡った」合図を出せることにする（出さない backend の形は silent: の台本で踏む）
  traits: AGENT_TRAITS.fake,

  subagentTools: ["Agent"],
  toolHints: TOOL_HINTS,

  modes: () => MODES,
  models: async (cwd, { refresh = false } = {}) => fakeModels(refresh),
  // 正式な ID（Claude の claude-sonnet-5-5 に当たるもの）を一覧の id に当てる手段。サーバーの配線の試験で通す
  matchModel: async (name) => /^fake-(fast|smart|tiny)-\d/.exec(String(name))?.[1] ?? null,

  async compact({ sessionId, emit }) {
    const s = ensure(sessionId);
    emit({ type: 'compaction', phase: 'start', trigger: 'manual' });
    await wait(350);
    s.contextTokens = 21_000;
    emit({ type: 'compaction', phase: 'complete', trigger: 'manual', beforeTokens: 164_000,
      afterTokens: 21_000, summary: '会話一覧に検索を追加しました。次は狭い画面で結果を確認します。' });
    emit({ type: 'contextWindow', usedTokens: 21_000, windowTokens: 200_000 });
  },

  async runTurn({ prompt, sessionId, cwd, mode, model, emit, onPromptDelivered, askPermission, signal, control, agentRuntime, contextRuntime, computerRuntime, browserRuntime, controlRuntime, shellRuntime = null, secretsRuntime = null, browserInstructions, account = null, autoCompactWindow, hostSessionId, shellAppends = [], notes = [], botInstructions = null, rewind = null }) {
    // 審査モードで通さない台本は、台本として読まずに言葉をそのまま返す（下の plain）
    const plain = isReviewMode() && !fakeScriptAllowed(scriptOf(prompt));
    // プロンプトを渡す前に失敗する台本（claude のネイティブ指示を止められなかったときと同じ形）。会話にも記録しない
    if (!plain && scriptOf(prompt).startsWith("undelivered")) {
      const error = "fake: failed before the prompt was delivered";
      emit({ type: "turnResult", outcome: "error", error });
      throw undelivered(new Error(error));
    }
    const id = sessionId ?? `fake-${crypto.randomUUID()}`;
    const s = ensure(id, cwd);
    // 巻き戻して送り直す（resumeSessionAt + resumeDropsTurn）。捨てる発言が無ければ、Claude と同じく何も渡る前に拒否する
    if (rewind && sessionId) {
      const at = s.messages.findIndex(m => m.uuid === rewind.drops);
      if (process.env.FAKE_REWIND === 'reject' || at < 0) throw Object.assign(new Error('Resume rejected by --resume-drops-turn: fake'), { rewindRejected: true, undelivered: true });
      s.messages.length = at;
    }
    // claude と同じ形にする: 再開ターンでも session を 1 本出し、
    // 「id が確定した」ときだけ first を付ける。形が違うと、
    // 「再開ターンの session を新規待ちのタブが掴む」不具合が unit で踏めない。
    emit({ type: "session", sessionId: id, ...(sessionId ? {} : { first: true }), model: model ?? "" });

    // 実行中の切り替えが効いたことを確かめられるよう、handle にも今の値を持たせる
    const handle = { sessionId: id, mode, model };
    if (control) {
      control.handle = handle;
      control.updateSecrets = async env => {
        if (process.env.PLEIAD_FAKE_SECRETS_UPDATE === 'off') return false;
        secretsRuntime = { ...secretsRuntime, env: { ...env } };
        return true;
      };
      { const env = await control.readSecretsEnv?.(); if (env) await control.updateSecrets(env); }   // 変わっていなければ null（読み直さない）
    }
    // 最初の発言と、裏の作業を待つ間の途中送信が同じシェル・環境変数を使う。
    const runtimeReply = async text => {
      if (text.startsWith('control:') || text.startsWith('shell:')) {
        // pleiad_control（操作の一覧）・pleiad_shellの呼び出し。ほかの MCP と同じく mcp__<サーバー>__<ツール> の行で残す。渡っていなければ "<名前>: unavailable"
        const kind = text.startsWith('shell:') ? 'shell' : 'control';
        const port = kind === 'shell' ? shellRuntime : controlRuntime;
        if (!port) out.text = `${kind}: unavailable`;
        else {
          out.toolCalls = []; const texts = [];
          for (const params of [].concat(JSON.parse(text.slice(kind.length + 1)))) {
            const callId = crypto.randomUUID();
            const toolName = `mcp__pleiad_${kind}__${params.name}`;
            emit({ type: 'tool.start', id: callId, name: toolName, input: params.arguments ?? {} });
            const response = await fetch(port.url, { method: 'POST', headers: { ...port.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }) });
            const result = (await response.json()).result;
            const raw = result.content[0].text;
            emit({ type: 'tool.result', id: callId, text: raw, isError: Boolean(result.isError) });
            out.toolCalls.push({ id: callId, name: toolName, input: params.arguments ?? {}, result: { text: raw, isError: Boolean(result.isError) } });
            texts.push(raw);
          }
          out.text = texts.join('\n');
        }
      } else if (text === 'secrets-info') {
        out.text = JSON.stringify({ names: Object.keys(secretsRuntime?.env ?? {}).sort(), instructions: secretsRuntime?.instructions ?? null });
      } else if (text.startsWith('secrets-env:')) {
        out.text = `value=${secretsRuntime?.env?.[text.slice('secrets-env:'.length).trim()] ?? '(none)'}`;
      } else return null;
      return out.text;
    };

    // "deny-" で始まるモデルは、backend が理由を付けて断る検査用（CLI が使えないモデルを断る形。
    // Pleiad が送信直前に一覧で遮らないので、断る側の文が会話に出るかを確かめる）
    if (typeof model === "string" && model.startsWith("deny-")) {
      emit({ type: "turnResult", outcome: "error", error: `fake: model ${model} is not available` });
      return { sessionId: id };
    }

    // 台本 "pre-hold:<ゲート>": プロンプトを渡す前にゲートを待つ。中断されたら渡さないまま aborted で終わる
    const preHold = !plain && /^pre-hold:([\w.-]+)\s*$/.exec(scriptOf(prompt))?.[1];
    if (preHold) {
      let onAbort;
      const aborted = new Promise((resolve) => {
        onAbort = () => resolve();
        if (signal?.signal?.aborted) resolve(); else signal?.signal?.addEventListener?.("abort", onAbort, { once: true });
      });
      await gateWait(preHold, aborted);
      // ゲートが普通に開いたときもリスナーを外す
      signal?.signal?.removeEventListener?.("abort", onAbort);
      if (signal?.signal?.aborted) { emit({ type: "turnResult", outcome: "aborted" }); return { sessionId: id }; }
    }

    // 入力欄の `!` の結果（Claude の shouldQuery: false の行と同じく、返答を起こさずに履歴へ積む）
    for (const text of shellAppends) push(s, { role: "user", text });
    // 中断の後に Pleiad が添える文は、Claude の別の text ブロックをつないだ履歴と同じく、発言の前に置く
    const delivered = push(s, { role: "user", text: [...notes, String(prompt ?? "")].join("") });
    // silent: は渡った合図を出さないバックエンド（antigravity）の代わり。server は返答の中身で渡ったとみなす
    if (plain || !scriptOf(prompt).startsWith("silent:")) onPromptDelivered?.(delivered.uuid);
    emit({ type: "activity", state: "thinking" });

    // PLEIAD_FAKE_VOICE_REPLY=<JSON ファイル>: { when, steps } の when と同じ本文の発言には steps の台本で返す（通話の確認用。声で話した言葉は台本の接頭辞を持てないため。docs/specs/web.md）
    const text = plain ? scriptOf(prompt) : voiceReplyFor(scriptOf(prompt)) ?? scriptOf(prompt);
    // 本文の HOLD_TURN:<ゲート> は、受け取った後、ゲートが開くまでターンを進めない（受理からターンの終わりまでの間を、テストが好きなだけ見られる。
    // 委譲の子の結果に入れると、その完了通知で始まる親のターンが止まる）。echo:・ply: の台本には効かない（委譲の依頼のターンと子のターン自体は止めない）
    const holdTurn = plain || /^(?:echo|ply):/.test(text) ? null : /\bHOLD_TURN:([\w.-]+)/.exec(text)?.[1];
    if (holdTurn) {
      await new Promise((resolve) => {
        const stop = watchGate(holdTurn, resolve);
        const abort = signal?.signal;
        if (abort?.aborted) { stop(); resolve(); } else abort?.addEventListener?.("abort", () => { stop(); resolve(); }, { once: true });
      });
    }
    const limitTurn = plain || /^(?:echo|ply|steps):/.test(text) ? null : /\bLIMIT_TURN:(\d+)/.exec(text)?.[1];
    if (!plain && (text.startsWith('limit ') || limitTurn)) {
      const raw = limitTurn ?? text.slice(6).replace(/\s+HOLD_TURN:[\w.-]+$/, '').trim();
      const resetsAt = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
      emit({ type: 'turnResult', outcome: 'limited', resetsAt: Number.isFinite(resetsAt) ? resetsAt : null,
        window: 'five_hour' });
      if (control) { control.handle = null; control.steer = null; control.steerConfirms = false; control.updateSecrets = null; }
      return { sessionId: id };
    }
    if (holdTurn && signal?.signal?.aborted) {
      if (control) { control.handle = null; control.steer = null; control.steerConfirms = false; control.updateSecrets = null; }
      emit({ type: "turnResult", outcome: "aborted" });
      return { sessionId: id };
    }
    // 発言の id は先に決めておき、text.end に載せる（履歴と同じ id で分岐の起点になる）
    const out = { uuid: crypto.randomUUID(), role: "assistant", text: "", toolCalls: null };
    // steps: 台本が finalContextWindow:false を指定したら、終わりの固定の文脈量を出さない（中断で終わるターンの検査用）
    let finalContextWindow = true;
    // 台本 "fail-auth" の失敗（turnResult に kind: 'auth' と pristine を付ける）
    let authFailure = null;
    // モデルの断り（kind: 'model'・pristine: true。Claude の 404 と同じ形）
    let modelFailure = false;

    try {
      // モデル名が rejected- で始まるとき、または台本 "fail-model"。Claude と同じく、断りの文面が assistant の発言として流れてから失敗する
      if (!plain && (/^fail-model(\s|$)/.test(text) || /^rejected-/.test(String(model ?? '')))) {
        out.text = `There's an issue with the selected model (${model || 'default'}). It may not exist or you may not have access to it.`;
        await say(emit, out.text, out.uuid);
        modelFailure = true;
        throw new Error(out.text);
      } else if (!plain && /^switch(-stop)?(\s|$)/.test(text)) {
        // 安全装置のモデルの切り替え（Claude の model_refusal_fallback / model_refusal_no_fallback と同じ中立の出来事）。画面の確認用
        const stopped = text.startsWith("switch-stop");
        const notice = "Fable 5.2 の応答が、安全のための仕組みで止まりました。";
        emit(stopped ? { type: "modelSwitch", phase: "stopped", from: "claude-fable-5-2", notice }
          : { type: "modelSwitch", phase: "switched", from: "claude-fable-5-2", to: "claude-opus-4-8", notice: notice + "Opus 4.8 で続けます。" });
        // 履歴にも残す（Claude の記録の system 行と同じ。getMessages が classifySystemMessages の marks で行にする）
        if (!stopped) (s.switches ??= []).push({ uuid: crypto.randomUUID(), at: Date.now(), from: "claude-fable-5-2", to: "claude-opus-4-8", notice: notice + "Opus 4.8 で続けます。" });
        if (stopped) { emit({ type: "turnResult", outcome: "ok" }); return { sessionId: id }; }
      } else if (!plain && text.startsWith("slow")) {
        // 中断できることを測るための台本。signal が来るまで終わらない
        if (SLOW_STEER && control) {
          // PLEIAD_FAKE_SLOW_READY_MS: 途中送信を受けられるまでの間（ターンの立ち上がり中）を作る。この間に渡せない知らせの検査用
          if (SLOW_READY_MS) await new Promise((resolve) => {
            if (signal?.signal?.aborted) return resolve();
            const timer = setTimeout(resolve, SLOW_READY_MS);
            signal?.signal?.addEventListener?.("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
          });
          // PLEIAD_FAKE_SLOW_STEER=1 のとき: 途中送信を受理して履歴に積む（bot への書き足しの検査用。終わりは finally が外す）
          control.steer = async (item) => {
            if (signal?.signal?.aborted) return false;
            push(s, { role: "user", text: String(item?.args?.prompt ?? "") });
            return true;
          };
          control.onReady?.();
        }
        await new Promise((resolve) => {
          if (signal?.signal?.aborted) return resolve();
          signal?.signal?.addEventListener?.("abort", () => resolve(), { once: true });
        });
        emit({ type: "turnResult", outcome: "aborted" });
        return { sessionId: id };
      }

      if (plain) {
        out.text = text;
        await say(emit, out.text, out.uuid);
      } else if (text.startsWith('<pleiad-pulse>')) {
        // 心拍の安いモデル。台本は PLEIAD_FAKE_PULSE の JSON ファイル（返事の配列。1 回ごとに順に使い、尽きたら最後を繰り返す）。無ければ何もしない返事
        out.text = nextPulseAnswer();
        await say(emit, out.text, out.uuid);
      } else if (text.startsWith('<pleiad-memory-learn>')) {
        // L1 の学習会話。固定台本で、人の「覚えて:」だけを候補にする。
        const line = text.split('\n').find((part) => part.startsWith('Human statements: '));
        const statements = JSON.parse(line?.slice('Human statements: '.length) ?? '[]');
        out.text = JSON.stringify({ memories: statements.flatMap((item) => {
          const match = /^覚えて[:：]\s*(.{8,300})/u.exec(item.text.trim());
          const learned = match?.[1] ?? item.aiContext?.text;
          const layer = item.botId ?? item.botIds?.[0];   // 記憶の層は bot ごとだけ。発言を受けた bot の層へ
          return learned && layer ? [{ action: 'add', layer, text: learned, sourceIndexes: [item.index] }] : [];
        }) });
        await say(emit, out.text, out.uuid);
      } else if (text.startsWith('ply:')) {
        const params = JSON.parse(text.slice(4));
        const callId = crypto.randomUUID();
        emit({ type: 'tool.start', id: callId, name: `mcp__pleiad_agents__${params.name}`, input: params.arguments });
        const response = await fetch(agentRuntime.url, { method: 'POST', headers: { ...agentRuntime.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }) });
        const result = (await response.json()).result;
        out.text = result.content[0].text;
        emit({ type: 'tool.result', id: callId, text: out.text, isError: Boolean(result.isError) });
        out.toolCalls = [{ id: callId, name: `mcp__pleiad_agents__${params.name}`, input: params.arguments, result: { text: out.text, isError: Boolean(result.isError) } }];
        await say(emit, out.text, out.uuid);
      } else if (text.startsWith('computer:') || text.startsWith('computer-hold:')) {
        // pleiad_computer の呼び出し。表示は他のエージェントの正規化と同じく、印の行から images と computer を作る（docs/specs/desktop.md）
        if (!computerRuntime) out.text = 'computer: unavailable';
        else {
          out.toolCalls = []; const texts = [];
          for (const params of [].concat(JSON.parse(text.slice(text.indexOf(':') + 1)))) {
            const callId = crypto.randomUUID();
            const toolName = `mcp__pleiad_computer__${params.name}`;
            emit({ type: 'tool.start', id: callId, name: toolName, input: computerToolInput(toolName, params.arguments) });
            const response = await fetch(computerRuntime.url, { method: 'POST', headers: { ...computerRuntime.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }) });
            const result = (await response.json()).result;
            const raw = result.content[0].text;
            const shown = computerDisplay(raw);
            emit({ type: 'tool.result', id: callId, text: shown?.text ?? raw, isError: Boolean(result.isError), ...(shown ? { images: shown.images, computer: shown.computer } : {}) });
            out.toolCalls.push({ id: callId, name: toolName, input: params.arguments, result: { text: shown?.text ?? raw, isError: Boolean(result.isError) } });
            texts.push(shown?.text ?? raw);
          }
          out.text = texts.join('\n');
        }
        await say(emit, out.text, out.uuid);
        if (text.startsWith('computer-hold:')) {
          await new Promise(resolve => { if (signal?.signal?.aborted) return resolve(); signal?.signal?.addEventListener?.('abort', resolve, { once: true }); });
          emit({ type: 'turnResult', outcome: 'aborted' });
          return { sessionId: id };
        }
      } else if (text.startsWith('browser:')) {
        // pleiad_browser の呼び出し。ほかの MCP と同じく mcp__pleiad_browser__<ツール> の行で残す
        if (!browserRuntime) out.text = 'browser: unavailable';
        else {
          out.toolCalls = []; const texts = [];
          for (const params of [].concat(JSON.parse(text.slice('browser:'.length)))) {
            const callId = crypto.randomUUID();
            const toolName = `mcp__pleiad_browser__${params.name}`;
            emit({ type: 'tool.start', id: callId, name: toolName, input: params.arguments ?? {} });
            const response = await fetch(browserRuntime.url, { method: 'POST', headers: { ...browserRuntime.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }) });
            const result = (await response.json()).result;
            const raw = result.content[0].text;
            emit({ type: 'tool.result', id: callId, text: raw, isError: Boolean(result.isError) });
            out.toolCalls.push({ id: callId, name: toolName, input: params.arguments ?? {}, result: { text: raw, isError: Boolean(result.isError) } });
            texts.push(raw);
          }
          out.text = texts.join('\n');
        }
        await say(emit, out.text, out.uuid);
      } else if (text.startsWith("notes:") || text.startsWith("instructions:")) {
        // bot の会話の検査用。Pleiad が足した notes（記憶・末尾）／ botInstructions（人格）を JSON で返す
        out.text = JSON.stringify(text.startsWith("notes:") ? notes : botInstructions);
        await say(emit, out.text, out.uuid);
      } else if (text.startsWith('control:') || text.startsWith('shell:')) {
        await say(emit, await runtimeReply(text), out.uuid);
      } else if (text === 'shell-info') {
        out.text = shellRuntime ? JSON.stringify({ url: shellRuntime.url, nativeOff: shellRuntime.nativeOff, instructions: shellRuntime.instructions }) : 'shell: unavailable';
        await say(emit, out.text, out.uuid);
      } else if (text === 'control-info') {
        // 実際に渡った pleiad_control の接続（url・指示文・会話のシェルへ渡す環境変数の名前とトークン）。テストが会話に束縛した呼び出しを作るのに使う
        out.text = controlRuntime ? JSON.stringify({ url: controlRuntime.url, instructions: controlRuntime.instructions, env: Object.keys(controlRuntime.env ?? {}),
          envUrl: controlRuntime.env?.PLEIAD_CONTROL_URL, token: controlRuntime.env?.PLEIAD_CONTROL_TOKEN, sameToken: controlRuntime.env?.PLEIAD_CONTROL_TOKEN === controlRuntime.headers?.Authorization?.replace('Bearer ', '') }) : 'control: unavailable';
        await say(emit, out.text, out.uuid);
      } else if (text === 'secrets-info' || text.startsWith('secrets-env:')) {
        await say(emit, await runtimeReply(text), out.uuid);
      } else if (text === 'browser-instructions') {
        out.text = browserInstructions ?? '(none)';
        await say(emit, out.text, out.uuid);
      } else if (text === 'computer-instructions') {
        out.text = computerRuntime?.instructions ?? '(none)';
        await say(emit, out.text, out.uuid);
      } else if (/(^|\n)context:[^\n]*$/.test(text)) {   // 分岐した会話の最初のターンは履歴の引き継ぎ文の末尾に来る
        const params = JSON.parse(text.slice(text.lastIndexOf('context:') + 8));
        const response = await fetch(contextRuntime.url, { method: 'POST', headers: { ...contextRuntime.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }) });
        out.text = (await response.json()).result.content[0].text;
        await say(emit, out.text, out.uuid);
      } else if (text === 'agent-tools') {
        const response = await fetch(agentRuntime.url, { method: 'POST', headers: { ...agentRuntime.headers, 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
        out.text = JSON.stringify((await response.json()).result.tools);
        await say(emit, out.text, out.uuid);
      } else if (text === 'instructions') {
        // 実際に渡った pleiad_agents の instructions（Pleiad が入れた指示を含む）をそのまま返す。親と子で中身が違うことを確かめる台本
        out.text = agentRuntime?.instructions ?? '(none)';
        await say(emit, out.text, out.uuid);
      } else if (text === 'compact' || text === '/compact') {
        emit({ type: 'activity', state: 'compacting' });
        emit({ type: 'compaction', phase: 'start', trigger: 'auto' });
        await wait(350);
        s.contextTokens = 21_000;
        emit({ type: 'compaction', phase: 'complete', trigger: 'auto', beforeTokens: 182_000,
          afterTokens: 21_000, summary: '会話一覧に検索を追加しました。次は狭い画面で結果を確認します。' });
        emit({ type: 'contextWindow', usedTokens: 21_000, windowTokens: 200_000 });
        out.text = 'compacted';
        await say(emit, out.text, out.uuid);
      } else if (text === 'hookruns') {
        // Claude の hooks の発火の通知（hook_started / hook_response を正規化した hookRun）の台本。完了・失敗・開始だけの 3 通り
        emit({ type: 'hookRun', phase: 'started', hookId: 'h1', name: 'PreToolUse:Bash', event: 'PreToolUse' });
        await wait(20);
        emit({ type: 'hookRun', phase: 'response', hookId: 'h1', name: 'PreToolUse:Bash', event: 'PreToolUse', outcome: 'success', exitCode: 0 });
        emit({ type: 'hookRun', phase: 'started', hookId: 'h2', name: 'PostToolUse:Bash', event: 'PostToolUse' });
        emit({ type: 'hookRun', phase: 'response', hookId: 'h2', name: 'PostToolUse:Bash', event: 'PostToolUse', outcome: 'error', exitCode: 1 });
        emit({ type: 'hookRun', phase: 'started', hookId: 'h3', name: 'Stop', event: 'Stop' });
        out.text = 'hooks';
        await say(emit, out.text, out.uuid);
      } else if (text === 'compact-fail') {
        emit({ type: 'compaction', phase: 'start', trigger: 'auto' });
        await wait(350);
        emit({ type: 'compaction', phase: 'failed', trigger: 'auto', reason: '接続が切れました' });
        out.text = 'failed';
        await say(emit, out.text, out.uuid);
      } else if (text.startsWith("held:")) {
        // 偽の CLI が出す出来事をそのまま流し、履歴に積む
        const held = await runHeld({ id, cwd, mode, model, notes, prompt: text.slice(5), userText: [...notes, String(prompt ?? "")].join(""),
          record: (m) => push(s, m), emit, askPermission, signal, control, shellRuntime });
        return { sessionId: id };
      } else if (text.startsWith("steps:")) {
        // ツールの続き方（まとまり・入れ替わり・失敗・承認待ち）を画面で確かめるための台本
        // 委譲の子へは、依頼の後ろに Pleiad の指示（「---」の区切りの後ろ）が足されることがある。台本は区切りの前まで
        const rawFull = text.slice(6).trim();
        const cut = rawFull.indexOf("\n\n---\n");
        const raw = cut > 0 ? rawFull.slice(0, cut) : rawFull;
        const script = JSON.parse(raw.startsWith("@") ? (await import("node:fs")).readFileSync(raw.slice(1), "utf8") : raw);
        finalContextWindow = script.finalContextWindow !== false;
        let calls = [];
        for (const step of script.steps ?? []) {
          if (signal?.signal?.aborted) break;
          if (step.gate) {
            // 台本を止めて、テストがゲートを開くまで待つ（実時間でなく、テストが進みを決める）。中断されたら上の行で抜ける
            let onAbort;
            const aborted = new Promise((resolve) => {
              onAbort = () => resolve();
              if (signal?.signal?.aborted) resolve(); else signal?.signal?.addEventListener?.("abort", onAbort, { once: true });
            });
            await gateWait(step.gate, aborted);
            signal?.signal?.removeEventListener?.("abort", onAbort);
            continue;
          }
          // shell は pleiad_shell を本当に呼ぶ。limit（解ける時刻の Unix ミリ秒）は上限で、fail は失敗でターンを終える
          if (step.shell) { await runtimeReply(`shell:${JSON.stringify(step.shell)}`); continue; }
          if (step.fail) throw new Error(String(step.fail));
          if (step.limit) {
            emit({ type: 'turnResult', outcome: 'limited', resetsAt: step.limit, window: 'five_hour' });
            if (control) { control.handle = null; control.steer = null; control.steerConfirms = false; control.updateSecrets = null; }
            return { sessionId: id };
          }
          if (step.newMessage) {
            // Claude は本文の無い（ツールだけの）発言ごとに text.end を出す。履歴は連続するツールだけの発言を 1 つに合成するので、calls は続ける
            emit({ type: "text.end", uuid: crypto.randomUUID() });
            continue;
          }
          if (Number.isFinite(step.contextWindow)) {
            emit({ type: 'contextWindow', usedTokens: step.contextWindow, windowTokens: 200_000 });
            continue;
          }
          if (step.text != null) {
            const uuid = crypto.randomUUID();
            await say(emit, step.text, uuid);
            push(s, { uuid, role: "assistant", text: String(step.text), ...(calls.length ? { toolCalls: calls } : {}) });
            calls = [];
            continue;
          }
          const callId = crypto.randomUUID();
          emit({ type: "tool.start", id: callId, name: step.tool, input: step.input ?? {} });
          if (step.ask) {
            const answer = await askPermission({ toolName: step.tool, input: step.input ?? {}, sessionId: id, toolUseID: callId, title: null, signal: signal?.signal, canAlways: true, kind: "tool", questions: null,
              ...(step.computerApp ? { computerApp: step.computerApp } : {}) });
            if (!answer?.allow) {
              const denied = { text: "user denied", isError: true, truncated: false };
              emit({ type: "tool.result", id: callId, ...denied });
              calls.push({ id: callId, name: step.tool, input: step.input ?? {}, result: denied });
              continue;
            }
          }
          await wait(step.ms ?? 300);
          // images / computer は pleiad_computer の結果（tool.result の images と computer。docs/specs/desktop.md）。画面の確認用に台本から渡せる
          const result = { text: String(step.result ?? ""), isError: Boolean(step.error), truncated: false,
            ...(step.images ? { images: step.images } : {}), ...(step.computer ? { computer: step.computer } : {}) };
          emit({ type: "tool.result", id: callId, ...result });
          calls.push({ id: callId, name: step.tool, input: step.input ?? {}, result });
        }
        out.toolCalls = calls.length ? calls : null;
        out.text = "";
      } else if (text.startsWith("tool")) {
        const callId = crypto.randomUUID();
        emit({ type: "tool.start", id: callId, name: "fake_shell", input: { command: "echo hi" } });
        await wait(1);
        emit({ type: "tool.result", id: callId, text: "hi", isError: false, truncated: false });
        out.toolCalls = [{ id: callId, name: "fake_shell", input: { command: "echo hi" },
                           result: { text: "hi", isError: false, truncated: false } }];
        out.text = "ツールを呼んだ";
        await say(emit, out.text, out.uuid);
      } else if (text.startsWith("ask")) {
        if (/^ask-later(\s|$)/.test(text) && await sleepUnlessAborted(ASK_LATER_MS, signal?.signal)) {
          emit({ type: "turnResult", outcome: "aborted" });
          return { sessionId: id };
        }
        emit({ type: "activity", state: "waiting" });
        const answer = await askPermission({
          toolName: "fake_write",
          input: { path: "a.txt", content: "x" },
          sessionId: id,
          toolUseID: crypto.randomUUID(),
          title: null,
          signal: signal?.signal,
          canAlways: true,
          kind: "tool",
          questions: null,
        });
        out.text = answer?.allow ? `許可された${answer.always ? "（常に）" : ""}` : `拒否された: ${answer?.message ?? ""}`;
        await say(emit, out.text, out.uuid);
        if (text.startsWith("ask-slow")) {
          // 承認が済んだ後も走り続ける。「承認待ち」が解けたことを状態で測れるようにする
          await new Promise((resolve) => {
            if (signal?.signal?.aborted) return resolve();
            signal?.signal?.addEventListener?.("abort", () => resolve(), { once: true });
          });
          push(s, out);
          emit({ type: "turnResult", outcome: "aborted" });
          return { sessionId: id };
        }
      } else if (text.startsWith("outlives:")) {
        // ターンが終わっても残る承認（outlivesTurn）。{ open: { hold?, signal?, key? } }（target の既定は会話の id。key があればそれ） で待ちを出し（答えを待たずに進む。hold ならターンを中断まで走らせる、
        // signal ならターンの signal を渡す）、{ op: "update"|"settle"|"result", target, patch?, answer? } で target の会話が出した待ちを操る
        const spec = JSON.parse(text.slice("outlives:".length));
        if (spec.open) {
          outlivesWaits.set(spec.open.key ?? id, { handle: null, result: null });
          const entry = outlivesWaits.get(spec.open.key ?? id);
          emit({ type: "activity", state: "waiting" });
          const editable = spec.open.editable === true ? { editableField: "content", input: { content: "before edit" } } : { input: {} };
          askPermission({ toolName: "fake_handoff", ...editable, sessionId: id, toolUseID: crypto.randomUUID(), title: null, canAlways: false, kind: "tool", questions: null,
            outlivesTurn: true, onOpen: (handle) => { entry.handle = handle; }, ...(spec.open.signal ? { signal: signal?.signal } : {}) })
            .then((answer) => { entry.result = answer; });
          out.text = "待ちを出した";
          await say(emit, out.text, out.uuid);
          if (spec.open.hold) {
            await new Promise((resolve) => {
              if (signal?.signal?.aborted) return resolve();
              signal?.signal?.addEventListener?.("abort", () => resolve(), { once: true });
            });
            push(s, out);
            emit({ type: "turnResult", outcome: "aborted" });
            return { sessionId: id };
          }
        } else {
          const entry = outlivesWaits.get(spec.target);
          if (spec.op === "update") out.text = String(entry?.handle?.update(spec.patch));
          else if (spec.op === "settle") { entry?.handle?.settle(spec.answer); out.text = "settled"; }
          else out.text = JSON.stringify({ id: entry?.handle?.id ?? null, ids: entry?.handle?.ids ?? null, result: entry?.result ?? null });
          await say(emit, out.text, out.uuid);
        }
      } else if (text.startsWith("question")) {
        emit({ type: "activity", state: "waiting" });
        const answer = await askPermission({
          toolName: "AskUserQuestion",
          input: {},
          sessionId: id,
          toolUseID: crypto.randomUUID(),
          title: null,
          signal: signal?.signal,
          canAlways: false,
          kind: "question",
          questions: [{
            question: "どれにする？",
            header: "選択",
            multiSelect: false,
            options: [{ label: "A", description: "一つ目" }, { label: "B" }],
          }],
        });
        out.text = `回答: ${JSON.stringify(answer?.answers ?? {})}`;
        await say(emit, out.text, out.uuid);
      } else if (text === "deleted-natives") {
        out.text = JSON.stringify({ deleted: deletedNatives, live: [...sessions.keys()] });
        await say(emit, out.text, out.uuid);
      } else if (/(^|\n)whoami$/.test(text)) {   // 分岐した会話の最初のターンは履歴の引き継ぎ文の末尾に来る
        // id そのものは出さない。同じアカウントかどうかだけ分かる指紋
        out.text = account?.id ? `account:${crypto.createHash("sha256").update(account.id).digest("hex").slice(0, 12)}` : "account:none";
        await say(emit, out.text, out.uuid);
      } else if (/(^|\n)compact-window(?: base:\d+)?$/.test(text)) {   // 子にだけ渡る自動圧縮の窓。渡っていなければ none
        // base:N は Claude の新しい会話の最初の返答の usage（固定の部分）の代わり。新しい会話のときだけ出す
        const base = /compact-window base:(\d+)$/.exec(text);
        if (base && !sessionId) emit({ type: "contextBase", tokens: Number(base[1]) });
        out.text = `compactWindow:${autoCompactWindow ?? "none"}`;
        await say(emit, out.text, out.uuid);
      } else if (/^fail-auth(\s|$)/.test(text)) {
        const tool = /\btool\b/.test(text);
        if (tool) {
          const call = { id: crypto.randomUUID(), name: "Read", input: { file_path: "README.md" } };
          emit({ type: "tool.start", id: call.id, name: call.name, input: call.input });
          emit({ type: "tool.result", id: call.id, text: "ok", isError: false, truncated: false });
          out.toolCalls = [{ ...call, result: { text: "ok", isError: false, truncated: false } }];
        }
        authFailure = { pristine: !tool };
        throw new Error("Claude Code returned an error result: Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.");
      } else if (/^fail-api(\s|$)/.test(text)) {
        // API が断った合成の発言（Claude の `API Error: …` の assistant 行。text.end に apiError の印だけが付く）だけが流れて失敗する。
        // 仕事の成果は何も出ていないので、server は「仕事を始めた」に数えない（仕事前の失敗として別の委譲先へ任せ直せる）
        emit({ type: 'text.end', uuid: out.uuid, apiError: true });
        throw new Error('API Error: 500 fake upstream failure');
      } else if (/^fail(\s|$)/.test(text)) {
        throw new Error('fake: failure');
      } else if (/^bg(\s|$)/.test(text)) {
        if (await background(text, { s, out, emit, signal, control, runtimeReply })) return { sessionId: id };
      } else if (/^(?:bg-shell|active-shell)(\s|$)/.test(text)) {
        if (await hangingShell(text, { s, out, emit, signal, keys: [...new Set([hostSessionId, id].filter(Boolean))] })) return { sessionId: id };
      } else if (/^hook-follow(\s|$)/.test(text)) {
        const report = { uuid: crypto.randomUUID(), role: "assistant", text: text.replace(/^hook-follow\s*/, "") || "報告" };
        await say(emit, report.text, report.uuid);
        push(s, report);
        // Stop フックの続き。調べものだけをして一言書く（claude-normalize.mjs の stopHookFollowUps が印を付ける形）
        const calls = ["ToolSearch", "mcp__pleiad_context__load_skill"].map((name) => ({ id: crypto.randomUUID(), name, input: {}, result: { text: "ok", isError: false, truncated: false } }));
        for (const call of calls) {
          emit({ type: "tool.start", id: call.id, name: call.name, input: call.input });
          emit({ type: "tool.result", id: call.id, text: "ok", isError: false, truncated: false });
        }
        push(s, { role: "assistant", text: "", toolCalls: calls, stopHookFollowUp: true });
        const follow = { uuid: crypto.randomUUID(), role: "assistant", text: "ナレッジ化対象なし", stopHookFollowUp: true };
        await say(emit, follow.text, follow.uuid);
        push(s, follow);
      } else if (/^history-ioerr(\s|$)/.test(text)) {
        const [, count, body] = /^history-ioerr\s+(\d+)\s*([\s\S]*)$/.exec(text) ?? [];
        out.text = body || "報告";
        await say(emit, out.text, out.uuid);
        s.historyFailures = Number(count ?? 0);
      } else if (text.startsWith("retry-wait ")) {
        const [, kind, secs, gate, rest] = /^retry-wait (limit|error) (\d+|none) gate:([\w.-]+)\s*([\s\S]*)$/.exec(text) ?? [];
        if (!gate) throw new Error(`fake: bad retry-wait: ${text}`);
        emit({ type: "activity", state: "retrying", retry: { attempt: 1, next: secs === "none" ? null : Date.now() + Number(secs) * 1000,
          message: kind === "limit" ? "Rate limit exceeded" : "Provider is overloaded", reason: null, limit: kind === "limit" } });
        const aborted = new Promise((resolve) => {
          if (signal?.signal?.aborted) resolve(); else signal?.signal?.addEventListener?.("abort", () => resolve(), { once: true });
        });
        await gateWait(gate, aborted);
        if (signal?.signal?.aborted) { emit({ type: "turnResult", outcome: "aborted" }); return { sessionId: id }; }
        emit({ type: "activity", state: "running" });
        out.text = rest || "retried";
        await say(emit, out.text, out.uuid);
      } else if (/^term(\s|$)/.test(text)) {
        // "term account:<id> ..." は、登録した接続先（Codex の接続先）の端末として server へ渡す
        const account = /^term\s+account:(\S+)/.exec(text)?.[1] ?? null;
        out.text = text.replace(/^term\s*(account:\S+\s*)?/, "") || "端末を残した";
        await say(emit, out.text, out.uuid);
        // Codex と同じく、端末はターンが終わっても残る。server へはターンの外の background で渡す
        const key = hostSessionId ?? id;
        const list = [...(terminals.get(key) ?? []), { id: `fake-term-${crypto.randomUUID().slice(0, 8)}`, kind: "terminal", label: "npm run dev" }];
        emit({ type: "tool.start", id: list.at(-1).id, name: "commandExecution", input: { command: list.at(-1).label, cwd }, startedAt: Date.now() });
        terminals.set(key, list);
        host?.background(key, list, account ? { account: { id: account, dir: `fake-${account}` } } : undefined);
      } else {
        out.text = text.startsWith("echo:") ? text.slice(5).trim() : text;
        await say(emit, out.text, out.uuid);
      }
    } catch (err) {
      emit({ type: "turnResult", outcome: "error", error: String(err?.message ?? err), ...(authFailure ? { kind: "auth", pristine: authFailure.pristine } : modelFailure ? { kind: "model", pristine: true } : {}) });
      if (authFailure && out.toolCalls) push(s, out);
      throw err;
    } finally {
      if (control) { control.handle = null; control.steer = null; control.steerConfirms = false; control.updateSecrets = null; }
    }

    if (out.text || out.toolCalls) push(s, out);
    if (finalContextWindow) emit({ type: 'contextWindow', usedTokens: s.contextTokens ?? 164_000, windowTokens: 200_000 });
    if (FAKE_USAGE) emit({ type: "usage", inputTokens: 1000, outputTokens: 200, cachedTokens: 900, costUsd: 0 });
    emit({ type: "turnResult", outcome: "ok", turns: 1, costUsd: 0 });
    return { sessionId: id };
  },

  // 付け直し（無停止の更新 2b-4・2b-5。docs/specs/host.md）。記録の 1 行は fake の出来事そのもの（1 行 1 JSON）。
  // 印から ack までは再生、続きは普通に流す（core/adopt.mjs の replayRecord）。返答は履歴に積む。保持役の子（台本 "held:"）なら、承認の答え・途中送信・中断を
  // 偽の CLI へ返し、承認待ちは記録から出し直す（fake-held.mjs の driveHeld）。札（backendCard）は持たない: 台本の位置は CLI のプロセスと記録が持つ
  async adoptTurn({ sessionId, cwd, source, emit, askPermission, signal, control }) {
    const s = ensure(sessionId, cwd);
    await driveHeld({ source, record: (m) => push(s, m), emit, askPermission, signal, control, sessionId, recordUser: true });
    return { sessionId };
  },

  attachHost(h) { host = h; },

  // 保持役が裏の端末を引き継げるか（Codex は接続先ごと）。FAKE_HOLDS_ACCOUNT に書いた接続先の端末だけ保持役に載る
  holdsBackground({ account = null } = {}) { return Boolean(process.env.FAKE_HOLDS_ACCOUNT) && account?.id === process.env.FAKE_HOLDS_ACCOUNT; },

  // 台本 "bg-shell" の裏のコマンドと、台本 "term" の端末だけを止められる。ほかは止められない（サブエージェントなど）
  async stopBackground(sessionId, taskId) {
    const stop = shells.get(sessionId)?.get(taskId);
    if (stop) { stop(); return { stopped: true }; }
    const list = terminals.get(sessionId) ?? [];
    if (list.some((x) => x.id === taskId)) {
      const rest = list.filter((x) => x.id !== taskId);
      if (rest.length) terminals.set(sessionId, rest); else terminals.delete(sessionId);
      host?.event?.(sessionId, { type: "task.command", id: taskId, state: "stopped" });
      host?.background(sessionId, rest);
      return { stopped: true };
    }
    throw new Error("fake: このタスクは止められません");
  },

  // FAKE_LIVE=off のときはメソッドごと無い（契約: liveMode が対応でないのに口だけあると、できないのにできるように見える）
  ...(process.env.FAKE_LIVE === 'off' ? {} : {
    async setModelLive(handle, model) {
      if (!handle) return false;
      handle.model = model;
      return true;
    },

    async setModeLive(handle, mode) {
      if (!handle) return false;
      handle.mode = mode;
      return true;
    },

    async setEffortLive(handle, effort) {
      if (!handle) return false;
      handle.effort = effort;
      return true;
    },
  }),

  nativeListReliable: true,
  async listSessions({ limit = 100 } = {}) {
    if (process.env.PLEIAD_FAKE_LIST_GATE) await gateWait(process.env.PLEIAD_FAKE_LIST_GATE);
    return [...sessions.values()]
      .sort((a, b) => b.lastModified - a.lastModified)
      .slice(0, limit)
      .map((s) => ({
        sessionId: s.sessionId, title: s.title, cwd: s.cwd,
        createdAt: s.createdAt, lastModified: s.lastModified, tag: s.tag,
      }));
  },

  async getSession(sessionId) {
    const s = sessions.get(sessionId);
    if (!s) return null;
    return {
      sessionId: s.sessionId, title: s.title, cwd: s.cwd,
      createdAt: s.createdAt, lastModified: s.lastModified, tag: s.tag,
    };
  },

  async getMessages(sessionId) {
    const s = sessions.get(sessionId);
    if (s?.historyFailures > 0) {
      s.historyFailures--;
      throw new Error("codex -32603: failed to list thread history: thread-store internal error: failed to access thread history: error returned from database: (code: 1546) disk I/O error");
    }
    const rows = (s?.messages ?? []).map((m) => ({ ...m }));
    return s?.switches?.length ? classifySystemMessages(rows, { modelSwitches: s.switches }) : rows;
  },

  async setTitle(sessionId, title) {
    ensure(sessionId).title = title;
  },

  // 隠れた会話の片付け（core/conversations.mjs の deleteHiddenConversation）。Claude の deleteSession と同じく会話を消す
  async deleteSession(sessionId) {
    deletedNatives.push(sessionId);
    sessions.delete(sessionId);
  },

  async setTag(sessionId, tag) {
    ensure(sessionId).tag = tag || null;
  },

  // 今すぐ切る形の巻き戻し（FAKE_REWIND=thread。Codex の thread/revert と同じ）
  async rewind(sessionId, { beforeMessageId } = {}) {
    const s = sessions.get(sessionId);
    const at = s?.messages.findIndex(m => m.uuid === beforeMessageId) ?? -1;
    if (at < 0) throw new Error('fake: rewind target not found');
    s.messages.length = at;
    return { sessionId, via: 'revert' };
  },

  async fork(sessionId, { upToMessageId, title } = {}) {
    const src = sessions.get(sessionId);
    const child = `fake-${crypto.randomUUID()}`;
    const s = ensure(child, src?.cwd ?? null);
    s.title = title ?? (src?.title ? `${src.title} (fork)` : null);
    const cut = upToMessageId ? src?.messages.findIndex((m) => m.uuid === upToMessageId) : -1;
    s.messages = (src?.messages ?? []).slice(0, cut >= 0 ? cut + 1 : undefined).map((m) => ({ ...m }));
    return { sessionId: child };
  },

  // 前のターンの分も含めて全部返す（Claude の listSubagents と同じ）。並びは作った順の逆。
  // Claude も readdir の順で、起動順とは限らない。順番で見出しを当てると外れる形をテストで踏む
  async listSubagents(sessionId) {
    return subagentsOf(sessionId).map((a) => a.id).reverse();
  },
  async getSubagentMessages(sessionId, agentId) {
    return (subagentsOf(sessionId).find((a) => a.id === agentId)?.messages ?? []).map((m) => ({ ...m }));
  },
  async getSubagentState(sessionId, agentId) {
    const a = subagentsOf(sessionId).find((x) => x.id === agentId);
    return a?.status ? { status: a.status, startedAt: a.startedAt ?? null, endedAt: a.endedAt ?? null } : null;
  },
  async getSubagentOrigin(sessionId, agentId) {
    return subagentsOf(sessionId).find((a) => a.id === agentId)?.toolUseId ?? null;
  },

  async suggestTitle({ transcript }) {
    // LLM は呼ばない。冒頭の一行を切って返すだけ（整形規則は server 側で効く）
    return String(transcript ?? "").split("\n").find((l) => l.trim())?.slice(0, 20) ?? "無題";
  },

  // 次の発言の候補（core/prompt-suggestions.mjs）。LLM は呼ばない。要約の最後の返答（[agent]）の中の「suggest:<文>」（行末まで）を候補にする。無ければ候補なし
  async suggestNext({ prompt }) {
    const last = String(prompt ?? "").split("[agent]\n").at(-1).split("</conversation>")[0];
    const text = /suggest:([^\n]*)/.exec(last)?.[1]?.trim();
    return JSON.stringify({ suggestion: text || null });
  },

  // 内部呼出し（Issue #180。host.internalCall → backend.internalTurn）。LLM は呼ばず、台本の印だけ返す:
  //   [agent] の返答の中の「suggest:<文>」→ 次の発言の候補の JSON / 「title:<文>」→ 題名 / 無ければ最後の返答の先頭行
  // usage は固定の小さい値を返す（記録の形の確認用。量に意味はない）
  // 題の指示（server が await して internalTurn へ渡す。Issue #180）。試験では解決済みかを見分けられる文にする
  async titlePrompt(locale) { return locale === 'en' ? 'Resolved title instruction' : '解決済みの題の指示'; },

  async internalTurn({ kind, prompt, signal, schema }) {
    if (signal?.aborted) return { text: "", usage: null, aborted: true };
    const p = String(prompt ?? "");
    if (process.env.FAKE_INTERNAL_LOG) {
      try { fs.appendFileSync(process.env.FAKE_INTERNAL_LOG, JSON.stringify({ kind, prompt: p, schema: Boolean(schema) }) + "\n"); } catch { /* 試験用の記録. 書けなくても本処理は続ける */ }
    }
    // 使用量の台本（PLEIAD_FAKE_USAGE=1）は通常会話と同じ固定値。無ければ小さい既定値（記録の形の確認用）
    const usage = FAKE_USAGE ? { inputTokens: 1000, outputTokens: 200, cachedTokens: 900 } : { inputTokens: 120, outputTokens: 8, cachedTokens: 0 };
    if (kind === 'threadCwd') return { text: process.env.FAKE_THREAD_CWD || 'DEFAULT', usage };
    if (kind === 'summary') {
      return { text: JSON.stringify({ decisions: [], todos: [], topics: [{ text: p.split('Transcript:').at(-1).trim().split('\n')[0], cites: ['r1'] }] }), usage };
    }
    // 題（kind: 'title'）: 指示の後ろの会話の見出し（依頼:/Request:）をそのまま返す
    if (kind === 'title') {
      const gist = p.split('\n\n').slice(1).join('\n\n');
      // 「preface-title:<題>」を含む会話は、モデルが前置きの行を先に書く形（本当の題は 2 行目）で返す
      const prefaced = /preface-title:([^\n]*)/.exec(gist)?.[1]?.trim();
      if (prefaced) return { text: `作業内容を表すタイトル（20文字以内）として、次の1行を返します\n${prefaced}`, usage };
      return { text: gist.split('\n').find((line) => line.trim())?.trim().slice(0, 120) ?? '', usage };
    }
    // 心拍の安いモデル（<pleiad-pulse>）は runTurn と同じ台本（PLEIAD_FAKE_PULSE）
    if (p.startsWith('<pleiad-pulse>')) return { text: nextPulseAnswer(), usage };
    // 夜の整理（<pleiad-memory-learn>）: runTurn と同じく、人の「覚えて:」だけを候補にする
    if (p.startsWith('<pleiad-memory-learn>')) {
      const line = p.split('\n').find((part) => part.startsWith('Human statements: '));
      const statements = JSON.parse(line?.slice('Human statements: '.length) ?? '[]');
      return { text: JSON.stringify({ memories: statements.flatMap((item) => {
        const match = /^覚えて[:：]\s*(.{8,300})/u.exec(item.text.trim());
        const learned = match?.[1] ?? item.aiContext?.text;
        const layer = item.botId ?? item.botIds?.[0];   // 記憶の層は bot ごとだけ。発言を受けた bot の層へ
        return learned && layer ? [{ action: 'add', layer, text: learned, sourceIndexes: [item.index] }] : [];
      }) }), usage };
    }
    // 記憶の見直し（<pleiad-memory-review>）: 本文の言葉だけで決める固定の台本（済み・終わった → 期限つき / この作業場所・このプロジェクト → 場面のふるまい /
    // 置き場所・にある → 事実と置き場所 / 仕様 → 仕様の 1 行（fact）/ それ以外 → いつものふるまい）。本文に「判断不能」とあれば答えを返さない（ラベルなしのままになる）
    if (p.startsWith('<pleiad-memory-review>')) {
      const line = p.split('\n').find((part) => part.startsWith('Memories: '));
      const memories = JSON.parse(line?.slice('Memories: '.length) ?? '[]');
      return { text: JSON.stringify({ items: memories.flatMap((item) => {
        const body = String(item.body ?? '');
        if (body.includes('判断不能')) return [];
        if (/済み|終わった/.test(body)) return [{ id: item.id, use: 'dated', org: 'bot', expires: '2099-12-31', reason: 'dated' }];
        if (/この作業場所|このプロジェクト/.test(body)) return [{ id: item.id, use: 'scene', org: 'bot', scene: 'このプロジェクトの作業', reason: 'scene' }];
        if (/置き場所|にある/.test(body)) return [{ id: item.id, use: 'fact', org: 'bot', reason: 'fact' }];
        if (/仕様/.test(body)) return [{ id: item.id, use: 'fact', org: 'bot', spec: true, reason: 'spec' }];
        return [{ id: item.id, use: 'rule', org: 'human', reason: 'rule' }];
      }) }), usage };
    }
    // 静かなスレッドの要約（<pleiad-memory-episode>）: 最初の人の発言を要約にし、覚えて: を候補にする
    if (p.startsWith('<pleiad-memory-episode>')) {
      const line = p.split('\n').find((part) => part.startsWith('Posts: '));
      const posts = JSON.parse(line?.slice('Posts: '.length) ?? '[]');
      const human = posts.filter((post) => post.from === 'human');
      const layer = p.match(/layer":"([^"]+)/)?.[1];
      const memories = human.flatMap((post) => {
        const match = /^覚えて[:：]\s*(.{8,300})/u.exec(String(post.text ?? '').trim());
        return match && layer ? [{ action: 'add', layer, text: match[1], sourceIndexes: [post.humanIndex] }] : [];
      }).filter((m) => m.sourceIndexes[0] >= 0);
      const summary = String(human[0]?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
      return { text: JSON.stringify({ summary, memories }), usage };
    }
    const last = p.split("[agent]\n").at(-1).split("</conversation>")[0];
    const suggest = /suggest:([^\n]*)/.exec(last)?.[1]?.trim();
    if (/suggest:/.test(last)) {
      const action = prompt.includes('with "suggestion" and "action"') ? /action:([^\n]*)/.exec(last)?.[1]?.trim() : undefined;
      return { text: JSON.stringify({ suggestion: suggest || null, action }), usage };
    }
    const title = /title:([^\n]*)/.exec(last)?.[1]?.trim();
    if (title) return { text: title, usage };
    return { text: last.split("\n").find((l) => l.trim())?.slice(0, 60) ?? "", usage };
  },

  // 使っている CLI の在り処と版（設定の行の名前の下。Claude の cliInfo と同じ形）。fake は CLI を持たないので、このファイル
  async cliInfo() {
    return { path: fileURLToPath(import.meta.url), version: "0.0.0-fake" };
  },

  auth: {
    async status() {
      if (auth.pending) return { loggedIn: false, pending: true };
      // 審査モード（審査員が使う審査用のホスト）では、ホストの PC でのログインが無いので、最初からログイン済みとして扱う（送信を止めない）。ふつうのホストは変えない
      if (isReviewMode()) return { loggedIn: true, account: auth.account || "reviewer", detail: "テスト用のダミー" };
      return { loggedIn: auth.loggedIn, account: auth.account, detail: "テスト用のダミー" };
    },
    async login({ emit }) {
      emit?.({ type: "auth", backend: "fake", phase: "url", url: "https://example.invalid/login" });
      const ms = Number(process.env.PLEIAD_FAKE_LOGIN_MS) || 0;
      if (ms > 0) {
        const cancelled = await new Promise((resolve) => {
          const timer = setTimeout(() => resolve(false), ms);
          auth.pending = () => { clearTimeout(timer); resolve(true); };
        });
        auth.pending = null;
        if (cancelled) throw Object.assign(new Error("fake: login cancelled"), { code: "CANCELLED" });
      }
      const fail = process.env.PLEIAD_FAKE_LOGIN_FAIL;
      if (fail) {
        const code = fail === "timeout" ? "TIMEOUT" : undefined;
        const message = code ? "fake: login timed out" : fail;
        emit?.({ type: "auth", backend: "fake", phase: "error", code, message });
        throw Object.assign(new Error(message), code ? { code } : {});
      }
      auth.loggedIn = true;
      auth.account = "tester";
      emit?.({ type: "auth", backend: "fake", phase: "done", message: "ログインした" });
    },
    async cancel() {
      if (!auth.pending) return { cancelled: false };
      auth.pending();
      return { cancelled: true };
    },
    async logout() {
      auth.loggedIn = false;
      auth.account = null;
    },
  },
};

// PLEIAD_FAKE_STATE_DIR=<ディレクトリ>: 会話を <dir>/sessions.json に控え、サーバーを起こし直した後も履歴と続きが出る
// （実機の codex・opencode などと同じ。全エージェント共通の「再起動の後の続き」の試験用: tests/lib/backend-common.mjs の checkResume）。指定が無ければメモリだけ
const STATE_FILE = process.env.PLEIAD_FAKE_STATE_DIR ? path.join(process.env.PLEIAD_FAKE_STATE_DIR, "sessions.json") : null;
if (STATE_FILE) {
  try { for (const saved of JSON.parse(fs.readFileSync(STATE_FILE, "utf8"))) sessions.set(saved.sessionId, saved); } catch { /* 初回は控えが無い */ }
  const save = () => {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify([...sessions.values()]));
  };
  for (const method of ["runTurn", "setTitle", "setTag", "fork", "rewind", "deleteSession"]) {
    const original = backend[method];
    if (typeof original !== "function") continue;
    backend[method] = async function (...args) {
      try { return await original.apply(this, args); } finally { save(); }
    };
  }
}

/** テストから状態を消したいとき用。サーバ側からは使わない。 */
export function reset() {
  sessions.clear();
  auth.loggedIn = false;
  auth.account = null;
  auth.pending = null;
}
