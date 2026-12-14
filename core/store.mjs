// バックエンドが持たない差分を持つ sidecar ストア。**全バックエンド横断のインデックス**でもある。
// 置き場は SQLite（pleiad.db。形式 1 では sessions.json。の索引の正本の置き場が変わっただけで、考え方は ）。
//
// v1 では正本を全部 ~/.claude（SDK ネイティブ）に置いていたが、
// codex には等価物が無い（docs/specs/host.md で改訂）。
//
//   backend        … このセッションを回すバックエンドの id。これが無いと誰に聞けばよいか分からない
//   title / status … バックエンドがネイティブに持てるなら**そちらが正本**、持てないならここが正本。
//                    書くときは常に両方へ書く（capabilities.title / .tag で読み分ける）
//   cwd / createdAt / lastModified … ネイティブ優先、無ければここ
//   statusChangedAt … tag がいつ変わったか（lastModified はセッション全体の mtime で代用不可）
//   history         … いつ・誰が・何を・なぜ変えたか
//   parent          … fork 元。Claude の forkSession は transcript 内の親子は保つが listSessions に出ない
//   ungrouped       … 人が「グループから外した／解除した」と決めた印。グループは親子と状態から自動で決まるので、
//                     外したことだけを覚える（docs/design-system.md §4.1）
//   mode / model    … 承認モードとモデルの記憶（人間だけが変えられる）
//   readAt          … 確認済みの完了時刻（completedAt のうち人が見たもの）。ホストに 1 つで、どの端末・窓から見ても同じ
//                     （markRead。大きい方だけを採り、completedAt を超えない。docs/design.md「完了・未確認」）
//   routing         … 委譲の子の会話が、どう選ばれたか（pleiad_delegate の返り値の routing と同じ形。core/delegation-routing.mjs）
//   interrupted     … 中断したまま次のターンが始まっていない印 { at, reason }（reason: user|update|quit|hostAway|restart|hostRemoved）。
//                     ターンが中断で終わったら書き、次のターンの開始で null にする（core/server.mjs。docs/design.md「中断と再開」）
//   stops           … 中断（と再起動）で Pleiad が止めたもののうち、まだエージェントに伝えていないもの
//                     { tasks: [{ key, taskId, title, status, unread, restart? }], background: [{ key, id, kind, label }],
//                       approvals: [{ key, tool, target }], waits: [{ key, tool, target }], dropped, reason }。次のターンで 1 回だけ伝え、渡った分を消す（addStops / takeStops。
//                     docs/design.md「中断と再開」）。waits はターンの外の待ち（Chrome の接続・ログイン）を再起動で取り下げたもの
//   turnStartedAt   … 走っているターンの開始時刻。終わりで片付ける。起動時に残っていれば、落ちて終わりが記録されなかったターン（restart）
//   compacting      … 走っている圧縮のターン { trigger, at }。終わりで片付ける。起動時に残っていれば、落ちて終わらなかった圧縮
//                     （新しいサーバーが中断として残し、もう一度頼む）
//   agentLocale     … 会話の言語（ja|en）。エージェントに渡す文（指示・ツールの説明・通知）の言語。会話を始めたときに
//                     画面の言語で決め、以後は変えない（core/server.mjs。docs/design.md「多言語対応」）
import fs from "node:fs/promises";
import path from "node:path";
import { dataDir as defaultDataDir } from "./paths.cjs";
import { isDeepStrictEqual } from "node:util";
import { t } from "./i18n.mjs";
import { assertNotGuarded } from "./test-guard.mjs";
import { openData } from "./data-schema.mjs";
import { sessionTable, transaction, waitingCardTable, ON_DEMAND_FIELD } from "./db.mjs";
import { COMPUTER_APP_LIMIT, computerAppRow, computerUsePrefs } from "../web/computer-prefs.mjs";
import { BROWSER_SITE_LIMIT } from "../web/operation-access.mjs";
import { FIELD_KEYS, HOST, PER_BACKEND_KEYS, importTop, scoped, withScopedValue, withoutScopedValue } from "./settings-scope.mjs";
import { PERSONAL_WORKSPACE_KEY } from "./plus/workspace-selection.mjs";

const DIR = defaultDataDir();
const PREFS = path.join(DIR, "prefs.json");
const STATUSES = path.join(DIR, "statuses.json");
const STATUS_WORKSPACES = path.join(DIR, "statuses.workspaces.json");

// sidecar が持つメタ情報のうち、外から丸ごと上書きしてよいもの。
// history / parent / mode / model は専用の口があるので、ここには入れない。
const META_KEYS = new Set(["backend", "title", "status", "cwd", "createdAt", "lastModified", "completedAt", "unsent", "interrupted", "turnStartedAt", "compacting", "taskLinkFailed"]);

/** 壊れた JSON のファイル（中身が JSON のオブジェクトでない）の誤りの code。読めない（I/O の失敗）と分ける */
export const BROKEN_JSON = "BROKEN_JSON";
/** 壊れたファイルの控え（<名前>.broken-<時刻>.json）を残す数（context-agents.json・context-mcp-was.json と同じ 5） */
const MAX_BROKEN = 5;

/**
 * 設定など、上限が決まっている小さな JSON ファイル（prefs.json・statuses.json）。読みは一度きりでキャッシュ、
 * 書きは一時ファイルへ書いてから置き換える（書き込み中に落ちても既存を壊さない）。
 * 無いときは空から始める。壊れている・オブジェクトでないときは、読みは whileUnreadable()（既定は空）を返し、
 * 書くときに同じフォルダーの <名前>.broken-<時刻>.json へ移して残してから書く（人のデータを黙って捨てない。context-mcp-was.json と同じ決まり）。
 * I/O で読めない（EBUSY・EPERM・EISDIR など）ときは上書きしない（読めなかった中身を空から書き直して消さないため）。
 * 件数・会話の長さで増える記録をここへ置かない（SQLite の行へ）。
 */
