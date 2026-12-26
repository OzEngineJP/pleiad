// 中継側の正本の口の決まり（docs/specs/remote-relay.md）。
//
// 物 = チャンネル・bot・記憶・ルーティンの定義・bot 全体の ToDo・状態の見出しの 1 件。正本は置き場に 1 つだけあり、ホストと端末は読んで写しを持つ。
// 一覧の行（../rows/contract.mjs。正本はホスト）とは逆向きなので、口も保存先のファイルも分ける。
// 置き場は 3 種類あり、どれも下の Place を同じ意味で実装する。PC の中と自前の中継は sqlite.mjs、アカウントで使う所はその API のデータベース。
// 実装は conformance.mjs の試験に通す。このファイルは何も読み込まない（ブラウザーでも読める）。
//
// ── 口 ─────────────────────────────────────────────────────────
//   POST /v1/items/read   { kinds?, epoch?, since?, limit? } → { epoch, seq, items: [Item], removed: [{ kind, id, rev }], more } か { reset: true }
//   POST /v1/items/write  { items: [{ kind, id, base, data | null }] } → { seq, revs: [rev] } か { conflicts: [{ kind, id, rev }] }
//   変化の合図は、一覧の行と同じ GET /v1/rows/events に載せる（中身は無い）。
//   断り: { error: code }。code は ERRORS の鍵。
//
// ── 使い方 ───────────────────────────────────────────────────────
// 読む: epoch なし・since 0 から始め、more の間は返った epoch と seq で続きを読む。以後は合図のたびに同じ続きを読む。
//   reset なら、写しを捨てて最初から読む。知らない kind は飛ばす。
// 書く: base は、写しにあるその物の rev（見たことが無ければ 0）。1 つでも合わなければ何も書かれず、合わなかった物が返る。続きを読んでから、
//   今の中身に同じ操作をやり直す（記憶は「直す・忘れる」、使った時刻は「大きい方を残す」）。
//   知らない欄は、消さずにそのまま書き戻す（新しい版が足した欄を、古い版の編集で落とさない）。
// 送り直し: 中身がもう同じなら、base が違っても済んだことになる。返事を受け取れなかった書き込みは、同じ物をそのまま送り直してよい。
// 移行: 元に closed を書く → 全部を読む → 行き先へ全部を 1 回で書く → つなぎ先を替える。戻す時は closed を消す。
//   closed がある間は、closed のほかを書けない（conflicts に closed が返る）。base 0 で書くので、2 つの端末が同時に始めても先の 1 つだけになる。
//
// ── 誰が何をできるか ───────────────────────────────────────────────
// 個人: 資格の合った持ち主のホストと端末が、全部を読み書きできる。
// チーム: canReadItem が真の物だけを返す。絞るのは置き場で、受け取った側では絞らない。
// 中身と名前を、ログ・例外の文・要求の path・監査の記録に入れない（見出しは id が名前なので、id も入れない）。

export const LIMITS = Object.freeze({
  id: 200,
  itemBytes: 256 * 1024,
  /** 1 回の write。移行で全部を送れる大きさ（置き場の上限 50 MB と、base などの分） */
  writeBytes: 64 * 1024 * 1024,
  writeItems: 200_000,
  /** 1 人（チームは 1 つ）の、中身の合計 */
  placeBytes: 50 * 1024 * 1024,
  readDefault: 1000,
  readMax: 5000,
});

/** 断りの code と HTTP の状態 */
export const ERRORS = Object.freeze({
  INVALID: 400,       // 形・上限が違う。知らない kind も
  UNAUTHORIZED: 401,  // 資格が合わない
  FORBIDDEN: 403,     // チームで、その人には書けない
  NO_TEAM: 403,       // この置き場はチームの物を受け取らない
  NOT_FOUND: 404,     // その口が無い（古い中継）。NO_STORAGE と同じに扱う
  TOO_LARGE: 413,     // 本文が大きすぎる
  LIMIT: 429,
  FAILED: 500,
  NO_STORAGE: 501,    // 保存先が無い
  FULL: 507,          // 置き場の上限。消す・減らす書き込みは通る
});

/** detail は欄の名前だけ。値を入れない */
export class ItemError extends Error {
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
  }
}

/**
 * 正本の区切り。要求の資格から決める。読み書きは必ずこの 2 つで区切る。
 * @typedef {{ workspaceId: string|null, ownerUid: string }} Scope workspaceId: null は個人。チームでは、ownerUid は区切りに使わない
 */
