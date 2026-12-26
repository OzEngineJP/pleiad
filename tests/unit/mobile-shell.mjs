import { JSDOM } from 'jsdom';
import { xml, androidStrings, plist } from '../lib/platform-xml.mjs';
// モバイル版の殻（mobile/、issue #16・docs/specs/remote-relay.md）の取り決め。Android のビルドはしない（Gradle は
// mobile/android の JVM の試験が受け持つ）。ここでは web/ と殻の間の約束と、殻の設定の守りを文字列で確かめる。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { mock } from 'node:test';
import { runIOSHostScript } from '../lib/ios-host-script.mjs';
import { checkShellRows } from '../lib/shell-rows.mjs';
import { fileURLToPath } from 'node:url';
import { remoteInfo, badgeView, inMobileShell, shellPassesVoice, shellAllowsCallCamera, SHELL_CALL_CAMERA } from '../../web/remote-shell.mjs';

export const name = 'mobile-shell';
export const title = 'モバイルの殻: pleiadRemote（旧 plyRemote）の形・平文はループバックだけ・依存の版の固定・殻の辞書';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const APP = 'mobile/android/app/src/main';

export default async function (t) {
  // ---- pleiadRemote（HostActivity が入れるもの。旧名 plyRemote も同じ）を web/remote-shell.mjs が読める
  const host = read(`${APP}/kotlin/dev/pleiad/app/HostActivity.kt`);
  const script = host.slice(host.indexOf('private fun remoteScript'), host.indexOf('private fun pushStatus'));
  const keys = ['hostId:', 'hostName:', 'relay:', 'device:', "shell: 'mobile'", 'status:', 'onStatus:', 'retry:', 'backToHosts:', 'closeWindow:', 'setTheme:'];
  t.ok('pleiadRemote に web/ が使う口がそろう（status・onStatus・retry・closeWindow・backToHosts・setTheme・shell: mobile）',
    keys.every(k => script.includes(k)), keys.filter(k => !script.includes(k)).join(', '));
  t.ok('pleiadRemote と旧名 plyRemote は同じ凍結した api で、書き換え・再定義できない',
    script.includes('Object.freeze')
      && /defineProperty\(window, 'pleiadRemote', \{ value: api, writable: false, configurable: false, enumerable: false \}\)/.test(script)
      && /defineProperty\(window, 'plyRemote', \{ value: api, writable: false, configurable: false, enumerable: false \}\)/.test(script)
      && /window\.top !== window \|\| window\.pleiadRemote \|\| window\.plyRemote/.test(script));
  t.ok('注入は殻のプロキシのオリジンだけ（本体フレームの確認つき）。Capacitor のブリッジは使わない',
    /addDocumentStartJavaScript\(w, remoteScript\(info\), setOf\(origin\)\)/.test(host) && /addWebMessageListener\(w, BRIDGE, setOf\(origin\)\)/.test(host)
      && /!isMainFrame \|\| sourceOrigin\.toString\(\) != origin/.test(host) && !/com\.getcapacitor/.test(host));
  t.ok('window.backToHosts も pleiadRemote.backToHosts と同じものを入れる（再定義できない）', /defineProperty\(window, 'backToHosts', \{ value: api\.backToHosts, writable: false, configurable: false/.test(script));
  // 埋め込むスクリプトをそのまま実行して確かめる（Kotlin の $BRIDGE と $info だけ差し替える）
  const body = script.slice(script.indexOf('"""') + 3, script.lastIndexOf('"""'))
    .replaceAll('$BRIDGE', 'plyRemoteBridge').replace('$info', '{ hostId: "h", hostName: "n" }');
  function androidRun(window) { vm.runInNewContext(body, { window, setTimeout: () => 0 }); }   // ask の時間切れは待たない
  function androidLoad(overrides) {
    const sent = [];
    const window = { plyRemoteBridge: { postMessage: text => sent.push(JSON.parse(text)) } };
    window.top = window;
    Object.assign(window, overrides);
    androidRun(window);
    return { window, sent };
  }
  const android = androidLoad();
  t.ok('両名は同じオブジェクトで、凍結されていて書き換え・再定義・列挙ができない', android.window.pleiadRemote === android.window.plyRemote
    && Object.isFrozen(android.window.pleiadRemote)
    && ['pleiadRemote', 'plyRemote'].every(name => { const d = Object.getOwnPropertyDescriptor(android.window, name); return d && !d.writable && !d.configurable && !d.enumerable; }));
  t.ok('window.backToHosts も同じ関数', android.window.backToHosts === android.window.pleiadRemote.backToHosts);
  androidRun(android.window);
  t.ok('再注入では公開し直さない（hello は一度だけ）', android.sent.length === 1 && android.sent[0].type === 'hello');
  // 注入した JS は window から橋を消すので、返事を流し込めるように先に持っておく
  const nativeSent = [], native = { postMessage: text => nativeSent.push(JSON.parse(text)) };
  const bridged = androidLoad({ plyRemoteBridge: native });
  const deliver = message => native.onmessage({ data: JSON.stringify(message) });
  await checkShellRows(t, 'Android', bridged.window.pleiadRemote, nativeSent, (id, result) => deliver({ type: 'reply', id, result }), deliver);
  const androidFrame = androidLoad({ top: {} });
  t.ok('子フレームには公開しない', !androidFrame.window.pleiadRemote && !androidFrame.window.plyRemote && androidFrame.sent.length === 0);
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
  t.ok('Android の boot: 最初の使える PC（Plus → 自前の中継）→ 無ければ個人ワークスペースのクラウドホスト（cloudPhoneTickets 時のみ）を確認・起こす・待つ',
    /fun boot\(call: PluginCall\)/.test(plugin) && /InitialHost\.choose\(/.test(plugin) && /InitialHost\.cloudAction\(/.test(plugin)
      && /cloudPhoneTicketsEnabled/.test(plugin) && /cloudInspect\(/.test(plugin) && /cloudWake\(/.test(plugin)
      && ['"cloud-starting"', '"signed-out"', '"no-host"', '"reauth-required"'].every(s => plugin.includes(s)));
  const iosPlugin = read('mobile/ios/App/App/PleiadRemotePlugin.swift');
  for (const [platform, source] of [['Android', plugin], ['iOS', iosPlugin]]) {
    const list = source.match(/\bfunc?\s+clouds\s*\([\s\S]*?\bfunc?\s+openCloud\s*\(/)?.[0];
    t.ok(`${platform} のクラウド一覧の取得だけではホストを起こさない`, !!list && !/\bcloudWake\s*\(/.test(list));
  }
  t.ok('iOS の boot も同じ形（InitialHost.choose → クラウドの確認・起こす・待つ）で opened を返し、再認証と状態名が Android と一致',
    /CAPPluginMethod\(name: "boot"/.test(iosPlugin) && /InitialHost\.choose\(/.test(iosPlugin) && /InitialHost\.cloudAction\(/.test(iosPlugin)
      && /cloudPhoneTicketsEnabled/.test(iosPlugin)
      && ['"opened"', '"cloud-starting"', '"signed-out"', '"no-host"', '"reauth-required"'].every(s => iosPlugin.includes(s)));
  t.ok('ペアリンクと QR が戻り、AuthCallbackActivity・pairLink・CAMERA・QRScannerPlugin がある',
    (() => {
      const man = xml(read(APP + '/AndroidManifest.xml'));
      const bridge = read('mobile/ios/App/App/PleiadBridgeViewController.swift');
      const mobilePkg = JSON.parse(read('mobile/package.json'));
      return [...man.querySelectorAll('data')].some(d => d.getAttribute('android:host') === 'pair')
        && [...man.querySelectorAll('meta-data')].some(d => d.getAttribute('android:value') === 'barcode_ui')
        && [...man.querySelectorAll('uses-permission')].some(d => d.getAttribute('android:name') === 'android.permission.CAMERA')
        && /takePairLink/.test(plugin) && /takePairLink/.test(iosPlugin) && /isPairLink/.test(bridge)
        && fs.existsSync(path.join(ROOT, 'mobile/ios/App/App/QRScannerPlugin.swift'))
        && plist(read('mobile/ios/App/App/Info.plist'), 'NSCameraUsageDescription')
        && mobilePkg.dependencies['@capacitor-mlkit/barcode-scanning']
        && /capacitor-mlkit-barcode-scanning/.test(read('mobile/android/capacitor.settings.gradle') + read('mobile/android/app/capacitor.build.gradle'));
    })());
  t.ok('plyRemote は Android/iOS で account（ログイン・ログアウト・管理・プラン）・openPair を渡し、Android には notify.update/openSettings も渡す',
    ['account', 'openPair'].every(k => script.includes(k))
      && ['update:', 'openSettings:'].every(k => script.includes(k)));
  // ---- 自分の中継のホスト（Plus を通さない。他人の PC のこともある）への account の橋を絞る（U-5-3）
  const androidEn = androidStrings(read(`${APP}/res/values/strings.xml`));
  const androidJa = androidStrings(read(`${APP}/res/values-ja/strings.xml`));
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
    confirmTexts.every(k => androidEn[k]) && confirmTexts.every(k => androidJa[k]),
    confirmTexts.filter(k => !androidEn[k] || !androidJa[k]).join(', '));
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
  // iOS の WebView が与える値をグローバルに置き、配布するスクリプト全体を実行する。
  const messages = [];
  function run(window) {
    runIOSHostScript(window, 'https://host.example', 'receive', { hostId: 'h' });
  }
  function inject(overrides) {
    const window = { origin: 'https://host.example', webkit: { messageHandlers: {
      plyRemoteBridge: { postMessage: text => messages.push(JSON.parse(text)) },
    } } };
    window.top = window;
    Object.assign(window, overrides);
    run(window);
    return window;
  }
  const blocked = [{ origin: 'https://other.example' }, { top: {} }, { opener: {} }].map(inject);
  t.ok('別のサイトや子フレーム・別窓には公開しない', blocked.every(w => !w.pleiadRemote && !w.plyRemote) && messages.length === 0);
  const window = inject();
  const api = window.pleiadRemote;
  t.ok('pleiadRemote と旧名 plyRemote は同じ凍結したオブジェクト', api === window.plyRemote && Object.isFrozen(api));
  t.ok('両名とも書き換え・再定義・列挙できない', ['pleiadRemote', 'plyRemote'].every(name => {
    const d = Object.getOwnPropertyDescriptor(window, name);
    return d && !d.writable && !d.configurable && !d.enumerable;
  }));
  run(window);
  t.ok('再注入では公開し直さない（hello は一度だけ）', messages.filter(m => m.type === 'hello').length === 1 && window.pleiadRemote === api);
  t.ok('iOS の通話とカメラ', Object.isFrozen(api) && shellPassesVoice(api) && api.voice === true && api.call === SHELL_CALL_CAMERA && api.call === 2);
  api.setTheme(true, { top: 'red', bottom: 'blue' });
  t.ok('画面の上下の色を通知', messages.at(-1).top === 'red' && messages.at(-1).bottom === 'blue');
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    for (const displayName of ['sample', null]) {
      const pending = api.account.profile.set(displayName);
      const request = messages.at(-1);
      t.ok('表示名の設定とリセット', request.type === 'account.profile.set' && request.displayName === displayName);
      window.receive(JSON.stringify({ kind: 'reply', id: request.id, result: { status: 200 } }));
      t.ok('対応する要求の応答を返す', (await pending).status === 200);
    }
    const unanswered = api.account.profile.set('timeout');
    mock.timers.tick(120_000);
    t.ok('応答がない要求はタイムアウトで null を返す', await unanswered === null);
  } finally {
    mock.timers.reset();
  }
  const androidPlus = read(`${APP}/kotlin/dev/pleiad/app/PlusManager.kt`);
  const iosPlus = read('mobile/ios/App/App/PlusManager.swift');
  t.ok('Android は初期値に戻す null も渡す', /displayName: displayName == null/.test(script));
  t.ok('表示名: 殻は Plus を通さないホストでは 403 で断り、Plus のホストだけ PC 版と同じ PATCH /v1/account/profile を呼ぶ',
    /"account\.profile\.set" -> \{\s+if \(route != "plus"\) replyTo\(reqId, JSONObject\(\)\.put\("status", 403\)\)/.test(host)
      && /case "account\.profile\.set":\s+guard via == "plus", let plus = PleiadShell\.plus else \{ return replyTo\(reqId, \["status": \.int\(403\)\]\) \}/.test(iosHost)
      && /"PATCH", PlusProfile\.PATH/.test(androidPlus) && /method: "PATCH", path: PlusProfile\.PATH/.test(iosPlus));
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
  const manifest = xml(read(APP + '/AndroidManifest.xml'));
  t.ok('ランチャーの入口は透過のトランポリン LauncherActivity（殻は singleTask、認証戻りは AuthCallbackActivity）',
    /ResumePolicy\.launcherRoute\(isTaskRoot\)/.test(launcherKt) && /startActivity\(i\)/.test(launcherKt) && /finish\(\)/.test(launcherKt));
  const activity = name => [...manifest.querySelectorAll('activity')].find(a => a.getAttribute('android:name') === '.' + name);
  const launcher = activity('LauncherActivity');
  t.ok('ランチャーと認証の戻り先', [...launcher.querySelectorAll('action')].some(a => a.getAttribute('android:name') === 'android.intent.action.MAIN')
    && [...launcher.querySelectorAll('category')].some(a => a.getAttribute('android:name') === 'android.intent.category.LAUNCHER')
    && activity('MainActivity').getAttribute('android:launchMode') === 'singleTask'
    && [...activity('AuthCallbackActivity').querySelectorAll('data')].some(d => d.getAttribute('android:scheme') === 'pleiad' && d.getAttribute('android:host') === 'auth'));
  // プロキシの再接続と通話経路は、端末の通信試験で同じ条件を再現できるまで残す。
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
  const proxySwift = read('mobile/ios/remote-core/Sources/PleiadRemote/DeviceProxy.swift');
  t.ok('殻のプロキシ（Android・iOS）は /ws と /voice-ws の WebSocket を通し、通す殻は plyRemote.voice: true を付ける',
    /val WS_PATHS = setOf\("\/ws", "\/voice-ws"\)/.test(proxyKt) && /if \(path !in WS_PATHS\) return writeSimple\(out, 404/.test(proxyKt)
      && /WS_PATHS: Set<String> = \["\/ws", "\/voice-ws"\]/.test(proxySwift) && /if !DeviceProxy\.WS_PATHS\.contains\(path\) \{ return writeSimple\(out, 404/.test(proxySwift));
  // 初回のホスト選択・プロフィール・リンクの判定は両 OS の remote-core で検証する。
  for (const l of ['ja', 'en']) {
    const strings = l === 'ja' ? androidJa : androidEn;
    const back = JSON.parse(read('web/locales/' + l + '/ui.json')).remote.backToHosts;
    t.ok('戻るの訳を統一', strings.remote_back_to_hosts === back && !/一覧|hosts/i.test(back));
    const { remote_cloud_host_offline: title, remote_page_cloud_host_offline: body } = strings;
    t.ok('クラウドの案内は PC と区別', title && body && body !== strings.remote_page_host_offline && !/host-offline/i.test(title + body) && !body.includes('Pleiad'));
  }
  // 戻る操作は tests/browser/client-keyboard.test.ts、旧版のカメラの案内は channel-call-ui で実行する。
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
  t.ok('Android が通話とカメラに対応する印', /voice: true,/.test(script) && /call: 2,/.test(script));
  t.ok('shellPassesVoice: voice の無い古いモバイルの殻だけ false。新しい殻・デスクトップの窓・plyRemote の無い画面は true',
    !shellPassesVoice({ hostId: 'h', shell: 'mobile' }) && shellPassesVoice({ hostId: 'h', shell: 'mobile', voice: true })
      && shellPassesVoice({ hostId: 'h', shell: 'desktop' }) && shellPassesVoice(undefined));
  t.ok('shellAllowsCallCamera: call が 2 未満・無い・数でない古いモバイルの殻だけ false。新しい殻・デスクトップの窓・plyRemote の無い画面は true',
    !shellAllowsCallCamera({ hostId: 'h', shell: 'mobile', voice: true }) && !shellAllowsCallCamera({ hostId: 'h', shell: 'mobile', call: 1 })
      && !shellAllowsCallCamera({ hostId: 'h', shell: 'mobile', call: '2' })
      && shellAllowsCallCamera({ hostId: 'h', shell: 'mobile', call: 2 }) && shellAllowsCallCamera({ hostId: 'h', shell: 'mobile', call: 3 })
      && shellAllowsCallCamera({ hostId: 'h', shell: 'desktop' }) && shellAllowsCallCamera(undefined));

  // ---- 平文はループバックだけ・バックアップしない
  const network = xml(read(APP + '/res/xml/network_security_config.xml'));
  const domains = [...network.querySelectorAll('domain')];
  t.ok('平文通信はループバックだけ', network.querySelector('base-config[cleartextTrafficPermitted="false"]')
    && !network.querySelector('[src="user"]') && domains.map(d => d.textContent).sort().join() === '127.0.0.1,localhost'
    && domains.every(d => d.getAttribute('includeSubdomains') === 'false' && d.parentElement.getAttribute('cleartextTrafficPermitted') === 'true'));
  const application = manifest.querySelector('application');
  t.ok('バックアップ禁止・ホスト画面は非公開', application.getAttribute('android:networkSecurityConfig') === '@xml/network_security_config'
    && application.getAttribute('android:allowBackup') === 'false'
    && [...application.querySelectorAll('activity')].find(a => a.getAttribute('android:name') === '.HostActivity')?.getAttribute('android:exported') === 'false');
  // ---- 依存の版の固定・ルートに Capacitor を入れない
  const pkg = JSON.parse(read('mobile/package.json'));
  const all = { ...pkg.dependencies, ...pkg.devDependencies };
  t.ok('mobile/package.json の依存は版を固定する（^ ~ なし）', Object.values(all).every(v => /^\d+\.\d+\.\d+$/.test(v)), JSON.stringify(all));
  const root = JSON.parse(read('package.json'));
  t.ok('ルートの package.json に Capacitor を入れない', !Object.keys({ ...root.dependencies, ...root.devDependencies }).some(k => k.startsWith('@capacitor')));
  const vars = read('mobile/android/variables.gradle');
  t.ok('最低の版は Android 13（API 33。標準の XDH が使える最初の版）', /minSdkVersion = 33\b/.test(vars));
  const gradle = read(`${APP.replace('/src/main', '')}/build.gradle`);
  t.ok('Android の版は項目ごとに新名を優先し、省略時は番号 1 と mobile/package.json の version を使う',
    gradle.includes('def versionInput = { current, legacy -> project.findProperty(project.hasProperty(current) ? current : legacy) }')
      && gradle.includes("def pleiadVersionName = versionInput('pleiadVersionName', 'plyVersionName') ?: new groovy.json.JsonSlurper().parse(rootProject.file('../package.json')).version")
      && gradle.includes("def pleiadVersionCode = (versionInput('pleiadVersionCode', 'plyVersionCode') ?: '1') as int")
      && gradle.includes('versionCode pleiadVersionCode') && gradle.includes('versionName pleiadVersionName')
      && /^\d+\.\d+\.\d+$/.test(pkg.version));
  // ---- 殻の辞書（mobile/www/i18n.js）の ja と en がそろう
  const sandbox = { navigator: { language: 'ja' }, document: { documentElement: {} }, window: {}, Intl };
  vm.runInNewContext(read('mobile/www/i18n.js'), sandbox);
  const { dict, t: tr } = sandbox.window.shellI18n;
  const ja = Object.keys(dict.ja).sort(), en = Object.keys(dict.en).sort();
  t.ok('殻の辞書の ja と en のキーがそろう', JSON.stringify(ja) === JSON.stringify(en), ja.filter(k => !en.includes(k)).concat(en.filter(k => !ja.includes(k))).join(', '));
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

  for (const [status, key] of Object.entries({ opened: 'connecting', 'cloud-starting': 'cloudStarting', approval: 'approval',
    'signed-out': 'signIn', 'reauth-required': 'reauth', 'no-host': 'noHost' })) {
    const dom = new JSDOM(read('mobile/www/index.html'), { runScripts: 'outside-only', url: 'https://localhost/' });
    try {
      const w = dom.window;
      const events = {};
      let paired;
      const remote = { addListener(name, fn) { events[name] = fn; },
        parse: async () => ({ hostName: 'desk', relayUrl: 'https://relay.example' }),
        pair: async ({ payload }) => { paired = payload; return { host: { hostId: 'h' } }; }, open: async () => {}, info: async () => ({}), takePairLink: async () => ({}), takeOpenPair: async () => ({}),
        boot: async () => ({ status, code: '123456' }) };
      w.Capacitor = { Plugins: { PleiadRemote: remote } };
      w.matchMedia = () => ({ matches: true, addEventListener() {} });
      for (const script of w.document.querySelectorAll('script[src]')) {
        vm.runInContext(read('mobile/www/' + script.getAttribute('src')), dom.getInternalVMContext());
      }
      await new Promise(resolve => setImmediate(resolve));
      const label = w.document.getElementById('bootStatus');
      t.ok('起動画面 ' + status, !label.hidden && label.textContent === w.shellI18n.t('boot.' + key), label.textContent);
      if (status === 'no-host') {
        remote.takePairLink = async () => ({ payload: 'sample' });
        events.pairLink();
        await new Promise(resolve => setImmediate(resolve));
        t.ok('ペアリンクの相手を表示し、確認まで待つ', w.document.getElementById('confirmName').textContent === 'desk' && !paired);
        w.document.getElementById('confirmYes').click();
        await new Promise(resolve => setImmediate(resolve));
        t.ok('確認したペアリンクを渡す', paired === 'sample');
      }
      const privacy = w.document.getElementById('privacy');
      t.ok('プライバシーの案内', privacy.href === w.shellI18n.t('hosts.privacyUrl') && privacy.textContent === w.shellI18n.t('hosts.privacy'));
      const labels = ['data-t', 'data-t-label', 'data-t-placeholder'].flatMap(attr =>
        [...w.document.querySelectorAll('[' + attr + ']')].map(node => node.getAttribute(attr)));
      t.ok('画面の訳が両言語にある', labels.length > 10 && labels.every(key => dict.ja[key] && dict.en[key]));
    } finally { dom.window.close(); }
  }
  // ---- プライバシーポリシーへのリンク（Google Play はアプリの中にも求める。docs/android-releases.md）
  const page = (url) => url.match(/^https:\/\/pleiad\.dev\/(.*)$/)?.[1];
  t.ok('起動画面からプライバシーポリシーを開ける（言語ごとのサイトのページがある）',
    [dict.ja['hosts.privacyUrl'], dict.en['hosts.privacyUrl']].every(u => page(u) != null && fs.existsSync(path.join(ROOT, 'site', page(u), 'index.html')))
      && dict.ja['hosts.privacyUrl'] !== dict.en['hosts.privacyUrl'],
    JSON.stringify([dict.ja['hosts.privacyUrl'], dict.en['hosts.privacyUrl']]));
}
