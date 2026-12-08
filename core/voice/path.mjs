// 通話の音声の WebSocket のパス（/ws とは別の口）。サーバー・ホストの接続口（core/remote/forward.mjs）・端末の中継プロキシ（core/remote/device-proxy.mjs）が同じものを見る。
export const VOICE_PATH = '/voice-ws';
