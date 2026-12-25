// 会話の本文（messages・presents・nativeTail）をメモリに残す量を抑える（core/conversations.mjs）。
// 本文は使うときに会話のファイルから読み、使っていない会話からは外す（次に要るときに読み直す）。索引の行（メタ）は外さない。
// 直近に使ったものは、合計が上限に収まる分だけ残す（件数ではなく大きさで抑える。1 件で 100 MB を超える会話がある）。
// 本文を外すのは、次の全部に当たる会話だけ:
//   - 索引が今持つ record と同じもの（置き換え・削除で外れた record には触らない。持っている処理がそのまま使う）
//   - まだ書いていない変更（_dirty）が無い。あれば先に保存してから、次の回で外す
//   - 留め（pin）が無い。await をまたいで record の本文を使う処理（取り込み・ターン・分岐・巻き戻し・保存）が留める
//   - 読んでいる最中でない
// 外すのは setImmediate の回なので、`const r = await conversation(id)` の直後に await を挟まず読む側は、留めなくてよい。

/**
 * メモリに残す本文の合計の上限（会話のファイルの文字数）。日本語は 1 字 2 バイトなので、ヒープではおよそこの 1〜2 倍。
 * 100 MB を超える大きい会話が 1 件収まり、ヒープの上限（node の既定は数 GB）のうち 1 割前後で済む大きさ。
 * 1 件でこれを超える会話も、直近の 1 件は残す（開いている会話を毎回読み直さない）
 */
export const BODY_CACHE_CHARS = 128 * 1024 * 1024;

const FIELDS = ["messages", "presents", "nativeTail"];

/**
 * @param {object} deps
 * @param {(id: string) => object|undefined} deps.current 索引が今持つ record
 * @param {(id: string) => Promise<{ chars: number, messages: Array, presents?: Array, nativeTail?: object }>} deps.read 会話のファイルを読む
 * @param {() => Promise<void>} deps.flush 書いていない変更を保存する
 */
export function createConversationBodies({ current, read, flush, limit = BODY_CACHE_CHARS }) {
  const loaded = new Map();       // id -> { record, retain }。並びは古い順
  const sizes = new WeakMap();    // record -> 文字数（読んだとき・書いたとき）
  const reading = new WeakMap();  // record -> 読んでいる最中の Promise
  const pins = new Map();         // id -> 留めている数
  let scheduled = null;
  let stopped = false;
  let flushFailed = false;        // 保存に失敗した後は、次に保存できるまで自分からは保存しない（失敗を繰り返さない）

  const schedule = () => {
    if (!scheduled && !stopped) scheduled = setImmediate(sweep);
  };

  /** 使った印。retain: false の読み（索引づくり）は、並びも残す印も変えない */
  function use(id, record, retain) {
    const entry = loaded.get(id);
    if (entry?.record === record) {
      if (!retain) return;
      loaded.delete(id);
    }
    loaded.set(id, { record, retain });
    schedule();
  }

  async function fill(id, record) {
    const { chars, ...body } = await read(id);
    // 読んでいる間に本文が入った record は上書きしない
    if (Array.isArray(record.messages)) return;
    Object.assign(record, body);
    sizes.set(record, chars);
  }

  /** record に本文を載せる。同じ record を同時に読みに来ても、ファイルを読むのは 1 回で、配列は 1 つ */
  async function load(id, record, { retain = true } = {}) {
    if (!Array.isArray(record.messages)) {
      let pending = reading.get(record);
      if (!pending) {
        pending = fill(id, record).finally(() => reading.delete(record));
        reading.set(record, pending);
      }
      await pending;
    }
    use(id, record, retain);
  }

  /** id の本文を外さない。返り値を呼ぶと解く */
  function pin(id) {
    pins.set(id, (pins.get(id) ?? 0) + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const left = (pins.get(id) ?? 1) - 1;
      if (left > 0) pins.set(id, left); else pins.delete(id);
      schedule();
    };
  }

  async function holding(id, run) {
    const release = pin(id);
    try { return await run(); } finally { release(); }
  }

  /** 保存で本文を書いた（新しく作った record もここで載る） */
  function written(id, record, chars) {
    sizes.set(record, chars);
    const entry = loaded.get(id);
    if (entry?.record !== record) use(id, record, true);
  }

  /** 保存が最後まで通った */
  function saved() {
    flushFailed = false;
    schedule();
  }

  function sweep() {
    scheduled = null;
    if (stopped) return;
    let total = 0, newest = null;
    for (const [id, { record, retain }] of loaded) {
      if (current(id) !== record || !Array.isArray(record.messages)) { loaded.delete(id); continue; }
      total += sizes.get(record) ?? 0;
      if (retain) newest = id;
    }
    let unsaved = false;
    for (const [id, { record, retain }] of loaded) {
      if (retain && (total <= limit || id === newest)) continue;
      if (pins.has(id) || reading.has(record)) continue;
      if (record._dirty) { unsaved = true; continue; }
      for (const field of FIELDS) delete record[field];
      loaded.delete(id);
      total -= sizes.get(record) ?? 0;
    }
    if (unsaved && !flushFailed) {
      flush().catch(error => {
        flushFailed = true;
        // i18n-ignore: サーバーのログ
        console.error("  conversations: 本文を外す前の保存に失敗した:", String(error?.message ?? error).slice(0, 200));
      });
    }
  }

  return {
    load, pin, holding, written, saved,
    /** 本文を載せている・留めている（使っている）会話か */
    inUse: id => loaded.has(id) || pins.has(id),
    setLimit(value) { limit = value; schedule(); },
    loadedIds: () => [...loaded].filter(([id, { record }]) => current(id) === record && Array.isArray(record.messages)).map(([id]) => id),
    /** 置き場を閉じる前に呼ぶ。以後は clear() まで自分からは何もしない */
    stop() {
      stopped = true;
      clearImmediate(scheduled);
      scheduled = null;
    },
    clear() {
      loaded.clear();
      pins.clear();
      flushFailed = false;
      stopped = false;
    },
  };
}