function jsonFile(file, { whileUnreadable = () => ({}) } = {}) {
  let cache = null;
  const name = path.basename(file);
  const base = path.basename(file, ".json");
  const load = async () => {
    const text = await fs.readFile(file, "utf8");
    let v;
    try { v = JSON.parse(text); } catch (cause) { throw Object.assign(new Error(`${name} is broken`), { code: BROKEN_JSON, cause }); }
    if (!(v && typeof v === "object" && !Array.isArray(v))) throw Object.assign(new Error(`${name} is not an object`), { code: BROKEN_JSON });
    return v;
  };
  /** 壊れたファイルを同じフォルダーの <名前>.broken-<時刻>.json へ移す（中身は読まずに名前だけ変える）。古い控えは MAX_BROKEN 個まで */
  const moveAside = async () => {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    let moved = null;
    for (let i = 0; !moved; i++) {
      const candidate = `${base}.broken-${stamp}${i ? `-${i}` : ""}.json`;
      if (await fs.stat(path.join(DIR, candidate)).then(() => true, () => false)) continue;
      await fs.rename(file, path.join(DIR, candidate));
      moved = candidate;
    }
    const backups = [];
    for (const f of await fs.readdir(DIR).catch(() => [])) {
      if (f === moved || !f.startsWith(`${base}.broken-`) || !f.endsWith(".json")) continue;
      const st = await fs.stat(path.join(DIR, f)).catch(() => null);
      if (st?.isFile()) backups.push({ f, at: st.mtimeMs });
    }
    backups.sort((a, b) => b.at - a.at || b.f.localeCompare(a.f));
    for (const { f } of backups.slice(MAX_BROKEN - 1)) await fs.rm(path.join(DIR, f), { force: true }).catch(() => {});
    return moved;
  };
  return {
    // strict: 無いファイルだけを空として扱い、壊れている（code: BROKEN_JSON）・I/O で読めないときは投げる（cache は埋めない）
    async read({ strict = false } = {}) {
      if (cache) return cache;
      try {
        cache = await load();
      } catch (e) {
        if (e?.code !== "ENOENT") {
          if (strict) throw e;
          return whileUnreadable();
        }
        cache = {};
      }
      return cache;
    },
    async write(next) {
      assertNotGuarded(DIR, 'write settings in');
      await fs.mkdir(DIR, { recursive: true });
      // 読めていないファイルの上に書く前に: 壊れていれば控えへ移す（移せなければ投げて書かない）。
      // I/O で読めない・あとから読めるようになったものは、読めていない中身から組んだ値で上書きしないよう投げる
      if (!cache) {
        const state = await load().then(() => "readable", (e) => (e?.code === "ENOENT" ? "missing" : e?.code === BROKEN_JSON ? "broken" : e));
        if (state === "broken") console.warn(`  ${t("data.jsonBrokenMoved", { file: name, backup: await moveAside() })}`);
        else if (state === "readable") throw new Error(`${name} became readable; read it again before writing`);
        else if (state !== "missing") throw state;
      }
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(next, null, 2), "utf8");
      await fs.rename(tmp, file);
      cache = next;
    },
  };
}

// prefs.json が読めない間に設定を読む口（getPrefs など）が返す値。今までの利用者の始まりのモード（core/server.mjs が起動で入れる）
let heldPrefs = {};
const prefs = jsonFile(PREFS, { whileUnreadable: () => structuredClone(heldPrefs) });
const statuses = jsonFile(STATUSES);
const statusWorkspaces = jsonFile(STATUS_WORKSPACES);

/**
 * prefs.json が I/O で読めない（壊れているのでもない）間、設定を読む口が空の代わりに返す値を決める。読めない間は書かない
 * （上書きしない）ので、移行が始まりのモードを書き残せない。その間も今までの利用者が前の版の始まりのモードで始まるように、
 * 起動が { backends: { [エージェント]: { mode } } } を入れる。読めるようになれば（cache が埋まれば）使わない
 */
export function holdPrefsWhileUnreadable(value) {
  heldPrefs = value && typeof value === "object" && !Array.isArray(value) ? structuredClone(value) : {};
}

// ---- 会話の記録（SQLite。sessions / session_fields。core/db.mjs） ---------------------------------------
// 読みは最初の 1 回で全部をメモリへ組み、以後はメモリが答える。書きは変えた項目の行だけを、その場で書く
// （変更のたびに全体を書き直していた sessions.json と違い、会話の数・大きさに 1 回の重さが比例しない）。
// **DB を先に書き、書けたらメモリへ反映する。** 書けなければ例外を返し、メモリは書く前のまま。公開関数はどれも同じ。
// 置き場は 1 つのプロセスだけが持つ（core/data-lock.mjs）ので、メモリの記録（cache）と DB は食い違わない。
// cache にある会話は、DB に行がある会話に限る。
// 例外は ON_DEMAND_FIELD（compactions）。大きいので cache に載せず、DB だけが持つ（読むのは getCompactions）。
let handle = null;
let table = null;
let cards = null;
let cache = null;
const sessionListeners = new Set();

export function onSessionSaved(listener) {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
}

function sessionSaved(id, entry, patch) {
  for (const listener of sessionListeners) listener(id, entry, patch);
}

function open() {
  if (!handle) {
    handle = openData(DIR);
    table = sessionTable(handle.db);
    cards = waitingCardTable(handle.db);
  }
}
const load = async () => {
  if (!cache) {
    open();
    cache = table.loadAll({ without: ON_DEMAND_FIELD });
    // 記録を置き換えて、どの会話からも参照されなくなった contextSession の項目の写しを、起動のたびに片付ける
    try { table.sweepEntries(); } catch (e) { console.error("session store sweep failed:", e?.code ?? e?.message ?? e); }
  }
  return cache;
};

/** 別の手段で消された会話を、更新で欠けた形のまま作り直さないための印 */
class GoneError extends Error {}

/**
 * changes: [[sessionId, patch]]。patch は { 項目: 新しい値 }（undefined の項目は消す）。全部を 1 つのトランザクションで DB に書き、
 * 書けたらメモリへ反映する。書けなければ投げて、メモリは変えない。メモリに無い会話は新しい会話で、全項目を書いて行を作る。
 * メモリにある会話の行が DB に無いとき（別の手段で消された）は、更新で作り直さず、その会話をメモリから外して投げる。
 * 反映したあとの記録（メモリの実体）を、changes の順に返す
 */
function save(changes) {
  const plans = changes.map(([id, patch]) => {
    const live = Object.hasOwn(cache, id) ? cache[id] : undefined;
    return { id, patch, live, merged: live ? null : Object.fromEntries(Object.entries({ history: [], ...patch }).filter(([, v]) => v !== undefined)) };
  });
  try {
    transaction(handle.db, () => {
      for (const p of plans) {
        if (!p.live) table.writeAll(p.id, p.merged);
        else if (!table.write(p.id, { ...p.live, ...p.patch }, Object.keys(p.patch))) throw new GoneError(p.id);
      }
    });
  } catch (e) {
    if (e instanceof GoneError) {
      delete cache[e.message];
      sessionSaved(e.message);
      throw new Error(`The conversation was removed from the data store by something else, so it was not written: ${e.message}`);
    }
    throw e;
  }
  const saved = plans.map(p => {
    if (!p.live) { delete p.merged[ON_DEMAND_FIELD]; return (cache[p.id] = p.merged); }
    for (const [key, value] of Object.entries(p.patch)) {
      if (key === ON_DEMAND_FIELD) continue;   // DB に書いた分だけ。cache には載せない
      if (value === undefined) delete p.live[key]; else p.live[key] = value;
    }
    return p.live;
  });
  plans.forEach((p, i) => sessionSaved(p.id, saved[i], p.live ? p.patch : null));
  return saved;
}
const saveOne = (id, patch) => save([[id, patch]])[0];

