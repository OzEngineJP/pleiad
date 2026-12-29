// 宛先の型と鍵（docs: workspace-architecture 段 2）。画面が持つホストの印は、いつも実際のホストの ID（HostId）で、
// 「手元」を表す別名（'local'）は持たない。自分のホストの ID は、接続の hello（ready フレームの hostId）で知る。
// 分からないときは推測せず、NO_HOST で失敗する。
// @ts-check

/** @typedef {string & { readonly __brand: 'HostId' }} HostId ホストの中継の ID（/^[a-z2-7]{26}$/）。画面の中ではこの型だけが宛先になる */
/** @typedef {{ readonly hostId: HostId, readonly sessionId: string }} ConversationRef 会話の宛先。id だけでは宛先にならない */
/** @typedef {{ readonly hostId: HostId, readonly channelId: string }} ChannelRef チャンネルの宛先 */

export const NO_HOST = 'NO_HOST';

const HOST_ID_PATTERN = /^[a-z2-7]{26}$/;

/**
 * 実際のホストの ID の形か。形に合わないもの（前の版が手元の印として保存した 'local' など）は「ホストの印が無い」ものとして扱う
 * @param {unknown} value
 * @returns {value is HostId}
 */
export const isHostId = (value) => typeof value === 'string' && HOST_ID_PATTERN.test(value);

/** 宛先のホストが分からない失敗。呼んだ側が宛先を渡す（手元へ倒さない） */
export function noHost(detail = '') {
  return Object.assign(new Error(`${NO_HOST}${detail ? `: ${detail}` : ''}`), { code: NO_HOST });
}

/** @param {unknown} error */
export const isNoHost = (error) => /** @type {any} */ (error)?.code === NO_HOST;

/**
 * HostId の形の文字列だけを HostId とみなす。それ以外は NO_HOST で失敗する
 * @param {unknown} value
 * @param {string} [detail]
 * @returns {HostId}
 */
export function hostIdOf(value, detail = '') {
  if (!isHostId(value)) throw noHost(detail);
  return value;
}

/**
 * @param {unknown} hostId
 * @param {string} sessionId
 * @returns {ConversationRef}
 */
export function conversationRef(hostId, sessionId) {
  return { hostId: hostIdOf(hostId, 'conversation'), sessionId };
}

/**
 * @param {unknown} hostId
 * @param {string} channelId
 * @returns {ChannelRef}
 */
export function channelRef(hostId, channelId) {
  return { hostId: hostIdOf(hostId, 'channel'), channelId };
}

const SEPARATOR = '\u0000';

/**
 * 画面が覚える鍵（受領・未読・開き閉じ）の唯一の形。同じ id を別のホストが名乗っても混ざらない。
 * @param {unknown} hostId
 * @param {string} id
 * @returns {string}
 */
export function placeKey(hostId, id) {
  return `${hostIdOf(hostId, 'placeKey')}${SEPARATOR}${id}`;
}

/**
 * placeKey の逆。形が違う鍵（古い方式で書かれたもの）は null
 * @param {unknown} key
 * @returns {{ hostId: HostId, id: string } | null}
 */
export function parsePlaceKey(key) {
  if (typeof key !== 'string') return null;
  const at = key.indexOf(SEPARATOR);
  if (at <= 0) return null;
  const hostId = key.slice(0, at);
  return isHostId(hostId) ? { hostId, id: key.slice(at + 1) } : null;
}

// この画面が最初につないだホスト（自分のホスト）の ID の出どころ。hello が届くまで空
/** @type {() => string} */
let ownSource = () => '';
/** @type {() => boolean} */
let absentSource = () => false;

/**
 * 画面の入口が、自分のホストの ID の出どころ（hello の hostId・Plus の土台のホスト）を渡す
 * @param {(() => string) | null | undefined} source
 * @param {(() => boolean) | null} [absent] この画面には自分のホストが無い、と分かっているか
 */
