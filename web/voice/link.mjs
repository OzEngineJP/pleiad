// 通話の接続（/voice-ws。docs/specs/web.md）。上りは音声のバイナリと JSON の制御、下りは JSON とバイナリ（[1][文の id uint32 LE][PCM 24kHz s16le]）。
// 切れたら通話を終える（自動では繋ぎ直さない。マイクと再生の状態を、サーバー側の状態と食い違わせないため）。
// ソケットは画面の /ws と同じ作り方（createHostSocket）。ブラウザーの中継越しの画面（Plus）では、本物の WebSocket ではなく中継のストリームになる
// （バイナリは Uint8Array で届く）。デスクトップ・スマホ・リモートの窓は今までどおり location.host への WebSocket。
import { createHostSocket } from '../remote/browser-view.mjs';

export const BINARY_AUDIO = 1;

/**
 * @param {{ token: string, mode?: 'call' | 'dictate', onJson: (msg: object) => void, onAudio: (id: number, bytes: Uint8Array) => void, onClose: (info: { clean: boolean }) => void, openChatVoiceSocket?: (mode?: string) => any, WebSocketImpl?: typeof WebSocket }} o
 *   mode = 'call' はチャンネルの通話の声（core/voice/call-voice.mjs）。無ければチャットの通話モード。
 *   WebSocketImpl は試験用の差し替え。無ければ画面の /ws と同じ createHostSocket
 */
export function createLink({ token, mode, onJson, onAudio, onClose, WebSocketImpl, openChatVoiceSocket }) {
  let ws = null, closed = false;
  return {
    /** 開くまで待つ。失敗は投げる */
    connect() {
      return new Promise((resolve, reject) => {
        if (openChatVoiceSocket) ws = openChatVoiceSocket(mode);
        else {
          const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
          const url = `${scheme}://${location.host}/voice-ws?${mode ? `mode=${encodeURIComponent(mode)}&` : ''}token=${encodeURIComponent(token)}`;
          ws = WebSocketImpl ? new WebSocketImpl(url) : createHostSocket(url);
        }
        ws.binaryType = 'arraybuffer';
        ws.onopen = () => resolve();
        ws.onerror = () => { if (ws.readyState !== 1) reject(new Error('voice link failed')); };
        ws.onclose = (e) => { if (ws.readyState === 3 && !closed) { closed = true; onClose({ clean: e.code === 1000 }); } reject(new Error('voice link closed')); };
        ws.onmessage = (e) => {
          if (typeof e.data === 'string') { try { onJson(JSON.parse(e.data)); } catch { /* 壊れた JSON は捨てる */ } return; }
          // ArrayBuffer（WebSocket）も Uint8Array（中継のストリーム）も同じに読む
          const bytes = e.data instanceof Uint8Array ? e.data : new Uint8Array(e.data);
          if (bytes[0] !== BINARY_AUDIO || bytes.length < 5) return;
          const id = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1, true);
          onAudio(id, bytes.subarray(5));
        };
      });
    },
    send(obj) { if (ws?.readyState === 1) ws.send(JSON.stringify(obj)); },
    /** 音声フレーム（16kHz s16le）。まだ繋がっていなければ捨てる（ready の前の音声は送らない） */
    sendAudio(buffer) { if (ws?.readyState === 1) ws.send(buffer); },
    get open() { return ws?.readyState === 1; },
    close() { closed = true; try { ws?.close(1000); } catch { /* 閉じていた */ } },
  };
}
