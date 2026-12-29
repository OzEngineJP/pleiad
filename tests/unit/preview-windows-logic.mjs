import assert from 'node:assert/strict';
import L from '../../desktop/preview-windows-logic.cjs';

export const name = 'preview-windows-logic';
export const title = 'プレビューの窓: 窓の形式・drop 先・Mac の移動停止・タブの検査';
export default async function(t) {
  // ---- 窓の option: スナップと最大化を壊さない ----
  for (const platform of ['win32', 'darwin', 'linux']) {
    for (const dark of [false, true]) {
      const o = L.windowOptions({ platform, dark, bounds: { x: 1, y: 2, width: 880, height: 760 }, icon: 'i', preload: 'p' });
      assert.deepEqual(L.snapBreakers(o), [], `${platform}/${dark}: スナップを壊す option が無い`);
      for (const key of ['resizable', 'maximizable', 'thickFrame', 'frame', 'transparent', 'minimizable']) assert.ok(!(key in o), `${key} を書かない`);
      assert.equal(o.webPreferences.sandbox, true); assert.equal(o.webPreferences.contextIsolation, true); assert.equal(o.webPreferences.nodeIntegration, false);
      assert.equal(o.show, false, '作る時は隠す');
    }
  }
  const win = L.windowOptions({ platform: 'win32', dark: false, bounds: {}, icon: '', preload: '' });
  assert.equal(win.titleBarStyle, 'hidden'); assert.equal(win.titleBarOverlay.height, L.STRIP_HEIGHT, 'overlay を使っても THICKFRAME・MAXIMIZEBOX は残る（resizable などを書かない）');
  assert.equal(L.windowOptions({ platform: 'darwin', dark: false, bounds: {}, icon: '', preload: '' }).titleBarStyle, 'hiddenInset');
  assert.deepEqual(L.snapBreakers({ resizable: false, maximizable: false, thickFrame: false, frame: false, transparent: true }), ['resizable', 'maximizable', 'thickFrame', 'frame', 'transparent']);
  t.ok('窓の option はスナップ・最大化を壊さない（win32・darwin・linux、明・暗）', true);

  // ---- drop 先 ----
  const targets = [{ id: 'a', rect: { x: 0, y: 0, width: 100, height: 40 } }, { id: 'b', rect: { x: 50, y: 0, width: 100, height: 40 } }, { id: 'c', rect: null }];
  assert.equal(L.hitTest({ x: 60, y: 10 }, targets).id, 'a', '前に出ている方が先');
  assert.equal(L.hitTest({ x: 120, y: 10 }, targets).id, 'b');
  assert.equal(L.hitTest({ x: 100, y: 40 }, targets), null, '端は外');
  assert.equal(L.hitTest({ x: 0, y: 0 }, [{ id: 'c', rect: null }]), null);
  const tabs = [{ x: 0, width: 100 }, { x: 100, width: 100 }, { x: 200, width: 100 }];
  assert.equal(L.insertIndex(10, tabs), 0); assert.equal(L.insertIndex(60, tabs), 1); assert.equal(L.insertIndex(149, tabs), 1); assert.equal(L.insertIndex(151, tabs), 2); assert.equal(L.insertIndex(999, tabs), 3); assert.equal(L.insertIndex(5, []), 0);
  t.ok('hitTest と insertIndex', true);

  // ---- 空き地に落とした窓の位置は作業領域に収まる ----
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  const size = { width: 880, height: 760 };
  const mid = L.spawnBounds({ x: 800, y: 300 }, size, area);
  assert.deepEqual(mid, { x: 740, y: 279, width: 880, height: 760 });
  const corner = L.spawnBounds({ x: 1900, y: 1030 }, size, area);
  assert.ok(corner.x + corner.width <= 1920 && corner.y + corner.height <= 1040 && corner.x >= 0 && corner.y >= 0, JSON.stringify(corner));
  const small = L.spawnBounds({ x: 5, y: 5 }, size, { x: 100, y: 50, width: 500, height: 400 });
  assert.deepEqual(small, { x: 100, y: 50, width: 500, height: 400 }, '作業領域より大きければ縮める');
  t.ok('spawnBounds', true);

  // ---- 窓を動かす判定: Windows は moved が離した合図 ----
  const w = L.createMoveTracker({ platform: 'win32' });
  assert.equal(w.moved(0), null, '動かしていないときの moved は無視');
  assert.equal(w.willMove(10), 'start'); assert.equal(w.moving, true);
  assert.equal(w.willMove(20), null, '動いている間の will-move は印だけ');
  assert.equal(w.tick(10_000), null, 'Windows は時間では離さない');
  assert.equal(w.moved(30), 'release'); assert.equal(w.moving, false);
  assert.equal(w.willMove(40), 'start', '次の移動をまた始められる');
  w.cancel(); assert.equal(w.moving, false);

  // ---- Mac: moved が動いている間ずっと来る。一定時間来なければ離した ----
  const m = L.createMoveTracker({ platform: 'darwin', quietMs: 180 });
  assert.equal(m.moved(0), 'start', '最初の moved で始まる');
  assert.equal(m.moved(50), null); assert.equal(m.moved(100), null);
  assert.equal(m.tick(150), null, '100 から 50ms: まだ動いている');
  assert.equal(m.tick(279), null, '100 から 179ms: まだ');
  assert.equal(m.tick(280), 'release', '100 から 180ms 止まったら離した');
  assert.equal(m.moving, false);
  assert.equal(m.tick(900), null, '離した後は何も起きない');
  assert.equal(m.moved(1000), 'start', '次の移動');
  assert.equal(m.willMove(1100), null, '動いている間');
  assert.equal(m.tick(1200), null, 'will-move でも止まった時刻が更新される');
  assert.equal(m.tick(1280), 'release');
  const m2 = L.createMoveTracker({ platform: 'darwin' });
  m2.willMove(0);
  assert.equal(m2.tick(L.MAC_QUIET_MS - 1), null); assert.equal(m2.tick(L.MAC_QUIET_MS), 'release', '既定の停止時間');
  t.ok('Windows は moved で離し、Mac は動きが止まって一定時間で離したとみなす', true);

  // ---- ピンの窓を主の窓の子にするか: Mac の子の窓は別の画面へ動かすと消えるので、Mac だけ子にしない ----
  assert.equal(L.pinsAsChild('win32'), true); assert.equal(L.pinsAsChild('linux'), true);
  assert.equal(L.pinsAsChild('darwin'), false, 'Mac は子にしない');
  t.ok('ピンの窓を主の窓の子にするのは Windows・Linux だけ（Mac は子にしない）', true);

  // ---- タブの検査 ----
  const origin = 'http://127.0.0.1:7499';
  const frame = L.sanitizeTab({ id: 'x-1', url: origin + '/a.html', title: 'T', sessionId: 's' }, { origin });
  assert.deepEqual(frame, { id: 'x-1', kind: 'frame', url: origin + '/a.html', title: 'T', sessionId: 's' });
  assert.ok(L.sanitizeTab({ url: 'http://abc.localhost:7499/f' }, { origin }), '隔離の origin（主と同じポート）は通す');
  // 隔離の origin は、主のポートか、主の画面が知らせた隔離のリスナーのポートだけ（手元のほかのサービスを入れない）
  const ports = [7520];
  assert.ok(L.sanitizeTab({ url: 'http://vabc123.localhost:7520/viz/x/index.html' }, { origin, ports }), '隔離のリスナーのポートは通す');
  assert.ok(L.sanitizeTab({ url: 'http://localhost:7520/f/a.html' }, { origin, ports }), 'localhost の隔離のリスナー');
  assert.ok(L.sanitizeTab({ url: 'http://localhost:7499/x' }, { origin }), 'localhost の主のポート');
  assert.equal(L.sanitizeTab({ url: 'http://localhost:5173/' }, { origin, ports }), null, '別のポートの localhost は入れない');
  assert.equal(L.sanitizeTab({ url: 'http://abc.localhost:8080/' }, { origin, ports }), null, '別のポートの <印>.localhost は入れない');
  assert.equal(L.sanitizeTab({ url: 'http://abc.localhost/' }, { origin, ports }), null, 'ポートを省いた（80）localhost は入れない');
  assert.equal(L.sanitizeTab({ url: 'http://vabc.localhost:7520/' }, { origin }), null, '知らせの無いポートは入れない');
  assert.equal(L.sanitizeTab({ url: 'https://abc.localhost:7499/' }, { origin }), null, 'https の localhost は隔離の形ではない');
  assert.equal(L.sanitizeTab({ url: 'http://a.b.localhost:7499/' }, { origin }), null, '印は 1 段だけ');
  assert.equal(L.sanitizeTab({ url: 'http://localhost:5173/' }, { origin, ports: ['5173', 0, 70000] }), null, '数でないポートは捨てる');
  assert.equal(L.sanitizeTab({ url: 'https://example.com/' }, { origin }), null, '外のサイトは iframe に入れない');
  assert.equal(L.sanitizeTab({ url: 'file:///C:/x' }, { origin }), null);
  assert.equal(L.sanitizeTab({ url: 'javascript:alert(1)' }, { origin }), null);
  assert.equal(L.sanitizeTab({ url: 'http://user:pw@localhost:1/' }, { origin }), null, '資格情報つきは外す');
  assert.equal(L.sanitizeTab(null, { origin }), null);
  assert.equal(L.sanitizeTab({ url: origin + '/' + 'a'.repeat(5000) }, { origin }), null);
  assert.equal(L.sanitizeTab({ id: 'bad id!', url: origin + '/' }, { origin }).id, null, '不正な id は捨てる');
  assert.equal(L.sanitizeTab({ url: origin + '/', title: 'x'.repeat(500) }, { origin }).title.length, 200);
  const view = L.sanitizeTab({ kind: 'view', url: 'https://relay.example/x', partition: 'persist:remote-h1', hostId: 'h1' }, { origin });
  assert.equal(view.kind, 'view'); assert.equal(view.partition, 'persist:remote-h1');
  assert.equal(L.sanitizeTab({ kind: 'view', url: 'https://relay.example/x', partition: 'persist:other' }, { origin }), null, 'リモート以外の partition は入れない');
  assert.equal(L.sanitizeTab({ kind: 'view', url: 'https://relay.example/x', partition: 'persist:remote-../x' }, { origin }), null);
  t.ok('sanitizeTab: 自分の画面だけを iframe へ、リモートは専用の partition だけ', true);

  // ---- 同じ決まりを画面側（ブラウザー版の ?tabs=）も使う: 1 か所（web/preview-tab-rule.mjs）。view は PC だけ ----
  const rule = await import('../../web/preview-tab-rule.mjs');
  const ok = u => rule.sanitizeTab({ url: u }, { origin, allowView: false });
  assert.equal(ok('https://evil.example/x'), null, 'ブラウザー版も外のサイトは通さない');
  assert.equal(ok('http://evil.example:7499/x'), null);
  assert.equal(ok('https://127.0.0.1:7499/x'), null, 'origin（scheme）が違えば外');
  assert.equal(ok('data:text/html,hi'), null); assert.equal(ok('javascript:alert(1)'), null); assert.equal(ok('blob:http://127.0.0.1:7499/x'), null);
  assert.equal(ok('http://u:p@127.0.0.1:7499/x'), null);
  assert.equal(ok(origin + '/files/a.html').url, origin + '/files/a.html', '自分の画面は通す');
  assert.ok(ok('http://abc.localhost:7499/f'), '隔離の origin は通す');
  assert.equal(rule.frameUrlAllowed('http://localhost:5173/', origin, [7520]), false, 'ブラウザー版も別のポートは通さない');
  assert.equal(rule.frameUrlAllowed('http://v1.localhost:7520/', origin, [7520]), true);
  assert.equal(rule.frameUrlAllowed('http://v1.localhost:7520/', origin), false, 'ポートの知らせが無ければ主のポートだけ');
  assert.equal(rule.sanitizeTab({ kind: 'view', url: 'https://relay.example/x', partition: 'persist:remote-h1', hostId: 'h1' }, { origin, allowView: false }), null, 'ブラウザー版は view を通さない');
  for (const raw of [{ url: origin + '/a' }, { url: 'https://example.com/' }, { url: 'http://x.localhost:1/' }, { url: 'file:///x' }, { id: 'bad id', url: origin + '/' }]) {
    assert.deepEqual(L.sanitizeTab(raw, { origin }), rule.sanitizeTab(raw, { origin, allowView: true }), 'PC と同じ判定: ' + JSON.stringify(raw));
  }
  t.ok('タブの決まりは 1 か所（PC とブラウザー版が同じ）', true);

  // ---- 窓の中のページの頼み: main でも右パネルと同じ pageRequestOf で検査し、会話の印は窓の言い分でなく main の記録から取る ----
  const entry = { tabs: [{ id: 'a', kind: 'frame', sessionId: 's1' }, { id: 'v', kind: 'view', sessionId: null }, { id: 'n', kind: 'frame', sessionId: null }] };
  const req = (tabId, request) => L.pageMessage({ kind: 'request', tabId, request }, entry);
  assert.deepEqual(req('a', { type: 'jump', sessionId: 's1', event: {} }), { kind: 'request', tabId: 'a', sessionId: 's1', request: { type: 'jump', sessionId: 's1', event: {}, missing: false } });
  assert.equal(req('a', { type: 'jump', sessionId: 's2' }), null, '別の会話を名乗る頼みは捨てる');
  assert.equal(req('a', { type: 'nope', sessionId: 's1' }), null, '知らない種類');
  assert.equal(req('a', { type: 'use-file', sessionId: 's1' }), null, 'path が無い');
  assert.equal(req('a', { type: 'file-menu', sessionId: 's1', path: '/a', kind: 'file', x: NaN, y: 1 }), null);
  assert.equal(req('zz', { type: 'jump', sessionId: 's1' }), null, 'この窓に無いタブ');
  assert.equal(req('v', { type: 'jump', sessionId: null }), null, '映像（view）のタブ');
  assert.equal(req('n', { type: 'jump', sessionId: undefined }), null, '会話の分からないタブ');
  assert.equal(req('a', { type: 'jump', sessionId: 's1', pad: 'x'.repeat(70000) }), null, '大きすぎる');
  assert.equal(L.pageMessage(null, entry), null); assert.equal(L.pageMessage({ kind: 'other' }, entry), null); assert.equal(L.pageMessage('x', entry), null);
  assert.deepEqual(L.pageMessage({ kind: 'menu-pick', menuId: 'm1', index: 2 }, entry), { kind: 'menu-pick', menuId: 'm1', index: 2 });
  assert.equal(L.pageMessage({ kind: 'menu-pick', menuId: 'm1', index: -1 }, entry), null);
  assert.equal(L.pageMessage({ kind: 'menu-pick', menuId: 'm1', index: 1.5 }, entry), null);
  assert.equal(L.pageMessage({ kind: 'menu-pick', menuId: 5, index: 0 }, entry), null);
  // 返事・メニュー（主の画面 → 窓）も形を絞る
  assert.deepEqual(L.pageReply({ kind: 'reply', tabId: 'a', requestId: 'r', ok: true, result: { x: 1 }, extra: 1 }, entry), { kind: 'reply', tabId: 'a', requestId: 'r', ok: true, result: { x: 1 } });
  assert.equal(L.pageReply({ kind: 'reply', tabId: 'a', requestId: 'r', ok: false, error: 'e'.repeat(500) }, entry).error.length, 200);
  assert.equal(L.pageReply({ kind: 'reply', tabId: 'zz', requestId: 'r', ok: true }, entry), null, 'この窓に無いタブへは返さない');
  assert.equal(L.pageReply({ kind: 'reply', tabId: 'a', ok: true }, entry), null);
  assert.deepEqual(L.pageReply({ kind: 'menu', menuId: 'm1', x: 1, y: 2, items: [{ label: 'a', onClick: 1 }, { sep: true }] }, entry), { kind: 'menu', menuId: 'm1', x: 1, y: 2, items: [{ label: 'a' }, { sep: true }] });
  assert.deepEqual(L.pageReply({ kind: 'menu-error', text: 'x'.repeat(300) }, entry), { kind: 'menu-error', text: 'x'.repeat(200) });
  assert.equal(L.pageReply({ kind: 'menu', menuId: 'm1', x: 'a', y: 2, items: [{ label: 'a' }] }, entry), null);
  assert.equal(L.pageReply({ kind: 'menu', menuId: 'm1', x: 1, y: 2, items: [] }, entry), null);
  assert.equal(L.pageReply({ kind: 'x' }, entry), null);
  t.ok('pageMessage / pageReply: 窓からの頼みは main でも検査し、壊れたものは捨てる', true);

  // ---- AI のブラウザーのタブ: 窓 → 主の画面の頼み、主の画面 → 窓の知らせ ----
  const chromeEntry = { tabs: [{ id: 'w', kind: 'chrome', sessionId: 's1' }, { id: 'a', kind: 'frame', sessionId: 's1' }] };
  const creq = message => L.chromeRequest(message, chromeEntry);
  assert.deepEqual(creq({ tabId: 'w', method: 'start', args: { width: 10 }, reqId: 'r', sessionId: 'other' }), { tabId: 'w', sessionId: 's1', method: 'start', args: { width: 10 }, reqId: 'r' }, '会話の印は main の記録から');
  assert.deepEqual(creq({ tabId: 'w', method: 'ack', args: { seq: 1 } }), { tabId: 'w', sessionId: 's1', method: 'ack', args: { seq: 1 }, reqId: null });
  for (const method of ['start', 'ack', 'input', 'navigate', 'takeOver', 'resume']) assert.ok(creq({ tabId: 'w', method }), method);
  assert.equal(creq({ tabId: 'w', method: 'stop' }).method, 'stop', '隠れた窓の配信を止める');
  assert.equal(creq({ tabId: 'w', method: 'unknown' }), null, '知らない頼み');
  assert.equal(creq({ tabId: 'a', method: 'input' }), null, 'ファイルのタブからは渡さない');
  assert.equal(creq({ tabId: 'zz', method: 'input' }), null, 'この窓に無いタブ');
  assert.equal(creq({ tabId: 'w', method: 'input', args: [1] }), null, 'args は object');
  assert.equal(creq({ tabId: 'w', method: 'input', args: { pad: 'x'.repeat(17000) } }), null, '大きすぎる');
  assert.equal(creq({ tabId: 'w', method: 'input', reqId: 'r'.repeat(65) }).reqId, null, '長すぎる reqId は返事を待たない頼みに');
  assert.equal(creq(null), null);
  assert.deepEqual(L.chromeMessage({ type: 'frame', seq: 1, data: 'A' }), { type: 'frame', seq: 1, data: 'A' });
  for (const type of ['frame', 'mark', 'video', 'interaction', 'state', 'ended', 'control', 'reply', 'restart']) assert.ok(L.chromeMessage({ type }), type);
  assert.equal(L.chromeMessage({ type: 'eval' }), null);
  assert.equal(L.chromeMessage('frame'), null);
  assert.equal(L.chromeMessage({ type: 'frame', data: 'x'.repeat(8 * 1024 * 1024 + 1) }), null, '映像の 1 枚でも上限を超えたら捨てる');
  // 上限は data を除いた JSON の長さ + data.length で測る（上限ちょうどは通り、1 文字超えると捨てる）
  const overhead = JSON.stringify({ type: 'frame', data: '' }).length;
  assert.ok(L.chromeMessage({ type: 'frame', data: 'x'.repeat(8 * 1024 * 1024 - overhead) }), '上限ちょうどは通す');
  assert.equal(L.chromeMessage({ type: 'frame', data: 'x'.repeat(8 * 1024 * 1024 - overhead + 1) }), null, '上限を 1 文字超えたら捨てる');
  assert.equal(L.chromeMessage({ type: 'frame', data: ['x'.repeat(8 * 1024 * 1024 + 1)] }), null, '文字列でない data も写して測り、上限を超えたら捨てる');
  assert.ok(L.sanitizeTab({ kind: 'chrome', url: 'about:blank', sessionId: 's1', target: 't1' }, { origin: 'http://127.0.0.1:7499' }), 'PC 版の窓は chrome のタブを受ける');
  t.ok('chromeRequest / chromeMessage: AI のブラウザーのタブの中継も main で検査する', true);
}
