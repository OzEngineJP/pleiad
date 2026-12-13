// ホストとして常駐する設定（docs/specs/remote-relay.md）。デスクトップ版のホストだけが使う。
//
//   <data>/remote/resident.json  { sleep }
//     sleep  'off'（防がない。既定）| 'working'（作業中だけ防ぐ）
//            以前の 'always'（リモートが有効な間は防ぐ）は廃止。読んだら 'working' にして書き直す
//
// 窓を閉じても常駐するかは設定ではない。リモートが有効か有効なルーティンがあれば、いつもトレイに残す（desktop/resident.cjs）。
// 前の版が書いた keepRunning は読まずに捨てる。ファイルには消さずに残す（前の版へ戻したとき、その値で動く）。
//
// 設定はサーバーに置く（リモートの窓からも見える・触れる）。実際のトレイとスリープの抑止は Electron の main が持つので、
// サーバーは状態が変わるたびに residentSignal を parentPort で送る（desktop/resident.cjs が受ける）。
// npm start のホストは窓が無いので、そのまま常駐と同じ（この設定は使わない）。
import path from 'node:path';
import { readJson, writeJson } from './devices.mjs';

export const SLEEP_MODES = Object.freeze(['working', 'off']);
export const DEFAULT_RESIDENT = Object.freeze({ sleep: 'off' });
/** 廃止した規則と、移す先 */
const RETIRED_SLEEP = Object.freeze({ always: 'working' });

/** 読んだ値を正しい形に丸める。廃止した規則は移す先へ、知らない値・廃止した項目（keepRunning）は捨てて既定へ */
export function normalizeResident(raw) {
  const sleep = RETIRED_SLEEP[raw?.sleep] ?? raw?.sleep;
  return { sleep: SLEEP_MODES.includes(sleep) ? sleep : DEFAULT_RESIDENT.sleep };
}

/** 置き場。値はメモリにも持ち、get() は読み込み前でも既定を返す（状態の組み立てを待たせない） */
export function createResidentPrefs({ dataDir }) {
  const file = path.join(dataDir, 'remote', 'resident.json');
  let current = { ...DEFAULT_RESIDENT };
  // 読んだファイルの中身そのもの。書くときはこの上に変える項目だけを重ね、前の版の項目（keepRunning）を消さない
  let stored = {};
  let chain = Promise.resolve();
  const loaded = readJson(file, {}).then(async raw => {
    stored = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    current = normalizeResident(stored);
    // 廃止した規則が残っていたら、移した値で書き直す（次からは読み替えずに済む）
    if (Object.hasOwn(RETIRED_SLEEP, stored.sleep)) await writeJson(file, { ...stored, ...current }).catch(() => {});
  }, () => {});
  return {
    file,
    loaded,
    get: () => ({ ...current }),
    /** { sleep? }。形の違う値は投げる。前の版の keepRunning が来ても受けて捨てる */
    set(patch = {}) {
      if (patch.sleep !== undefined && !SLEEP_MODES.includes(patch.sleep)) throw new TypeError(`sleep must be one of ${SLEEP_MODES.join(', ')}`);
      const run = chain.catch(() => {}).then(async () => {
        await loaded;
        const next = normalizeResident({ ...current, ...(patch.sleep !== undefined ? { sleep: patch.sleep } : {}) });
        await writeJson(file, { ...stored, ...next });
        stored = { ...stored, ...next };
        current = next;
        return { ...current };
      });
      chain = run;
      return run;
    },
  };
}

/** bots-host の routines の口から、有効な件数だけ読む。サービスが無い・未実装なら 0 件 */
export async function enabledRoutineCount(botHost) {
  try {
    const rows = await botHost?.opsDeps?.()?.routines?.list?.();
    return Array.isArray(rows) ? rows.filter(row => row?.paused === false).length : 0;
  } catch { return 0; }
}

/**
 * main（desktop/resident.cjs）へ送る常駐の状態。status は RemoteStatus、work は runningWork() の結果。
 * working = ターンが走っているか承認待ちがある（サブエージェント・委譲の作業も含む。runningWork の count）
 */
export function residentSignal({ status, prefs, work, locale, routines = 0 }) {
  const p = normalizeResident(prefs);
  const turns = work?.turns?.length ?? 0;
  const waiting = (work?.permissions ?? []).filter(x => !x.relay).length;
  return {
    remote: status?.enabled === true,
    routines: Number.isSafeInteger(routines) && routines > 0 ? routines : 0,
    sleep: p.sleep,
    working: (work?.count ?? turns + waiting) > 0,
    running: turns,
    waiting,
    devices: (status?.devices ?? []).filter(d => d.connected).length,
    relay: status?.connection?.state ?? 'disabled',
    locale: locale ?? null,
  };
}

// 非同期の件数取得が前後しても、最新の状態だけをデスクトップへ届ける。
export function createResidentPublisher({ mainPort, residentPrefs, getBotHost, getLocale }) {
  let residentLast = '', residentStatus = null, residentWork = null, residentSeq = 0;
  async function postResident({ status, work } = {}) {
    if (!mainPort.hosted) return;
    if (status) residentStatus = status;
    if (work) residentWork = work;
    const seq = ++residentSeq;
    const routines = await enabledRoutineCount(getBotHost());
    if (seq !== residentSeq) return;
    const signal = residentSignal({ status: residentStatus, prefs: residentPrefs.get(), work: residentWork, locale: getLocale(), routines });
    const key = JSON.stringify(signal);
    if (key === residentLast) return;
    residentLast = key;
    mainPort.postMessage({ type: 'resident', state: signal });
  }
  function reset() {
    residentLast = '';
  }
  function onEvent(event) {
    if (event.type === 'routinesChanged') void postResident();
  }
  return { postResident, reset, onEvent };
}
