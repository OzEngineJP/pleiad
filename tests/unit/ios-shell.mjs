// iOS の殻が共通画面へ渡す API と、ホストの JS の実際の振る舞い（Xcode 不要）。
import fs from 'node:fs';
import { runIOSHostScript } from '../lib/ios-host-script.mjs';
import { checkShellRows } from '../lib/shell-rows.mjs';
import { fileURLToPath } from 'node:url';

export const name = 'ios-shell';
export const title = 'iOS の殻: JS の受け渡し・フレーム境界・プラグイン API・ビルド対象';
const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const APP = 'mobile/ios/App/App';

export default async function (t) {
  const info = { hostId: 'host', hostName: '机"\n</script>', relay: 'https://relay.example', device: 'iPad' };
  function run(w) { runIOSHostScript(w, 'http://127.0.0.1:51234', '__receive', info); }
  function load({ origin = 'http://127.0.0.1:51234', frame = false, opener = false } = {}) {
    const sent = [];
    const w = { origin, opener, webkit: { messageHandlers: { plyRemoteBridge: { postMessage: s => sent.push(JSON.parse(s)) } } } };
    w.top = frame ? {} : w;
    run(w);
    return { w, sent };
  }
  const { w, sent } = load();
  const api = w.pleiadRemote;
  t.ok('ホスト名の引用符・改行を壊さず渡す', api.hostName === info.hostName);
  t.ok('iOS の殻は OS の印を付けない（モバイルは shell: mobile で共通）',
    !api.platform && api.shell === 'mobile');
  t.ok('開いたら hello を一度送る', sent.length === 1 && sent[0].type === 'hello');
  t.ok('pleiadRemote と旧名 plyRemote は同じ凍結したオブジェクト', api === w.plyRemote && Object.isFrozen(api));
  t.ok('両名とも書き換え・再定義・列挙できない', ['pleiadRemote', 'plyRemote'].every(name => {
    const d = Object.getOwnPropertyDescriptor(w, name);
    return d && !d.writable && !d.configurable && !d.enumerable;
  }));
  run(w);
  t.ok('再注入では公開し直さない（hello は一度だけ）', sent.length === 1 && w.pleiadRemote === api);
  t.ok('初期状態は未受信', await api.status() === null);
  let received = 0;
  const off = api.onStatus(() => { received++; });
  api.onStatus(() => { throw new Error('listener'); });
  w.__receive('{broken');
  w.__receive(JSON.stringify({ type: 'status', status: { state: 'connected' } }));
  t.ok('状態を記憶し、他の購読の例外で止まらない', received === 1 && (await api.status()).state === 'connected');
  off();
  w.__receive(JSON.stringify({ type: 'status', status: { state: 'offline' } }));
  t.ok('購読を解除できる', received === 1 && (await api.status()).state === 'offline');
  await api.retry();
  api.setTheme(true, { top: '#123456', bottom: '#abcdef' });
  w.backToHosts();
  api.closeWindow();
  t.ok('操作がネイティブの受ける形になる', JSON.stringify(sent.slice(1)) === JSON.stringify([
    { type: 'retry' }, { type: 'theme', dark: true, top: '#123456', bottom: '#abcdef' }, { type: 'back' }, { type: 'back' },
  ]));
  await checkShellRows(t, 'iOS', api, sent,
    (id, result) => w.__receive(JSON.stringify({ kind: 'reply', id, result })),
    message => w.__receive(JSON.stringify(message)));
  for (const options of [{ origin: 'https://evil.example' }, { origin: 'null' }, { frame: true }, { opener: {} }]) {
    const blocked = load(options);
    t.ok(`外部・子フレーム・別窓に API を渡さない ${JSON.stringify(options)}`, !blocked.w.pleiadRemote && !blocked.w.plyRemote && blocked.sent.length === 0);
  }
  const plugin = read(`${APP}/PleiadRemotePlugin.swift`);
  const methods = [...plugin.matchAll(/CAPPluginMethod\(name: "([^"]+)"/g)].map(m => m[1]).sort();
  const android = read('mobile/android/app/src/main/kotlin/dev/pleiad/app/PleiadRemotePlugin.kt');
  const expected = [...android.matchAll(/@PluginMethod(?:\([^\n]*\))?\s+fun (\w+)/g)].map(m => m[1]).sort();
  t.ok('Android の API が揃う（通知も同じ）', JSON.stringify(methods) === JSON.stringify(expected), JSON.stringify(methods));
  t.ok('公開メソッドに実装がある', methods.every(n => plugin.includes(`@objc func ${n}(`)));
  const www = read('mobile/www/app.js');
  const remoteCalls = [...www.matchAll(/Remote\??\.(\w+)\(/g)].map(m => m[1]).filter(n => !n.startsWith('notify') && n !== 'addListener');
  t.ok('www の PleiadRemote 呼出しはどれも iOS が受ける', remoteCalls.length > 0 && remoteCalls.every(n => methods.includes(n)), remoteCalls.join());
  const host = read(`${APP}/HostViewController.swift`);
  const bridgeSrc = read(`${APP}/PleiadBridgeViewController.swift`);
  const shellSrc = read(`${APP}/PleiadShell.swift`);
  t.ok('ネイティブでも窓・main frame・オリジンを確認し、back で leave(forget: false) の後 dismiss して hostClosed を知らせる',
    host.includes('message.webView === web') && host.includes('message.frameInfo.isMainFrame')
      && host.includes('message.frameInfo.securityOrigin') && host.includes('== origin')
      && !host.includes('import Capacitor') && /case "back":\s*closeHost\(\)/.test(host)
      && /func closeHost\(\)[\s\S]*leave\(forget: false\)/.test(host)
      && host.includes('ShellTexts.retry') && host.includes('ShellTexts.closeToStart')
      && /func closeHostWindow\([\s\S]*host\.leave\(forget: false\)[\s\S]*host\.dismiss\(animated: true\)/.test(bridgeSrc)
      && bridgeSrc.includes('PleiadRemotePlugin.notifyHostClosed()')
      && plugin.includes('notifyListeners("hostClosed"'));
  // 自分の中継のホスト（Plus を通さない。他人の PC のこともある）への account の橋を絞る（U-5-3）
  t.ok('Plus を通さないホスト（via != plus）では state から uid を除き、ログアウト・課金・支払いの前に確認を挟む。Plus のホストは今までどおり',
    /return via == "plus" \? state : state\.with\("uid", nil\)/.test(host)
      && /replyTo\(reqId, accountState\(\)\)/.test(host)
      && /"state": accountState\(\)/.test(host)
      && (host.match(/if via == "plus" \{ run\(\) \} else \{ confirmPlusAction/g) || []).length >= 3
      && (host.match(/confirmPlusAction\(reqId/g) || []).length >= 3
      && host.includes('UIAlertController')
      && ['plusHostLogoutConfirm', 'plusHostBillingConfirm', 'plusHostOpenBillingConfirm'].every(k => host.includes(`ShellTexts.${k}`) && read(`${APP}/ShellTexts.swift`).includes(k)));
  // cloudInspect の 403 と接続の再試行は、remote-core の XCTest（PlusTests）で実際に動かして確かめる。
  t.ok('iOS のクラウドホストは bootCloud open で removed/blocked/offline/host-offline なら retryNow し、inspect の恒久的な 403 は err.plus-no-relay になる',
    /let px = try device\.open\(hostId, via: "plus"\)[\s\S]*?"blocked"[\s\S]*?px\.retryNow\(\)/.test(plugin)
      && /e\.code == "host-offline"[\s\S]*?"cloud-offline"/.test(plugin)
      && /e\.status == 403 && !e\.code\.isEmpty[\s\S]*?"plus-no-relay"/.test(plugin)
      && /if mapped\.pending[\s\S]*?e\.status == 403 && !e\.code\.isEmpty/.test(plugin));
  const proxySwift = read('mobile/ios/remote-core/Sources/PleiadRemote/DeviceProxy.swift');
  const shellTextsSwift = read(`${APP}/ShellTexts.swift`);
  t.ok('iOS 止まったクラウドホストの窓の案内は PC 向けと分け、Android と同じ文言で内部名を出さない',
    /func title\(_ state: String, cloud: Bool\)/.test(proxySwift) && /func body\(_ state: String, cloud: Bool\)/.test(proxySwift)
      && /texts\.title\(state,\s*cloud:\s*cloud\)/.test(proxySwift) && /texts\.body\(state,\s*cloud:\s*cloud\)/.test(proxySwift)
      && shellTextsSwift.includes('static var cloudHostOffline') && shellTextsSwift.includes('static var pageCloudHostOffline')
      && shellTextsSwift.includes('クラウドのホストは止まっているか、起動中です') && shellTextsSwift.includes('つながり次第、自動で開きます。止まったままなら、戻って「もう一度」を押してください。')
      && shellTextsSwift.includes('The cloud host is stopped or starting') && shellTextsSwift.includes('It will open automatically once connected.')
      && shellTextsSwift.includes('cloudPlusBlocked') && shellTextsSwift.includes('pageCloudPlusBlocked')
      && !/cloudHostOffline[\s\S]*host-offline/i.test(shellTextsSwift.slice(shellTextsSwift.indexOf('cloudHostOffline'), shellTextsSwift.indexOf('pageOffline'))));
  t.ok('殻は info に OS の印を入れない', !host.includes('"platform"'));
  const pbx = read('mobile/ios/App/App.xcodeproj/project.pbxproj');
  const dir = fileURLToPath(new URL(`../../${APP}/`, import.meta.url));
  t.ok('殻の Swift ファイルをすべてビルドに登録する', fs.readdirSync(dir).filter(n => n.endsWith('.swift')).every(n => pbx.includes(`${n} in Sources`)));
  t.ok('CLI の生成物と別に remote-core を取り込む', pbx.includes('relativePath = "../remote-core"') && pbx.includes('PleiadRemote in Frameworks'));
  const plist = read(`${APP}/Info.plist`);
  t.ok('URL スキーム・ローカル通信・カメラ説明を宣言し、任意の平文を許さない',
    plist.includes('NSCameraUsageDescription') && plist.includes('<string>pleiad</string>') && plist.includes('NSAllowsLocalNetworking') && !plist.includes('NSAllowsArbitraryLoads'));
  const shell = read('mobile/ios/remote-core/Sources/PleiadRemote/Shell.swift');
  t.ok('ShellBridge が auth・pair のリンクを見分ける',
    /static func isAuthLink\(scheme: String\?, host: String\?\)/.test(shell)
      && /static func isPairLink\(scheme: String\?, host: String\?\)/.test(shell));
  const bridge = read(`${APP}/PleiadBridgeViewController.swift`);
  const offer = bridge.slice(bridge.indexOf('func offerLink'));
  const authAt = offer.indexOf('isAuthLink');
  const pairAt = offer.indexOf('isPairLink');
  const plusAt = offer.indexOf('"plus"');
  t.ok('冷えた起動のリンクは active の橋ができるまで覚え、capacitorDidLoad の後で渡す',
    bridge.includes('private static var pendingLink: URL?') && bridge.includes('static func offerLink(_ url: URL)')
      && bridge.includes('pendingLink = url') && bridge.includes('if let pending = Self.pendingLink')
      && bridge.indexOf('registerPluginInstance(QRScannerPlugin())') < bridge.indexOf('if let pending = Self.pendingLink'));
  t.ok('auth・pair・plus の順にリンクを見る。pair は確認画面へ渡す', authAt >= 0 && pairAt > authAt && plusAt > pairAt);
  t.ok('auth のリンクは PlusManager へ渡して戻る（state の検証は PlusManager 側）',
    offer.slice(authAt, pairAt).includes('PleiadShell.plus?.onAuthLink') && offer.slice(authAt, pairAt).includes('return'));
  t.ok('plus/enable・disable のリンクは入口の印を変える',
    offer.includes('case "/enable": PleiadShell.plus?.setEntrance(true)') && offer.includes('case "/disable": PleiadShell.plus?.setEntrance(false)'));
  const pkg = JSON.parse(read('mobile/package.json'));
  const spm = read('mobile/ios/App/CapApp-SPM/Package.swift');
  t.ok('Capacitor 9 の SPM は npm の @capacitor/ios を symlink 経由で使い、Cordova を同梱しない',
    pkg.dependencies['@capacitor/ios'] === pkg.dependencies['@capacitor/core']
      && spm.includes('.package(name: "capacitor-ios", path: "symlinks/capacitor-ios")')
      && spm.includes('.product(name: "Capacitor", package: "capacitor-ios")')
      && !spm.includes('capacitor-swift-pm') && !spm.includes('Cordova'));
}
