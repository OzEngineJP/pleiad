// 別のホストの会話のファイルのページを、主の画面の右パネルに出す側（配る側は core/remote/host-pages.mjs）。
// 行き先の origin と 1 回きりの券は PC 版の main が接続の記録から返す。画面が言うのは「どのホストの」だけ。
// 枠に入れるのは端末内プロキシが配る外枠で、本物のページは外枠の中にある。外枠はホストのページと同じ origin なので、
// 外枠から来る知らせも、そのホストから来た未信頼の入力として扱う。
import { desktopBridge } from './shell-bridge.mjs';

const SHELL_PATH = '/_pleiad-shell'; // core/remote/host-pages.mjs の SHELL_PATH と同じ
/** 主の画面の場所を変えることだけを止める。別窓のリンクは、手元のページと同じに OS のブラウザーで開く */
const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox allow-pointer-lock';

/**
 * 会話ごとのページの origin。手元の会話は画面と同じ origin、別ホストの会話はそのホストのページの origin。
 * @param {object} o
 * @param {(sessionId: string) => string | null} o.hostOf  会話が別ホストのものなら、そのホスト
 * @param {any} [o.bridge]  橋の hostConnections（pageTicket の無い画面（ブラウザー版）では、別ホストのページは出せない）
 */
export function createHostPages({ hostOf, bridge = desktopBridge(globalThis)?.hostConnections, own = globalThis.location?.origin }) {
  const origins = new Map(); // hostId -> 最後に聞いた origin（口が作り直されると替わる）
  async function ticket(hostId) {
    const grant = await bridge?.pageTicket?.(hostId);
    if (!grant?.origin) throw Object.assign(new Error('NO_HOST'), { code: 'NO_HOST' });
    origins.set(hostId, grant.origin);
    return grant;
  }
  return {
    available: typeof bridge?.pageTicket === 'function',
    ticket,
    /** 今分かっている origin。別ホストでまだ聞いていなければ null */
    known(sessionId) { const host = hostOf(sessionId); return host ? origins.get(host) ?? null : own; },
    /** タブを開く前に聞く。手元はその場で返し、別ホストは毎回 main に聞く（つなぎ直しで替わる） */
    origin(sessionId) { const host = hostOf(sessionId); return host ? ticket(host).then(grant => grant.origin) : own; },
  };
}

/**
 * 1 つの枠の読み込み先を替える。別ホストのページ（origin がそのホストのページのもの）は外枠を通し、ほかはそのまま読む。
 * entry.shell は、枠に入っている外枠の origin（外枠でなければ null）。今の外枠のまま中のページだけを替えたら true
 */
export function loadPageFrame(entry, url, hostOrigin) {
  const at = new URL(url);
  if (at.origin !== hostOrigin) {
    entry.shell = null;
    entry.frame.removeAttribute('sandbox');
    entry.frame.src = url;
    return false;
  }
  if (entry.shell === at.origin) { entry.frame.contentWindow?.postMessage({ type: 'pleiad:shell-go', url }, at.origin); return true; }
  entry.shell = at.origin;
  entry.frame.setAttribute('sandbox', SANDBOX);
  entry.frame.src = at.origin + SHELL_PATH;   // 読み込まれると pleiad:shell-hello が来るので、そこで券と行き先を渡す
  return false;
}

// ---- コメント・書き込みの橋渡し ----
// 手元のページは、同じ origin の BroadcastChannel で主の画面と下書きを写し合う（web/ui/preview/ の comments・ink・html-paper・shot）。
// 別ホストのページは origin が違うので、外枠（右パネル）か view の preload（窓）が自分の origin のチャンネルを聞き、ここと写し合う。

const CHANNELS = ['pleiad-preview-comments', 'pleiad-preview-ink', 'pleiad-preview-paper', 'pleiad-preview-shot', 'pleiad.preview'];
const KINDS = ['image', 'svg', 'video', 'html', 'md', 'mermaid', 'code', 'pdf', 'csv', 'json', 'diff', 'none'];
const COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'ink'];
const ROWS_MAX = 2000, HELLOS_MAX = 32, ASKS_MAX = 64, SHOT_MAX = 32 * 1024 * 1024;
const text = value => typeof value === 'string', number = value => typeof value === 'number' && Number.isFinite(value);
const maybe = (check, value) => value === undefined || check(value);
const texts = (row, names) => names.every(name => text(row[name])), numbers = (row, names) => names.every(name => number(row[name]));
const record = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const refOk = ref => record(ref) && text(ref.time) && text(ref.what) && number(ref.n);
const thumbOk = value => text(value) && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]*$/.test(value);
const versionOk = value => record(value) && number(value.n) && text(value.sender) && typeof value.deleted === 'boolean';
const deltaOk = (delta, valueOk) => record(delta) && Array.isArray(delta.rows) && Array.isArray(delta.removed) && delta.rows.length + delta.removed.length <= ROWS_MAX
  && delta.removed.every(row => record(row) && text(row.id) && versionOk(row.version))
  && delta.rows.every(row => record(row) && text(row.id) && Number.isInteger(row.index) && row.index >= 0 && versionOk(row.version) && record(row.value) && valueOk(row.value, row.id));
