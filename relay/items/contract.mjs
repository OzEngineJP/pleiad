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
//   どちらの本文にも workspaceId?: string を付けられる。チームの物は、その組織の id を必ず書く。無ければ個人の物。
//     資格で使えない組織・個人の区切りの id・形の違う id は FORBIDDEN。1 つの区切りだけの資格（クラウドホスト）でも省かず、違えば FORBIDDEN。
//     チームの物を受け取らない置き場は NO_TEAM。
//   変化の合図は、一覧の行と同じ GET /v1/rows/events に載せる（中身は無い）。
//   断り: { error: code }。code は ERRORS の鍵。
//
// ── 使い方 ───────────────────────────────────────────────────────
// 読む: epoch なし・since 0 から始め、more の間は返った epoch と seq で続きを読む。以後は合図のたびに同じ続きを読む。
//   reset なら、写しを捨てて最初から読む。知らない kind は飛ばす。
// 書く: base は、写しにあるその物の rev（見たことが無ければ 0）。1 つでも合わなければ何も書かれず、合わなかった物が返る。続きを読んでから、
//   今の中身に同じ操作をやり直す（使った時刻は「大きい方を残す」）。記憶と bot 全体の ToDo は、変えた欄だけを当て、同じ欄がほかで変わっていれば置き場の方を残す。
//   知らない欄は、消さずにそのまま書き戻す（新しい版が足した欄を、古い版の編集で落とさない）。
// 送り直し: 中身がもう同じなら、base が違っても済んだことになる。返事を受け取れなかった書き込みは、同じ物をそのまま送り直してよい。
// 移行: 元に closed を書く → 全部を読む → 行き先へ全部を 1 回で書く → つなぎ先を替える。戻す時は closed を消す。
//   closed がある間は、closed のほかを書けない（conflicts に closed が返る）。base 0 で書くので、2 つの端末が同時に始めても先の 1 つだけになる。
//
// ── 誰が何をできるか ───────────────────────────────────────────────
// 個人: 資格の合った持ち主のホストと端末が、全部を読み書きできる。
// チーム: canReadItem が真の物だけを返し、canWriteItems が真の write だけを書く。絞るのは置き場で、受け取った側では絞らない。
//   人が直接書けるのは、今ホストの操作でできることだけ。種類ごとの決まりは canWriteItems にある。
//   全部を読み書きするのは、isTeamHost が真のホスト（持ち主が owner・admin の共有ホスト）だけ。ほかのホストは、共有していても、PC でもクラウドでも、
//   その持ち主本人として読み書きする（ホストの持ち主は、そのホストにある写しを読める）。役割は要求のたびに引くので、下がれば次の読み書きから狭くなる。
//   加えて、共有しているホストは、そのホストの印（hostMarkOf）が付いた物を読み書きできる。元からそのホストが手元に持っていた物なので、新しく見える物は増えない。
//   共有を外すか、持ち主がメンバーでなくなると、印が自分の物でも読めない。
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
  /** 1 回の read で返す中身の合計。遅い回線でも、1 回の返事が期限の中で届く大きさ */
  readBytes: 4 * 1024 * 1024,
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
 * チームでは viewerOf で作る。
 * @typedef {{ uid: string, role?: string|null, host?: boolean, hostId?: string }} Viewer uid・role: 読み書きする人（ホストの資格なら、その持ち主）と、チームでの今の役割。
 *   host: ホストの資格で、isTeamHost が真か。hostId: 組織に共有しているホストの資格の時だけ、その id（物に付く印と同じ形の id）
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
 * epoch は、バックアップから戻した時に必ず変える。チームでは、その人が読めるチャンネルの集まりか、viewer の role・host・hostId が変わった時も変える
 * （読めるようになった物は rev が変わらず、読めなくなった物は印を送れないため）。
 * @typedef {object} Place
 * @property {(scope: Scope, viewer: Viewer, query: { kinds: string[]|null, epoch: string|null, since: number, limit: number }) => Promise<{ epoch: string, seq: number, items: Item[], removed: Mark[], more: boolean } | { reset: true }>} read
 *   since より後に変わった物と消えた物を、rev の順に、合わせて limit 件まで、中身の合計は LIMITS.readBytes まで（1 件は必ず返す）。seq は次の since（続きがあれば最後に返した rev、無ければ今の番号）。
 *   読む間に変わった物は、後ろの rev で届く。epoch が違うか、since が今の番号より進んでいれば reset。
 *   チームでは、消えた物も、消える前に読めた人とホストにだけ返す（id と、消えたことが漏れるため）。中身を捨てた後も決められるように、
 *   置き場は最後の印（hostMarkOf）とルーティンの投稿先を、bot と一緒に消えた物も含めて残し、canReadItem の hostId に渡す。
 *   印か投稿先が替わって読めなくなった物も、前に読めたホストと人には removed で返す
 * @property {(scope: Scope, viewer: Viewer, items: Write[]) => Promise<{ seq: number, revs: number[] } | { conflicts: Mark[] }>} write
 *   1 回の取引で全部を書くか、何も書かない。revs は items と同じ並び。conflicts の rev は今の番号（一度も無ければ 0）。
 *   チームでは、同じ取引の中で次の順に見る: 今ある物か消えた物が canReadItem で偽なら FORBIDDEN（番号を返さない）→ 版の食い違いを conflicts で返す
 *   → 中身が今と同じ物を除いた残りが、canWriteItems で偽なら FORBIDDEN。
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
/**
 * bot の動かし方。候補にその PC に無いアカウントがあれば、ホストが飛ばす。
 * accounts は、使うアカウントの番号 → 持ち主の目印（組織とメールから作った SHA-256 の 16 進）。番号はホストごとに違うので、別のホストは、
 * 目印の同じ自分のアカウントへ読み替える。bot はチームの全員が読めるので、メールや組織の名前そのものは断る。
 * @typedef {{ backend: string, model: string, effort: string, mode: string, routing?: object, accounts?: Record<string, string> }} BotRun
 */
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
/** 記憶の変更履歴。id は記憶の id、h はその記憶の印。足すだけ。op 'kept' は、ほかの端末の変更を残して当てなかった記録。記憶の変更と必ず同じ write に入れる。bot の会話が「どこまで渡したか」は、この物の rev で比べる @typedef {{ botId: string, op: string, id: string, at: number, h?: string }} MemoryLogData */
/** 記憶を使った最後の時刻。id は記憶の id。h はその記憶の印。同じ日の 2 回目からは書かない @typedef {{ botId: string, at: number, h?: string }} MemoryUseData */
/** bot 全体の ToDo（core/todos.mjs の項目）と、作ったホストの印 h @typedef {{ botId: string, title: string, text: string, status: 'todo'|'doing'|'done', order: number, after: string[], links: object[], h?: string }} TodoData */
/** ルーティンの定義。最後に動いた時刻と、次に動く時刻の元はホストに置く @typedef {{ name: string, botId: string, channelId: string, hostId: string, prompt: string, trigger: object, mode: string, approvalTimeoutMin: number, notify: string, paused: boolean, createdBy: object, createdAt: number }} RoutineData */
/**
 * 移行中・移行済みの印。id は 'closed' だけ。to は移り先（移している間は null）。
 * requestId と channels は移した後の印にだけある。requestId は前のリンクをたどるためのページの移行依頼の id。
 * channels は、行き先の方に寄せた 1 つだけのチャンネルの、元の id から行き先の id への対応。
 * @typedef {{ at: number, by: string, to: string|null, requestId?: string, channels?: Record<string, string> }} ClosedData
 */

