// いま見ている場所のアドレス（会話・チャンネル・スレッド・投稿・bot のページ・ルーティン）を 1 つの形にまとめる。
// 開く口（通知の一覧・脇の検索・脇の行・スレッドの開閉）はここの go() を通し、見ている場所は note() で控えて
// 再読み込みでも戻れるように URL へ残す。前の版で localStorage に保存した場所は起動時の候補にする。
// アドレス: { channelId: 'home' | チャンネルの id, sessionId?, uuid?, threadId?, postId?, botId?, routineId? }
//   会話（一時チャットのスレッド）は channelId 'home' と sessionId。発言へ送るなら uuid。
//   スレッドは channelId と threadId。投稿へ送るなら postId。bot のページは botId、ルーティンは routineId。
// web/view-state.mjs（バックグラウンドの詳細の開閉の引き継ぎ）とは別物。
export const HOME = 'home';
export const VIEW_KEY = 'agent-host-view';
const BOT_VIEW_KEY = 'agent-host-bot-view';
const LEGACY_SESSION_KEY = 'agent-host-current';

const str = (v) => (typeof v === 'string' && v ? v : null);

// Native notifications carry a single destination string. The same address
// without the post identifies the viewport for presence and deduplication.
export function channelNoticeId({ channelId, threadId, postId } = {}) {
  return channelId ? `channel:${channelId}:${threadId ?? ''}:${postId ?? ''}` : null;
}

export function channelNoticeAddress(id) {
  const match = /^channel:([^:]+):([^:]*):([^:]*)$/.exec(id);
  if (!match) return null;
  const [, channelId, threadId, postId] = match;
  return toAddress({ channelId, threadId, postId });
}

/**
 * いろいろな形の行き先を 1 つの形にする。受けるもの: アドレスそのもの・通知の一覧の target（{ sessionId, uuid } / { channelId, threadId, postId }）・
 * channels:show の detail（{ kind: 'channel'|'bot'|'routine', id, threadId?, postId? }）。わからなければ null
 */
export function toAddress(input) {
  if (!input || typeof input !== 'object') return null;
  if (input.kind === 'bot' && str(input.id)) return { botId: input.id };
  if (input.kind === 'routine' && str(input.id)) return { routineId: input.id };
  if (input.kind === 'channel' && str(input.id)) input = { channelId: input.id, threadId: input.threadId, postId: input.postId };
  if (str(input.botId)) return { botId: input.botId };
  if (str(input.routineId)) return { routineId: input.routineId };
  if (str(input.sessionId)) return { channelId: HOME, sessionId: input.sessionId, ...(str(input.uuid) ? { uuid: input.uuid } : {}) };
  const channelId = str(input.channelId);
  if (!channelId || channelId === HOME) return channelId ? { channelId: HOME } : null;
  return { channelId, ...(str(input.threadId) ? { threadId: input.threadId } : {}), ...(str(input.postId) ? { postId: input.postId } : {}) };
}

/** 会話（一時チャットのスレッド）のアドレスか */
export const isSession = (a) => Boolean(a?.sessionId);

/** チャンネルの面で開くアドレスを channels:show の detail にする（一時チャットの流れは id 'home'）。会話なら null */
export function toShowDetail(a) {
  if (!a) return null;
  if (a.botId) return { kind: 'bot', id: a.botId };
  if (a.routineId) return { kind: 'routine', id: a.routineId };
  if (isSession(a) || !a.channelId) return null;
  if (a.channelId === HOME) return { kind: 'channel', id: HOME };
  return { kind: 'channel', id: a.channelId, ...(a.threadId ? { threadId: a.threadId } : {}), ...(a.postId ? { postId: a.postId } : {}) };
}

/** 残す形（着いた後に送る先 uuid・postId は残さない: 再読み込みで同じ発言へ送り直さない） */
export function storedAddress(a) {
  if (!a) return null;
  const { uuid, postId, ...rest } = a;
  return rest;
}

/** 同じ場所か（送る先の uuid・postId は見ない） */
export function sameAddress(a, b) {
  return JSON.stringify(storedAddress(a)) === JSON.stringify(storedAddress(b));
}

/** 残したアドレスを読む。無ければ前の版の「開いていた会話」から作る */
export function readAddress(storage) {
  try {
    const saved = toAddress(JSON.parse(storage.getItem(VIEW_KEY) ?? 'null'));
    if (saved) return saved;
  } catch { /* 壊れていたら前の版の印へ */ }
  try {
    const id = storage.getItem(LEGACY_SESSION_KEY);
    return id ? { channelId: HOME, sessionId: id } : null;
  } catch { return null; }
}

