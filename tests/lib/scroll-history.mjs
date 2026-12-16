// ブラウザー内で繰り返し呼ぶ。以前の位置へ戻った場合は、新しい側の札も範囲外になり得る。
export function scrollToHistory({ selector = '.tc[data-tool$="pleiad_delegate"][data-task-id] .tc-go', count = 1, body = 'log', text, newer = false, center = false } = {}) {
  const log = document.getElementById(body);
  if (!log) return false;
  if (text ? log.textContent.includes(text) : log.querySelectorAll(selector).length >= count) {
    if (!center) return true;
    const target = log.querySelector(selector);
    target.scrollIntoView({ block: 'center', behavior: 'instant' });
    const box = target.getBoundingClientRect();
    return target.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }
  log.scrollTop = newer ? log.scrollHeight : 0;
  log.dispatchEvent(new WheelEvent('wheel', { deltaY: newer ? 100 : -100, bubbles: true }));
  return false;
}