export const CLOSED = 'closed';
export const botHostId = (botId, hostId) => `${botId}:${hostId}`;

function need(ok, detail) {
  if (!ok) throw new ItemError('INVALID', detail);
}
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isTime = v => Number.isSafeInteger(v) && v >= 0;
const isString = v => typeof v === 'string';
const isBool = v => typeof v === 'boolean';
const isId = v => isString(v) && v.length > 0 && v.length <= LIMITS.id && !v.includes('\0') && !/\p{Surrogate}/u.test(v);
const isIds = v => Array.isArray(v) && v.every(isId);
const optional = check => v => v === undefined || check(v);
const nullable = check => v => v === null || check(v);
const oneOf = (...values) => v => values.includes(v);
const isAccounts = v => isObject(v) && Object.entries(v).every(([id, owner]) => isId(id) && isString(owner) && /^[0-9a-f]{64}$/.test(owner));
const isRun = v => isObject(v) && [v.backend, v.model, v.effort, v.mode].every(isString) && optional(isObject)(v.routing) && optional(isAccounts)(v.accounts);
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
  memory_log: { botId: isId, op: v => isString(v) && v.length > 0, id: isId, at: isTime, h: optional(isId) },
  memory_use: { botId: isId, at: isTime, h: optional(isId) },
  todo: { botId: isId, title: isString, text: isString, status: oneOf('todo', 'doing', 'done'), order: Number.isFinite, after: isIds, links: v => Array.isArray(v) && v.every(isObject), h: optional(isId) },
  routine: {
    name: v => isString(v) && v.length > 0, botId: isId, channelId: isId, hostId: isId, prompt: isString, trigger: isObject, mode: isString,
    approvalTimeoutMin: Number.isFinite, notify: isString, paused: isBool, createdBy: isObject, createdAt: isTime,
  },
  [CLOSED]: { at: isTime, by: isId, to: nullable(isString) },
};

