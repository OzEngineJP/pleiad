import { androidStrings } from '../lib/platform-xml.mjs';
// リモート（スマホ・デスクトップ版の自分の中継の窓）でリンクを押したときの行き先（docs/specs/remote-relay.md）。
//   - desktop/remote-windows.cjs の linkTarget: Web（既定のブラウザー）・localhost（知らせだけ）・それ以外（プロキシのページも開かない）
//   - Android・iOS の殻（HostActivity・HostViewController・LinkPolicy）: 新しい窓を殻が受けて振り分ける取り決めを文字列で。規則そのものは
//     mobile/android の LinkPolicyTest（Gradle）と mobile/ios の PolicyTests（swift test）が同じ表で確かめる
// 元ファイルを開く要求は file-preview-viz-menu で確認する。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const name = 'remote-links';
export const title = 'リモートのリンク: localhost は知らせるだけ・Web は端末のブラウザー・プロキシのページは開かない（アプリの中の窓は無い）';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const { isLoopbackHost } = require('../../desktop/remote-hosts.cjs');
const { linkTarget } = require('../../desktop/remote-windows.cjs');

const LOOPBACK = ['http://localhost:3000/', 'http://LOCALHOST/', 'http://app.localhost:5173/', 'http://127.0.0.1:5173/', 'http://127.1.2.3/',
  'http://0.0.0.0:8080/', 'http://[::1]:3000/', 'https://localhost./', 'http://2130706433/', 'http://[::ffff:127.0.0.1]/'];
const WEB = ['https://example.com/a?b=c', 'http://example.org/', 'http://192.168.1.10:3000/', 'https://localhost.example.com/'];

export default async function (t) {

  // ---- デスクトップ版のリモートの窓（desktop/remote-windows.cjs）
  const origin = 'http://127.0.0.1:51234';
  t.ok('この窓のプロキシのページはどれも開かない（前の版の写しの口も）、ほかのポートは host-only',
    linkTarget(`${origin}/`, origin) === 'blocked' && linkTarget(`${origin}/local-file?path=x`, origin) === 'blocked'
      && linkTarget(`${origin}/visualization-snapshot?sessionId=s&id=i`, origin) === 'blocked'
      && linkTarget('http://127.0.0.1:51235/x', origin) === 'host-only');
  t.ok('Web は http も https も既定のブラウザー、localhost は host-only',
    WEB.every(u => linkTarget(u, origin) === 'external') && LOOPBACK.every(u => linkTarget(u, origin) === 'host-only'));
  t.ok('資格情報つき・ほかのスキーム・壊れた URL は開かない',
    ['https://user:pass@example.com/', 'file:///C:/x.html', 'javascript:alert(1)', 'intent://x#Intent;end', 'about:blank', '::']
      .every(u => linkTarget(u, origin) === 'blocked'));
  t.ok('isLoopbackHost は [] 付きの IPv6 と末尾の点を受ける', isLoopbackHost('[::1]') && isLoopbackHost('localhost.') && !isLoopbackHost('128.0.0.1'));
  // Electron の新規ウィンドウとクリップボードは desktop-remote で実際のハンドラーを呼ぶ。
  // ---- Android の殻（HostActivity）
  const host = read('mobile/android/app/src/main/kotlin/dev/pleiad/app/HostActivity.kt');
  t.ok('新しい窓は殻が受ける（setSupportMultipleWindows(true)）。押したときだけ（isUserGesture）',
    /setSupportMultipleWindows\(true\)/.test(host) && /override fun onCreateWindow\([^)]*\): Boolean \{\s*if \(!isUserGesture\) return false/.test(host));
  const popup = host.slice(host.indexOf('private fun newPopup'), host.indexOf('private fun place'));
  t.ok('受けた窓にはホストの画面の口を入れない（plyRemote・ダウンロード・さらに窓を開く）',
    popup.length > 0 && !/injectRemote|addDocumentStartJavaScript|setDownloadListener/.test(popup) && /setSupportMultipleWindows\(false\)/.test(popup)
      && /allowFileAccess = false/.test(popup));
  t.ok('受けた窓はページを読まない（スクリプトも切る）。最初の行き先を振り分けたら捨てる',
    /javaScriptEnabled = false/.test(popup) && /private fun place\(view: WebView, u: Uri\) \{\s*openOutside\(u\)\s*if \(view === popup\) root\.post \{ if \(popup === view\) closePopup\(\) \}/.test(host));
  t.ok('振り分けは LinkPolicy（Web は ACTION_VIEW、localhost は知らせ）。アプリの中の写しのシートは無い',
    /LinkPolicy\.classify\(/.test(host) && /Intent\.ACTION_VIEW/.test(host) && /R\.string\.link_host_only/.test(host)
      && !/SNAPSHOT|showSheet|sheet_close/.test(host));
  const res = lang => read(`mobile/android/app/src/main/res/${lang === 'ja' ? 'values-ja' : 'values'}/strings.xml`);
  for (const lang of ['ja', 'en']) {
    const strings = androidStrings(res(lang));
    t.ok('端末だけのリンクの案内', /localhost/i.test(strings.link_host_only) && !strings.sheet_close);
  }
  // ---- iOS の殻（HostViewController・LinkPolicy）
  const ios = read('mobile/ios/App/App/HostViewController.swift');
  t.ok('iOS も新しい窓の行き先が分かれば外へ振り分けるだけ。アプリの中の写しのシートは無い',
    /createWebViewWith[\s\S]*?if let u = action\.request\.url, !u\.absoluteString\.isEmpty, u\.absoluteString != "about:blank" \{\s*openOutside\(u\)\s*return nil/.test(ios)
      && !/snapshot|showSheet|sheetClose/i.test(ios) && !/sheetClose/.test(read('mobile/ios/App/App/ShellTexts.swift')));
}
