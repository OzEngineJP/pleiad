// 生成済みの画面がない単体試験でも、通話のボタンと通知は製品の React コンポーネントを描く。
import { createRoot } from './react-views.mjs';
import { loadReactView } from './load-react-view.mjs';

const controls = await loadReactView(new URL('../../web/ui/conversation-support/VoiceControls.tsx', import.meta.url));
export function mountVoiceControls(...args) {
  return controls.mountVoiceControls(createRoot(document.createDocumentFragment()), ...args);
}