/** デスクトップの終了で呼ぶ。WAL を本体へ戻す（書き込みはその場で済んでいる） */
export function flushNow() {
  if (!handle) return;
  try { handle.db.exec("PRAGMA wal_checkpoint(PASSIVE)"); } catch { /* 次の起動が回復する */ }
}
/** DB の接続とロックを離す（データ置き場を消す前。テストの後片付け用）。以後に呼べば開き直す */
export function closeStore() {
  handle?.release();
  handle = null; table = null; cards = null; cache = null;
}

// ---- 承認・質問のカード（runtime.waiting の控え） ----------------------------
// カードの一覧は、起動でこの行から拾う（答えを待つ約束は保持役の子の控えから作り直す）。
// 書きは同期（node:sqlite）。store の直列化の外で 1 行ずつ書くが、transaction の中には割り込まない
/** 起動で拾うカードの行（出した順） */
export function loadWaitingCards() {
  open();
  return cards.load();
}
/** 1 枚を置く（同じ id は置き換える） */
export function putWaitingCard(card) {
  open();
  cards.put(card);
}
/** 決着したカードの行を消す */
export function removeWaitingCards(ids) {
  open();
  cards.remove(ids);
}

// 書き込みを直列化する。人間と AI が同時に触っても read-modify-write が交錯しない
let chain = Promise.resolve();

function exclusive(work) {
  const next = chain.then(work, work);
  chain = next.then(() => {}, () => {});
  return next;
}

// ---- 全体の既定 ------------------------------------------------------------
// セッション個別の設定とは別に、「次に新しく始めるときの既定」を覚える。
// 一度 auto を選んだ人に毎回選び直させない。

// 前の版にあって無くした設定（linkOpen は内蔵ブラウザーと一緒に無くした）。読むときは見せず、次に setPref で書くときに落とす
const RETIRED_PREFS = ["linkOpen"];

/** 既定値。ユーザーが一度も選んでいなければこれが使われる。 */
export async function getPrefs({ strict = false } = {}) {
  const all = { ...(await prefs.read({ strict })) };
  for (const key of RETIRED_PREFS) delete all[key];
  return all;
}

/**
 * 頂（prefs の直下。この PC で効いている値）の key を書いた写しを返し、範囲の層（scopes）へ取り込む（core/settings-scope.mjs の importTop）。
 * pin を付けると、アカウントと同じ値でもこの PC の層に置く（人がこの PC で選んだ印）
 */
function withTopValue(read, key, value, backendId, { pin = true } = {}) {
  const all = { ...read };
  for (const retired of RETIRED_PREFS) delete all[retired];
  if (value === null || value === undefined) delete all[key];
  else all[key] = value;
  // account はエージェントごとの新しい会話の既定のアカウント
  if (backendId && PER_BACKEND_KEYS.includes(key)) {
    const previous = all.backends ? all.backends[backendId] : { mode: all.mode, model: all.model };
    all.backends = { ...all.backends, [backendId]: { ...previous, [key]: value } };
  }
  return importTop(all, { pin: pin ? { key, backendId } : null })?.prefs ?? all;
}

/** 頂を書き換えた後（範囲を知らない書き手）に、層へ取り込んだ設定 */
const imported = (all) => importTop(all)?.prefs ?? all;

/** 既定を上書きする（この PC の範囲）。人間が明示的に選んだときだけ呼ぶ。 */
export async function setPref(key, value, backendId) {
  return exclusive(async () => {
    const all = withTopValue(await prefs.read({ strict: key === 'botEnablement' }), key, value, backendId);
    await prefs.write(all);
    return { ...all };
  });
}

/** 範囲の層を書く前に: 移行が済んでいなければ投げる（層の無い頂を、空の層から組み直して消さないため） */
async function readScoped() {
  const all = await prefs.read({ strict: true });
  if (!scoped(all)) throw new Error("settings scopes are not migrated yet");
  return all;
}

/**
 * 範囲（{ scope: account|host|folder, folder }）を決めて既定を上書きする。host は setPref と同じ。null は、その範囲で
 * account・folder は自分の値を消し（広い範囲を継ぐ）、host は既定にする（前の口と同じ）。人間が明示的に選んだときだけ呼ぶ。
 * 項目ごとに層を重ねるキー（FIELD_KEYS）は、host も層へ直接書く（value はその層で持つ項目だけ。頂は層から組み直す）。
 */
export async function setScopedPref(key, value, backendId, { scope = HOST, folder } = {}) {
  return exclusive(async () => {
    const read = await readScoped();
    const all = scope === HOST && !FIELD_KEYS.includes(key) ? withTopValue(read, key, value, backendId) : withScopedValue(read, key, value, backendId, { scope, folder });
    await prefs.write(all);
    return { ...all };
  });
}

/**
 * 範囲の層から keys を外す（その範囲は広い範囲の値か既定を継ぐ）。backendId を付けると backends[backendId] の同じキーも外す。
 * check(next) は書く前の外した後の設定を受け、投げれば書かない（広い範囲から戻る値が、この PC では使えないときなど）
 */
export async function resetScopedPref(keys, backendId, { scope = HOST, folder, check, item } = {}) {
  return exclusive(async () => {
    const all = withoutScopedValue(await readScoped(), keys, backendId, { scope, folder, item });
    check?.(all);
    await prefs.write(all);
    return { ...all };
  });
}

/**
 * 起動の一度きりの移行（core/prefs-migrations.mjs）。今の prefs.json の写しを migrate に渡し、返った { prefs, ... } の prefs で
 * 丸ごと置き換えて、setPref と同じ口（一時ファイルから置き換え）で書く。null を返せば何もしない（書かない）。
 * 書けなければメモリを書く前に戻して投げる（ファイルは元のまま。次の起動でやり直せる）。
 * prefs.json が壊れていれば空の設定から移行し、書く前に壊れたファイルを prefs.broken-<時刻>.json へ移して残す（jsonFile の write）。
 * I/O で読めなければ触れずに投げる（読めない間は holdPrefsWhileUnreadable の値が効く）。
 * データ置き場のロックを持って、設定を読む前に呼ぶ。戻り値は migrate の戻り値（null か、{ prefs, ... }）。
 */
