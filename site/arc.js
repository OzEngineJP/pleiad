// 走っている印（docs/design-system.md §6 と同じ式。先端も尾も戻らない）。トップの模型・スマホの絵・ヒーローで使う
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const arcs = new Set();
let arcLoop = 0;
const ARC = { w: Math.PI, a1: 0.6, T1: 2.4, a2: 0.3, T2: 1.7, phi: 1.1, tau: 0.65, gmin: (24 * Math.PI) / 180 };
const theta = (t) => ARC.w * (t - (ARC.a1 * ARC.T1 / (2 * Math.PI)) * Math.cos((2 * Math.PI * t) / ARC.T1) - (ARC.a2 * ARC.T2 / (2 * Math.PI)) * Math.cos((2 * Math.PI * t) / ARC.T2 + ARC.phi));
function setArc(el, tail, head) {
  const r = 5, c = 7;
  const x0 = c + r * Math.cos(tail), y0 = c + r * Math.sin(tail);
  const x1 = c + r * Math.cos(head), y1 = c + r * Math.sin(head);
  el.querySelector('path').setAttribute('d', `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${head - tail > Math.PI ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`);
}
function drawArcs(now) {
  const t = now / 1000;
  const head = theta(t);
  const tail = Math.min(theta(t - ARC.tau), head - ARC.gmin);
  arcs.forEach((el) => (el.isConnected ? setArc(el, tail, head) : arcs.delete(el)));
  arcLoop = arcs.size ? requestAnimationFrame(drawArcs) : 0;
}
export function trackArcs(root = document) {
  root.querySelectorAll('.arc').forEach((el) => arcs.add(el));
  if (reduce) arcs.forEach((el) => setArc(el, 0, Math.PI * 1.5));
  else if (!arcLoop) arcLoop = requestAnimationFrame(drawArcs);
}