/** bot と一緒に消える種類。どれも botId を持つ。ルーティン・DM・チャンネルの members は、消す側が同じ write で書く */
export const childOfBot = kind => ['bot_host', 'memory', 'memory_log', 'memory_use', 'todo'].includes(kind);

const MARK_FIELDS = { bot_host: 'hostId', routine: 'hostId', memory: 'h', memory_log: 'h', memory_use: 'h', todo: 'h' };
/** ホストの印。その物がどのホストの物か。印の無い物と、印を持たない種類は undefined */
export const hostMarkOf = ({ kind, data }) => (Object.hasOwn(MARK_FIELDS, kind) ? data?.[MARK_FIELDS[kind]] : undefined);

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

/** 組織の bot を管理する人か */
const manages = viewer => ['owner', 'admin'].includes(viewer.role);
/** 組織で働く人か（ゲストと、組織に居ない人は違う） */
const works = viewer => manages(viewer) || viewer.role === 'member';

/**
 * チームの物を全部読み書きできるホストか（Viewer.host）。偽なら、その持ち主本人として読み書きする。
 * クラウドにも持ち主の個人がいて、普通のメンバーも共有できるので、PC と区別しない。
 * @param {{ shared: boolean, role?: string|null }} host shared: その組織に共有しているか。role: 持ち主の今の役割
 */
export const isTeamHost = ({ shared, role }) => shared && manages({ role });

/**
 * チームの要求の Viewer。書く時は、同じ取引の中で引き直した値から作る。
 * @param {{ uid: string, role: string|null, hostId?: string, shared?: boolean }} who uid・role: 人か、ホストの持ち主。hostId・shared: ホストの資格の時だけ
 * @returns {Viewer}
 */
export const viewerOf = ({ uid, role, hostId, shared = false }) => ({
  uid, role, host: isTeamHost({ shared, role }), ...(shared && hostId && works({ role }) ? { hostId } : {}),
});
const isMine = (viewer, mark) => viewer.hostId !== undefined && mark === viewer.hostId;

/** そのチャンネルを読める人か。人の並びだけで決める（役割では広げない。人どうしの DM は当事者の 2 人だけになる） */
export const canReadChannel = (viewer, channel) => channel.people.some(p => p.uid === viewer.uid);