/**
 * 読み書きする人。要求の資格から決める。
 * @typedef {{ uid: string, role?: string|null, host?: boolean }} Viewer role: チームでの役割。host: チームの共有ホストの資格か
 */
/**
 * @typedef {object} Item
 * @property {string} kind
 * @property {string} id   種類の中で一意
 * @property {number} rev  最後に変えた書き込みの番号。1 件ごとに違い、置き場の中で増え続ける
 * @property {object} data 中身（下の型）
 */
/** @typedef {{ kind: string, id: string, base: number, data: object|null }} Write data が null なら消す */
/** @typedef {{ kind: string, id: string, rev: number }} Mark */

/**
 * 置き場。引数は parse* を通した物。
 * rev は max(前の番号 + 1, 今の時刻のミリ秒) で付ける（バックアップから戻しても、失われた書き込みと同じ番号を使わない）。
 * 消えた物の印（kind・id・rev だけ）はずっと残す。だから「古すぎて答えられない」は無く、長く切れていたホストの書き込みで、消した物が戻らない。
 * epoch は、バックアップから戻した時に必ず変える。チームでは、その人が読めるチャンネルの集まりが変わった時も変える
 * （読めるようになった物は rev が変わらず、読めなくなった物は印を送れないため）。
 * @typedef {object} Place
 * @property {(scope: Scope, viewer: Viewer, query: { kinds: string[]|null, epoch: string|null, since: number, limit: number }) => Promise<{ epoch: string, seq: number, items: Item[], removed: Mark[], more: boolean } | { reset: true }>} read
 *   since より後に変わった物と消えた物を、rev の順に、合わせて limit 件まで。seq は次の since（続きがあれば最後に返した rev、無ければ今の番号）。
 *   読む間に変わった物は、後ろの rev で届く。epoch が違うか、since が今の番号より進んでいれば reset
 * @property {(scope: Scope, viewer: Viewer, items: Write[]) => Promise<{ seq: number, revs: number[] } | { conflicts: Mark[] }>} write
 *   1 回の取引で全部を書くか、何も書かない。revs は items と同じ並び。conflicts の rev は今の番号（一度も無ければ 0）。
 *   bot を消すと、その bot の子（childOfBot）も同じ取引で消える。無い bot の子は書けない（conflicts に、その bot が返る）
 * @property {(scope: Scope, viewer: Viewer, onChange: () => void) => Promise<() => void>} watch
 *   変わるたびに、書き込みが済んでから知らせる（まとめてよい）。返り値でやめる
 */

// ── 中身 ────────────────────────────────────────────────────────
// 時刻はミリ秒。ここに無い欄も断らず、そのまま保つ。ホストだけに意味がある値は、名前のとおりホストごとの物に置く。

/** @typedef {{ uid: string, addedBy: string|null, addedAt: number, notify?: 'all'|'mentions'|'off' }} Person */
/**
 * id はチャンネルの id。最後の投稿の時刻と作業フォルダーは持たない（投稿とスレッドはホストにある）。
 * @typedef {object} ChannelData
 * @property {'channel'|'dm'|'direct'} kind
 * @property {string} name
 * @property {true} [home]       一時チャット。置き場に 1 つ
 * @property {string} purpose
 * @property {string} memo
 * @property {boolean} [notify]
 * @property {string} [botId]    dm の相手
 * @property {string[]} members  bot の id
 * @property {Person[]} [people] 見える人。チームでは必ず、持ち主も含めて全員を書く（置き場はホストの持ち主を知らない）
 * @property {string} [createdBy]
 * @property {object[]|null} statuses スレッドの状態の組（web/channels/thread-statuses.mjs）。null は既定
 * @property {number} createdAt
 * @property {number} [archivedAt]
 */
/** id は見出しの名前（同じ名前は 1 つになる）。改名は、消すのと足すのを 1 回で書く @typedef {{ icon: string, order: number }} HeadingData */
/** bot の動かし方。候補にその PC に無いアカウントがあれば、ホストが飛ばす @typedef {{ backend: string, model: string, effort: string, mode: string, routing?: object }} BotRun */
/**
 * @typedef {object} BotData
 * @property {string} name
 * @property {string} icon
 * @property {number|null} color
 * @property {string} persona
 * @property {BotRun} run          メインのホストの動かし方。ほかのホストの既定にもなる
 * @property {string|null} usualHostId メインのホスト
 * @property {boolean} sendToOthers
 * @property {object} pulse
 * @property {object} memory       記憶の自動整理の設定
 * @property {number} createdAt
 * @property {number} updatedAt
 */
