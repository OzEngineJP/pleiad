import { makeEnv } from '../lib/window-env.mjs';
import { mountChromeSurfaceFixture } from '../lib/chrome-surface-fixture.mjs';
import { createSideToolOperations } from '../../web/ui/data/side-tools.mjs';
import { setupChromePanel, createWindowTable } from '../../web/chrome-panel.mjs';
// 映像の座標の変換（web/page-coords.mjs）。前の内蔵ブラウザーの全面の表示から引っ越した前後で同じ値を返す。
// 下の期待値は、引っ越す前の関数で出したもの。
import { containRect, pageMetadata, toPageCoords, toPageDelta } from '../../web/page-coords.mjs';

export const name = 'page-coords';
export const title = '映像上の点と移動量をページの倍率に合わせる';

const near = (a, b) => Math.abs(a - b) < 1e-9;
const sameRect = (a, b) => ['left', 'top', 'width', 'height'].every(k => near(a[k], b[k]));

// [箱, 画像の大きさ, フレームの metadata, 表示の点, 描かれた範囲, ページの点, 37 px の移動量]
const CASES = [
  [{ left: 0, top: 100, width: 400, height: 1000 }, { width: 780, height: 1400 }, { deviceWidth: 390, deviceHeight: 700, offsetTop: 0 }, { x: 133.33333333333334, y: 420.51282051282055 },
    { left: 2.842170943040401e-14, top: 241.02564102564105, width: 399.99999999999994, height: 717.9487179487179 }, { x: 130, y: 175 }, 36.075],
  [{ left: 0, top: 100, width: 400, height: 1000 }, { width: 780, height: 1400 }, { deviceWidth: 390, deviceHeight: 700, offsetTop: 0 }, { x: -0.9999999999999716, y: 241.02564102564105 },
    { left: 2.842170943040401e-14, top: 241.02564102564105, width: 399.99999999999994, height: 717.9487179487179 }, null, 36.075],
  [{ left: 0, top: 100, width: 400, height: 1000 }, { width: 780, height: 1400 }, { deviceWidth: 390, deviceHeight: 700, offsetTop: 0 }, { x: 400, y: 958.9743589743589 },
    { left: 2.842170943040401e-14, top: 241.02564102564105, width: 399.99999999999994, height: 717.9487179487179 }, null, 36.075],
  [{ left: 0, top: 100, width: 400, height: 1000 }, { width: 780, height: 1400 }, { deviceWidth: 1280, deviceHeight: 720, offsetTop: 56 }, { x: 133.33333333333334, y: 420.51282051282055 },
    { left: 2.842170943040401e-14, top: 241.02564102564105, width: 399.99999999999994, height: 717.9487179487179 }, { x: 427, y: 138 }, 118.40000000000002],
  [{ left: 10, top: 20, width: 1200, height: 600 }, { width: 1600, height: 900 }, { deviceWidth: 390, deviceHeight: 700, offsetTop: 0 }, { x: 432.22222222222223, y: 170 },
    { left: 76.66666666666674, top: 20, width: 1066.6666666666665, height: 600 }, { x: 130, y: 175 }, 13.528125000000001],
  [{ left: 10, top: 20, width: 1200, height: 600 }, { width: 1600, height: 900 }, { deviceWidth: 390, deviceHeight: 700, offsetTop: 0 }, { x: 75.66666666666674, y: 20 },
    { left: 76.66666666666674, top: 20, width: 1066.6666666666665, height: 600 }, null, 13.528125000000001],
  [{ left: 10, top: 20, width: 1200, height: 600 }, { width: 1600, height: 900 }, { deviceWidth: 390, deviceHeight: 700, offsetTop: 0 }, { x: 1143.3333333333333, y: 620 },
    { left: 76.66666666666674, top: 20, width: 1066.6666666666665, height: 600 }, { x: 390, y: 700 }, 13.528125000000001],
  [{ left: 0, top: 0, width: 0, height: 300 }, { width: 100, height: 100 }, { deviceWidth: 1280, deviceHeight: 720, offsetTop: 56 }, { x: 0, y: 0 },
    { left: 0, top: 0, width: 0, height: 0 }, null, 0],
  [{ left: 5, top: 5, width: 300, height: 300 }, { width: 0, height: 100 }, { deviceWidth: 390, deviceHeight: 700, offsetTop: 0 }, { x: 5, y: 5 },
    { left: 5, top: 5, width: 0, height: 0 }, null, 0],
  [{ left: 5, top: 5, width: 300, height: 300 }, { width: 0, height: 100 }, null, { x: 5, y: 5 },
    { left: 5, top: 5, width: 0, height: 0 }, null, 0],
];

