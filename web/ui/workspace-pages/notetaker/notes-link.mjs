// ノートテイカーの接続（/voice-ws?mode=notes。core/voice/notes-session.mjs）。
// 上り: JSON の制御（hello・stop・summarize）と音声のバイナリ [録り方 1 バイト（0 = マイク、1 = PC の音）][16kHz s16le]。下り: JSON だけ。
// 作り方は通話の接続（web/voice/link.mjs）と同じ（createHostSocket。切れても自動では繋ぎ直さない）。
import { createHostSocket } from '../../../remote/browser-view.mjs';

export const CHANNELS = Object.freeze({ mic: 0, system: 1 });

/**
 * @param {{ token: string, onJson: (msg: any) => void, onClose: (info: { clean: boolean }) => void, WebSocketImpl?: typeof WebSocket }} o
 */
export function createNotesLink({ token, onJson, onClose, WebSocketImpl }) {
  let ws = null, closed = false;
  return {
    connect() {
      return new Promise((resolve, reject) => {
        const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
        const url = `${scheme}://${location.host}/voice-ws?mode=notes&token=${encodeURIComponent(token)}`;
        ws = WebSocketImpl ? new WebSocketImpl(url) : createHostSocket(url);
        ws.binaryType = 'arraybuffer';
        ws.onopen = () => resolve(undefined);
        ws.onerror = () => { if (ws.readyState !== 1) reject(new Error('notes link failed')); };
        ws.onclose = (e) => { if (!closed) { closed = true; onClose({ clean: e.code === 1000 }); } reject(new Error('notes link closed')); };
        ws.onmessage = (e) => {
          if (typeof e.data !== 'string') return;
          try { onJson(JSON.parse(e.data)); } catch { /* 壊れた JSON は捨てる */ }
        };
      });
    },
    send(obj) { if (ws?.readyState === 1) ws.send(JSON.stringify(obj)); },
    /** 16kHz s16le の音声に録り方の 1 バイトを付けて送る。繋がっていなければ捨てる */
    sendAudio(channel, pcm) {
      if (ws?.readyState !== 1) return;
      const out = new Uint8Array(pcm.byteLength + 1);
      out[0] = channel;
      out.set(new Uint8Array(pcm), 1);
      ws.send(out.buffer);
    },
    close() { closed = true; try { ws?.close(1000); } catch { /* 閉じていた */ } },
  };
}