/**
 * bot のホストごとの設定。id は botHostId(botId, hostId)。
 * @typedef {object} BotHostData
 * @property {string} botId
 * @property {string} hostId
 * @property {boolean} own        true ならこのホスト専用の run を使う。false に戻しても run は残す
 * @property {BotRun|null} run
 * @property {string} account     エージェントのアカウント（'' は既定）
 * @property {string} endpoint    互換の接続先（'' は公式）
 * @property {{ path: string, access: 'ro'|'rw' }[]} folders
 */
/** 記憶 1 件。今の markdown の 1 行と同じ中身（core/memory/store.mjs の entry。hadMeta は無し）と、覚えたホストの印 h @typedef {{ botId: string, text: string, at: number, updatedAt: number, h?: string }} MemoryData */
/** 記憶の変更履歴。足すだけ。記憶の変更と必ず同じ write に入れる。bot の会話が「どこまで渡したか」は、この物の rev で比べる @typedef {{ botId: string, op: string, id: string, at: number }} MemoryLogData */
/** 記憶を使った最後の時刻。id は記憶の id。同じ日の 2 回目からは書かない @typedef {{ botId: string, at: number }} MemoryUseData */
/** bot 全体の ToDo（core/todos.mjs の項目） @typedef {{ botId: string, title: string, text: string, status: 'todo'|'doing'|'done', order: number, after: string[], links: object[] }} TodoData */
/** ルーティンの定義。最後に動いた時刻と、次に動く時刻の元はホストに置く @typedef {{ name: string, botId: string, channelId: string, hostId: string, prompt: string, trigger: object, mode: string, approvalTimeoutMin: number, notify: string, paused: boolean, createdBy: object, createdAt: number }} RoutineData */
/** 移行中・移行済みの印。id は 'closed' だけ。to は移り先（移している間は null） @typedef {{ at: number, by: string, to: string|null }} ClosedData */

export const CLOSED = 'closed';
export const botHostId = (botId, hostId) => `${botId}:${hostId}`;

function need(ok, detail) {
  if (!ok) throw new ItemError('INVALID', detail);
}
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isTime = v => Number.isSafeInteger(v) && v >= 0;
const isString = v => typeof v === 'string';
const isBool = v => typeof v === 'boolean';
const isId = v => isString(v) && v.length > 0 && v.length <= LIMITS.id && !v.includes('\0') && v.isWellFormed();
const isIds = v => Array.isArray(v) && v.every(isId);
const optional = check => v => v === undefined || check(v);
const nullable = check => v => v === null || check(v);
const oneOf = (...values) => v => values.includes(v);
const isRun = v => isObject(v) && [v.backend, v.model, v.effort, v.mode].every(isString) && optional(isObject)(v.routing);
const isPerson = v => isObject(v) && isId(v.uid) && nullable(isId)(v.addedBy) && isTime(v.addedAt) && optional(oneOf('all', 'mentions', 'off'))(v.notify);
const isPeople = v => Array.isArray(v) && v.every(isPerson) && new Set(v.map(p => p.uid)).size === v.length;
const isFolder = v => isObject(v) && isString(v.path) && v.path.length > 0 && oneOf('ro', 'rw')(v.access);

/** 種類ごとの、欄の検査。長さの上限は画面と操作の側が持ち、ここは 1 件の大きさだけを見る */
const KINDS = {
  channel: {
    kind: oneOf('channel', 'dm', 'direct'), name: isString, home: optional(oneOf(true)), purpose: isString, memo: isString, notify: optional(isBool),
    botId: optional(isId), members: isIds, people: optional(isPeople), createdBy: optional(isId), statuses: nullable(v => Array.isArray(v) && v.every(isObject)), createdAt: isTime, archivedAt: optional(isTime),
  },
  heading: { icon: isString, order: Number.isFinite },
  bot: {
    name: v => isString(v) && v.length > 0, icon: isString, color: nullable(Number.isSafeInteger), persona: isString, run: isRun, usualHostId: nullable(isId),
    sendToOthers: isBool, pulse: isObject, memory: isObject, createdAt: isTime, updatedAt: isTime,
  },
  bot_host: { botId: isId, hostId: isId, own: isBool, run: nullable(isRun), account: isString, endpoint: isString, folders: v => Array.isArray(v) && v.every(isFolder) },
  memory: { botId: isId, text: v => isString(v) && v.length > 0, at: isTime, updatedAt: isTime, h: optional(isId) },
  memory_log: { botId: isId, op: v => isString(v) && v.length > 0, id: isId, at: isTime },
  memory_use: { botId: isId, at: isTime },
  todo: { botId: isId, title: isString, text: isString, status: oneOf('todo', 'doing', 'done'), order: Number.isFinite, after: isIds, links: v => Array.isArray(v) && v.every(isObject) },
  routine: {
    name: v => isString(v) && v.length > 0, botId: isId, channelId: isId, hostId: isId, prompt: isString, trigger: isObject, mode: isString,
    approvalTimeoutMin: Number.isFinite, notify: isString, paused: isBool, createdBy: isObject, createdAt: isTime,
  },
  [CLOSED]: { at: isTime, by: isId, to: nullable(isString) },
};