export async function migratePrefs(migrate) {
  return exclusive(async () => {
    const all = await prefs.read({ strict: true }).catch((e) => {
      if (e?.code === BROKEN_JSON) return {};
      throw e;
    });
    const result = migrate({ ...all });
    if (!result) return null;
    await prefs.write(result.prefs);
    return result;
  });
}

export async function rememberBrowserSite(site) {
  return exclusive(async () => {
    const read = await prefs.read();
    // 同じエージェント・プロフィール・origin の行を置き換える（プロフィールの無い行と、ある行は別の行）。
    // 一覧が上限（BROWSER_SITE_LIMIT）なら覚えない（古い行を押し出さない。今回の許可は一度だけになる）
    const rows = [...(read.agentSitePermissions ?? []).filter(row => row.agent !== site.agent || row.origin !== site.origin || (row.profile ?? '') !== (site.profile ?? '')), site];
    if (rows.length > BROWSER_SITE_LIMIT) return { ...read };
    const all = imported({ ...read, agentSitePermissions: rows });
    await prefs.write(all);
    return { ...all };
  });
}

/** computer use の「常に許可」に 1 行足す（同じ id は名前・パス・日時を新しくする）。形が違えば足さない。一覧が上限なら古い順に落とす */
export async function rememberComputerApp(app) {
  return exclusive(async () => {
    const read = await prefs.read();
    const row = computerAppRow({ id: app?.id, name: app?.name, kind: app?.kind, ...(app?.path ? { path: app.path } : {}), at: new Date().toISOString() });
    if (!row) return { ...read };
    const current = computerUsePrefs(read);
    const rows = [...current.alwaysAllowed.filter(r => r.id !== row.id), row];
    const all = imported({ ...read, computerUse: { ...current, alwaysAllowed: rows.slice(-COMPUTER_APP_LIMIT) } });
    await prefs.write(all);
    return { ...all };
  });
}

/** 初回の案内を出したと覚える（computerUse.introduced。設定ではなく内部の記録なので、設定の書き込みの口を通さずに書く） */
export async function markComputerIntroduced() {
  return exclusive(async () => {
    const read = await prefs.read();
    const current = computerUsePrefs(read);
    if (current.introduced) return { ...read };
    const all = imported({ ...read, computerUse: { ...(read.computerUse && typeof read.computerUse === 'object' ? read.computerUse : {}), ...current, introduced: true } });
    await prefs.write(all);
    return { ...all };
  });
}

/** 「常に許可」から 1 行消す。次にそのアプリを触るとまた聞かれる */
export async function forgetComputerApp(id) {
  return exclusive(async () => {
    const read = await prefs.read();
    const current = computerUsePrefs(read);
    if (!current.alwaysAllowed.some(r => r.id === id)) return { ...read };
    const all = imported({ ...read, computerUse: { ...current, alwaysAllowed: current.alwaysAllowed.filter(r => r.id !== id) } });
    await prefs.write(all);
    return { ...all };
  });
}

// ---- 状態グループ（statuses.json） ------------------------------------------
// 状態は SDK の tag（自由文字列）で、事前定義もアイコンも SDK には無い。
// 使われた状態はここに無くても存在する（§6）が、**ここにある限り、セッションが 0 件でもグループとして存在する**（人が作った空のグループ）。
// 人間が選んでも AI が渡しても同じ場所に入る（設計メモ 2.2）。
// 保存は 2 つのファイルに分ける。古い版は statuses.json の最上位のキーを全部「状態の名前」として読むので、
//   statuses.json            個人の表そのまま { [status]: { icon?, createdAt? } }（古い版と同じ平らな形。version・workspaces を足さない）
//   statuses.workspaces.json 組織の表 { version: 2, workspaces: { <tenant id>: { [status]: { icon?, createdAt? } } } }（古い版は読まない・触らない）
// 新しい版は両方を読み、内部ではワークスペースごと（個人は PERSONAL_WORKSPACE_KEY）の表に合わせて持つ。
// 開発中の版が statuses.json を { version: 2, workspaces } の形に書き換えた置き場は、最初に読んだときに 1 回だけ分け直す
// （workspaces の組織分を別ファイルへ移し、個人分を平らな statuses.json へ戻す。書き換える前の写しを残す）。