const commentOk = (row, id) => row.id === id && texts(row, ['file', 'path', 'name', 'view', 'text']) && KINDS.includes(row.fileKind) && ['point', 'area', 'lines'].includes(row.kind)
  && numbers(row, ['x', 'y', 'w', 'h']) && ['l1', 'l2', 'lines', 'page', 't'].every(name => maybe(number, row[name])) && maybe(text, row.clip) && maybe(refOk, row.ref) && row.thumb === undefined;
const inkOk = row => COLORS.includes(row.c) && (row.t === 'rect' ? numbers(row, ['x', 'y', 'w', 'h'])
  : row.t === 'line' && Array.isArray(row.pts) && row.pts.every(point => Array.isArray(point) && point.length >= 2 && point.every(number)));
const metaOk = meta => record(meta) && text(meta.name) && text(meta.fileKind) && numbers(meta, ['dw', 'dh']) && maybe(text, meta.path) && maybe(refOk, meta.ref)
  && maybe(pdf => record(pdf) && numbers(pdf, ['count', 'pageW', 'pageH', 'gap']), meta.pdf);
const helloOk = data => data.type === 'hello' && maybe(text, data.sender);

/** ホストのページから受け取ってよい形か。主の画面の表示・送る文に入るので、欄の型まで見る（形の違うものを描くと画面ごと落ちる） */
const RECEIVE = {
  'pleiad-preview-comments': data => helloOk(data) || (data.type === 'focus' && text(data.id))
    || (data.type === 'set' && deltaOk(data.delta, commentOk) && deltaOk(data.images, (row, id) => row.id === id && maybe(thumbOk, row.thumb))),
  'pleiad-preview-ink': data => helloOk(data) || data.type === 'clear' || (data.type === 'focus' && texts(data, ['file', 'view', 'key']))
    || (data.type === 'meta' && metaOk(data.meta)) || (data.type === 'set' && deltaOk(data.delta, inkOk) && maybe(metaOk, data.meta)),
  'pleiad-preview-paper': data => helloOk(data) || (data.type === 'set' && record(data.size) && numbers(data.size, ['w', 'h', 'at'])),
  'pleiad-preview-shot': data => data.type === 'ans' && text(data.reqId)
    && (data.ok !== true || (data.blob instanceof Blob && data.blob.type === 'image/png' && data.blob.size <= SHOT_MAX && numbers(data, ['width', 'height']))),
  'pleiad.preview': data => data.type === 'session-wanted',
};

/**
 * 主の画面とホストのページの間で、コメント類の知らせを写し合う口。
 * ホストに渡す・ホストから受けるのは、主の画面がそのホストのページに許した束（scope）のものだけ（ほかのホスト・手元の下書きは見せない・触らせない）。
 * 同じ origin のページどうしは自分たちの BroadcastChannel で写し合うので、origin（右パネル・窓の partition）ごとに 1 つの枠だけを通す（2 つ通すと知らせが回り続ける）
 * @param {object} o
 * @param {(sessionId: string) => string | null} o.hostOf
 */