/** bot と一緒に消える種類。どれも botId を持つ。ルーティン・DM・チャンネルの members は、消す側が同じ write で書く */
export const childOfBot = kind => ['bot_host', 'memory', 'memory_log', 'memory_use', 'todo'].includes(kind);

/** 中身の大きさ（上限の数え方。UTF-8 の JSON） */
export const itemBytes = json => new TextEncoder().encode(json).length;

export function parseData(kind, id, data) {
  need(Object.hasOwn(KINDS, kind), 'kind');
  need(isObject(data), `${kind}.data`);
  for (const [field, check] of Object.entries(KINDS[kind])) need(check(data[field]), `${kind}.${field}`);
  if (kind === 'channel') {
    need((data.kind === 'dm') === (data.botId !== undefined), 'channel.botId');
    need(data.kind !== 'direct' || data.people?.length === 2, 'channel.people');
  }
  if (kind === 'bot_host') need(id === botHostId(data.botId, data.hostId), 'bot_host.id');
  if (kind === CLOSED) need(id === CLOSED, 'closed.id');
  need(itemBytes(JSON.stringify(data)) <= LIMITS.itemBytes, `${kind} size`);
  return data;
}

/** @param {Scope} scope チームの物だけの決まりを確かめるため */
export function parseWrite(body, scope) {
  need(isObject(body) && Array.isArray(body.items) && body.items.length > 0 && body.items.length <= LIMITS.writeItems, 'items');
  const seen = new Set();
  return body.items.map((item) => {
    need(isObject(item) && isId(item.id) && Object.hasOwn(KINDS, item.kind), 'item');
    const { kind, id, base, data } = item;
    need(isTime(base), 'base');
    if (data !== null) {
      parseData(kind, id, data);
      if (kind === 'channel' && scope.workspaceId !== null) need(data.home === undefined && data.people?.length > 0, 'channel.people');
    }
    const key = `${kind}\n${id}`;
    need(!seen.has(key), 'same item');
    seen.add(key);
    return { kind, id, base, data };
  });
}

export function parseRead(body) {
  need(isObject(body), 'read');
  const { kinds = null, epoch = null, since = 0, limit = LIMITS.readDefault } = body;
  need(kinds === null || (isIds(kinds) && kinds.length > 0), 'kinds');
  need(isTime(since) && (epoch === null ? since === 0 : isId(epoch)), 'since');
  need(Number.isSafeInteger(limit) && limit >= 1 && limit <= LIMITS.readMax, 'limit');
  return { kinds, epoch, since, limit };
}

// ── チームで見える範囲 ───────────────────────────────────────────────

/** そのチャンネルを読める人か。人の並びだけで決める（役割では広げない。人どうしの DM は当事者の 2 人だけになる） */
export const canReadChannel = (viewer, channel) => channel.people.some(p => p.uid === viewer.uid);

/**
 * チームの物を、その人に返してよいか。個人の物には使わない（区切りだけで決まる）。
 * チャンネルに付く物は、そのチャンネルが読める人だけ。bot・見出し・移行の印は全員。
 * 記憶・記憶の履歴・bot 全体の ToDo・bot のホストごとの設定（フォルダーのパス）は、組織の owner と admin だけ。
 * 共有ホストは bot を動かすので全部を読み、つないできた人への絞りは今までどおりホストがする。
 * @param {Viewer} viewer
 * @param {{ kind: string, id: string, data: object }} item
 * @param {(channelId: string) => ChannelData|undefined} channelOf
 */
export function canReadItem(viewer, { kind, data }, channelOf) {
  if (viewer.host) return true;
  if (kind === 'channel') return canReadChannel(viewer, data);
  if (kind === 'routine') {
    const channel = channelOf(data.channelId);
    return Boolean(channel) && canReadChannel(viewer, channel);
  }
  return !childOfBot(kind) || ['owner', 'admin'].includes(viewer.role);
}