export default async function (t) {
  CASES.forEach(([box, natural, meta, point, rect, coords, delta], i) => {
    const got = containRect(box, natural);
    t.ok(`#${i} 描かれた範囲`, sameRect(got, rect), JSON.stringify(got));
    const page = toPageCoords(point, got, meta);
    t.ok(`#${i} ページの点`, coords === null ? page === null : page?.x === coords.x && page?.y === coords.y, JSON.stringify(page));
    t.ok(`#${i} 移動量`, near(toPageDelta(37, got, meta), delta));
  });

  // フレームの metadata は DIP。viewport の meta の無いページ（980 px の幅を 0.4 倍で見せる）では、CDP の入力の座標（レイアウトの CSS px）へ倍率で割って直す
  const wide = pageMetadata({ deviceWidth: 393, deviceHeight: 700, offsetTop: 0, pageScaleFactor: 0.4010204076766968 });
  const tap = toPageCoords({ x: 270, y: 36 }, { left: 0, top: 0, width: 393, height: 700 }, wide);
  t.ok('倍率 0.4 のページでは、映像の (270, 36) がレイアウトの (673, 90) になる（実機の Chrome で 8 列の格子の 13 番に当たった点）', tap?.x === 673 && tap?.y === 90, JSON.stringify(tap));
  t.ok('倍率 1・倍率の無い metadata はそのまま', JSON.stringify(pageMetadata({ deviceWidth: 390, deviceHeight: 700, offsetTop: 56, pageScaleFactor: 1 })) === JSON.stringify({ deviceWidth: 390, deviceHeight: 700, offsetTop: 56, pageScaleFactor: 1 })
    && pageMetadata({ deviceWidth: 390, deviceHeight: 700 }).deviceWidth === 390 && pageMetadata({}).offsetTop === 0);
  t.ok('移動量も倍率で割る', near(toPageDelta(10, { left: 0, top: 0, width: 393, height: 700 }, wide), 10 / 0.4010204076766968));

  const env = makeEnv();
  let active;
  try {
    const calls = [];
    const operations = createSideToolOperations({ request: async (name, args) => {
      calls.push({ name, ...args });
      return { state: { suspended: false } };
    } }).browser;
    const windows = createWindowTable();
    windows.apply({ sessionId: 'conv', windows: 1, windowIds: [7], currentWindowId: 7 });
    const panel = setupChromePanel({
      mountSurface: mountChromeSurfaceFixture, operations, windows, session: () => 'conv',
      preview: { openPanel(view) { active = view; }, panelOpen: () => Boolean(active) },
    });
    panel.mountBrowserChrome(document.createElement('div'), document.createElement('div'));
    panel.useInput({ phone: () => false });
    panel.open();
    await new Promise(resolve => setTimeout(resolve, 0));
    const metadata = { deviceWidth: 400, deviceHeight: 300, pageScaleFactor: 0.5 };
    panel.onMessage({ source: 'chrome', sessionId: 'conv', type: 'frame', seq: 1, data: 'AAAA', metadata });
    const screen = active.body.querySelector('.cp-screen');
    screen.querySelector('.cp-frame').getBoundingClientRect = () => ({ left: 10, top: 20, width: 400, height: 300 });
    const point = panel.toScreen({ x: 200, y: 100 });
    t.ok('パネルが倍率を戻した大きさと映像上の位置を返す', panel.frameSize().width === 800 && point.x === 110 && point.y === 70, JSON.stringify(point));
    screen.dispatchEvent(new window.WheelEvent('wheel', { clientX: 110, clientY: 70, deltaY: 15 }));
    await new Promise(resolve => setTimeout(resolve, 0));
    const sent = calls.find(call => call.input?.type === 'scroll');
    t.ok('映像上のホイール操作を会話のページ座標で送る', sent?.sessionId === 'conv' && sent.input.x === 200 && sent.input.y === 100 && sent.input.dy === 30, JSON.stringify(calls));
  } finally {
    active?.onClose();
    await env.restore();
  }
}
