import { androidStrings } from '../lib/platform-xml.mjs';
// リモート（スマホ）でリンクを押したときの行き先（docs/specs/remote-relay.md）。
//   - Android・iOS の殻（HostActivity・HostViewController・LinkPolicy）: 新しい窓を殻が受けて振り分ける取り決めを文字列で。規則そのものは
//     mobile/android の LinkPolicyTest（Gradle）と mobile/ios の PolicyTests（swift test）が同じ表で確かめる
// 元ファイルを開く要求は file-preview-viz-menu で確認する。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'remote-links';
export const title = 'リモートのリンク: localhost は知らせるだけ・Web は端末のブラウザー・プロキシのページは開かない（アプリの中の窓は無い）';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
export default async function (t) {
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
