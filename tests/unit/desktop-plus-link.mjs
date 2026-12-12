// pleiad://plus/enable|disable と pleiad://open（組織のリンクを PC 版で開く）の解析（desktop/plus-link.cjs）
import { createRequire } from 'node:module';

export const name = 'desktop-plus-link';
export const title = 'pleiad://plus/enable|disable と pleiad://open リンクを解析する';

const { plusLinkAction, plusLinkArgv, isAppReturnLink, openLinkTarget, openLinkArgv } = createRequire(import.meta.url)('../../desktop/plus-link.cjs');

export default async function (t) {
  t.ok('enable を受ける', plusLinkAction('pleiad://plus/enable') === 'enable');
  t.ok('disable を受ける', plusLinkAction('pleiad://plus/disable') === 'disable');
  t.ok('末尾のスラッシュを許す', plusLinkAction('pleiad://plus/enable/') === 'enable');
  t.ok('大文字小文字を区別しない', plusLinkAction('PLEIAD://Plus/Enable') === 'enable');
  for (const url of [
    'pleiad://pair?x',                  // ペアリングなど、デスクトップが今扱っていないリンク
    'pleiad://plus',                    // 引数なし
    'pleiad://plus/foo',
    'pleiad://plus/enables',
    'pleiad://auth?code=x&state=y',     // ログインの戻り（Android 専用）
    'https://pleiad.dev/plus/enable',
    'pleiad+web://plus/enable',
    'pleiad://plus/enable?x',           // クエリーは取る（ホストとパスだけで決める）
  ]) {
    t.ok(`${url} → 扱わない${url === 'pleiad://plus/enable?x' ? '（クエリー付きの enable は受ける）' : ''}`,
      plusLinkAction(url) === (url === 'pleiad://plus/enable?x' ? 'enable' : null));
  }
  for (const junk of ['', null, undefined, 'not a url', 'pleiad://', 42]) {
    t.ok(`${JSON.stringify(junk)} → null`, plusLinkAction(junk) === null);
  }
  t.ok('argv から最初のリンクを拾う', plusLinkArgv(['Ply.exe', '--hidden', 'pleiad://plus/enable']) === 'enable');
  t.ok('argv に無ければ null', plusLinkArgv(['Ply.exe', '--hidden']) === null);
  t.ok('argv が無ければ null', plusLinkArgv(undefined) === null && plusLinkArgv('x') === null);
  const hash = '#pleiad/chats/cloud-1/s-1?msg=u-1';
  const open = `pleiad://open?workspace=tenant-a&hash=${encodeURIComponent(hash)}`;
  t.ok('組織のリンクを開く pleiad://open を受ける（ワークスペースとハッシュを取る）',
    JSON.stringify(openLinkTarget(open)) === JSON.stringify({ workspace: 'tenant-a', hash }), JSON.stringify(openLinkTarget(open)));
  t.ok('ワークスペースが無くても受ける（今のワークスペースで開く）',
    openLinkTarget(`pleiad://open?hash=${encodeURIComponent(hash)}`)?.workspace === null);
  for (const bad of [
    `pleiad://open?workspace=w&hash=${encodeURIComponent('https://evil.example/')}`, // 画面の中の行き先以外は開かない
    `pleiad://open?workspace=w&hash=${encodeURIComponent('#other/x')}`,
    'pleiad://open?workspace=w',
    'pleiad://open',
    `pleiad://opened?hash=${encodeURIComponent(hash)}`,
    `pleiad://plus/enable?hash=${encodeURIComponent(hash)}`,
    `https://app.pleiad.dev/?workspace=w&hash=${encodeURIComponent(hash)}`,
    null, undefined, 42,
  ]) {
    t.ok(`${JSON.stringify(bad)} → open として扱わない`, openLinkTarget(bad) === null);
  }
  t.ok('open リンクは plus のリンクとして扱わない（互いに邪魔しない）', plusLinkAction(open) === null && !isAppReturnLink(open));
  t.ok('argv から最初の open リンクを拾う', openLinkArgv(['Ply.exe', '--hidden', open])?.workspace === 'tenant-a');
  t.ok('argv に open が無ければ null', openLinkArgv(['Ply.exe', 'pleiad://plus/enable']) === null && openLinkArgv('x') === null);
  t.ok('アプリへ戻るリンクを受ける', isAppReturnLink('pleiad://app') && isAppReturnLink('PLEIAD://App/'));
  t.ok('他のリンクで前面表示しない', ['pleiad://app/other', 'pleiad://app@other', 'pleiad://app?x',
    'pleiad://plus/enable', 'https://app.pleiad.dev', null].every(url => !isAppReturnLink(url)));
}
