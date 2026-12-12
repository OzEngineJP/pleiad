// デスクトップ版の本体の窓が外へ出す URL（desktop/main.cjs の external）: http も https も既定のブラウザーで開く。
// 会話のリンク（md-link）は web/link-open.mjs が先に受けるが、設定・認証・PR の target=_blank の素のリンクは main の窓の開き口へ来る
// 既定のブラウザーで開く全部の経路（本体の窓・画面のリンク（pleiad:open-external）・リモートの窓・OAuth の同意・HTML のファイル）は
// main.cjs の external / frontVisibleBrowser に集まる。隠した Chrome の窓に URL が入らないよう、開く前に見える窓を前面にする
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { mock } from 'node:test';
import vm from 'node:vm';
import { fixtures } from '../lib/call-contract.mjs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const name = 'desktop-external-link';
export const title = 'デスクトップ版: target=_blank の http・https は既定のブラウザーへ、資格情報つき・ほかのスキームは捨てる。開く前に見える Chrome の窓を前面にする';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { externalUrl } = require('../../desktop/external-url.cjs');
const { createCallToasts } = require('../../desktop/call-toast.cjs');
const { createWindowTrust } = require('../../desktop/window-trust.cjs');
const plus = require('../../desktop/plus-link.cjs');
const { createResident } = require('../../desktop/resident.cjs');

function calls(t, main) {
  const trust = createWindowTrust(), app = new EventEmitter(), notices = [], actions = [], plusActions = [];
  let now = 1000, tray, focused = 0, fallback = 0, flashing;
  const origin = 'https://example.org';
  const sender = new EventEmitter();
  const senderFrame = sender.mainFrame = { url: origin, send: (type, data) => actions.push({ type, data }) };
  const event = { sender, senderFrame };
  const win = Object.assign(new EventEmitter(), {
    webContents: sender, isDestroyed: () => false, isVisible: () => true, isMinimized: () => true,
    restore() {}, show() {}, focus() { focused++; }, flashFrame(on) { flashing = on; },
  });
  trust.register(win, { kind: 'remote', origin, hostId: 'host' });
  class Notification extends EventEmitter {
    static isSupported() { return true; }
    constructor(options) { super(); Object.assign(this, options); }
    show() { notices.push(this); }
    close() { this.closed = true; }
  }
  const resident = createResident({
    Tray: class extends EventEmitter {
      constructor(icon) { super(); tray = icon; }
      setImage(icon) { tray = icon; }
      setToolTip() {}
      setContextMenu() {}
      destroy() { tray = null; }
    },
    nativeImage: {
      createFromPath: () => ({ resize: () => ({ toBitmap: () => Buffer.alloc(32 * 32 * 4) }) }),
      createFromBitmap: bitmap => bitmap,
    },
    Menu: { buildFromTemplate: items => items }, icon: 'normal', getWindow: () => win, platform: 'win32',
  });
  const deps = { Notification, trust, now: () => now, platform: 'win32',
    frontMainWindow: () => fallback++, markTray: resident.setRinging };
  const callToasts = createCallToasts(deps);
  const ring = fixtures.responses['call.pending'].rings[0];
  const data = { kind: 'callRing', ringId: ring.ringId, callId: ring.callId, fromName: 'A<&', label: '', expiresAt: now + 30000 };
  const show = () => {
    callToasts.update(event, 'host', data, { decline: 'No', accept: 'Yes' });
    return [...notices.at(-1).toastXml.matchAll(/arguments="([^"]+)"/g)].map(m => m[1]);
  };
  // main の実際の起動引数とイベントの入口を通す。
  const context = { ...plus, app, callToasts, frontMainWindow: deps.frontMainWindow,
    worker: { postMessage: msg => plusActions.push(msg.action) } };
  vm.runInNewContext(main.slice(main.indexOf("app.on('open-url'"), main.indexOf("app.on('before-quit'", main.indexOf("app.on('open-url'"))), context);
  const open = url => app.emit('open-url', { preventDefault() {} }, url);
  const second = url => app.emit('second-instance', {}, ['app', url]);
  callToasts.update(event, 'other', data);
  callToasts.update({ sender, senderFrame: { url: origin } }, 'host', data);
  t.ok('登録外のホスト・別のフレームは通知できない', !notices.length);
  const [decline, accept] = show();
  const xml = notices[0].toastXml;
  t.ok('Windows は通話の着信として通知する', xml.startsWith('<toast scenario="incomingCall">'));
  t.ok('名前をエスケープし拒否・参加の順。リンクには照合値だけ', xml.includes('A&lt;&amp;')
    && xml.indexOf('content="No"') < xml.indexOf('content="Yes"')
    && /^pleiad:\/\/call\/decline\/[a-f0-9]{48}$/.test(decline) && /^pleiad:\/\/call\/accept\/[a-f0-9]{48}$/.test(accept));
  for (const url of [accept + '?x', accept + '/', accept.replace('accept', 'decline'), 'pleiad://call/accept/unknown']) open(url);
  t.ok('壊れたリンク・別操作・未知は復帰だけ', fallback === 4 && !actions.length && flashing && tray);
  second(accept);
  second(accept);
  open(decline);
  t.ok('二重起動は所有画面への参加が一度だけ。両ボタンと印を消す', focused === 1 && actions.length === 1
    && actions[0].type === 'callNotification.action' && actions[0].data.hostId === 'host'
    && actions[0].data.action === 'accept' && actions[0].data.ringId === ring.ringId && notices[0].closed && !tray && !flashing);
  resident.update({ remote: true, sleep: 'off' });
  const [next] = show();
  t.ok('常駐トレイの絵に印を付ける', Buffer.isBuffer(tray) && tray.some(Boolean));
  open(next);
  t.ok('常駐トレイは元の絵に戻す', tray === 'normal');
  resident.update(null);
  t.ok('open-url から拒否', actions.length === 2 && actions[1].data.action === 'decline');
  const stale = show()[1];
  sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  second(stale);
  const cancelled = show()[1];
  callToasts.update(event, 'host', { kind: 'callClose', ringId: data.ringId });
  t.ok('取り消しで通知を閉じ、印と点滅を消す', notices.at(-1).closed && !tray && !flashing);
  second(cancelled);
  t.ok('取り消した通知から参加できない', actions.length === 2);
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    show();
    const timed = notices.at(-1);
    mock.timers.tick(29_999);
    t.ok('期限直前まで着信を表示する', !timed.closed && flashing && tray);
    mock.timers.tick(1);
    t.ok('30 秒で通知を閉じ、印と点滅を消す', timed.closed && !tray && !flashing);
  } finally {
    mock.timers.reset();
  }
  const expired = show()[1];
  now = data.expiresAt;
  open(expired);
  const before = fallback;
  vm.runInNewContext(main.match(/callToasts\.handle\(process\.argv\);/)[0],
    { process: { argv: ['app', stale] }, callToasts: createCallToasts(deps) });
  t.ok('再読込・期限切れ・本体の再起動後の初回引数は復帰だけ', actions.length === 2 && fallback === before + 1 && !tray);
  second('pleiad://plus/enable');
  t.ok('Plus の入口と外部リンクは従来の扱い', plusActions.join() === 'enable' && externalUrl(accept) === null);
  for (const platform of ['linux', 'darwin']) {
    const other = createCallToasts({ ...deps, platform });
    other.update(event, 'host', { ...data, expiresAt: now + 1000 });
    const notice = notices.at(-1), count = focused;
    notice.emit('click');
    other.update(event, 'host', { kind: 'callClose', ringId: data.ringId });
    t.ok(platform + ' はボタンなしで所有画面に戻る', !('toastXml' in notice) && notice.closed && focused === count + 1 && actions.length === 2);
  }
}