const cleanEntry = (v) => {
  const out = {};
  if (typeof v?.icon === "string" && v.icon) out.icon = v.icon;
  if (typeof v?.createdAt === "string" && v.createdAt) out.createdAt = v.createdAt;
  return out;
};
const statusWorkspaceKey = (workspaceId) => typeof workspaceId === "string" && workspaceId ? workspaceId : PERSONAL_WORKSPACE_KEY;
const cleanStatusMap = (value) => {
  const out = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [k, v] of Object.entries(value)) if (k.trim()) out[k] = cleanEntry(v);
  return out;
};
// 開発中の版が書いた { version: 2, workspaces } の形か。状態の名前が "version" でも、その値は { icon?, createdAt? } のオブジェクトで 2 にはならない
const isWorkspacesForm = (raw) => raw?.version === 2 && Boolean(raw.workspaces) && typeof raw.workspaces === "object" && !Array.isArray(raw.workspaces);
/** { <workspaceKey>: 表 } の形へ。個人の key は組織の側に置かない（個人は平らな statuses.json にだけ持つ） */
const cleanOrganizationTables = (raw) => {
  const out = {};
  if (!isWorkspacesForm(raw)) return out;
  for (const [workspace, entries] of Object.entries(raw.workspaces)) if (workspace !== PERSONAL_WORKSPACE_KEY) out[workspace] = cleanStatusMap(entries);
  return out;
};
let statusMigration = null;
async function backupStatuses() {
  try {
    await fs.stat(STATUSES);
  } catch {
    return null;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  for (let i = 0; i < 10; i += 1) {
    const target = path.join(DIR, `statuses.pre-split-${stamp}${i ? `-${i}` : ""}.json`);
    try {
      await fs.copyFile(STATUSES, target, fs.constants.COPYFILE_EXCL);
      return target;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
  }
  return null;
}
/**
 * statuses.json が { version: 2, workspaces } の形のとき、1 回だけ分け直す。
 * 先に組織の表を statuses.workspaces.json へ書き、そのあとで個人の表を平らな statuses.json へ戻す（間で止まっても、次に読むとき同じ分け直しをやり直せる）。
 * すでに statuses.workspaces.json に同じ状態があれば、そちらを残す。
 */
async function migrateStatuses() {
  const raw = await statuses.read();
  if (!isWorkspacesForm(raw)) return;
  await backupStatuses();
  const organizations = cleanOrganizationTables(raw);
  if (Object.keys(organizations).length) {
    const existing = cleanOrganizationTables(await statusWorkspaces.read());
    const merged = { ...organizations };
    for (const [workspace, table] of Object.entries(existing)) merged[workspace] = { ...(merged[workspace] ?? {}), ...table };
    await writeStatusFiles({ organizations: merged });
  }
  await writeStatusFiles({ personal: cleanStatusMap(raw.workspaces[PERSONAL_WORKSPACE_KEY]) });
}
/** { <workspaceKey>: 表 }。個人は statuses.json（平ら）、組織は statuses.workspaces.json から合わせる */
async function readStatusData() {
  if (isWorkspacesForm(await statuses.read())) {
    if (!statusMigration) statusMigration = migrateStatuses().finally(() => { statusMigration = null; });
    await statusMigration;
  }
  return { [PERSONAL_WORKSPACE_KEY]: cleanStatusMap(await statuses.read()), ...cleanOrganizationTables(await statusWorkspaces.read()) };
}
/** 渡した方のファイルだけを書く。個人は古い版と同じ平らな statuses.json、組織は statuses.workspaces.json（先に組織・あとで個人） */
async function writeStatusFiles({ personal, organizations }) {
  if (organizations) await statusWorkspaces.write({ version: 2, workspaces: organizations });
  if (personal) await statuses.write(personal);
}
/** そのワークスペースの表が入っているファイルだけを書く */
async function writeStatusTable(all, key) {
  if (key === PERSONAL_WORKSPACE_KEY) return writeStatusFiles({ personal: all[PERSONAL_WORKSPACE_KEY] ?? {} });
  const { [PERSONAL_WORKSPACE_KEY]: _personal, ...organizations } = all;
  return writeStatusFiles({ organizations });
}

/** 読んだ JSON の中身からワークスペースの状態の表を組み直す（書き込み・移行なし。stopped-read 用） */
export function readStatusesFromObjects(statusesRaw, workspacesRaw, workspaceId = null) {
  let all;
  if (isWorkspacesForm(statusesRaw)) {
    const organizations = cleanOrganizationTables(statusesRaw);
    const existing = cleanOrganizationTables(workspacesRaw);
    for (const [workspace, table] of Object.entries(existing)) {
      organizations[workspace] = { ...(organizations[workspace] ?? {}), ...table };
    }
    all = { [PERSONAL_WORKSPACE_KEY]: cleanStatusMap(statusesRaw.workspaces[PERSONAL_WORKSPACE_KEY]), ...organizations };
  } else {
    all = { [PERSONAL_WORKSPACE_KEY]: cleanStatusMap(statusesRaw), ...cleanOrganizationTables(workspacesRaw) };
  }
  return { ...(all[statusWorkspaceKey(workspaceId)] ?? {}) };
}

/** 状態 -> { icon?, createdAt? }。そのワークスペースの statuses.json にある状態は全部（空のグループも） */
export async function getStatusEntries(workspaceId = null) {
  const all = await readStatusData();
  return { ...(all[statusWorkspaceKey(workspaceId)] ?? {}) };
}

/** グループを作る。既にあれば何もしない。使われる前から一覧に出る */
export async function createStatus(status, workspaceId = null) {
  return exclusive(async () => {
    const all = await readStatusData();
    const key = statusWorkspaceKey(workspaceId);
    const entries = { ...(all[key] ?? {}) };
    if (!entries[status]) entries[status] = { createdAt: new Date().toISOString() };
    all[key] = entries;
    await writeStatusTable(all, key);
    return cleanEntry(entries[status]);
  });
}

/** アイコンを設定する。空なら「なし」に戻す（既定）。グループそのものは消さない */
export async function setStatusIcon(status, icon, workspaceId = null) {
  return exclusive(async () => {
    const all = await readStatusData();
    const key = statusWorkspaceKey(workspaceId);
    const entries = { ...(all[key] ?? {}) };
    const v = typeof icon === "string" ? icon.trim() : "";
    const entry = cleanEntry(entries[status]);
    if (v) entry.icon = v; else delete entry.icon;
    entries[status] = entry;
    all[key] = entries;
    await writeStatusTable(all, key);
    return v || null;
  });
}

/**
 * 状態の改名・削除に追従する。to が空なら捨てる（グループの削除）。
 * 改名先が既にあれば合わせる: アイコンは先にあった方を残し、作った時刻は古い方。
 */
export async function moveStatus(from, to, workspaceId = null) {
  return exclusive(async () => {
    const all = await readStatusData();
    const key = statusWorkspaceKey(workspaceId);
    const entries = { ...(all[key] ?? {}) };
    if (!(from in entries)) return;
    const entry = cleanEntry(entries[from]);
    delete entries[from];
    if (to) {
      const dst = cleanEntry(entries[to]);
      const merged = { ...entry, ...dst };
      if (entry.createdAt && (!dst.createdAt || entry.createdAt < dst.createdAt)) merged.createdAt = entry.createdAt;
      entries[to] = merged;
    }
    all[key] = entries;
    await writeStatusTable(all, key);
  });
}

// ---- 状態グループの改名の記録（status-renames.json） --------------------------
// 複数のホストの画面（web/status-rename-repair.mjs）が、改名の時に届かなかったホストの旧名を直すための記録。
// statuses.json の中には置かない: 古い版は statuses.json の最上位のキーを全部「状態の名前」として読む（getStatusEntries）ので、
// 足した欄が「renames」という空のグループとして古い版の一覧に出てしまう。別のファイルなら古い版は読まない・触らない。
// 形は { version: 2, renames: [{ from, to, at, by, workspaceId }] }（to は null = グループの削除。at は ISO 時刻。workspaceId は null = 個人）。
// 人の操作だけを残す（AI の改名は残さない）。version 1 の行は workspaceId が無いので個人として読む。
// 保持は STATUS_RENAME_RETENTION_MS（書くとき・読むときに古いものを落とす）と STATUS_RENAME_MAX 件（多ければ古い方から）。
const STATUS_RENAMES = path.join(DIR, "status-renames.json");
const statusRenames = jsonFile(STATUS_RENAMES);
export const STATUS_RENAME_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const STATUS_RENAME_MAX = 200;

const cleanRename = (r) => {
  const at = typeof r?.at === "string" ? Date.parse(r.at) : NaN;
  if (typeof r?.from !== "string" || !r.from || !Number.isFinite(at)) return null;
  return {
    from: r.from, to: typeof r.to === "string" && r.to ? r.to : null, at: new Date(at).toISOString(), by: r.by === "agent" ? "agent" : "human",
    workspaceId: typeof r.workspaceId === "string" && r.workspaceId ? r.workspaceId : null,
  };
};
const liveRenames = (list, now) => (Array.isArray(list) ? list : []).map(cleanRename)
  .filter((r) => r && now - Date.parse(r.at) <= STATUS_RENAME_RETENTION_MS)
  .sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(-STATUS_RENAME_MAX);

/** 読んだ status-renames.json の中身から保持期間内の記録だけを返す（書き込みなし。stopped-read 用） */
export function filterStatusRenames(raw, { now = Date.now(), workspaceId } = {}) {
  const rows = liveRenames(raw?.renames, now);
  if (workspaceId === undefined) return rows;
  const wanted = typeof workspaceId === "string" && workspaceId ? workspaceId : null;
  return rows.filter((r) => r.workspaceId === wanted);
}

/** 保持の中にある改名の記録（古い順）。workspaceId を渡すとそのワークスペースだけ。画面が各ホストから読んで、旧名のままのホストを直すのに使う */
export async function getStatusRenames({ now = Date.now(), workspaceId } = {}) {
  return filterStatusRenames(await statusRenames.read(), { now, workspaceId });
}

/** 人の改名・削除を 1 件残す。to が空なら削除。AI の操作（by が human でない）は残さない */
export async function recordStatusRename({ from, to, by = "human", at = new Date().toISOString(), now = Date.now(), workspaceId = null }) {
  if (by !== "human") return null;
  return exclusive(async () => {
    const entry = cleanRename({ from, to, at, by, workspaceId });
    if (!entry) return null;
    const current = await statusRenames.read();
    // 同じワークスペースの同じ from/to の記録は重ねず、最新の時刻の 1 件だけを残す
    const rest = (current.renames ?? []).filter((r) => !(r?.from === entry.from && (r?.to ?? null) === entry.to
      && (typeof r?.workspaceId === "string" && r.workspaceId ? r.workspaceId : null) === entry.workspaceId));
    await statusRenames.write({ ...current, version: 2, renames: liveRenames([...rest, entry], now) });
    return entry;
  });
}

export async function get(sessionId) {
  const all = await load();
  return all[sessionId] ?? { history: [] };
}

export async function getAll() {
  return { ...(await load()) };
}

/** 圧縮の記録。大きいので get・getAll の記録には載せず、その会話の分を DB から読む（無ければ []。そのつど読み直すので、書き換えてよい） */
export async function getCompactions(sessionId) {
  await load();
  return table.field(sessionId, ON_DEMAND_FIELD) ?? [];
}

/** 読み込み済みの記録を同期で引く（まだ読んでいない・無ければ null。引き継ぎの判定が待たずに見る。書き換えない） */
export function peek(sessionId) {
  return cache && Object.hasOwn(cache, sessionId) ? cache[sessionId] : null;
}

/** history を後ろから辿って、その field が最後に取った値を返す。 */
function lastValue(entry, field) {
  const history = entry?.history ?? [];
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i]?.field === field) return history[i].to ?? null;
  }
  return null;
}

