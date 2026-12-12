import { fileURLToPath } from 'node:url';
import { bootDesktop } from '../lib/group-6/desktop.mjs';
// デスクトップ版の本体の窓が外へ出す URL（desktop/main.cjs の external）: http も https も既定のブラウザーで開く。
// 会話のリンク（md-link）は web/link-open.mjs が先に受けるが、設定・認証・PR の target=_blank の素のリンクは main の窓の開き口へ来る
// 既定のブラウザーで開く全部の経路（本体の窓・画面のリンク（pleiad:open-external）・リモートの窓・OAuth の同意・HTML のファイル）は
// main.cjs の external / frontVisibleBrowser に集まる。隠した Chrome の窓に URL が入らないよう、開く前に見える窓を前面にする
import { createRequire } from 'node:module';

export const name = 'desktop-external-link';
export const title = 'デスクトップ版: target=_blank の http・https は既定のブラウザーへ、資格情報つき・ほかのスキームは捨てる。開く前に見える Chrome の窓を前面にする';

const require = createRequire(import.meta.url);
const { externalUrl } = require('../../desktop/external-url.cjs');

export default async function (t) {
  t.ok('https はそのまま', externalUrl('https://example.com/a?b=c') === 'https://example.com/a?b=c');
  t.ok('http も通す（以前は黙って捨てていた）', externalUrl('http://localhost:5173/x') === 'http://localhost:5173/x' && externalUrl('http://example.org/') === 'http://example.org/');
  t.ok('資格情報つきは捨てる', externalUrl('https://user:pass@example.com/') === null && externalUrl('http://user@example.com/') === null);
  t.ok('ほかのスキーム・壊れた URL は捨てる', ['file:///C:/x.html', 'javascript:alert(1)', 'ms-settings:', 'data:text/html,x', 'not a url', ''].every(url => externalUrl(url) === null));

  const main = await bootDesktop();
  const url = 'https://example.org/private';
  const open = target => main.ipc['pleiad:open-external']({}, target);
  for (const target of ['file:///bad', 'https://user@example.org/']) await open(target);
  t.ok('不正な URL は OS に渡さない', main.actions.length === 0);
  main.raised = { reason: 'hidden' };
  for (const trigger of [
    open, main.remote.external, main.auth.openExternal,
    target => t.ok('新規の窓を断る', main.open({ url: target }).action === 'deny'),
    target => {
      let prevented = false;
      main.window.webContents.emit('will-navigate', { preventDefault() { prevented = true; } }, target);
      t.ok('外部への遷移を止める', prevented);
    },
  ]) {
    await trigger(url);
    await new Promise(resolve => setImmediate(resolve));
    const actions = main.actions.splice(0);
    t.ok('Chrome を前面にしてから一度だけ開く', actions.length === 2 && actions[0].scheme === 'https' && actions[0].url === url && actions[1] === url);
  }
  t.ok('理由だけ記録する', main.logs.some(line => line.includes('hidden')) && !main.logs.join().includes(url));
  main.raised = { opened: true };
  await open(url);
  t.ok('既に開いた URL を二重に開かない', main.actions.length === 1 && main.actions.shift().url === url);
  main.raised = null;
  main.fail = true;
  await open(url);
  t.ok('ブラウザーの失敗を記録する', main.logs.some(line => line.includes('refused')));
  const { createFileHandler } = require('../../desktop/file-bridge.cjs');
  const handle = createFileHandler({ ...main.file, shell: { openPath: async file => { main.actions.push(file); return ''; } },
    stat: () => ({ isDirectory: () => false, isFile: () => true }) });
  const file = new URL('page.html', import.meta.url);
  await handle({ action: 'open', path: fileURLToPath(file) });
  t.ok('HTML を開く前にも前面へ', main.actions.at(-2)?.scheme === 'html' && main.actions.at(-1) === fileURLToPath(file));
}