export default async function (t) {
  t.ok('https はそのまま', externalUrl('https://example.com/a?b=c') === 'https://example.com/a?b=c');
  t.ok('http も通す（以前は黙って捨てていた）', externalUrl('http://localhost:5173/x') === 'http://localhost:5173/x' && externalUrl('http://example.org/') === 'http://example.org/');
  t.ok('資格情報つきは捨てる', externalUrl('https://user:pass@example.com/') === null && externalUrl('http://user@example.com/') === null);
  t.ok('ほかのスキーム・壊れた URL は捨てる', ['file:///C:/x.html', 'javascript:alert(1)', 'ms-settings:', 'data:text/html,x', 'not a url', ''].every(url => externalUrl(url) === null));

  const main = fs.readFileSync(path.join(ROOT, 'desktop/main.cjs'), 'utf8');
  calls(t, main);
  const remote = fs.readFileSync(path.join(ROOT, 'desktop/remote-windows.cjs'), 'utf8');
  const files = fs.readFileSync(path.join(ROOT, 'desktop/file-bridge.cjs'), 'utf8');
  t.ok('main は window.open と外のオリジンへの遷移を externalUrl で開く', /require\('\.\/external-url\.cjs'\)/.test(main) && /const href = externalUrl\(url\);\s*if \(!href\) return false;/.test(main)
    && /attachPanelWindow\(window/.test(main) && /external\(url\); return \{ action: 'deny' \}/.test(fs.readFileSync(path.join(ROOT, 'desktop/panel-window.cjs'), 'utf8')));
  t.ok('external は、開く前に OS の層で見える Chrome の窓を前面にし（隠した窓に URL が入らないよう）、openExternal の失敗をログに残す',
    /await frontVisibleBrowser\(new URL\(href\)\.protocol\.slice\(0, -1\), href\)/.test(main) && /chromeOs\?\.raiseVisibleBrowser\?\.\(\{ scheme, url \}\)/.test(main) && /log\(`external failed:/.test(main));
  t.ok('見える Chrome の窓が無く、OS の層が新しい見える窓に URL を開いたときは、openExternal で開き直さない（二重に開かない）',
    /if \(await frontVisibleBrowser\([^\n]*\)\) return true;\s*return shell\.openExternal\(href\)/.test(main) && /if \(raised\?\.opened\) return true;/.test(main));
  t.ok('前に出さなかったわけ（隠した窓があるとき）をログに残す。URL は残さない',
    /log\(`external: did not raise a browser window \(\$\{raised\.reason\}\)`\)/.test(main));
  t.ok('画面のリンク・リモートの窓・OAuth の同意も同じ出口（external）を通る',
    /ipcMain\.handle\('pleiad:open-external', \(event, url\) => \{\s*trusted\(event\);\s*return external\(url\);/.test(main) && /attachSecretBridge\(messages, \{ safeStorage(?:: secretStorage)?, openExternal: url => void external\(url\) \}\)/.test(main)
    && /void external\(url\)/.test(remote) && !/shell\(\)\.openExternal/.test(remote));
  t.ok('openExternal の失敗を .catch(() => {}) で捨てている箇所は残っていない',
    !/openExternal\([^)]*\)\.catch\(\(\) => \{\}\)/.test(main + remote));
  t.ok('HTML のファイルを既定のブラウザーで開く前にも同じ下準備をする（openPath。既定かどうかは .html の関連付けで見る）',
    (main.match(/beforeBrowserOpen: \(\) => frontVisibleBrowser\('html'\)/g) ?? []).length === 1 && /await beforeBrowserOpen\?\.\(\)/.test(files));
}
