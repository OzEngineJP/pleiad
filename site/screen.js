// 画面の模型（section.screen）。前置きを読み終えたら、スクロールの位置で場面を替え、アプリの画面を寄せて動かす
import { mountBranch } from './branch.js';
import { trackArcs } from './arc.js';

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
// 文言は index.html の <script id="screen-strings">（言語ごとに build-site.mjs が差し替える）
const T = JSON.parse(document.getElementById('screen-strings').textContent);

const screen = $('.screen');
const prologue = $('.prologue');
const lines = $$('.leave-line', prologue);
// 取り消し線は行の順に、句ごとに続けて引く
const chunks = lines.map((el) => $$('.nw', el));
const cam = $('.stage-cam');
const app = $('.app');
const steps = $$('.step');
const side = $('.side', app);
const logInner = $('.log-inner', app);
const APP_H = 680, MAIN_X = 368;
const APP_W = { wide: 1080, narrow: 788 };
// 場面: 0 エージェント / 1 図 / 2 次の一手 / 3 状態 / 4 分岐
const S_AGENT = 0, S_VIZ = 1, S_NEXT = 2, S_ROWS = 3, S_FORK = 4;
// 各場面の枠。辺は面の境目（x）か要素のすき間（y）にだけ置き、切れる辺はぼかす。
// top: 上端の y / topOf: その要素の上端に揃える / bottomOf: その要素の下に揃える /
// bottomAbove: その要素の上に揃える（その要素は入れない）/ 下の指定が無ければ模型の下端 / fitW: 幅だけで縮める
const SHOTS = {
  wide: [
    { full: true },
    { x0: MAIN_X, bottomAbove: '.dock' },
    { x0: MAIN_X },
    { x0: 0, x1: 640, top: 0, bottomOf: '[data-row="notify"]' },
    { x0: MAIN_X, bottomAbove: '.dock' },
  ],
  narrow: [
    { x0: MAIN_X },
    { x0: MAIN_X, bottomAbove: '.dock' },
    { x0: MAIN_X },
    { x0: 0, x1: MAIN_X, top: 0, bottomOf: '[data-row="notify"]' },
    { x0: MAIN_X, bottomAbove: '.dock' },
  ],
};
// 場面の途中で替える枠。pane: 図を横の面で開いたあと / source: 分岐元の返答に触れる間
const VIEWS = {
  pane: { wide: { full: true }, narrow: { x0: MAIN_X, top: 0, fitW: true } },
  source: { wide: { x0: MAIN_X, topOf: '.log', fitW: true }, narrow: { x0: MAIN_X, topOf: '.log', fitW: true } },
};
let view = null;

// 脇の行の状態（data-s）。頭の印と「承認待ち」は screen.css が出し入れする
const rows = Object.fromEntries($$('.row', side).map((r) => [r.dataset.row, r]));
const ROWS_START = { coupon: 'wait', cart: 'run', notify: 'idle' };
const ROWS_SCRIPT = [['cart', 'done'], ['notify', 'wait']];
function setRow(key, s, flash) {
  const row = rows[key];
  if (row.dataset.s === s) return;
  row.dataset.s = s;
  if (flash) {
    row.classList.add('is-flash');
    setTimeout(() => row.classList.remove('is-flash'), 900);
  }
}
function setRows(after) {
  const want = { ...ROWS_START };
  if (after) ROWS_SCRIPT.forEach(([k, s]) => (want[k] = s));
  Object.entries(want).forEach(([k, s]) => setRow(k, s));
  // 鈴の数（承認待ちの数）も 1 つ増える
  side.classList.toggle('has-more', after);
}

// 会話の発言。畳む（is-folded）と書いている途中（is-busy）
const msg = (sel) => $(sel, logInner);
const fold = (sel, open) => msg(sel).classList.toggle('is-folded', !open);
const busy = (sel, on) => msg(sel).classList.toggle('is-busy', on);
const pick = $('.pk-next', app);
const vzOpen = $('.log .vz-open', app);
const kbd = $('.cm-ghost kbd', app);
// 横の面には、返答の中の図と同じものを置く
$('.pane-body', app).append($('.log .vz-grid', app).cloneNode(true));

// 分岐（branch.js）。分かれ目の後の発言は、元の会話と作った枝で替わる
const late = $('.m-late .bubble', app);
const LATE = [late.textContent, T['late.fork']];
const branch = mountBranch($('.fork', app), { swap: (toFork) => { late.textContent = LATE[toFork ? 1 : 0]; } });

// 会話を下から送って、分岐元の返答の頭を見せる（アプリで上へスクロールして戻るのと同じ）
function setScroll(on) {
  const y = on ? Math.max(0, 12 - (logInner.offsetTop + msg('.m-vza').offsetTop)) : 0;
  logInner.style.setProperty('--scroll', `${y.toFixed(1)}px`);
}