export function createHostPageChannels({ hostOf, Channel = globalThis.BroadcastChannel }) {
  const hosts = new Map(); // hostId -> { scopes, asks, hellos, links: Map<どこの枠か, send> }
  const channels = new Map();
  const hostRow = hostId => {
    if (!hosts.has(hostId)) hosts.set(hostId, { scopes: new Set(), asks: new Set(), hellos: new Map(), links: new Map() });
    return hosts.get(hostId);
  };
  const inScope = (row, data) => (text(data.scope) ? row.scopes.has(data.scope)
    : text(data.key) && [...row.scopes].some(scope => data.key.startsWith(`${scope}|`)));

  /** 主の画面 → ホスト。渡してよいものだけを、そのホストに見せてよい形にして返す（渡さないなら null） */
  function outgoing(hostId, row, name, data) {
    if (name === 'pleiad.preview') {
      // 今開いている会話と束（web/preview-comment-scope.mjs）。窓のページがコメントの道具を出すかを決める
      if (data.type !== 'session') return null;
      const scopes = Object.fromEntries(Object.entries(data.scopes ?? {}).filter(([id]) => hostOf(id) === hostId));
      for (const scope of Object.values(scopes)) grant(hostId, scope);
      return { type: 'session', sessionId: data.sessionId && hostOf(data.sessionId) === hostId ? data.sessionId : null, scopes };
    }
    if (data.type === 'hello') return data;
    if (name === 'pleiad-preview-shot') {
      if (data.type !== 'ask' || !inScope(row, data)) return null;
      row.asks.add(data.reqId);
      while (row.asks.size > ASKS_MAX) row.asks.delete(row.asks.values().next().value);
      return data;
    }
    return inScope(row, data) ? data : null;
  }
  function publish(name, data, from = null) {
    for (const [hostId, row] of hosts) {
      if (!row.links.size) continue;
      const message = outgoing(hostId, row, name, data);
      if (message) for (const [place, send] of row.links) if (hostId !== from?.hostId || place !== from.place) send(name, message);
    }
  }
  function listen() {
    if (channels.size || typeof Channel !== 'function') return;
    for (const name of CHANNELS) {
      const channel = new Channel(name);
      channel.addEventListener('message', event => { if (record(event.data)) publish(name, event.data); });
      channels.set(name, channel);
    }
  }
  /** この束の下書きを、そのホストのページと写し合ってよい（ページにコメントの道具を出すときに呼ぶ） */
  function grant(hostId, scope) {
    const row = hostRow(hostId);
    if (!scope || row.scopes.has(scope)) return;
    row.scopes.add(scope);
    // 許す前に「今の下書きをください」と言っていたページのために、もう一度聞く
    for (const [key, data] of row.hellos) channels.get(key.split(' ')[0])?.postMessage(data);
    // 主の画面を読み直したあとも窓は残っているので、窓が持っている下書きをもらう
    row.links.get('window')?.('pleiad-preview-comments', { type: 'hello', sender: '' });
    row.links.get('window')?.('pleiad-preview-ink', { type: 'hello', sender: '' });
  }
  return {
    grant,
    /** その origin の枠を 1 つつなぐ。place は 'panel' か 'window' */
    connect(hostId, place, send) { listen(); hostRow(hostId).links.set(place, send); },
    disconnect(hostId, place) { hosts.get(hostId)?.links.delete(place); },
    /** ホストのページから届いた。形と束を確かめてから、主の画面（と、そのホストのもう片方の枠）へ渡す */
    receive(hostId, place, name, data) {
      const row = hosts.get(hostId);
      if (!row?.links.has(place) || !record(data) || !Object.hasOwn(RECEIVE, name) || !RECEIVE[name](data)) return false;
      if (data.type === 'hello') {
        row.hellos.set(`${name} ${data.sender ?? ''}`, data);
        while (row.hellos.size > HELLOS_MAX) row.hellos.delete(row.hellos.keys().next().value);
      } else if (name === 'pleiad-preview-shot') { if (!row.asks.delete(data.reqId)) return false; }
      else if (name !== 'pleiad.preview' && !inScope(row, data)) return false;
      channels.get(name)?.postMessage(data);
      if (name !== 'pleiad.preview') publish(name, data, { hostId, place });
      return true;
    },
    dispose() { for (const channel of channels.values()) channel.close(); channels.clear(); hosts.clear(); },
  };
}

/**
 * PC 版の窓で開いた別ホストのページ（主の画面とは partition も origin も違う）を、main ごしに channels へつなぐ。返す関数で外す
 * @param {any} bridge  橋の previewWindows
 */
export function connectHostWindows(bridge, channels) {
  const connected = new Set();
  const off = bridge?.onHostChannel?.(({ hostId, channel, data }) => {
    if (!connected.has(hostId)) { connected.add(hostId); channels.connect(hostId, 'window', (name, message) => bridge.hostChannel({ hostId, channel: name, data: message })); }
    if (record(data) && data.bytes instanceof ArrayBuffer) { const { bytes, ...rest } = data; data = { ...rest, blob: new Blob([bytes], { type: 'image/png' }) }; }
    channels.receive(hostId, 'window', channel, data);
  });
  bridge?.hostChannel?.({}); // もう開いている窓があれば、そのホストの session-wanted が届く
  return () => { off?.(); for (const hostId of connected) channels.disconnect(hostId, 'window'); };
}