/**
 * チームの物を、その人に返してよいか。個人の物には使わない（区切りだけで決まる）。
 * チャンネルに付く物は、そのチャンネルが読める人だけ。bot・見出し・移行の印は全員。
 * 記憶・記憶の履歴・bot 全体の ToDo・bot のホストごとの設定（フォルダーのパス）は、組織の owner と admin だけ。
 * 共有しているホストは、自分の印が付いた物も読める。viewer.host のホストは全部を読み、つないできた人への絞りは今までどおりホストがする。
 * @param {Viewer} viewer
 * @param {{ kind: string, data: object|null, hostId?: string }} item 消えた物は、残しておいた印を hostId に渡す（data は、ルーティンなら最後の { channelId }、チャンネルなら最後の { people }、ほかは null）
 * @param {(channelId: string) => ChannelData|undefined} channelOf
 */
export function canReadItem(viewer, { kind, data, hostId = hostMarkOf({ kind, data }) }, channelOf) {
  if (viewer.host || isMine(viewer, hostId)) return true;
  if (kind === 'channel') return canReadChannel(viewer, data);
  if (kind === 'routine') {
    const channel = channelOf(data.channelId);
    return Boolean(channel) && canReadChannel(viewer, channel);
  }
  return !childOfBot(kind) || manages(viewer);
}

// ── チームで書ける範囲 ───────────────────────────────────────────────

/** 欄の並び順を問わない比べ方（保存先が並びを変えることがある） */
export function equal(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && equal(a[key], b[key]));
}
const joins = (viewer, person, isMember) => isMember(person.uid) && person.addedBy === viewer.uid && person.notify === undefined;

function canCreateChannel(viewer, data, isMember, createsBot) {
  if (!canReadChannel(viewer, data) || !data.people.every(p => joins(viewer, p, isMember))) return false;
  if (data.kind === 'direct') return data.createdBy === undefined || data.createdBy === viewer.uid;
  return data.createdBy === viewer.uid && (data.kind === 'channel' || (data.people.length === 1 && createsBot(data.botId)));
}

function canChangeChannel(viewer, before, data, isMember) {
  // 変える前の並びで見る。書く中身の並びに自分を足しても、書けるようにはならない
  if (!canReadChannel(viewer, before) || before.kind === 'direct') return false;
  const removes = manages(viewer) || before.createdBy === viewer.uid;
  if (data === null) return before.kind === 'channel' && before.archivedAt !== undefined && removes;
  if (!['kind', 'botId', 'createdBy', 'createdAt'].every(field => before[field] === data[field])) return false;
  if (before.kind === 'dm') return equal(before.people, data.people);
  const next = new Map(data.people.map(p => [p.uid, p])), known = new Set(before.people.map(p => p.uid));
  return before.people.every(p => (next.has(p.uid) ? equal(p, next.get(p.uid)) : removes || p.uid === viewer.uid))
    && data.people.every(p => known.has(p.uid) || joins(viewer, p, isMember));
}

/** 自分のホストの物として書けるか。足す物の印と、前からある（消した物を戻す時も含む）物の印が、どれも自分であること */
function canWriteMarked(viewer, { kind, id, base, data }, { dataOf, markOf, addedMemories, canPostTo }) {
  const mine = mark => isMine(viewer, mark);
  const before = dataOf(kind, id);
  if (viewer.hostId === undefined || !Object.hasOwn(MARK_FIELDS, kind) || (!data && !before)) return false;
  if ((data && !mine(hostMarkOf({ kind, data }))) || ((before || base !== 0) && !mine(markOf(kind, id)))) return false;
  // 投稿先を読めなくなったルーティンも、消すことだけはできる（止めも消しもできない物を残さない）
  if (kind === 'routine') return !data || [before, data].every(at => !at || canPostTo(at.channelId));
  // 履歴と使った時刻は、自分の印の記憶の分だけ（記憶は、同じ write で足す物でもよい）
  const isMyMemory = memory => mine(markOf('memory', memory)) || addedMemories.has(memory);
  if (kind === 'memory_log') return base === 0 && isMyMemory(data.id);
  return kind !== 'memory_use' || isMyMemory(id);
}