// n 番目の場面の、動く前（done=false）か動き終えた（done=true）形
const past = (n, done, s) => n > s || (n === s && done);
function applyState(n, done) {
  const [a0, a1, , a3, a4] = [S_AGENT, S_VIZ, S_NEXT, S_ROWS, S_FORK].map((s) => past(n, done, s));
  app.dataset.step = n;
  app.classList.remove('is-picking');
  $$('.is-hover, .is-press', app).forEach((el) => el.classList.remove('is-hover', 'is-press'));
  // 0: エージェントを替え、下書きを送り、替えた先が直す
  app.classList.toggle('has-codex', a0);
  app.classList.toggle('has-sent', a0);
  fold('.switch', a0); fold('.m-draft', a0); fold('.m-fix', a0); busy('.m-fix', !a0);
  // 1: 図を頼むと返答の中に描かれ、横の面でも開ける
  fold('.m-vzq', a1); fold('.m-vza', a1); busy('.m-vza', !a1);
  app.classList.toggle('has-drawn', a1);
  app.classList.toggle('has-pane', n === S_VIZ && done);
  // 2: 次の一手が入力欄に薄く出て、Tab で受け取る（送るのは人）
  app.classList.toggle('has-ghost', n === S_NEXT && done);
  app.classList.toggle('has-taken', n === S_NEXT && done);
  // 3: 受け取った一手を送ったあと、脇の行の状態が替わる
  fold('.m-late', n >= S_ROWS);
  setRows(a3);
  // 4: 分岐元の返答から枝を作り、枝の先で続ける
  branch.show(a4);
  fold('.m-late2', a4);
  view = n === S_VIZ && done ? 'pane' : n === S_FORK && !done ? 'source' : null;
  setScroll(view === 'source');
  trackArcs(app);
}

// step: -1 は舞台が入る前。-2 はまだ何も置いていない
let step = -2, gen = 0;
const stepDone = [false, false, false, false, false];

// 枠の基準にする要素（脇の行・会話の欄・下の欄）は場面の動きで位置が変わらないので、その場で測る。
// 狭い窓（700px 未満）では、screen.css の @container が会話の面を細く組む
let mode = 'wide';
function measure() {
  const was = mode;
  mode = cam.clientWidth < 700 ? 'narrow' : 'wide';
  return was !== mode;
}
// 模型の中での y（変形を除いた組みの位置）
function yIn(el) {
  let y = 0;
  for (let n = el; n && n !== app; n = n.offsetParent) y += n.offsetTop;
  return y;
}
function frame() {
  const f = view ? VIEWS[view][mode] : SHOTS[mode][Math.max(step, 0)];
  if (f.full) return f;
  const top = f.topOf ? yIn($(f.topOf, app)) : f.top;
  let y1 = APP_H;
  if (f.bottomOf) { const el = $(f.bottomOf, app); y1 = yIn(el) + el.offsetHeight + 20; }
  else if (f.bottomAbove) y1 = yIn($(f.bottomAbove, app)) - 4;
  return { x0: f.x0, x1: f.x1 ?? APP_W[mode], top, y1, fitW: f.fitW };
}
function placeCamera() {
  const cw = cam.clientWidth, ch = cam.clientHeight;
  if (!cw) return;
  const W = APP_W[mode];
  const f = frame();
  let s, tx, ty;
  if (f.full) {
    s = Math.min(cw / W, ch / APP_H);
    tx = (cw - W * s) / 2;
    ty = (ch - APP_H * s) / 2;
  } else {
    s = cw / (f.x1 - f.x0);
    if (f.top != null && !f.fitW) s = Math.min(s, ch / (f.y1 - f.top));
    tx = -f.x0 * s;
    ty = clamp(f.top != null ? -f.top * s : ch - f.y1 * s, Math.min(0, ch - APP_H * s), 0);
  }
  app.style.transform = `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) scale(${s.toFixed(4)})`;
  // 切れた辺だけぼかす。脇で切れる下端は脇の色で
  cam.classList.toggle('cut-top', ty < -0.5);
  cam.classList.toggle('cut-right', tx + W * s > cw + 0.5);
  cam.classList.toggle('cut-bottom', ty + APP_H * s > ch + 0.5);
  cam.classList.toggle('cut-side', !f.full && f.x1 <= MAIN_X);
}