// アプリの語彙（status / title）と、バックエンドのセッション行のキーの対応。
// 行の形は docs/specs/host.md の listSessions / getSession が返すもの。
const NATIVE_KEY = { status: "tag", title: "title", cwd: "cwd" };

/**
 * 変更前の値を復元する。
 * 呼び出し側は setTag / setTitle の**後**に recordChange を呼ぶので、
 * その時点でバックエンドを読むと既に新しい値になっている。まず自分の history を
 * 一次情報として使い、そこに無いとき（agent-host の外で付けられた分の初回）だけ
 * バックエンドを見る。値が to と同じなら既に上書き済みで前の値は分からないので null。
 */
async function resolveFrom(sessionId, entry, field, to, backend) {
  const prev = lastValue(entry, field);
  if (prev != null) return prev;

  const key = NATIVE_KEY[field];
  if (!key) return null;

  // ネイティブに持てないバックエンドでは sidecar 側の値が唯一の手がかり
  const mine = entry?.[field];
  if (!backend?.getSession) return mine != null && mine !== to ? mine : null;

  try {
    const info = await backend.getSession(sessionId);
    const current = info?.[key] ?? mine ?? null;
    return current != null && current !== to ? current : null;
  } catch {
    return mine != null && mine !== to ? mine : null;
  }
}

/**
 * メタ情報の変更を1件記録する。人間も AI も同じ経路を通る（設計メモ 2.2）。
 * `by` は可読性のためだけに残す。この値で権限を分岐させない。
 * 操作の一覧（core/ops/）から来た変更は by: 'agent' に、どの口から（via: mcp | cli | mcp-stdio）と
 * どの会話の AI か（bySession）を添える。
 * `from` を渡さない（または null の）場合は直前の値をこちらで補う。
 * `backend` はバックエンドのオブジェクト。from の復元と、行がどこのものかの記録に使う。
 */
export async function recordChange(sessionId, { by, via, bySession, byDevice, field, from, to, reason, reasonKey, reasonParams, backend }) {
  return exclusive(async () => {
    const all = await load();
    const entry = all[sessionId] ?? { history: [] };

    const resolved = from ?? (await resolveFrom(sessionId, entry, field, to ?? null, backend));
    const at = new Date().toISOString();

    const patch = {
      history: [...(entry.history ?? []), {
        at,
        by,
        ...(via ? { via } : {}),
        ...(bySession ? { bySession } : {}),
        // 端末の AI からの委譲・端末の人の答え（via: remote・remote-device。docs/specs/remote-relay.md）の端末
        ...(byDevice ? { byDevice } : {}),
        field,
        from: resolved ?? null,
        to: to ?? null,
        reason: reason ?? null,
        // 新しい記録は理由をキーでも持つ（画面が今の言語で出す。web/saved-text.mjs）。reason は従来どおりの日本語の文
        ...(reasonKey ? { reasonKey, ...(reasonParams ? { reasonParams } : {}) } : {}),
      }],
    };
    if (backend?.id) patch.backend = backend.id;
    // ネイティブに持てるバックエンドでも sidecar に写す。
    // 正本がどちらであれ、一覧はここだけを読んでも組めるようにしておく（§2.4）。
    if (field === "status") { patch.status = to ?? null; patch.statusChangedAt = at; }
    if (field === "title") patch.title = to ?? null;
    if (field === "parent") patch.parent = to;
    if (field === "cwd") patch.cwd = to ?? null;
    return saveOne(sessionId, patch);
  });
}

