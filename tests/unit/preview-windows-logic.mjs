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

  // ---- タブの検査 ----
  const origin = 'http://127.0.0.1:7499';
  const frame = L.sanitizeTab({ id: 'x-1', url: origin + '/a.html', title: 'T', sessionId: 's' }, { origin });
  assert.deepEqual(frame, { id: 'x-1', kind: 'frame', url: origin + '/a.html', title: 'T', sessionId: 's' });
  assert.ok(L.sanitizeTab({ url: 'http://abc.localhost:7499/f' }, { origin }), '隔離の origin は通す');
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
}