// 場面の動き。1 度やったら、戻って来ても動き終えた形で見せる
async function playStep(n) {
  const g = ++gen;
  const alive = () => g === gen;
  if (reduce || stepDone[n]) { stepDone[n] = true; applyState(n, true); placeCamera(); return; }
  applyState(n, false);
  placeCamera();
  // 場面に入ってから ms 後まで待つ。場面を離れていたら false
  const t0 = performance.now();
  const at = async (ms) => { await wait(Math.max(0, t0 + ms - performance.now())); return alive(); };
  if (n === S_AGENT) {
    // モデルの札を開き、Codex を選ぶ → 切り替えの印 → 下書きを送る → 替えた先が書いて、直す
    if (!await at(700)) return;
    app.classList.add('is-picking');
    if (!await at(1150)) return;
    pick.classList.add('is-hover');
    if (!await at(1550)) return;
    app.classList.add('has-codex');
    if (!await at(1800)) return;
    app.classList.remove('is-picking');
    pick.classList.remove('is-hover');
    if (!await at(2200)) return;
    fold('.switch', true);
    if (!await at(2800)) return;
    fold('.m-draft', true);
    app.classList.add('has-sent');
    if (!await at(3400)) return;
    fold('.m-fix', true);
    if (!await at(5000)) return;
    busy('.m-fix', false);
  }
  if (n === S_VIZ) {
    // 図を頼む → 書き終えて、返答の中に描く → 横の面で開く
    if (!await at(600)) return;
    fold('.m-vzq', true);
    if (!await at(1300)) return;
    fold('.m-vza', true);
    if (!await at(2800)) return;
    busy('.m-vza', false);
    if (!await at(3300)) return;
    app.classList.add('has-drawn');
    if (!await at(4900)) return;
    vzOpen.classList.add('is-hover');
    if (!await at(5300)) return;
    vzOpen.classList.remove('is-hover');
    app.classList.add('has-pane');
    view = 'pane';
    placeCamera();
  }
  if (n === S_NEXT) {
    // 次の一手が薄く出る → Tab で受け取る（送らない）
    if (!await at(900)) return;
    app.classList.add('has-ghost');
    if (!await at(2400)) return;
    kbd.classList.add('is-press');
    if (!await at(2600)) return;
    app.classList.add('has-taken');
    if (!await at(2800)) return;
    kbd.classList.remove('is-press');
  }
  if (n === S_ROWS) {
    // 動いていた会話が終わり（未読の点）、別の会話が承認を待つ（◆）
    if (!await at(900)) return;
    setRow('cart', 'done', true);
    if (!await at(2100)) return;
    setRow('notify', 'wait', true);
    side.classList.add('has-more');
  }
  if (n === S_FORK) {
    // 返答に触れて「ここから分岐」を押したら、枝ができる会話の下へ枠を戻す
    at(2250).then((ok) => { if (!ok) return; view = null; setScroll(false); placeCamera(); });
    if (!await branch.play(alive)) return;
    fold('.m-late2', true);
    trackArcs(app);
  }
  if (alive()) stepDone[n] = true;
}

function onScreen() {
  const r = screen.getBoundingClientRect();
  const vh = innerHeight;
  const narrow = innerWidth <= 960;
  const P = vh * (narrow ? 1.3 : 1.5);
  const S = vh * (narrow ? 0.7 : 0.8);
  const y = -r.top;
  // 前置き: 読み進めた分だけ濃くなり、言い切ったら舞台に替わる
  const p = y / P;
  // 読み終えたら、行の順に句ごとに線を引いて消し、結びの一文を出す
  let j = 0;
  lines.forEach((el, i) => {
    el.style.setProperty('--t', clamp((p - 0.04 - i * 0.14) / 0.1).toFixed(3));
    let s = 0;
    chunks[i].forEach((c) => { s = clamp((p - 0.44 - j++ * 0.022) / 0.03); c.style.setProperty('--s', s.toFixed(3)); });
    el.style.setProperty('--x', s.toFixed(3));
  });
  prologue.style.setProperty('--e', clamp((p - 0.57) / 0.05).toFixed(3));
  // 前置きが消えきってから舞台が入る。どちらもスクロール量で動かし、重ならない
  prologue.style.setProperty('--out', clamp((p - 0.8) / 0.08).toFixed(3));
  const come = clamp((p - 0.9) / 0.08);
  screen.style.setProperty('--in', come.toFixed(3));
  screen.classList.toggle('in', come > 0.6);
  // 舞台が入りきるまでは動かさず、最初の場面の動く前の形で待つ
  const n = come > 0.6 ? clamp(Math.floor((y - P) / S), 0, 4) : -1;
  if (n === step) return;
  step = n;
  steps.forEach((el, i) => el.classList.toggle('is-on', i === step));
  if (step < 0) { gen++; applyState(0, stepDone[0]); placeCamera(); return; }
  playStep(step);
}

// 読み込んだ直後と、組みが替わったときは、動かさずに置く
function still() {
  app.classList.add('is-still');
  requestAnimationFrame(() => requestAnimationFrame(() => app.classList.remove('is-still')));
}
measure();
still();
new ResizeObserver(() => { if (measure()) still(); placeCamera(); }).observe(cam);
// 分岐元を見せている間は、会話の高さが変わるたびに送り直す
new ResizeObserver(() => { if (view === 'source') setScroll(true); }).observe(logInner);
// 書体が入ると高さが変わるので測り直す
document.fonts.ready.then(placeCamera);

// スクロールは 1 フレームに 1 回だけ読む
let ticking = false;
function onScroll() {
  if (ticking) return;
  ticking = true;
  requestAnimationFrame(() => {
    ticking = false;
    onScreen();
  });
}
addEventListener('scroll', onScroll, { passive: true });
addEventListener('resize', onScroll);
onScroll();
