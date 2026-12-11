// モバイル版の殻（mobile/、issue #16・docs/specs/remote-relay.md）の取り決め。Android のビルドはしない（Gradle は
// mobile/android の JVM の試験が受け持つ）。ここでは web/ と殻の間の約束と、殻の設定の守りを文字列で確かめる。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { remoteInfo, badgeView, inMobileShell, shellPassesVoice, shellAllowsCallCamera, SHELL_CALL_CAMERA } from '../../web/remote-shell.mjs';
import { readClient } from '../lib/cut-source.mjs';

export const name = 'mobile-shell';
export const title = 'モバイルの殻: plyRemote の形・平文はループバックだけ・依存の版の固定・殻の辞書';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const APP = 'mobile/android/app/src/main';

export default async function (t) {
  // ---- plyRemote（HostActivity が入れるもの）を web/remote-shell.mjs が読める
  const host = read(`${APP}/kotlin/dev/pleiad/app/HostActivity.kt`);
  const script = host.slice(host.indexOf('private fun remoteScript'), host.indexOf('private fun pushStatus'));
  const keys = ['hostId:', 'hostName:', 'relay:', 'device:', "shell: 'mobile'", 'status:', 'onStatus:', 'retry:', 'backToHosts:', 'closeWindow:', 'setTheme:'];
  t.ok('plyRemote に web/ が使う口がそろう（status・onStatus・retry・closeWindow・backToHosts・setTheme・shell: mobile）',
    keys.every(k => script.includes(k)), keys.filter(k => !script.includes(k)).join(', '));
  t.ok('plyRemote は凍結し、書き換え・再定義できない', script.includes('Object.freeze') && /writable: false, configurable: false/.test(script));
  t.ok('注入は殻のプロキシのオリジンだけ（本体フレームの確認つき）。Capacitor のブリッジは使わない',
    /addDocumentStartJavaScript\(w, remoteScript\(info\), setOf\(origin\)\)/.test(host) && /addWebMessageListener\(w, BRIDGE, setOf\(origin\)\)/.test(host)
      && /!isMainFrame \|\| sourceOrigin\.toString\(\) != origin/.test(host) && !/com\.getcapacitor/.test(host));
  t.ok('window.backToHosts も plyRemote.backToHosts と同じものを入れる（再定義できない）', /defineProperty\(window, 'backToHosts', \{ value: api\.backToHosts, writable: false, configurable: false/.test(script));
  // システムバーの下には画面を描かない（2026-09-24）。WebView はバーとキーボードの分だけ内側に寄せ、insets を消費する（env() は 0）
  t.ok('ホストの窓はシステムバー・切り欠き・キーボードの分だけ内側に寄せ、insets を WebView へ渡さない',
    /frame\.setPadding\(bars\.left, bars\.top, bars\.right, maxOf\(bars\.bottom, ime\.bottom\)\)/.test(host) && /WindowInsetsCompat\.CONSUMED/.test(host)
      && /frame\.addView\(w, 0/.test(host) && !/probeSafeArea|padBars/.test(host));
  t.ok('バーは画面の地の色で塗り、記号は画面の配色に従う（初めは OS の明暗、画面が setTheme で知らせたらそれ）',
    /isAppearanceLightStatusBars = !dark/.test(host) && /isAppearanceLightNavigationBars = !dark/.test(host) && /applyBars\(isNight\(\), paper, paper\)/.test(host)
      && /topBand\.setBackgroundColor\(top\)/.test(host) && /root\.setBackgroundColor\(bottom\)/.test(host)
      && /"theme" -> applyTheme\(message\.data\)/.test(host) && /\^#\[0-9a-fA-F\]\{6\}\$/.test(host)
      && /setTheme: \(dark, colors\) => post\('theme', \{ dark: dark === true, top: .*bottom: /.test(script));
  t.ok('戻るボタンはまず画面に plyremote:back（取り消せる）を投げ、取り消されなければ背面へ回る（ホスト一覧へは戻らない）',
    /new CustomEvent\('plyremote:back', \{ cancelable: true \}\)/.test(host) && /if \(result != "true"\) moveTaskToBack\(true\)/.test(host));
  // ---- 起動時は覚えたホストではなく、殻の起動画面が boot() で最初の使えるホストを開く（U-5-3）
  const main = read(`${APP}/kotlin/dev/pleiad/app/MainActivity.kt`);
  const plugin = read(`${APP}/kotlin/dev/pleiad/app/PleiadRemotePlugin.kt`);
  const pleiadApp = read(`${APP}/kotlin/dev/pleiad/app/PleiadApp.kt`);
  t.ok('前回のホストの記憶（ResumeStore）と起動時の復元（resumeLastHost）は無い。back はホストの窓を閉じて起動画面へ hostClosed を知らせる',
    !fs.existsSync(path.join(ROOT, APP, 'kotlin/dev/pleiad/app/ResumeStore.kt'))
      && !/ResumeStore/.test(host + plugin + main) && !/resumeLastHost|ResumePolicy\.decide/.test(main)
      && /"back" -> backToList\(\)/.test(host)
      && /private fun backToList\(\) \{[\s\S]*?PleiadRemotePlugin\.notifyHostClosed\(\)[\s\S]*?finish\(\)/.test(host)
      && plugin.includes('notifyListeners("hostClosed"')
      && /val w = web \?: return backToList\(\)/.test(host) && /if \(result != "true"\) moveTaskToBack\(true\)/.test(host));
  // cloudInspect の 403 と接続の再試行は、remote-core の JVM 試験（PlusAdmissionTest・RemovedHostTest）で実際に動かして確かめる。
  // ここではアプリ側の boot が remote-core の決定を正しい画面状態へ渡すことだけを見る。
  t.ok('Android のクラウドホストは bootCloud open で removed/blocked/offline/host-offline なら retryNow し、inspect の恒久的な 403 は err.plus-no-relay になる',
    /val px = device\.open\(host\.hostId, "plus"\)[\s\S]*?"blocked"[\s\S]*?px\.retryNow\(\)/.test(plugin)
      && /e\.code == "host-offline"[\s\S]*?"cloud-offline"/.test(plugin)
      && /e\.status == 403 && e\.code\.isNotEmpty\(\)[\s\S]*?"plus-no-relay"/.test(plugin)
      && /if \(mapped\.pending\)[\s\S]*?e\.status == 403 && e\.code\.isNotEmpty\(\)/.test(plugin));
  const ini = read('mobile/android/remote-core/src/main/kotlin/dev/pleiad/app/plus/InitialHost.kt');
  t.ok('Android の boot: 最初の使える PC（Plus → 自前の中継）→ 無ければ個人ワークスペースのクラウドホスト（cloudPhoneTickets 時のみ）を確認・起こす・待つ',
    /fun boot\(call: PluginCall\)/.test(plugin) && /InitialHost\.choose\(/.test(plugin) && /InitialHost\.cloudAction\(/.test(plugin)
      && /cloudPhoneTicketsEnabled/.test(plugin) && /cloudInspect\(/.test(plugin) && /cloudWake\(/.test(plugin)
      && ['"cloud-starting"', '"signed-out"', '"no-host"', '"reauth-required"'].every(s => plugin.includes(s))
      && /fun choose\(/.test(ini) && /fun cloudAction\(/.test(ini));
  const iosPlugin = read('mobile/ios/App/App/PleiadRemotePlugin.swift');
  const iosInit = read('mobile/ios/remote-core/Sources/PleiadRemote/InitialHost.swift');
  t.ok('iOS の boot も同じ形（InitialHost.choose → クラウドの確認・起こす・待つ）で opened を返し、再認証と状態名が Android と一致',
    /CAPPluginMethod\(name: "boot"/.test(iosPlugin) && /InitialHost\.choose\(/.test(iosPlugin) && /InitialHost\.cloudAction\(/.test(iosPlugin)
      && /cloudPhoneTicketsEnabled/.test(iosPlugin)
      && ['"opened"', '"cloud-starting"', '"signed-out"', '"no-host"', '"reauth-required"'].every(s => iosPlugin.includes(s))
      && /func choose\(/.test(iosInit) && /func cloudAction\(/.test(iosInit));
  t.ok('ペアリンクと QR が戻り、AuthCallbackActivity・pairLink・CAMERA・QRScannerPlugin がある',
    (() => {
      const man = read(`${APP}/AndroidManifest.xml`);
      const bridge = read('mobile/ios/App/App/PleiadBridgeViewController.swift');
      const mobilePkg = read('mobile/package.json');
      return /android:host="pair"/.test(man) && /CAMERA/.test(man) && /barcode_ui/.test(man)
        && /takePairLink/.test(plugin) && /takePairLink/.test(iosPlugin) && /isPairLink/.test(bridge)
        && fs.existsSync(path.join(ROOT, 'mobile/ios/App/App/QRScannerPlugin.swift'))
        && /NSCameraUsageDescription/.test(read('mobile/ios/App/App/Info.plist'))
        && /@capacitor-mlkit\/barcode-scanning/.test(mobilePkg)
        && /capacitor-mlkit-barcode-scanning/.test(read('mobile/android/capacitor.settings.gradle') + read('mobile/android/app/capacitor.build.gradle'));
    })());
  t.ok('Android の auth 戻り道は透過な AuthCallbackActivity（HostActivity を壊さず認証完了できる）',
    /AuthCallbackActivity/.test(read(`${APP}/AndroidManifest.xml`)) && fs.existsSync(path.join(ROOT, `${APP}/kotlin/dev/pleiad/app/AuthCallbackActivity.kt`)));
  t.ok('plyRemote は Android/iOS で account（ログイン・ログアウト・管理・プラン）・openPair を渡し、Android には notify.update/openSettings も渡す',
    ['account', 'openPair'].every(k => script.includes(k))
      && ['update:', 'openSettings:'].every(k => script.includes(k)));
  // ---- 自分の中継のホスト（Plus を通さない。他人の PC のこともある）への account の橋を絞る（U-5-3）
  const androidEn = read(`${APP}/res/values/strings.xml`);
  const androidJa = read(`${APP}/res/values-ja/strings.xml`);
  const confirmTexts = ['plus_host_logout_confirm', 'plus_host_billing_confirm', 'plus_host_open_billing_confirm'];
  t.ok('Android: Plus を通さないホスト（route != plus）では state から uid・email・プロフィール画像・表示名を除き、ログアウト・課金・支払いの前に確認を挟む。Plus のホストは今までどおり',
    /private fun accountState\(\): JSONObject = plus\.stateJson\(\)\.apply \{ if \(route != "plus"\) \{ remove\("uid"\); remove\("email"\); remove\("avatarVersion"\); remove\("googlePhoto"\); remove\("displayName"\); remove\("displayNameEditable"\) \} \}/.test(host)
      && (host.match(/remove\("email"\)/g) || []).length === 1
      && /\.put\("email", account\?\.email/.test(read(`${APP}/kotlin/dev/pleiad/app/PlusManager.kt`))
      && /"account\.state" -> replyTo\(reqId, accountState\(\)\)/.test(host)
      && /put\("type", "account"\)\.put\("state", accountState\(\)\)/.test(host)
      && (host.match(/if \(route == "plus"\) run\(\)\s+else confirmPlusAction\(reqId/g) || []).length >= 3
      && (host.match(/confirmPlusAction\(reqId, getString/g) || []).length >= 3
      && host.includes('AlertDialog.Builder(this)') && /\.setOnCancelListener \{ replyTo\(reqId, declined\) \}/.test(host));
  t.ok('Android: 3 つの確認の文言が英語（values）と日本語（values-ja）の両方にある',
    confirmTexts.every(k => androidEn.includes(k)) && confirmTexts.every(k => androidJa.includes(k)),
    confirmTexts.filter(k => !androidEn.includes(k) || !androidJa.includes(k)).join(', '));
  t.ok('Android: 経路の既定は自分の中継（own）で、"plus" 以外（未知の値）を Plus とみなさない',
    /private var route = "own"/.test(host)
      && (host.match(/intent\.getStringExtra\(EXTRA_VIA\) \?: device\.routeFor\(hostId\) \?: "own"/g) || []).length >= 2
      && !/route != "own"/.test(host));
  const iosHost = read('mobile/ios/App/App/HostViewController.swift');
  t.ok('iOS: Plus を通さないホスト（via != plus）では state から uid・email・プロフィール画像・表示名を除き、ログアウト・課金・支払いの前に確認を挟む。Plus のホストは今までどおり',
    /return via == "plus" \? state : state\.with\("uid", nil\)\.with\("email", nil\)\.with\("avatarVersion", nil\)\.with\("googlePhoto", nil\)\.with\("displayName", nil\)\.with\("displayNameEditable", nil\)/.test(iosHost)
      && (iosHost.match(/\.with\("email", nil\)/g) || []).length === 1
      && /"email": \(account\?\.email\)/.test(read('mobile/ios/App/App/PlusManager.swift'))
      && /replyTo\(reqId, accountState\(\)\)/.test(iosHost)
      && /"state": accountState\(\)/.test(iosHost)
      && (iosHost.match(/if via == "plus" \{ run\(\) \} else \{ confirmPlusAction/g) || []).length >= 3
      && (iosHost.match(/confirmPlusAction\(reqId, ShellTexts/g) || []).length >= 3
      && iosHost.includes('UIAlertController'));
  // ---- 表示名を変える口（PC 版と同じ PATCH /v1/account/profile。Plus を通したホストだけ）
  const iosScript = read('mobile/ios/App/App/plyremote.js');
  const androidPlus = read(`${APP}/kotlin/dev/pleiad/app/PlusManager.kt`);
  const iosPlus = read('mobile/ios/App/App/PlusManager.swift');
  t.ok('表示名: Android・iOS の plyRemote.account.profile.set が account.profile.set を送り、null（初期値に戻す）をそのまま渡す',
    [script, iosScript].every(s => /profile: Object\.freeze\(\{\s+set: \(displayName\) => ask\('account\.profile\.set', \{ displayName: displayName == null \? null : String\(displayName\) \}\)/.test(s)));
  t.ok('表示名: 殻は Plus を通さないホストでは 403 で断り、Plus のホストだけ PC 版と同じ PATCH /v1/account/profile を呼ぶ',
    /"account\.profile\.set" -> \{\s+if \(route != "plus"\) replyTo\(reqId, JSONObject\(\)\.put\("status", 403\)\)/.test(host)
      && /case "account\.profile\.set":\s+guard via == "plus", let plus = PleiadShell\.plus else \{ return replyTo\(reqId, \["status": \.int\(403\)\]\) \}/.test(iosHost)
      && /"PATCH", PlusProfile\.PATH/.test(androidPlus) && /method: "PATCH", path: PlusProfile\.PATH/.test(iosPlus)
      && read('mobile/android/remote-core/src/main/kotlin/dev/pleiad/app/plus/PlusProfile.kt').includes('const val PATH = "/v1/account/profile"')
      && read('mobile/ios/remote-core/Sources/PleiadRemote/PlusProfile.swift').includes('public static let PATH = "/v1/account/profile"'));
  t.ok('表示名: 殻の state は displayName と displayNameEditable（変えられる Plus のときだけ true）を渡す',
    /o\.put\("displayName", it\)/.test(androidPlus) && /o\.put\("displayNameEditable", true\)/.test(androidPlus)
      && /state\.set\("displayName"/.test(iosPlus) && /state\.set\("displayNameEditable", JSON\.bool\(true\)\)/.test(iosPlus));
  t.ok('iOS: 経路の既定は自分の中継（own）で、"plus" 以外（未知の値）を Plus とみなさない',
    /init\(hostId: String, via: String = "own", device: RemoteDevice\)/.test(iosHost)
      && !/via != "own"/.test(iosHost));
  t.ok('クラウドの切符では deviceKind=phone と deviceId を送り、401/403 reauth_required を飲み込まない',
    read(`${APP}/kotlin/dev/pleiad/app/PlusManager.kt`).includes('"deviceKind", "phone"')
      && read(`${APP}/kotlin/dev/pleiad/app/PlusManager.kt`).includes('e.code == "reauth_required"')
      && read('mobile/ios/App/App/PlusManager.swift').includes('"deviceKind": .string("phone")')
      && read('mobile/ios/App/App/PlusManager.swift').includes('e.code != "reauth_required"'));
  // ログインの直後に一覧が空のまま（2026-11-17）: 最初のページの bridge.reset が、一覧の付けた state などの listener を後から消していた
  t.ok('殻の最初のページでは Capacitor の bridge.reset（全プラグインの listener を消す）を飛ばす。2 回目からの読み込みは今までどおり',
    main.indexOf('keepFirstPageListeners()') > main.indexOf('super.onCreate(savedInstanceState)')
      && /bridge\.setWebViewClient\(object : BridgeWebViewClient\(bridge\) \{/.test(main)
      && /if \(first\) \{\s+first = false\s+return\s+\}\s+super\.onPageStarted\(view, url, favicon\)/.test(main));
  // ランチャーの入口は透過のトランポリン: 既存のタスクのタップはそのまま前へ出し（ホストの窓を作り直さない）、
  // 新しいタスクだけ殻へ渡す。殻は singleTask のままなのでリンクの intent の届け方は変わらない
  const launcherKt = read(`${APP}/kotlin/dev/pleiad/app/LauncherActivity.kt`);
  const manifestForLaunch = read(`${APP}/AndroidManifest.xml`);
  t.ok('ランチャーの入口は透過のトランポリン LauncherActivity（殻は singleTask、認証戻りは AuthCallbackActivity）',
    /ResumePolicy\.launcherRoute\(isTaskRoot\)/.test(launcherKt) && /startActivity\(i\)/.test(launcherKt) && /finish\(\)/.test(launcherKt)
      && /android:name="\.LauncherActivity"[\s\S]*?android\.intent\.action\.MAIN[\s\S]*?android\.intent\.category\.LAUNCHER/.test(manifestForLaunch)
      && /android:name="\.MainActivity"[\s\S]*?launchMode="singleTask"/.test(manifestForLaunch)
      && /android:name="\.AuthCallbackActivity"[\s\S]*?android:scheme="pleiad" android:host="auth"/.test(manifestForLaunch));
  const proxyKt = read('mobile/android/remote-core/src/main/kotlin/dev/pleiad/app/remote/DeviceProxy.kt');
  t.ok('オフライン・取り消しの案内に戻るボタン（window.backToHosts があるときだけ出し、「ホスト一覧」と言わない）',
    /id="back-to-hosts" hidden/.test(proxyKt) && /typeof window\.backToHosts==='function'/.test(proxyKt) && /fun backToHosts\(\): String/.test(proxyKt)
      && !proxyKt.includes('Back to hosts'));
  // 開き直しのポート: TIME_WAIT の上にも bind でき（iOS の Socket.swift と同じ reuseAddress）、塞がっていたら少し待って数回試し、それでも駄目なら任意のポート
  const bind = proxyKt.slice(proxyKt.indexOf('private fun bindListener('), proxyKt.indexOf('private fun acceptLoop('));
  t.ok('DeviceProxy: 前のポートへ reuseAddress で bind し、塞がっていたら少し待って数回やり直してから任意のポートへ',
    /reuseAddress = true/.test(bind) && /BIND_ATTEMPTS/.test(bind) && /Thread\.sleep\(BIND_RETRY_MS\)/.test(bind) && /ServerSocket\(\)/.test(bind)
      && bind.indexOf('BIND_ATTEMPTS') < bind.lastIndexOf('InetSocketAddress(lo, 0)')
      && /private const val BIND_ATTEMPTS = \d+/.test(proxyKt) && /private const val BIND_RETRY_MS = \d+L/.test(proxyKt));
  const xml = l => read(`${APP}/res/${l === 'ja' ? 'values-ja' : 'values'}/strings.xml`);
  t.ok('案内の戻る文言は画面の辞書（ui.json の remote.backToHosts = 戻る/Back）と同じで、ホスト一覧という表現を残さない',
    ['ja', 'en'].every(l => {
      const m = xml(l).match(/<string name="remote_back_to_hosts">([^<]*)<\/string>/)?.[1];
      const ui = JSON.parse(read(`web/locales/${l}/ui.json`)).remote?.backToHosts;
      return m && m === ui && !/一覧|hosts/i.test(m);
    }));
  t.ok('Android 止まったクラウドホストの窓の案内は PC 向けと分け、内部名を出さない',
    /fun title\(state: String, cloud: Boolean\)/.test(proxyKt) && /fun body\(state: String, cloud: Boolean\)/.test(proxyKt)
      && /texts\.title\(state,\s*cloud\)/.test(proxyKt) && /texts\.body\(state,\s*cloud\)/.test(proxyKt)
      && pleiadApp.includes('remote_cloud_host_offline') && pleiadApp.includes('remote_page_cloud_host_offline')
      && ['ja', 'en'].every(l => {
        const s = xml(l);
        const title = s.match(/<string name="remote_cloud_host_offline">([^<]*)<\/string>/)?.[1] ?? '';
        const body = s.match(/<string name="remote_page_cloud_host_offline">([^<]*)<\/string>/)?.[1] ?? '';
        const pcBody = s.match(/<string name="remote_page_host_offline">([^<]*)<\/string>/)?.[1] ?? '';
        return title.length > 0 && body.length > 0 && body !== pcBody
          && !/host-offline/i.test(title + body) && !/Pleiad/.test(body);
      }));
  const client = readClient();
  t.ok('web/ は殻の戻るで開いている面を閉じ、殻へ上端・下端の地の色を送る',
    /addEventListener\("plyremote:back"/.test(read('web/client-keyboard.mjs')) && /watchShellBack\(\{/.test(client)
      && /setTheme\(dark, colors\)/.test(read('web/frame-bridge.mjs')) && /watchShellTheme\(\);/.test(client));
  const info = remoteInfo({ hostId: 'trleh4p5diok2b3hxpcck5nsba', hostName: 'desk', relay: 'https://relay.example', device: 'Pixel', shell: 'mobile' });
  t.ok('remoteInfo はモバイルの形を受ける（shell: mobile）', info?.shell === 'mobile' && info.host === 'desk');
  // モバイルの殻は OS で分けない。買い方の制限が要るのはストアの規則が求める所（購入への誘導）だけで、
  // web は plyRemote.shell === 'mobile' で読む（inMobileShell）
  t.ok('Android の殻は OS の印（platform）を付けない', !script.includes('platform:') && info.platform === '');
  t.ok('モバイルの殻は OS を問わず inMobileShell が true。デスクトップの窓・plyRemote の無い画面では false',
    inMobileShell({ hostId: 'h', shell: 'mobile' }) && inMobileShell({ hostId: 'h', shell: 'mobile', platform: 'android' })
    && inMobileShell({ hostId: 'h', shell: 'mobile', platform: 'ios' }) && !inMobileShell({ hostId: 'h', shell: 'desktop' })
    && !inMobileShell({ shell: 'mobile' }) && !inMobileShell(undefined));
  t.ok('殻の状態の名前はバッジの状態と同じ（revoked）', badgeView(info, { state: 'revoked' }).state === 'revoked');
  // 通話（2026-12-09）: 殻のプロキシは /voice-ws も通す（前は /ws 以外の WebSocket を 404 にして、スマホから通話が始まらなかった）。
  // 通す版の殻は plyRemote.voice: true を付け、付いていない古い殻では web が通話の代わりにアプリの更新を案内する
  const proxySwift = read('mobile/ios/remote-core/Sources/PleiadRemote/DeviceProxy.swift');
  const iosShell = read('mobile/ios/App/App/plyremote.js');
  t.ok('殻のプロキシ（Android・iOS）は /ws と /voice-ws の WebSocket を通し、通す殻は plyRemote.voice: true を付ける',
    /val WS_PATHS = setOf\("\/ws", "\/voice-ws"\)/.test(proxyKt) && /if \(path !in WS_PATHS\) return writeSimple\(out, 404/.test(proxyKt)
      && /WS_PATHS: Set<String> = \["\/ws", "\/voice-ws"\]/.test(proxySwift) && /if !DeviceProxy\.WS_PATHS\.contains\(path\) \{ return writeSimple\(out, 404/.test(proxySwift)
      && /voice: true,/.test(script) && /voice: true,/.test(iosShell));
  t.ok('shellPassesVoice: voice の無い古いモバイルの殻だけ false。新しい殻・デスクトップの窓・plyRemote の無い画面は true',
    !shellPassesVoice({ hostId: 'h', shell: 'mobile' }) && shellPassesVoice({ hostId: 'h', shell: 'mobile', voice: true })
      && shellPassesVoice({ hostId: 'h', shell: 'desktop' }) && shellPassesVoice(undefined));
  // チャンネルの通話のカメラ（C7、2026-12-11）: 映像の要求に応える版の殻（HostActivity.kt の onPermissionRequest・HostViewController.swift の
  // requestMediaCapturePermissionFor）は plyRemote.call: 2 を付ける。付いていない古い殻では、web は声と見るだけにして更新を案内する
  t.ok('Android・iOS の殻は plyRemote.call: 2（チャンネルの通話のカメラを許す版）を付ける', /\n\s*call: 2,/.test(script) && /\n\s*call: 2,/.test(iosShell)
    && SHELL_CALL_CAMERA === 2);
  t.ok('shellAllowsCallCamera: call が 2 未満・無い・数でない古いモバイルの殻だけ false。新しい殻・デスクトップの窓・plyRemote の無い画面は true',
    !shellAllowsCallCamera({ hostId: 'h', shell: 'mobile', voice: true }) && !shellAllowsCallCamera({ hostId: 'h', shell: 'mobile', call: 1 })
      && !shellAllowsCallCamera({ hostId: 'h', shell: 'mobile', call: '2' })
      && shellAllowsCallCamera({ hostId: 'h', shell: 'mobile', call: 2 }) && shellAllowsCallCamera({ hostId: 'h', shell: 'mobile', call: 3 })
      && shellAllowsCallCamera({ hostId: 'h', shell: 'desktop' }) && shellAllowsCallCamera(undefined));
  t.ok('チャンネルの通話の画面は shellAllowsCallCamera で見分け、古い殻ではカメラを求めず更新を案内する（tests/unit/channel-call-ui.mjs で動きを見る）',
    /camera: shellAllowsCallCamera\(\)/.test(read('web/call/index.mjs')) && /if \(on && !env\.camera\) \{ env\.notify\(t\('channels:call\.notice\.cameraUpdate'\)\); return; \}/.test(read('web/call/index.mjs')));

  // ---- 平文はループバックだけ・バックアップしない
  const nsc = read(`${APP}/res/xml/network_security_config.xml`);
  t.ok('network_security_config: 既定は平文禁止、127.0.0.1 と localhost（隔離の origin）だけ許す（サブドメインなし）',
    /<base-config cleartextTrafficPermitted="false">/.test(nsc)
      && /<domain-config cleartextTrafficPermitted="true">\s*<domain includeSubdomains="false">127\.0\.0\.1<\/domain>\s*<domain includeSubdomains="false">localhost<\/domain>\s*<\/domain-config>/.test(nsc)
      && (nsc.match(/<domain /g) ?? []).length === 2 && !/src="user"/.test(nsc));
  const manifest = read(`${APP}/AndroidManifest.xml`);
  t.ok('Manifest: networkSecurityConfig・allowBackup=false・HostActivity は外から開けない',
    /android:networkSecurityConfig="@xml\/network_security_config"/.test(manifest) && /android:allowBackup="false"/.test(manifest)
      && /android:name="\.HostActivity"[\s\S]*?android:exported="false"/.test(manifest));

  // ---- 依存の版の固定・ルートに Capacitor を入れない
  const pkg = JSON.parse(read('mobile/package.json'));
  const all = { ...pkg.dependencies, ...pkg.devDependencies };
  t.ok('mobile/package.json の依存は版を固定する（^ ~ なし）', Object.values(all).every(v => /^\d+\.\d+\.\d+$/.test(v)), JSON.stringify(all));
  const root = JSON.parse(read('package.json'));
  t.ok('ルートの package.json に Capacitor を入れない', !Object.keys({ ...root.dependencies, ...root.devDependencies }).some(k => k.startsWith('@capacitor')));
  const vars = read('mobile/android/variables.gradle');
  t.ok('最低の版は Android 13（API 33。標準の XDH が使える最初の版）', /minSdkVersion = 33\b/.test(vars));
  const gradle = read(`${APP.replace('/src/main', '')}/build.gradle`);
  t.ok('CI が版を渡さないビルドの versionName は mobile/package.json の version（api の最低の版と比べる名前）',
    /plyVersionName = project\.findProperty\('plyVersionName'\) \?: new groovy\.json\.JsonSlurper\(\)\.parse\(rootProject\.file\('\.\.\/package\.json'\)\)\.version/.test(gradle)
      && /^\d+\.\d+\.\d+$/.test(pkg.version));
  const x = read('mobile/android/remote-core/src/main/kotlin/dev/pleiad/app/remote/X25519.kt');
  t.ok('X25519 は標準の XDH だけ（自前の実装を持たない）', /KeyAgreement\.getInstance\("XDH"\)/.test(x) && !/scalarMult|car25519|Portable/.test(x));

  // ---- 殻の辞書（mobile/www/i18n.js）の ja と en がそろう
  const sandbox = { navigator: { language: 'ja' }, document: { documentElement: {} }, window: {}, Intl };
  vm.runInNewContext(read('mobile/www/i18n.js'), sandbox);
  const { dict, t: tr } = sandbox.window.shellI18n;
  const ja = Object.keys(dict.ja).sort(), en = Object.keys(dict.en).sort();
  t.ok('殻の辞書の ja と en のキーがそろう', JSON.stringify(ja) === JSON.stringify(en), ja.filter(k => !en.includes(k)).concat(en.filter(k => !ja.includes(k))).join(', '));
  const app = read('mobile/www/app.js') + read('mobile/www/index.html');
  const used = [...app.matchAll(/(?:t\(|data-t(?:-label|-placeholder)?=)['"`]([a-z-]+\.[\w.-]+)['"`]/g)].map(m => m[1]);
  t.ok('殻の画面が使うキーは辞書にある', used.length > 10 && used.every(k => k in dict.en), used.filter(k => !(k in dict.en)).join(', '));
  const codes = ['denied', 'expired', 'ticket', 'rate', 'host-offline', 'cloud-offline', 'offline', 'cancelled', 'aborted', 'timeout', 'handshake', 'bad-response', 'storage', 'unknown-host', 'unavailable', 'plus-signed-out', 'plus-no-relay', 'plus-reapprove', 'internal'];
  t.ok('ネイティブが boot / 承認で返す失敗のコードはどれも殻で訳せる', codes.every(c => `err.${c}` in dict.en && `err.${c}` in dict.ja));
  t.ok('殻の err.cloud-offline は PC 向け err.host-offline と別文言で内部名を含まない',
    ['ja', 'en'].every(l => dict[l]['err.cloud-offline'] && dict[l]['err.cloud-offline'] !== dict[l]['err.host-offline']
      && !/host-offline/i.test(dict[l]['err.cloud-offline'])));
  t.ok('殻の文言の差し込み', tr('err.internal', { detail: 'x' }) === 'うまくいきませんでした: x');
  t.ok('起動画面の文言（接続中・クラウド起動中・承認・ログイン・ホスト無し・再試行）は ja・en にある',
    ['connecting', 'cloudStarting', 'approval', 'signIn', 'noHost', 'retry'].every(k => dict.ja[`boot.${k}`] && dict.en[`boot.${k}`]));
  t.ok('捨てた一覧の文言（state.* や hosts の一覧操作）は辞書に残らず、ペアリング文言（pair.*・err.payload）は戻る',
    !Object.keys(dict.ja).some(k => /^(state\.|hosts\.(add|empty|more|rename|remove|lastUsed|neverUsed|route|plusEmpty))/.test(k))
      && ['pair.title', 'pair.scan', 'pair.add', 'err.payload', 'err.relay-url'].every(k => k in dict.ja && k in dict.en));

  // ---- 起動画面（boot）: native の boot() の結果を画面の状態にする
  const bootSrc = read('mobile/www/app.js');
  t.ok('起動画面は boot() の結果（opened・cloud-starting・approval・signed-out・reauth-required・no-host）を出し、一覧 API は持たない',
    ['opened', 'cloud-starting', 'approval', 'signed-out', 'reauth-required', 'no-host'].every(s => bootSrc.includes(`'${s}'`))
      && /Remote\.boot\(\)/.test(bootSrc) && /Remote\.pair\(/.test(bootSrc) && /takePairLink/.test(bootSrc) && /BarcodeScanner/.test(bootSrc)
      && !/Remote\.(list|admit|rename|remove)\b/.test(bootSrc));

  // ---- プライバシーポリシーへのリンク（Google Play はアプリの中にも求める。docs/android-releases.md「Google Play」）
  const page = (url) => url.match(/^https:\/\/pleiad\.dev\/(.*)$/)?.[1];
  t.ok('起動画面からプライバシーポリシーを開ける（言語ごとのサイトのページがある）',
    /<a id="privacy"[^>]*data-t="hosts\.privacy"/.test(read('mobile/www/index.html')) && /\$\('privacy'\)\.href = t\('hosts\.privacyUrl'\)/.test(read('mobile/www/app.js'))
      && [dict.ja['hosts.privacyUrl'], dict.en['hosts.privacyUrl']].every(u => page(u) != null && fs.existsSync(path.join(ROOT, 'site', page(u), 'index.html')))
      && dict.ja['hosts.privacyUrl'] !== dict.en['hosts.privacyUrl'],
    JSON.stringify([dict.ja['hosts.privacyUrl'], dict.en['hosts.privacyUrl']]));
}
