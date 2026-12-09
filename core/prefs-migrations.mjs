// 設定（prefs.json）の一度きりの移行。データの形式番号は上げない（DB の形は変えず、前の版へ戻れなくしないため）。
// このファイルは書かない: 設定を受け取って、移行した設定を返すだけ。書き込みは core/store.mjs の migratePrefs が、
// setPref と同じ口（一時ファイルから置き換え）で行う（新しい書き込みの口を足さない。tests/data-writes-allowlist.mjs）。
// 済んだ移行の名前は prefs.json の migrations（文字列の配列）に残し、二度は走らせない。前の版も prefs.json の知らない項目を
// そのまま書き戻す（core/store.mjs の jsonFile は読んだ全体を書く）ので、版を戻して上げ直しても印は残り、もう走らない。
//
// devin-acp-candidates: 委譲の自動選択の段（delegationRouting.tiers）に保存した Devin の候補は、前のモデル名
// （`devin models list` のカタログの名前）で、今の CLI では選べない。読み替えずに全部外し、利用者に新しい一覧から選び直してもらう。
// 印を立てた後は、選び直した Devin の候補に触れない。
//
// settings-scopes: 頂（prefs の直下）だけにあった設定を、範囲の層（scopes.account・scopes.host・scopes.folders）へ写す
// （core/settings-scope.mjs。docs/specs/host.md「設定の範囲」）。頂は書き換えない（前の版と、範囲を知らない読み手のため）ので、
// 効く値はどのキーも変わらない。前の版の repoDefaults（送ったリポジトリの記憶）はフォルダーの層へ写し、頂の repoDefaults は前の版のために残す。
// 前の版の PC の通知（notify.json の pc）は、頂に notifyEvents が無ければアカウントの層と頂へ写す（notify.json は前の版のために残す）。
// 印を立てた後に前の版が頂だけを書き換えた分は、起動のたびの importTop（core/settings-scope.mjs）がこの PC の層へ取り込む。
// 承認モードの既定は同じ版で Bypass に変わった（web/mode-defaults.mjs）。今までの利用者（データ置き場に前の版が使った跡があった人。
// 設定を保存していなくても会話の記録の DB などで見分ける。core/data-schema.mjs の priorUseOf）は、
// モードを保存していないエージェントについて、前の版で始まっていたモードを backends[エージェント].mode としてこの PC の層と頂へ書き残す
// （更新の前後で始まるモードを変えない）。新しく入れた人は書かず、Bypass から始まる。
//
// delegation-routing-host: 委譲の設定（delegationRouting）はアカウントの層を持たなくなった（この PC → フォルダーの 2 層。
// core/settings-scope.mjs の SCOPE_TABLE）。アカウントの層にあった項目は、読まなくなる前にこの PC の層へ移す。この PC の層に同じ項目が
// すでにあれば、この PC を優先して上書きしない（この PC の層の null の項目＝「アカウントの値をこの PC では外す」墓標も「ある」と数えるので、
// 外した項目をアカウントの値で戻さない。キー全体の墓標も同じ）。移した後、アカウントの層の delegationRouting は外す。
// 頂は書き換えない（効く値は変えない）。この PC の層に残る墓標は、直後の importTop が頂に揃えて消す。
import { isDeepStrictEqual } from 'node:util';
import { parseCandidate } from './delegation-routing.mjs';
import { ACCOUNT, FOLDER_LIMIT, HOST, SCOPE_TABLE, SETTING_SCOPES, TOP_KEYS, folderFromRepoDefault, importTop, layersOf, scoped } from './settings-scope.mjs';
import { defaultModeOf } from '../web/mode-defaults.mjs';

export const DEVIN_ACP_CANDIDATES = 'devin-acp-candidates';

export const DELEGATION_ROUTING_HOST = 'delegation-routing-host';

/**
 * 起動で 1 回だけ、アカウントの層の delegationRouting の項目をこの PC の層へ移して印（migrations に DELEGATION_ROUTING_HOST）を立てた
 * 設定を返す（同期・純粋。store.migratePrefs に渡す。渡された設定の中のオブジェクトは書き換えない）。
 * settings-scopes の移行の後（層ができた後）に呼ぶ。層が無い前の形（settings-scopes が済んでいない）は何もせず印も立てない（null。次の起動でやり直す）。
 * 起動では、この PC の層の墓標が importTop に消される前に呼ぶ（そうしないと、外した項目をアカウントの値が戻す）。
 * 印があれば何もしない（null）。移す項目が無くても印は立てる。戻り値: { prefs, moved: [項目の名前] } か null。
 */
