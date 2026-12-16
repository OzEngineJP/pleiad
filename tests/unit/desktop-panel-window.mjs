import assert from 'node:assert/strict';
import { placement, placeBeside } from '../../desktop/panel-window.cjs';

export const name = 'desktop-panel-window';
export const title = '右パネルの位置の復元';
export default async function(t) {
  const area = { x: 0, y: 0, width: 1920, height: 1080 };
  assert.deepEqual(placeBeside({ x: 100, y: 50, width: 1000, height: 900 }, area), { x: 1100, y: 50, width: 720, height: 860 }, '右に入れば右');
  assert.deepEqual(placeBeside({ x: 1000, y: 50, width: 900, height: 900 }, area), { x: 280, y: 50, width: 720, height: 860 }, '右に入らなければ左');
  const full = placeBeside({ x: 0, y: 0, width: 1920, height: 1080 }, area);
  assert.equal(full.x, 1200, '両側に入らなければメインの右端に重ねる'); assert.ok(full.x + full.width <= 1920);
  const small = placeBeside({ x: -50, y: -40, width: 800, height: 600 }, { x: 0, y: 25, width: 1024, height: 700 });
  assert.ok(small.x >= 0 && small.x + small.width <= 1024 && small.y >= 25 && small.y + small.height <= 725, `作業領域の中（${JSON.stringify(small)}）`);
  const second = placeBeside({ x: 2000, y: 100, width: 1200, height: 900 }, { x: 1920, y: 0, width: 2560, height: 1400 });
  assert.ok(second.x >= 1920, '2 枚目の画面ではその画面の中');

  const parent = { x: 50, y: 40, width: 800, height: 750 };
  const screen = { getAllDisplays: () => [{ id: 1, workArea: area }], getDisplayMatching: () => ({ id: 1, workArea: area }) };
  assert.deepEqual(placement(parent, screen, { display: 2, ...parent }), placeBeside(parent, area));
  assert.deepEqual(placement(parent, screen, { display: 1, ...parent }), parent);
  assert.equal(placement(parent, screen, { display: 1, ...parent, x: 3000 }).x, 1120);
  t.ok('左右・重ねる・前回の画面・画面を外した場合・解像度変更', true);
}
