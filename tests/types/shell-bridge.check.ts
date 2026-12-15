import { desktopBridge, remoteBridge } from '../../web/shell-bridge.mjs';

const desktop = desktopBridge(window);
const remote = remoteBridge(window);
desktop?.chooseFolder?.();
remote?.openPair?.();
// @ts-expect-error フォルダーの選択に引数は渡せない
desktop?.chooseFolder?.('path');
// @ts-expect-error ペアリングに引数は渡せない
remote?.openPair?.('host');
// @ts-expect-error リモート用の公開名からローカルの機能は呼べない
remote?.chooseFolder?.();