export function moveRoutingAccountToHostOnce(prefs) {
  if (!scoped(prefs)) return null;
  const done = Array.isArray(prefs.migrations) ? prefs.migrations : [];
  if (done.includes(DELEGATION_ROUTING_HOST)) return null;
  const key = 'delegationRouting';
  const before = layersOf(prefs);
  const account = structuredClone(before.account);
  const host = structuredClone(before.host);
  const moved = [];
  const wide = account[key];
  // この PC の層が自分の値を持つ（オブジェクト・null のキー全体の墓標・壊れた値）なら、キー全体でこの PC が勝つ。持たない・オブジェクトのときだけ項目ごとに足す
  const narrowOwns = Object.hasOwn(host, key) && host[key] !== undefined;
  if (isObject(wide) && (!narrowOwns || isObject(host[key]))) {
    const narrow = isObject(host[key]) ? host[key] : {};
    for (const [field, value] of Object.entries(wide)) {
      if (!present(value) || Object.hasOwn(narrow, field)) continue;   // この PC に同じ項目があれば（null の墓標も）動かさない
      narrow[field] = structuredClone(value);
      moved.push(field);
    }
    if (moved.length) host[key] = narrow;
  }
  delete account[key];
  return {
    prefs: { ...prefs, scopes: { ...(isObject(prefs.scopes) ? prefs.scopes : {}), account, host, folders: before.folders }, migrations: [...done, DELEGATION_ROUTING_HOST] },
    moved,
  };
}

export const RETIRED_DEFAULT_INSTRUCTIONS = 'retired-default-instructions';

/**
 * 起動で 1 回だけ、廃止した既定の指示（child・codexPolicy・ask）を prefs.plyInstructions から外し、
 * 印（migrations に RETIRED_DEFAULT_INSTRUCTIONS）を立てた設定を返す（同期・純粋）。
 * 本文を編集していても外す（2026-12-08 の決定）。印があれば何もしない（null）。
 */
export function removeRetiredDefaultInstructionsOnce(prefs) {
  const done = isObject(prefs) && Array.isArray(prefs.migrations) ? prefs.migrations : [];
  if (done.includes(RETIRED_DEFAULT_INSTRUCTIONS)) return null;
  const top = isObject(prefs) ? prefs : {};
  const retired = new Set(['child', 'codexPolicy', 'ask']);
  const items = Array.isArray(top.plyInstructions?.items) ? top.plyInstructions.items : [];
  const kept = items.filter((item) => !retired.has(item?.id));
  const count = items.length - kept.length;
  const next = { ...top, migrations: [...done, RETIRED_DEFAULT_INSTRUCTIONS] };
  if (isObject(top.plyInstructions)) next.plyInstructions = { ...top.plyInstructions, items: kept };
  return { prefs: next, count };
}

export const PLUGIN_SOURCES = 'plugin-sources';
/** 今までの利用者の外部の探し方を設定として書き残した印（案内を 1 回出す画面が読む。印があれば案内の対象） */
export const PLUGIN_SOURCES_PINNED = 'plugin-sources-pinned';
export { SETTING_SCOPES };

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

/** prefs の委譲の設定から、Devin の候補（backend が devin のもの。アカウント付きも）とその強さの上書きを外した写しと、外した候補 */
export function withoutDevinCandidates(prefs) {
  const routing = isObject(prefs) ? prefs.delegationRouting : null;
  if (!isObject(routing)) return { prefs, removed: [] };
  // backend-allow: 1 回きりの移行は Devin の保存済みの候補だけを名指しで外す（別のエージェントへ広げない）。能力の印・記述からは引けない
  const isDevin = id => parseCandidate(id)?.backend === 'devin';
  const removed = [];
  const next = { ...routing };
  if (isObject(routing.tiers)) {
    next.tiers = Object.fromEntries(Object.entries(routing.tiers).map(([level, list]) => {
      if (!Array.isArray(list)) return [level, list];
      for (const id of list) if (isDevin(id)) removed.push(id);
      return [level, list.filter(id => !isDevin(id))];
    }));
  }
  // 候補ごとの強さの上書き（efforts[段][候補]）も、外した候補の分を外す（'*' は段の既定なので残す）
  if (isObject(routing.efforts)) {
    next.efforts = Object.fromEntries(Object.entries(routing.efforts).map(([level, row]) =>
      [level, isObject(row) ? Object.fromEntries(Object.entries(row).filter(([key]) => !isDevin(key))) : row]));
  }
  return isDeepStrictEqual(next, routing) ? { prefs, removed } : { prefs: { ...prefs, delegationRouting: next }, removed };
}