/**
 * チームの 1 回の write を、その人が書いてよいか。1 件でも書けなければ偽で、何も書かない。個人の物には使わない。
 * - チャンネル: 作るのはメンバー（作った人は自分。入れるのは組織に居る人だけ）。直すのは、変える前の並びに居る人。
 *   人を外す・アーカイブした物を消すのは、並びに居る人のうち、作った人と owner・admin。自分が抜けるのは誰でもできる。
 *   いま居る人の欄・作った人・種類は書き換えられない
 * - 人どうしの DM: 作るのは当事者。作った後は変えられない
 * - bot の DM: bot と同じ write で、自分だけのものとして作る。人は足せない
 * - bot: 作るのはメンバー（使用量による選び方と、心拍の投稿先は入れられない）。直す・消すのは owner と admin
 * - 記憶・使った時刻・bot 全体の ToDo・bot のホストごとの設定: owner と admin。記憶の履歴は足すだけ
 * - 自分のホストの印が付いた物（canWriteMarked）: 共有しているホスト。ほかのホストの印は付けられず、印は替えられない。
 *   ルーティンを足す・直すのは、投稿先を持ち主が読める時だけ。消すのは、読めなくなった後もできる
 * - 見出し: 共有しているホスト。全員で 1 つの組なので、印を付けずに、どれでも直せる
 * - 移行の印: viewer.host のホストだけ
 * viewer.host のホストは、つないできた人が書けるかを自分の関所で確かめてから書くので、全部を書ける。
 * @param {Viewer} viewer
 * @param {Write[]} writes 中身が今と変わる物だけ
 * @param {(kind: string, id: string) => object|undefined} dataOf 書く前の中身。無い物と消した物は undefined
 * @param {(uid: string) => boolean} isMember その組織に今居る人か
 * @param {(kind: string, id: string) => string|undefined} markOf 書く前の印（hostMarkOf）。消した物は、残しておいた最後の印
 */
export function canWriteItems(viewer, writes, dataOf, isMember, markOf) {
  if (viewer.host) return true;
  if (!works(viewer)) return false;
  // 1 件ごとに全部を探すと件数の 2 乗になるので、先に 1 回だけ集める
  const idsOf = (kind, test) => new Set(writes.filter(w => w.kind === kind && test(w)).map(w => w.id));
  const writtenBots = idsOf('bot', w => w.data !== null), addedMemories = idsOf('memory', w => w.base === 0 && isMine(viewer, hostMarkOf(w)));
  const createsBot = id => writtenBots.has(id) && !dataOf('bot', id);
  const postable = new Map();
  const canPostTo = (channelId) => {
    if (!postable.has(channelId)) postable.set(channelId, canReadItem(viewer, { kind: 'routine', data: { channelId } }, id => dataOf('channel', id)));
    return postable.get(channelId);
  };
  return writes.every((write) => {
    const { kind, id, base, data } = write;
    const before = dataOf(kind, id);
    if (kind === 'heading') return viewer.hostId !== undefined;
    if (canWriteMarked(viewer, write, { dataOf, markOf, addedMemories, canPostTo })) return true;
    // 消した物を同じ id で戻すのは、作るのとは違う（今の操作に無い）
    if (!before && (base !== 0 || data === null)) return false;
    if (kind === 'channel') return before ? canChangeChannel(viewer, before, data, isMember) : canCreateChannel(viewer, data, isMember, createsBot);
    if (kind === 'bot') return manages(viewer) || (!before && data.run.routing === undefined && !data.pulse.channelId);
    return childOfBot(kind) && manages(viewer) && (kind !== 'memory_log' || !before);
  });
}
