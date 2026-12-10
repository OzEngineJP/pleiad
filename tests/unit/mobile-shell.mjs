// モバイル版の殻（mobile/、issue #16・docs/specs/remote-relay.md）の取り決め。Android のビルドはしない（Gradle は
// mobile/android の JVM の試験が受け持つ）。ここでは web/ と殻の間の約束と、殻の設定の守りを文字列で確かめる。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { remoteInfo, badgeView, inMobileShell, shellPassesVoice } from '../../web/remote-badge.mjs';
import { readClient } from '../lib/cut-source.mjs';

export const name = 'mobile-shell';
export const title = 'モバイルの殻: plyRemote の形・平文はループバックだけ・依存の版の固定・殻の辞書';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const APP = 'mobile/android/app/src/main';

export default async function (t) {
  // ---- plyRemote（HostActivity が入れるもの）を web/remote-badge.mjs が読める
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
  // ---- 起動時に前回のホストを開く（2026-10-01）。覚える・消す・開くの 3 か所がそろっている
  const main = read(`${APP}/kotlin/dev/pleiad/app/MainActivity.kt`);
  const plugin = read(`${APP}/kotlin/dev/pleiad/app/PleiadRemotePlugin.kt`);
  t.ok('ホストの窓を開いたら開いた経路（自分の中継 / Plus）ごと覚え、一覧へ戻る口（back・戻るボタンで窓が無いとき）で消す。背面へ回すだけでは消さない',
    /ResumeStore\(this\)\.remember\(hostId, via\)/.test(host) && /"back" -> backToList\(\)/.test(host) && /ResumeStore\(this\)\.forget\(hostId\)/.test(host)
      && /val w = web \?: return backToList\(\)/.test(host) && /if \(result != "true"\) moveTaskToBack\(true\)/.test(host));
  t.ok('ホストを削除したら覚えたホストも消す', /ResumeStore\(context\)\.forget\(hostId\)/.test(plugin));
  t.ok('起動時は ResumePolicy が決める（復元でない・ACTION_MAIN）。覚えた経路で開く。Capacitor の WebView を作る前に HostActivity を起こす',
    /ResumePolicy\.decide\(saved, device\.store\.hosts\(\), freshStart, ResumePolicy\.isLauncherStart\(startIntent\?\.action, fromHistory\), store\.via\(\)\)/.test(main)
      && /putExtra\(HostActivity\.EXTRA_VIA, d\.via\)/.test(main)
      && main.indexOf('resumeLastHost(intent, freshStart = savedInstanceState == null)') < main.indexOf('super.onCreate(savedInstanceState)'));
  // ログインの直後に一覧が空のまま（2026-11-17）: 最初のページの bridge.reset が、一覧の付けた state などの listener を後から消していた
  t.ok('殻の最初のページでは Capacitor の bridge.reset（全プラグインの listener を消す）を飛ばす。2 回目からの読み込みは今までどおり',
    main.indexOf('keepFirstPageListeners()') > main.indexOf('super.onCreate(savedInstanceState)')
      && /bridge\.setWebViewClient\(object : BridgeWebViewClient\(bridge\) \{/.test(main)
      && /if \(first\) \{\s+first = false\s+return\s+\}\s+super\.onPageStarted\(view, url, favicon\)/.test(main));
  // ランチャーの入口は透過のトランポリン: 既存のタスクのタップはそのまま前へ出し（ホストの窓を作り直さない）、
  // 新しいタスクだけ殻へ渡す。殻は singleTask のままなのでリンクの intent の届け方は変わらない
  const launcherKt = read(`${APP}/kotlin/dev/pleiad/app/LauncherActivity.kt`);
  const manifestForLaunch = read(`${APP}/AndroidManifest.xml`);
  t.ok('ランチャーの入口は透過のトランポリン LauncherActivity（殻は singleTask・リンクの intent-filter のまま）',
    /ResumePolicy\.launcherRoute\(isTaskRoot\)/.test(launcherKt) && /startActivity\(i\)/.test(launcherKt) && /finish\(\)/.test(launcherKt)
      && /android:name="\.LauncherActivity"[\s\S]*?android\.intent\.action\.MAIN[\s\S]*?android\.intent\.category\.LAUNCHER/.test(manifestForLaunch)
      && /android:name="\.MainActivity"[\s\S]*?launchMode="singleTask"/.test(manifestForLaunch)
      && /android:name="\.MainActivity"[\s\S]*?android:scheme="pleiad" android:host="pair"/.test(manifestForLaunch));
  const proxyKt = read('mobile/android/remote-core/src/main/kotlin/dev/pleiad/app/remote/DeviceProxy.kt');
  t.ok('オフライン・取り消しの案内に「ホスト一覧に戻る」（window.backToHosts があるときだけ出す）',
    /id="back-to-hosts" hidden/.test(proxyKt) && /typeof window\.backToHosts==='function'/.test(proxyKt) && /fun backToHosts\(\): String/.test(proxyKt));
  // 開き直しのポート: TIME_WAIT の上にも bind でき（iOS の Socket.swift と同じ reuseAddress）、塞がっていたら少し待って数回試し、それでも駄目なら任意のポート
  const bind = proxyKt.slice(proxyKt.indexOf('private fun bindListener('), proxyKt.indexOf('private fun acceptLoop('));
  t.ok('DeviceProxy: 前のポートへ reuseAddress で bind し、塞がっていたら少し待って数回やり直してから任意のポートへ',
    /reuseAddress = true/.test(bind) && /BIND_ATTEMPTS/.test(bind) && /Thread\.sleep\(BIND_RETRY_MS\)/.test(bind) && /ServerSocket\(\)/.test(bind)
      && bind.indexOf('BIND_ATTEMPTS') < bind.lastIndexOf('InetSocketAddress(lo, 0)')
      && /private const val BIND_ATTEMPTS = \d+/.test(proxyKt) && /private const val BIND_RETRY_MS = \d+L/.test(proxyKt));
  const xml = l => read(`${APP}/res/${l === 'ja' ? 'values-ja' : 'values'}/strings.xml`);
  t.ok('案内の「ホスト一覧に戻る」は画面の辞書（ui.json の remote.backToHosts）と同じ文言（ja・en）',
    ['ja', 'en'].every(l => {
      const m = xml(l).match(/<string name="remote_back_to_hosts">([^<]*)<\/string>/)?.[1];
      return m && m === JSON.parse(read(`web/locales/${l}/ui.json`)).remote?.backToHosts;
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
  const codes = ['payload', 'relay-url', 'denied', 'expired', 'ticket', 'rate', 'host-offline', 'offline', 'cancelled', 'aborted', 'timeout', 'handshake', 'bad-response', 'storage', 'unknown-host', 'internal'];
  t.ok('ネイティブが返す失敗のコードはどれも殻で訳せる', codes.every(c => `err.${c}` in dict.en && `err.${c}` in dict.ja));
  t.ok('殻の文言の差し込み', tr('pair.approveOn', { host: 'desk' }) === 'desk の画面で承認してください');

  // ---- 読めないコードの訳は sub（ネイティブの reject の data.detail = PairingCodec.parse の sub）で言い分ける
  const errorSrc = read('mobile/www/app.js').match(/function errorText\(e\) \{[\s\S]*?\r?\n {2}\}/)?.[0] ?? '';
  const errorText = errorSrc ? vm.runInNewContext(`${errorSrc}; errorText`, { t: tr }) : () => '';
  const reject = detail => ({ code: 'payload', message: `payload (${detail})`, data: { detail, closeCode: null } });
  t.ok('アプリの入れ方の QR を読んだ: 入れるための QR で、デスクトップで次へ進むか Plus にログインする',
    errorText(reject('installLink')) === dict.ja['err.payload.installLink'] && dict.ja['err.payload.installLink'].includes('アプリを入れるための QR です'), errorText(reject('installLink')));
  t.ok('新しい版のコードを読んだ: アプリを更新する', errorText(reject('unsupportedVersion')) === 'アプリを更新してください。', errorText(reject('unsupportedVersion')));
  t.ok('ほかの sub はこれまでの文言', ['notCode', 'broken', 'hostIdMismatch', 'relay-invalid'].every(d => errorText(reject(d)) === dict.ja['err.payload'])
    && errorText({ code: 'payload', message: 'payload' }) === dict.ja['err.payload']);

  // ---- 一覧の読み（list()）は並んで走る: 後から始めた読みより遅れて返った古い読みで一覧を戻さない
  const refreshSrc = read('mobile/www/app.js').match(/let listSeq = 0[\s\S]*?async function refresh\(\) \{[\s\S]*?\r?\n {2}\}/)?.[0] ?? '';
  const calls = [];
  const els = { hostBanner: { textContent: '', hidden: false }, empty: { textContent: '' } };
  const ctx = {
    Remote: { list: () => new Promise(resolve => calls.push(resolve)) }, hosts: new Map(), pstate: null,
    $: id => els[id], t: k => k, render: () => {}, toast: () => {}, errorText: String,
  };
  const refresh = refreshSrc ? vm.runInNewContext(`${refreshSrc}; refresh`, ctx) : null;
  if (refresh) {
    const before = refresh();   // ログインが済む前に始めた読み（Plus のホストなし）
    const after = refresh();    // ログインの後の読み（Plus のホストあり）
    calls[1]({ hosts: [{ hostId: 'plus-host', via: 'plus' }] });
    await after;
    calls[0]({ hosts: [] });
    await before;
  }
  t.ok('後から始めた読みが先に返ったら、遅れて返った古い読みは捨てる（ログイン後の Plus のホストが消えない）',
    refresh != null && [...ctx.hosts.keys()].join() === 'plus-host', [...ctx.hosts.keys()].join());

  // ---- プライバシーポリシーへのリンク（Google Play はアプリの中にも求める。docs/android-releases.md「Google Play」）
  const page = (url) => url.match(/^https:\/\/pleiad\.dev\/(.*)$/)?.[1];
  t.ok('ホスト一覧からプライバシーポリシーを開ける（言語ごとのサイトのページがある）',
    /<a id="privacy"[^>]*data-t="hosts\.privacy"/.test(read('mobile/www/index.html')) && /\$\('privacy'\)\.href = t\('hosts\.privacyUrl'\)/.test(read('mobile/www/app.js'))
      && [dict.ja['hosts.privacyUrl'], dict.en['hosts.privacyUrl']].every(u => page(u) != null && fs.existsSync(path.join(ROOT, 'site', page(u), 'index.html')))
      && dict.ja['hosts.privacyUrl'] !== dict.en['hosts.privacyUrl'],
    JSON.stringify([dict.ja['hosts.privacyUrl'], dict.en['hosts.privacyUrl']]));
}