/**
 * 起動で 1 回だけ、委譲の段から Devin の候補を外して印（migrations に DEVIN_ACP_CANDIDATES）を立てた設定を返す（同期・純粋。
 * store.migratePrefs(removeDevinCandidatesOnce) に渡す。データ置き場のロックを持って、store が prefs.json を読む前に呼ぶ）。
 * 印があれば何もしない（null。store は書かない）。外す候補が無くても印は立てる（後で選んだ Devin の候補を、次の起動で外さないため）。
 * 戻り値: { prefs, count }（移行した設定と、外した数）か null。ほかの移行の名前は残して後ろに足す。
 */
export function removeDevinCandidatesOnce(prefs) {
  const done = isObject(prefs) && Array.isArray(prefs.migrations) ? prefs.migrations : [];
  if (done.includes(DEVIN_ACP_CANDIDATES)) return null;
  const { prefs: cleaned, removed } = withoutDevinCandidates(prefs);
  return { prefs: { ...cleaned, migrations: [...done, DEVIN_ACP_CANDIDATES] }, count: removed.length };
}

/**
 * 起動で 1 回だけ、プラグインの外部の読み込み元の移行が済んだ印（migrations に PLUGIN_SOURCES）を立てた設定を返す（同期・純粋）。
 * pinned は、今までの利用者の探し方を設定ファイルへ書き残したとき true（そのときは PLUGIN_SOURCES_PINNED も立てる）。印があれば何もしない（null）。
 * 設定ファイル（context-scans.json）への書き残しは、この印を立てる前に済ませる（書けなければ印を立てず、次の起動でやり直す）。
 */
export function pluginSourcesOnce(prefs, { pinned = false } = {}) {
  const done = isObject(prefs) && Array.isArray(prefs.migrations) ? prefs.migrations : [];
  if (done.includes(PLUGIN_SOURCES)) return null;
  return { prefs: { ...(isObject(prefs) ? prefs : {}), migrations: [...done, PLUGIN_SOURCES, ...(pinned ? [PLUGIN_SOURCES_PINNED] : [])] }, pinned };
}

const present = value => value !== null && value !== undefined;

/**
 * 前の版（承認モードの既定を Bypass にする前）で、何も選んでいない会話が始まっていたモード: isDefault の印 → default → 先頭。
 * 印は前の版と同じ（クラウドのホストの Pleiad Agent の bypass と、試験のエージェントの default）なので、今のモードの表から引ける。
 */
export function formerStartingMode(modes) {
  const ids = Object.keys(isObject(modes) ? modes : {});
  return ids.find(id => modes[id]?.isDefault === true) ?? (ids.includes('default') ? 'default' : ids[0]) ?? '';
}

/**
 * 今までの利用者の、承認モードの始まりを変えないために書き残す値（{ [エージェント]: モード }）。agentModes はこの PC の
 * エージェントごとのモードの表（{ [エージェント]: modes }）。新しく入れた人（置き場に前の版の跡が無い。priorUseOf）は null（何も書かない）。
 * 保存したモードが無い（core/server.mjs の resolveMode が既定へ落ちる）エージェントのうち、前の版と今で既定が違うものだけ。
 * 頂に backends が無く頂の mode があれば、その mode がどのエージェントにも効いているので書かない。
 */
export function startModePins(prefs, agentModes) {
  if (!isObject(agentModes)) return {};
  const top = isObject(prefs) ? prefs : {};
  const pins = {};
  for (const [id, modes] of Object.entries(agentModes)) {
    if ((top.backends ? top.backends[id] : top)?.mode != null) continue;
    const before = formerStartingMode(modes);
    if (before && before !== defaultModeOf(modes)) pins[id] = before;
  }
  return pins;
}

/**
 * 頂の backends に、書き残すモード（pins）を足した写し。頂に backends が無ければ作る。そのときは前の版と同じく、
 * 頂の model をこの PC のエージェントの行へ写す（backends ができると、モデルは行から読むため。core/store.mjs の withTopValue と同じ）。
 * backends がオブジェクトでない値（壊れた形）なら、前の版もどのエージェントの行も読めていないので、頂の model は写さない
 */