/**
 * @param {object} o
 * @param {Storage} o.storage
 * @param {(a: { sessionId: string, uuid?: string }) => any} o.openSession 会話を開く（uuid があればその発言へ送る）
 * @param {(detail: object) => any} o.openChannels チャンネルの面で開く（channels:show の detail）
 */
const FRAME_PREFIX = '#pleiad/';
const CHANNELS_ROOT = { area: 'channels' };

function addressFromHash(hash) {
  if (!hash.startsWith(FRAME_PREFIX)) return null;
  try {
    const [area, kind, id, threadId, ...extra] = hash.slice(FRAME_PREFIX.length).split('/').map(decodeURIComponent);
    if (extra.length || [kind, id, threadId].includes('')) return null;
    if (area === 'chats' && !id && !threadId) return kind ? toAddress({ sessionId: kind }) : { channelId: HOME };
    if (area === 'channels' && !kind) return CHANNELS_ROOT;
    if (area !== 'channels' || !id) return null;
    if (kind === 'channel') return toAddress({ channelId: id, threadId });
    if (!threadId && (kind === 'bot' || kind === 'routine')) return toAddress({ kind, id });
  } catch { /* Invalid percent encoding. */ }
  return null;
}

function addressHash(address) {
  if (address === CHANNELS_ROOT) return FRAME_PREFIX + 'channels';
  const detail = toShowDetail(address);
  const parts = address.sessionId ? ['chats', address.sessionId]
    : !detail || detail.id === HOME ? ['chats']
      : ['channels', detail.kind, detail.id, ...(detail.threadId ? [detail.threadId] : [])];
  return FRAME_PREFIX + parts.map(encodeURIComponent).join('/');
}

export function storedSession(storage) {
  try { return storage.getItem(LEGACY_SESSION_KEY); } catch { return null; }
}

export function createViewAddress({ storage, openSession, openChannels, location, history }) {
  let current = null;
  let initialPending = true;
  const route = addressFromHash(location?.hash ?? '');
  const savedAddress = readAddress(storage);
  const initialAddress = route ?? savedAddress;
  let initialTab;
  if (location) {
    if (route) initialTab = addressHash(route).startsWith(FRAME_PREFIX + 'chats') ? 'chats' : 'channels';
    else {
      try { initialTab = storage.getItem('agent-host-side-tab') === 'channels' ? 'channels' : 'chats'; }
      catch { initialTab = 'chats'; }
    }
  }
  const isBotView = (a) => Boolean(a?.botId && a.botId !== 'new' || a?.routineId || a?.channelId && a.channelId !== HOME);
  let lastBot = savedAddress;
  if (!isBotView(lastBot)) lastBot = null;
  try {
    const saved = toAddress(JSON.parse(storage.getItem(BOT_VIEW_KEY) ?? 'null'));
    if (isBotView(saved)) lastBot = saved;
  } catch { /* 保存先を読めなくても開ける */ }
  const save = () => { try { storage.setItem(VIEW_KEY, JSON.stringify(storedAddress(current))); } catch { /* 覚えられなくても開ける */ } };
  return {
    initialAddress,
    initialTab,
    get current() { return current; },
    get lastBot() { return toShowDetail(lastBot); },
    start(wanted) {
      if (!initialPending) return null;
      initialPending = false;
      const detail = toShowDetail(initialAddress);
      if (!wanted && initialAddress === CHANNELS_ROOT) void openChannels(null, null);
      else if (!wanted && detail && detail.id !== HOME && initialTab !== 'chats') void this.go(initialAddress);
      return initialAddress;
    },
    /** 行き先へ開く。開けないもの（形がわからない）は何もしない */
    go(input) {
      const a = toAddress(input);
      if (!a) return undefined;
      if (isSession(a)) return openSession(a);
      const detail = toShowDetail(history ? storedAddress(a) : a);
      return detail ? openChannels(detail, a.postId ?? null) : undefined;
    },
    restore() {
      const address = addressFromHash(location?.hash ?? '');
      if (!address) return undefined;
      current = address;
      if (isBotView(address)) lastBot = address;
      if (address === CHANNELS_ROOT) return openChannels(null, null);
      return this.go(address);
    },
    /** 見ている場所が替わった（開いた側が知らせる）。残す */
    note(input) {
      const a = toAddress(input);
      if (!a || sameAddress(a, current)) return;
      current = storedAddress(a);
      if (history) {
        const hash = addressHash(current);
        if (hash !== location.hash) {
          if (location.hash.startsWith(FRAME_PREFIX)) history.pushState(history.state, '', hash);
          else history.replaceState(history.state, '', hash);
        }
      } else save();
      if (isBotView(current) && !sameAddress(lastBot, current)) {
        lastBot = current;
        if (!history) {
          try { storage.setItem(BOT_VIEW_KEY, JSON.stringify(lastBot)); } catch { /* 覚えられなくても開ける */ }
        }
      }
    },
  };
}
