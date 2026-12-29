// PC 版（デスクトップ）から、手元以外のホスト（組織のクラウド・中継越しの別の PC）の通話の声の口（/voice-ws?mode=call）を開く契約の試験。
//   - 声の口は画面と同じ端末内プロキシ（/ws を張ったのと同じ URL とトークン）の /voice-ws へつなぐ。ホストの本人確認（署名つきの札・組織・世代）はプロキシの先でそのまま掛かる
//   - ホストが ready で声を名乗らない（voice も cloudCallVoice も cloudChatVoice も無い）ときは開かない
//   - 部屋の種類（DM・チャンネル・スレッド）で口の開け方は変わらない
import { createTransport } from '../../web/transport.mjs';
import { createDesktopHostConnection } from '../../web/desktop-host-transport.mjs';
import { createHostConnections } from '../../web/host-connection.mjs';

export const name = 'desktop-host-voice';
export const title = 'PC 版の通話の声: 手元以外のホストの /voice-ws?mode=call をプロキシ越しに開く・声を名乗らないホストには開かない';

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

function fakeSockets() {
  const sockets = [];
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); }
    open() { this.readyState = 1; this.onopen?.(); }
    receive(frame) { this.onmessage?.({ data: JSON.stringify(frame) }); }
    send(data) { this.sent.push(data); }
    close(code) { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.({ code }); }
  }
  return { FakeWebSocket, sockets };
}

async function rig(readyExtra, makeTransport = createTransport) {
  const { FakeWebSocket, sockets } = fakeSockets();
  const hostConnections = createHostConnections({
    localHostId: 'localrelayidzzzzzzzzzzzzzz',
    local: { connected: true, generation: 1, ready: { protocolVersion: 4 }, request: () => Promise.resolve({}), subscribe: () => () => {}, subscribeStatus: () => () => {} },
    desktop: {
      create: hostId => createDesktopHostConnection(hostId, {
        bridge: { async open(id) { return { ok: true, hostId: id, url: 'http://127.0.0.1:52010/?token=tok', status: { state: 'connected' } }; }, async http() { return { ok: false }; } },
        createTransport: makeTransport, message: k => k, canSend: () => true, protocolVersion: 4, WebSocketCtor: FakeWebSocket,
      }),
    },
  });
  const conn = hostConnections.hostConnection('orgcloudzzzzzzzzzzzzzzzzzz');
  await settle();
  sockets[0].open();
  sockets[0].receive({ kind: 'ready', protocolVersion: 4, hostInstance: 'inst', ...readyExtra });
  return { conn, sockets };
}

export default async function (t) {
  {
    let bulk;
    const { conn } = await rig({}, options => {
      bulk = options.fetchBulk;
      return createTransport(options);
    });
    const original = globalThis.fetch;
    try {
      const body = JSON.stringify({ events: ['x'.repeat(100_000)] });
      globalThis.fetch = async () => new Response(body);
      let size;
      const result = await bulk('/bulk/' + 'a'.repeat(32), n => { size = n; });
      t.ok('直接取得した履歴の本文と長さを読み取る', result.events[0].length === 100_000 && size === body.length);
    } finally { globalThis.fetch = original; conn.close(); }
  }
  // 組織のクラウド（ready.cloudChatVoice）: 声の口が /voice-ws?mode=call を /ws と同じプロキシ・トークンで開く
  {
    const { conn, sockets } = await rig({ cloudChatVoice: 1, voice: 0 });
    t.ok('PC 版の手元以外の口が、通話の声の口（createVoiceLink）を持つ', typeof conn.createVoiceLink === 'function');
    const link = conn.createVoiceLink?.({ token: undefined, mode: 'call', onJson() {}, onAudio() {}, onClose() {} });
    const connected = link?.connect();
    const ws = sockets[1];
    t.ok('声の口は画面と同じプロキシへ /voice-ws?mode=call をトークン付きで開く', ws?.url === 'ws://127.0.0.1:52010/voice-ws?mode=call&token=tok');
    ws?.open();
    await connected;
    link?.send({ t: 'hello' });
    t.ok('開いたあとは JSON を送れる', ws?.sent.length === 1);
    link?.close();
    conn.close();
  }

  // 通話の口を返す組織のクラウド（ready.cloudCallVoice だけ。持ち主でないメンバーはこれだけが返る）: 同じ口で開く
  {
    const { conn, sockets } = await rig({ cloudCallVoice: 1, voice: 0 });
    t.ok('チャンネル通話の権限だけではチャットの声を開けない', !conn.openChatVoiceSocket);
    const link = conn.createVoiceLink?.({ mode: 'call', onJson() {}, onAudio() {}, onClose() {} });
    const connected = link?.connect();
    t.ok('ready.cloudCallVoice だけを返す組織のクラウドにも、同じ口で開く', sockets[1]?.url === 'ws://127.0.0.1:52010/voice-ws?mode=call&token=tok');
    sockets[1]?.open();
    await connected;
    link?.close();
    conn.close();
  }

  // 中継越しの別の PC（ready.voice）: 同じ口で開く
  {
    const { conn, sockets } = await rig({ voice: 1 });
    t.ok('別の PC で音声入力を開く', conn.openChatVoiceSocket?.('dictate')?.url === 'ws://127.0.0.1:52010/voice-ws?mode=dictate&token=tok');
    if (sockets.length > 1) sockets.pop().close();
    const link = conn.createVoiceLink?.({ mode: 'call', onJson() {}, onAudio() {}, onClose() {} });
    const connected = link?.connect();
    t.ok('中継越しの別の PC（ready.voice）も同じ口で開く', sockets[1]?.url === 'ws://127.0.0.1:52010/voice-ws?mode=call&token=tok');
    sockets[1]?.open();
    await connected;
    link?.close();
    conn.close();
  }

  // 声を名乗らないホスト・まだ ready でない口には開かない
  {
    const { conn, sockets } = await rig({ voice: 0 });
    const link = conn.createVoiceLink?.({ mode: 'call', onJson() {}, onAudio() {}, onClose() {} });
    let refused = false;
    try { await link?.connect(); } catch { refused = true; }
    t.ok('ready で声を名乗らないホストには声の口を開かない', refused && sockets.length === 1);
    conn.close();
  }
}