/**
 * バックエンド由来のメタ情報（backend / title / status / cwd / createdAt / lastModified）を書く。
 * 変更履歴には残らない。「誰がなぜ変えたか」が要るものは recordChange を通すこと。
 */
export async function setMeta(sessionId, patch) {
  if (!sessionId || !patch) return null;
  return exclusive(async () => {
    const all = await load();
    const entry = all[sessionId] ?? { history: [] };
    const changes = {};
    for (const [k, v] of Object.entries(patch)) {
      if (!META_KEYS.has(k) || v === undefined) continue;
      if (entry[k] === v) continue;
      changes[k] = v;
    }
    // 変えた項目がなくても、新しい会話の行は作る
    if (Object.keys(changes).length || !all[sessionId]) return saveOne(sessionId, changes);
    return entry;
  });
}

/**
 * 承認モードを覚える。**人間だけが変えられる**（設計メモ 2.2 の括弧書き:
 * 権限層はセッションのメタ情報とは別の層で、パートナー対称性の対象外）。
 * AI が自分の承認モードを緩められると、承認フローそのものが意味を失う。
 */
export async function setMode(sessionId, mode) {
  // id が決まっていないものは書かない（setMeta と同じ。all[null] を作らせない）
  if (!sessionId) return null;
  return exclusive(async () => {
    const all = await load();
    if (all[sessionId]?.mode === mode) return all[sessionId];
    return saveOne(sessionId, { mode });
  });
}

/** 使うモデルを覚える。承認モードと同じく人間の操作からしか来ない。 */
export async function setModel(sessionId, model) {
  // id が決まっていないものは書かない（setMeta と同じ。all[null] を作らせない）
  if (!sessionId) return null;
  return exclusive(async () => {
    const all = await load();
    if (all[sessionId]?.model === model) return all[sessionId];
    return saveOne(sessionId, { model });
  });
}

/** Snapshot execution choices; drafts and unrelated metadata stay with the source. */
export async function inheritSettings(sourceId, childId) {
  return exclusive(async () => {
    const all = await load();
    const source = all[sourceId] ?? {};
    saveOne(childId, {
      model: source.model ?? "",
      effort: source.effort ?? "",
      mode: source.mode ?? "default",
      nextSettings: structuredClone(source.nextSettings ?? null),
      // Claude のアカウント（core/claude-accounts.mjs）。分岐した先も同じアカウントで続ける
      claudeAccount: source.claudeAccount || undefined,
      // 互換の接続先（core/compat-endpoints.mjs）。分岐は同じエージェントなので、同じ接続先で続ける
      compatEndpoint: source.compatEndpoint || undefined,
      // 会話の言語（エージェントに渡す文の言語。core/server.mjs）。分岐・切り替えた先も同じ言語で続ける（履歴と同じ言語のまま）
      agentLocale: source.agentLocale || undefined,
      contextSession: structuredClone(source.contextSession ?? null),
      // 自動圧縮の線（コンテキスト）。選んでいれば、分岐した先も同じ線で続ける
      contextLimit: Number.isInteger(source.contextLimit) ? source.contextLimit : undefined,
      // エージェントとモデルを自動で選ぶ設定。分岐した先も同じ設定で続ける（選んだ結果は引き継ぎ、次のターンで確かめ直す）
      autoPick: source.autoPick ? structuredClone(source.autoPick) : undefined,
    });
  });
}

export async function setParent(sessionId, parent) {
  // id が決まっていないものは書かない（setMeta と同じ。all[null] を作らせない）
  if (!sessionId) return null;
  return exclusive(async () => {
    const all = await load();
    if (all[sessionId]?.parent === parent) return all[sessionId];
    return saveOne(sessionId, { parent });
  });
}

export const dataDir = DIR;

/** Host-only data. 書き込みはその場で行い、書けなければ投げる（durable は互換のために残す。意味は変わらない） */
export async function setSessionData(sessionId, field, value, { durable = false } = {}) {
  void durable;
  if (!sessionId || !["draft", "nextSettings", "outbox", "effort", "contextLimit", "contextSession", "delegation", "taskNotices", "relayed", "deliveries", "ungrouped", "claudeAccount", "compatEndpoint", "agentLocale", "routing", "compactions", "rebuilds", "externalMarks", "contextWindow", "autoCompactionOff", "compacted", "hookRuns", "shellPending", "shellExits", "shellKept", "shellAlwaysAllow", "pleiadAgentAlwaysAllow", "computerApps", "rewind", "scheduledSends", "bot", "botStartFailures", "deletedBot", "antigravityFailures", "contextBase", "chromeProfile", "prs", "worktreePending", "selectedSettings", "autoPick", "creationReady", "taskLink", "taskLinkStatus", "closedQuestions", "sessionNotes", "childHosts", "lastActor"].includes(field)) throw new Error(t("store.invalidSessionField"));
  return exclusive(async () => {
    const all = await load();
    const before = all[sessionId];
    const stored = field === ON_DEMAND_FIELD ? table.field(sessionId, field) : before?.[field];
    if (before && isDeepStrictEqual(stored, value)) return stored;
    const saved = structuredClone(value);
    saveOne(sessionId, { [field]: saved });
    return saved;
  });
}

/** 送信が使った予約だけを外す。設定の保存と同じロックの中で比較する。 */
export async function consumeNextSettings(sessionId, matches) {
  return exclusive(async () => {
    const all = await load();
    const next = all[sessionId]?.nextSettings;
    if (!next || !matches(next)) return false;
    saveOne(sessionId, { nextSettings: null });
    return true;
  });
}

/**
 * 完了を確認した印（readAt）を付ける。reads は [[sessionId, completedAt], ...]。
 * 何度送っても同じで（冪等）、巻き戻らない（大きい方だけ）。記録に無い会話・完了していない会話には付けず、
 * その会話の completedAt を超える値は completedAt に丸める（先の完了まで見たことにさせない）。
 * 変わった分だけを [[sessionId, readAt], ...] で返す。1 件でも変われば 1 回だけ書く（書けなければ投げて、どれも変わらない）。
 */