function backendsWithPins(top, pins, agentIds) {
  const rows = isObject(top.backends) ? structuredClone(top.backends) : {};
  if (!top.backends && present(top.model)) {
    for (const id of agentIds) rows[id] = { model: structuredClone(top.model) };
  }
  for (const [id, mode] of Object.entries(pins)) rows[id] = { ...(isObject(rows[id]) ? rows[id] : {}), mode };
  return rows;
}

/**
 * 起動で 1 回だけ、頂の設定を範囲の層へ写して印（migrations に SETTING_SCOPES）を立てた設定を返す（同期・純粋。
 * store.migratePrefs に渡す。渡された設定の中のオブジェクトは書き換えない。store のキャッシュと共有しているため）。
 * 置き場: アカウントをまたいで揃える設定（syncedKeys。ops の設定の sync）でアカウントに置けるキー → アカウント。
 * ほかでこの PC に置けるキー → この PC。アカウントにしか置けないキー → アカウント。backends（エージェントごとの記憶）はこの PC。
 * 頂の null は無いのと同じなので写さない（いちばん広い層に null を置かない）。
 * notifyPc は前の版の notify.json の pc（無ければ null）。agentModes は今までの利用者のときだけ、この PC のエージェントごとの
 * モードの表（startModePins。新しく入れた人は null）。印があれば何もしない（null）。
 * 戻り値: { prefs, account: [キー], host: [キー], folders: 写した数, modes: { [エージェント]: 書き残したモード } } か null。
 */
export function migrateSettingScopesOnce(prefs, { syncedKeys = [], notifyPc = null, agentModes = null } = {}) {
  const done = isObject(prefs) && Array.isArray(prefs.migrations) ? prefs.migrations : [];
  if (done.includes(SETTING_SCOPES)) return null;
  const top = isObject(prefs) ? prefs : {};
  const layers = layersOf(top);
  const account = structuredClone(layers.account);
  const host = structuredClone(layers.host);
  const folders = structuredClone(layers.folders);
  const synced = new Set(syncedKeys);
  const moved = { account: [], host: [] };
  for (const key of TOP_KEYS) {
    if (!Object.hasOwn(top, key) || !present(top[key])) continue;
    const scopes = SCOPE_TABLE[key];
    const toAccount = key !== 'backends' && (!scopes.includes(HOST) || (synced.has(key) && scopes.includes(ACCOUNT)));
    (toAccount ? account : host)[key] = structuredClone(top[key]);
    moved[toAccount ? 'account' : 'host'].push(key);
  }
  const extra = {};
  if (!present(top.notifyEvents) && isObject(notifyPc)) {
    account.notifyEvents = structuredClone(notifyPc);
    extra.notifyEvents = structuredClone(notifyPc);
    moved.account.push('notifyEvents');
  }
  // 今までの利用者の承認モードの始まり → この PC の層と頂の backends（前の版も backends[エージェント].mode を保存したモードとして読む）
  const pins = startModePins(top, agentModes);
  if (Object.keys(pins).length) {
    extra.backends = backendsWithPins(top, pins, Object.keys(agentModes));
    host.backends = structuredClone(extra.backends);
    if (!moved.host.includes('backends')) moved.host.push('backends');
  }
  // 送ったリポジトリの記憶 → フォルダーの層（古い順に足し、最後に使った FOLDER_LIMIT 件だけ残す）
  const rows = isObject(top.repoDefaults) ? top.repoDefaults : {};
  const dirs = Object.keys(rows).filter(dir => isObject(rows[dir]) && !Object.hasOwn(folders, dir))
    .sort((a, b) => (Number(rows[a].at) || 0) - (Number(rows[b].at) || 0));
  for (const dir of dirs) folders[dir] = folderFromRepoDefault(rows[dir]);
  const keys = Object.keys(folders);
  for (const dir of keys.slice(0, Math.max(0, keys.length - FOLDER_LIMIT))) delete folders[dir];
  const next = {
    ...top,
    ...extra,
    scopes: { ...(isObject(top.scopes) ? top.scopes : {}), account, host, folders },
    migrations: [...done, SETTING_SCOPES],
  };
  // 前から層があった（ふつうは無い）ときも、組んだ値を頂に揃える
  const imported = importTop(next);
  return { prefs: imported?.prefs ?? next, account: moved.account, host: moved.host, folders: dirs.filter(dir => Object.hasOwn(folders, dir)).length, modes: pins };
}
