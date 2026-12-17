// プレビューの OS の窓の束の入口（vite の入口。web/preview-window.mjs が、画面の取り付け先を渡して呼ぶ）。
// 束は窓の分だけ（react.mjs の全体は読まない）。React の根を作るのはここ（call-window と同じく、画面の部品は根を受け取って描く）。
import { createRoot } from 'react-dom/client';
import { presentPreviewWindow } from '../preview-window/index';

export function mountPreviewWindow(host) {
  presentPreviewWindow(createRoot(host), host);
}