export function setOwnHostSource(source, absent) {
  ownSource = typeof source === 'function' ? source : () => '';
  absentSource = typeof absent === 'function' ? absent : () => false;
}

/**
 * この画面には自分のホストが無いか。ブラウザー版で、クラウドのホストをまだ作っていない・停止中のディスクを読むだけの間。
 * 自分の ID がまだ分からないだけの間（hello の前・読み込みの途中）は偽
 */
export function hasNoOwnHost() {
  return absentSource();
}

/** 自分のホストの ID。まだ分からなければ null */
export function ownHostIdOrNull() {
  const id = ownSource();
  return isHostId(id) ? id : null;
}

/** 自分のホストの ID。hello が届く前など分からなければ NO_HOST で失敗する */
export function ownHostId() {
  const id = ownHostIdOrNull();
  if (!id) throw noHost('own host');
  return id;
}

/**
 * 行・チャンネルの hostId。自分のホスト自身が返した行は hostId を持たない（null / undefined / 空）ので、自分のホストの ID に直す。
 * 持っていればそのまま。自分の ID が分からないうちに空の行を見たら NO_HOST で失敗する。
 * @param {unknown} hostId
 * @returns {HostId}
 */
export function hostOrOwn(hostId) {
  return isHostId(hostId) ? hostId : ownHostId();
}

/**
 * hostOrOwn の、失敗しない版。描画の経路用。自分の ID がまだ分からず行にも無ければ null（宛先には使わない）
 * @param {unknown} hostId
 * @returns {HostId | null}
 */
export function hostOrOwnOrNull(hostId) {
  return isHostId(hostId) ? hostId : ownHostIdOrNull();
}

/** 作業ツリー・共有 ToDo の変更は、同じホストの欄だけに反映する。印のない手元の出来事は自分の ID で比べる。
 * @param {unknown} sourceHost
 * @param {unknown} panelHost
 */
export function matchesPanelHost(sourceHost, panelHost) {
  const source = sourceHost ?? ownHostIdOrNull();
  return isHostId(source) && source === (panelHost ?? ownHostIdOrNull());
}

/**
 * その ID が自分のホストか（自分の ID がまだ分からなければ偽）
 * @param {unknown} hostId
 */
export function isOwnHost(hostId) {
  const own = ownHostIdOrNull();
  return own !== null && hostId === own;
}

/**
 * ホストの印があり、それが自分のホストではない（住所に印が無いのは、発行したホスト＝自分のホストの意味）
 * @param {unknown} hostId
 */
export function isOtherHost(hostId) {
  return isHostId(hostId) && !isOwnHost(hostId);
}

/** @typedef {{ ownerName?: unknown, ownerDisplayName?: unknown, owner?: { displayName?: unknown, name?: unknown } }} HostOwnerFields */

/**
 * Plus の版によって異なる持ち主の表示名を読む。無ければ空文字。
 * @param {HostOwnerFields} host
 */
export function hostOwnerName(host) {
  const owner = host?.owner;
  for (const value of [host?.ownerName, host?.ownerDisplayName, owner?.displayName, owner?.name]) {
    const name = typeof value === 'string' ? value.trim() : '';
    if (name) return name;
  }
  return '';
}

/**
 * Plus のホスト一覧で画面と通信が共有する項目。ほかの人のホストには mine: false を残す。
 * @param {HostOwnerFields & { id: string, name?: string, kind?: string, status?: string,
 *   mine?: boolean, updateRequired?: boolean, workspaces?: readonly object[] }} host
 */
export function hostSummary(host) {
  const { id, name, kind, status, mine, updateRequired, workspaces } = host;
  const ownerName = hostOwnerName(host);
  return {
    id, name, kind, status,
    ...(mine === false && { mine: false }),
    ...(updateRequired === true && { updateRequired: true }),
    ...(ownerName && { ownerName }),
    ...(Array.isArray(workspaces) && { workspaces }),
  };
}