export async function markRead(reads) {
  const list = Array.isArray(reads) ? reads : [];
  return exclusive(async () => {
    const all = await load();
    const changed = new Map();
    for (const pair of list) {
      const [id, at] = Array.isArray(pair) ? pair : [];
      if (typeof id === "string" && Object.hasOwn(all, id) && Number.isFinite(at) && at > 0) {
        const entry = all[id];
        if (!Number.isFinite(entry?.completedAt)) continue;
        const next = Math.min(at, entry.completedAt);
        const current = changed.get(id) ?? (Number.isFinite(entry.readAt) ? entry.readAt : 0);
        if (next <= current) continue;
        changed.set(id, next);
      }
    }
    if (changed.size) save([...changed].map(([id, readAt]) => [id, { readAt }]));
    return [...changed];
  });
}

/**
 * 起動時に 1 回。turnStartedAt が完了（completedAt）より新しい会話は、走っている間に Pleiad が落ちた・強制終了された
 * （終わりが記録されなかった）ので、中断（reason: restart）にする。completedAt も同じ時刻にする: 終わったターンとして数え、
 * 確認済みの印（readAt。markRead は completedAt で丸める）が中断の時刻まで届くようにするため。
 * turnStartedAt は片付ける。変えた会話の id を返す
 */
export async function recoverInterruptedTurns(at = Date.now(), { except = new Set() } = {}) {
  return exclusive(async () => {
    const all = await load();
    const changed = [];
    const changes = [];
    for (const [id, entry] of Object.entries(all)) {
      if (!entry || entry.turnStartedAt == null) continue;
      // 付け直すターンの会話（無停止の更新 2b-4）。走っている印はそのターンの終わり（endTurn）が片付ける
      if (except.has(id)) continue;
      const started = entry.turnStartedAt;
      const patch = { turnStartedAt: null };
      if (Number.isFinite(started) && started > (Number.isFinite(entry.completedAt) ? entry.completedAt : 0)) {
        patch.interrupted = { at, reason: "restart" };
        patch.completedAt = at;
        changed.push(id);
      }
      changes.push([id, patch]);
    }
    if (changes.length) save(changes);
    return changed;
  });
}

// 「止めたもの」の種類ごとの上限。超えた分は数だけ残す（dropped）
const STOPS_MAX = 30;
const STOP_LISTS = ["tasks", "tools", "background", "approvals", "waits"];

/** 完了通知の配送開始・受領を依頼元の会話に記録する。タスクごとに最新の配送だけを持つ。 */
export async function recordTaskNoticeReceipt(sessionId, tasks, state) {
  return exclusive(async () => {
    const entry = (await load())[sessionId];
    if (!entry) throw new Error(t("store.invalidSessionField"));
    const receipts = { ...entry.taskNoticeReceipts };
    for (const { taskId, noticeId } of tasks) {
      if (receipts[taskId]?.state === 'received' && receipts[taskId].id === noticeId) continue;
      receipts[taskId] = { id: noticeId, state };
    }
    saveOne(sessionId, { taskNoticeReceipts: receipts });
  });
}

/** 配送の前後で止まったとき、依頼元の記録と配送 ID を照合する。 */
export async function recoverTaskNotice(task, entryForParent) {
  const owner = task.parentSessionId;
  const receipt = (await get(owner)).taskNoticeReceipts?.[task.taskId];
  if (task.noticeId && (!receipt || receipt.id !== task.noticeId || receipt.state === 'undelivered')) return 'pending';
  if (task.noticeId && receipt.state === 'received') return 'sent';
  const state = await addStops(owner, { tasks: [entryForParent] }, { notice: task });
  return state === 'received' ? 'sent' : 'unknown';
}

/**
 * 中断で止めたもの（stops）を会話に足す。同じ key のものは新しい方で置き換える。
 * notice があれば結果への入口を残し、同じ配送の入口を再び作らないよう同じトランザクションで記録する。
 */
export async function addStops(sessionId, patch, { notice } = {}) {
  if (!sessionId || !patch) return null;
  return exclusive(async () => {
    const all = await load();
    const entry = all[sessionId];
    if (!entry) return null;
    const key = notice?.noticeId ?? 'legacy';
    const receipt = notice && entry.taskNoticeReceipts?.[notice.taskId];
    if (receipt?.id === key && ['received', 'shown'].includes(receipt.state)) return receipt.state;
    const next = structuredClone(entry.stops ?? {});
    let touched = false;
    for (const name of STOP_LISTS) {
      const items = Array.isArray(patch[name]) ? patch[name].filter(x => x?.key) : [];
      if (!items.length) continue;
      const list = (next[name] ?? []).filter(x => !items.some(y => y.key === x.key));
      list.push(...structuredClone(items));
      if (list.length > STOPS_MAX) next.dropped = (next.dropped ?? 0) + list.length - STOPS_MAX;
      next[name] = list.slice(-STOPS_MAX);
      touched = true;
    }
    if (!touched) return entry.stops ?? null;
    // 理由は最後に止めたときのもの（伝える文の見出しに使う）
    if (patch.reason) next.reason = patch.reason;
    saveOne(sessionId, { stops: next, ...(notice ? { taskNoticeReceipts: {
      ...entry.taskNoticeReceipts, [notice.taskId]: { id: key, state: 'shown' },
    } } : {}) });
    return notice ? 'shown' : structuredClone(next);
  });
}

/**
 * エージェントに伝えた分（keys）を stops から消す。伝えている間に足された分は残る。空になれば null。
 * dropped（上限で落とした数）も伝えた（dropped: true）なら消す
 */
export async function takeStops(sessionId, keys, { dropped = false } = {}) {
  if (!sessionId) return null;
  const done = new Set(keys ?? []);
  return exclusive(async () => {
    const all = await load();
    const entry = all[sessionId];
    if (!entry?.stops) return null;
    const next = {};
    for (const name of STOP_LISTS) {
      const list = (entry.stops[name] ?? []).filter(x => !done.has(x.key));
      if (list.length) next[name] = list;
    }
    if (!dropped && entry.stops.dropped) next.dropped = entry.stops.dropped;
    if (Object.keys(next).length && entry.stops.reason) next.reason = entry.stops.reason;
    return saveOne(sessionId, { stops: Object.keys(next).length ? next : null }).stops;
  });
}

/** 中断で止めたもの（stops）を全部捨てる。巻き戻しで、止めた出来事そのものが消えるとき（core/server.mjs の rewindConversation） */
export async function clearStops(sessionId) {
  if (!sessionId) return null;
  return exclusive(async () => {
    const all = await load();
    if (!all[sessionId]?.stops) return null;
    saveOne(sessionId, { stops: null });
    return null;
  });
}

export async function removeSession(sessionId) {
  return exclusive(async () => {
    const all = await load();
    if (!all[sessionId]) return;
    table.remove(sessionId);   // DB を先に。書けなければ投げて、メモリは変えない
    delete all[sessionId];
    sessionSaved(sessionId);
  });
}
