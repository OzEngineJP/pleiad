'use strict';

const SIZE = { width: 720, height: 860 };
const MIN_SIZE = { width: 360, height: 420 };

function placeBeside(parent, area, size = SIZE) {
  const width = Math.max(Math.min(size.width, area.width), Math.min(MIN_SIZE.width, area.width));
  const height = Math.max(Math.min(size.height, parent.height, area.height), Math.min(MIN_SIZE.height, area.height));
  const right = area.x + area.width;
  const bottom = area.y + area.height;
  let x;
  if (parent.x + parent.width + width <= right) x = parent.x + parent.width;
  else if (parent.x - width >= area.x) x = parent.x - width;
  else x = parent.x + parent.width - width;
  x = Math.min(Math.max(x, area.x), right - width);
  const y = Math.min(Math.max(parent.y, area.y), bottom - height);
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

function placement(parent, screen, saved) {
  const area = saved && screen.getAllDisplays().find(d => d.id === saved.display)?.workArea;
  if (!area || ![saved.x, saved.y, saved.width, saved.height].every(Number.isSafeInteger)) {
    return placeBeside(parent, screen.getDisplayMatching(parent).workArea);
  }
  const width = Math.min(area.width, Math.max(MIN_SIZE.width, saved.width));
  const height = Math.min(area.height, Math.max(MIN_SIZE.height, saved.height));
  return {
    x: Math.max(area.x, Math.min(saved.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(saved.y, area.y + area.height - height)),
    width, height,
  };
}

// 窓の置き場所の計算だけが残る（脇のパネルの窓は desktop/preview-windows.cjs に置き換わった）
module.exports = { placeBeside, placement };
