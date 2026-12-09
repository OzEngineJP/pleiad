// ヒーローの星図。星は会話の節、線は分岐、色はアプリと同じ意味（青 = 今いる枝、赤紫 = あなたを待っている）。
// 暗いテーマでは、夜空を重ねる:反射星雲・星団・遠い星・札の付いた葉の光。
// 明るいテーマは今までのまま（足した層は描かない）。テーマは <html data-theme> を見て、変わったら溶かして替える。
import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';

// 明るいテーマの色。節の色は線形の値のまま画面に出している（この見え方で決めた色）
const C = {
  bg: new THREE.Color('#f5f6fa'),
  ink: new THREE.Color('#1c2247'),
  node: new THREE.Color('#6d76a3'),
  line: new THREE.Color('#9aa3d4'),
  current: new THREE.Color('#5665cd'),
  run: new THREE.Color('#1c2247'),
  done: new THREE.Color('#5665cd'),
  wait: new THREE.Color('#aa2678'),
  dust: new THREE.Color('#c3c9e2'),
};

// 暗いテーマの色（試作の夜空の値）
const D = {
  ink: '#dfe3f2', node: '#8a91b8', line: '#728cd7', trunk: '#8a91b8', current: '#9eabde',
  run: '#f4f6ff', done: '#728cd7', wait: '#e07ab8',
  star: ['#cfdcff', '#e8eeff', '#a9bfff', '#ffffff'], field: '#b9c6ff',
  halo: { run: '#cdd8ff', wait: '#e07ab8', done: '#6e8cff', root: '#9eabde' },
  neb: ['#1d2a78', '#6e8cff', '#c76bff'],
};
// 16 進の値をそのまま持つ色（変換しない）。暗いテーマの節は、この値を画面に出して 16 進の見え方にする
const raw = (h) => new THREE.Color().setStyle(h, THREE.LinearSRGBColorSpace);
const N = Object.fromEntries(['ink', 'node', 'current', 'run', 'done', 'wait'].map((k) => [k, raw(D[k])]));
// テーマを溶かす長さ（ms）
const FADE_MS = 600;
// 星雲は描く画素の半分の細かさで描いて引き伸ばす（筋はなめらかなので見分けが付かず、スマホの負担が 1/4 になる）
const NEB_RES = 0.5;
const PERF_SKIP_MS = 3500;
const PERF_SAMPLE_MS = 2000;
const PERF_MIN_FPS = 28;

const KIND = { msg: 0, fork: 1, done: 2, run: 3, wait: 4, tip: 5 };
const STEP = 0.34;
const STEP_T = 0.055;

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildTree(rand) {
  const branches = [];
  const grow = (origin, dir, depth, t0, parent, forkAt) => {
    const steps = depth === 0 ? 20 : Math.max(6, Math.round(9 + rand() * 9 - depth * 1.8));
    const pts = [origin.clone()];
    const d = dir.clone();
    const p = origin.clone();
    const curlAxis = new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize();
    const curl = (0.035 + rand() * 0.06) * (depth === 0 ? 0.5 : 1);
    for (let i = 0; i < steps; i++) {
      d.applyAxisAngle(curlAxis, curl);
      d.x += (rand() - 0.5) * 0.07;
      d.y += (rand() - 0.5) * 0.07;
      d.z += (rand() - 0.5) * 0.07;
      d.normalize();
      p.addScaledVector(d, STEP);
      pts.push(p.clone());
    }
    const b = { pts, depth, t0, steps, forks: [], parent, forkAt, children: [] };
    branches.push(b);
    if (parent) parent.children.push(b);
    if (depth < 3) {
      const chance = [0.8, 0.55, 0.3][depth];
      for (let i = 3; i < steps - 2; i += 2 + Math.floor(rand() * 3)) {
        if (branches.length > 22 || rand() > chance) continue;
        const tan = pts[i + 1].clone().sub(pts[i]).normalize();
        const axis = new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize();
        const perp = new THREE.Vector3().crossVectors(tan, axis).normalize();
        const a = 0.75 + rand() * 0.65;
        const nd = tan.clone().multiplyScalar(Math.cos(a)).addScaledVector(perp, Math.sin(a)).normalize();
        b.forks.push(i);
        grow(pts[i], nd, depth + 1, t0 + i * STEP_T, b, i);
      }
    }
    return b;
  };
  grow(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.25, 1, 0.1).normalize(), 0, 0.25, null, 0);
  return branches;
}

const vert = /* glsl */ `
  attribute float size;
  attribute float kind;
  attribute float birth;
  attribute vec3 color;
  attribute vec3 color2;
  uniform float uTime, uPR, uScale, uFogNear, uFogFar, uMix;
  varying vec3 vColor;
  varying float vKind, vAlpha, vFog, vAge;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float age = uTime - birth;
    float g = smoothstep(0.0, 0.3, age);
    float pop = 1.0 + 0.45 * exp(-max(age, 0.0) * 7.0) * step(0.0, age);
    gl_PointSize = size * g * pop * uPR * uScale / -mv.z;
    gl_Position = projectionMatrix * mv;
    // color は明るいテーマ、color2 は暗いテーマの色。uMix が 0 のときは明るいテーマの色そのもの
    vColor = mix(color, color2, uMix); vKind = kind; vAlpha = g; vAge = age;
    vFog = smoothstep(uFogNear, uFogFar, -mv.z);
  }
`;

const frag = /* glsl */ `
  uniform float uTime, uHead, uTail;
  uniform vec3 uBg;
  varying vec3 vColor;
  varying float vKind, vAlpha, vFog, vAge;
  float disc(float r, float rad, float aa) { return 1.0 - smoothstep(rad - aa, rad + aa, r); }
  float ring(float r, float rad, float w, float aa) { return 1.0 - smoothstep(w * 0.5 - aa, w * 0.5 + aa, abs(r - rad)); }
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r = length(p);
    float aa = fwidth(r) * 0.75;
    float a = 0.0;
    if (vKind < 0.5) {
      a = disc(r, 0.62, aa);
    } else if (vKind < 1.5) {
      a = ring(r, 0.6, 0.26, aa);
    } else if (vKind < 2.5) {
      a = disc(r, 0.5, aa);
    } else if (vKind < 3.5) {
      // アプリの走っている印と同じ弧（台は置かない）
      float ang = atan(-p.y, p.x);
      float len = uHead - uTail;
      float d = mod(ang - uTail, 6.2831853);
      float arc = smoothstep(-0.12, 0.05, d) * (1.0 - smoothstep(len - 0.05, len + 0.12, d));
      a = ring(r, 0.6, 0.14, aa) * arc;
    } else if (vKind < 4.5) {
      // 承認待ち: ◆
      float dm = abs(p.x) + abs(p.y);
      float daa = fwidth(dm) * 0.75;
      a = 1.0 - smoothstep(0.62 - daa, 0.62 + daa, dm);
    } else {
      a = disc(r, 0.5, aa) * (1.0 - smoothstep(0.0, 0.4, vAge));
    }
    a *= vAlpha * (1.0 - vFog * 0.8);
    if (a < 0.01) discard;
    gl_FragColor = vec4(mix(vColor, uBg, vFog * 0.7), a);
  }
`;

// ---- ここから暗いテーマだけの層 ----
const glslSRGB = /* glsl */ `
  vec3 toSRGB(vec3 c) {
    c = max(c, 0.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  }
  float vig(vec2 uv, float amt) { vec2 c = uv - 0.5; return mix(1.0, smoothstep(0.95, 0.25, length(c * vec2(1.0, 1.25))), amt); }
`;

// 星（星団・遠い星・札の付いた葉の光）。光は線形で足す。
// 画面の値（sRGB）にそのまま足すと、淡い裾が重なった所が白く霞むので、下の星雲の値（tNeb）を線形に戻して足し、画面の値に直した差だけを足す
const starVert = /* glsl */ `
  attribute float size;
  attribute float birth;
  attribute float spike;
  attribute float phase;
  attribute vec3 color;
  uniform float uTime, uPR, uScale, uTw, uMinPx;
  varying vec3 vColor;
  varying float vSpike, vB, vPx;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float age = uTime - birth;
    float g = smoothstep(0.0, 0.9, age);
    float px = max(size * uPR * uScale / -mv.z, uMinPx * uPR);
    gl_PointSize = px * (0.6 + 0.4 * g);
    gl_Position = projectionMatrix * mv;
    float tw = 1.0 + uTw * 0.28 * sin(uTime * (0.9 + phase * 1.7) + phase * 40.0);
    vColor = color; vSpike = spike; vB = g * tw; vPx = px;
  }
`;
const starFrag = /* glsl */ `
  uniform float uCore, uHalo, uMix, uVig;
  uniform vec2 uRes;
  uniform sampler2D tNeb;
  varying vec3 vColor;
  varying float vSpike, vB, vPx;
  ${glslSRGB}
  vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;
    // 芯の大きさは画素で揃える（大きな点でも芯は 1〜2px）
    float k = vPx * vPx * 0.25 / max(uCore * uCore, 0.5);
    float core = exp(-r2 * k);
    float halo = exp(-r2 * 7.0) * uHalo;
    // 回折の十字（少し傾ける）
    float c = 0.9848, s = 0.1736;
    vec2 q = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
    float w = 1.6 / max(vPx, 1.0);
    float fall = pow(max(1.0 - sqrt(r2), 0.0), 1.6);
    float spikes = vSpike * (exp(-abs(q.x) / w) + exp(-abs(q.y) / w)) * fall;
    float v = (core + halo + spikes * 0.8) * vB;
    vec2 uv = gl_FragCoord.xy / uRes;
    vec3 base = texture2D(tNeb, uv).rgb;
    vec3 col = max(toSRGB(toLinear(base) + vColor * v) - base, 0.0) * vig(uv, uVig) * uMix;
    if (max(col.r, max(col.g, col.b)) < 0.002) discard;
    // 色は足す。不透明度は色の一番強い成分（溶かしている途中でも、重ねた結果が乗算済みの値として崩れない）
    gl_FragColor = vec4(col, max(col.r, max(col.g, col.b)));
  }
`;

// 画面いっぱいの板（星雲と、それを重ねる板で使う）
const quadVert = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

// 反射星雲。筋は回した座標を伸ばした fbm、濃さは星団と葉の近くに寄せる。背景の色と合わせ、画面の値で書き出す
const nebFrag = /* glsl */ `
  uniform float uTime, uAspect, uAmt, uRotY, uRotX, uVig;
  uniform vec3 uA[6];
  uniform vec3 uC0, uC1, uC2, uBgLin;
  varying vec2 vUv;
  ${glslSRGB}
  float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0, a = 0.5;
    mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
    for (int i = 0; i < 5; i++) { v += a * noise(p); p = m * p; a *= 0.5; }
    return v;
  }
  void main() {
    vec2 q = (vUv - 0.5) * vec2(uAspect, 1.0);
    // 濃さ: 星団の中心（uA[0]）を広く、葉の近くを狭く
    float dens = 0.0;
    for (int i = 0; i < 6; i++) {
      vec2 a = (uA[i].xy - 0.5) * vec2(uAspect, 1.0);
      vec2 d = q - a;
      float sig = i == 0 ? 0.5 : 0.17;
      dens += uA[i].z * exp(-dot(d, d) / (sig * sig));
    }
    // 筋（メローペ星雲のような流れ）。回転に合わせてゆっくり流す
    vec2 n = q + vec2(uRotY * 0.32, uRotX * 0.25);
    float ang = -0.62;
    mat2 R = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
    vec2 s = R * n;
    vec2 w = vec2(fbm(s * 2.1 + vec2(0.0, uTime * 0.012)), fbm(s * 2.1 + vec2(7.3, -uTime * 0.009)));
    float f = fbm(vec2(s.x * 1.3, s.y * 5.2) + w * 1.7);
    float f2 = fbm(s * 3.4 + w * 2.2 + 3.1);
    float wisp = smoothstep(0.32, 0.86, f) * (0.55 + 0.9 * f2);
    float neb = clamp(dens, 0.0, 1.6) * wisp * uAmt;
    vec3 col = mix(uC0, uC1, smoothstep(0.35, 0.8, f2));
    col = mix(col, uC2, smoothstep(0.55, 0.95, f) * 0.35);
    // 周辺減光は星雲の光だけに掛ける（背景はページの --bg のままにして、空の端に継ぎ目を作らない）
    vec3 bg = toSRGB(uBgLin);
    gl_FragColor = vec4(bg + (toSRGB(uBgLin + col * neb) - bg) * vig(vUv, uVig), 1.0);
  }
`;

// 星雲を画面へ重ねる板。粒子を足し、uMix の濃さで重ねる（乗算済みの値で書く）
const compFrag = /* glsl */ `
  uniform sampler2D tNeb;
  uniform float uMix, uTime, uGrain;
  varying vec2 vUv;
  float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  void main() {
    vec3 col = texture2D(tNeb, vUv).rgb;
    col += (hash(gl_FragCoord.xy + fract(uTime * 7.0) * vec2(91.7, 37.1)) - 0.5) * uGrain;
    gl_FragColor = vec4(clamp(col, 0.0, 1.0) * uMix, uMix);
  }
`;

// docs/design-system.md §6 の弧。先端も尾も戻らない
const theta = (t) => Math.PI * (t - (0.6 * 2.4 / (2 * Math.PI)) * Math.cos((2 * Math.PI * t) / 2.4) - (0.3 * 1.7 / (2 * Math.PI)) * Math.cos((2 * Math.PI * t) / 1.7 + 1.1));

export function initSky({ canvas, labelsEl, labels, avoid, onSlow }) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const seed = Number(new URLSearchParams(location.search).get('seed')) || 5;
  const rand = rng(seed);
  // 暗いテーマの星は別の乱数で作る（枝の形を明るいテーマと同じに保つ）
  const starRand = rng(seed * 977 + 13);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(C.bg, 12, 24);
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
  const CAM_Z = 17;
  camera.position.set(0, 0, CAM_Z);

  const root = new THREE.Group();
  const tree = new THREE.Group();
  root.add(tree);
  scene.add(root);
  // 遠い星の層（回転の 3 割だけ動き、奥行きの差を出す）
  const far = new THREE.Group();
  scene.add(far);

  const branches = buildTree(rand);

  // 中心と大きさを揃える
  const box = new THREE.Box3();
  branches.forEach((b) => b.pts.forEach((p) => box.expandByPoint(p)));
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const radius = Math.max(size.x, size.y, size.z) / 2;
  tree.position.copy(center).multiplyScalar(-1);

  // 葉（枝の終わり）に状態を振る
  const leaves = branches.map((b) => ({ b, pos: b.pts[b.pts.length - 1], t: b.t0 + b.steps * STEP_T }));
  const order = leaves.slice().sort((x, y) => y.pos.z - x.pos.z);
  const want = ['run', 'run', 'done', 'run', 'done'];
  // 承認待ちは、最初の向きで右側（見出しと重ならない側）の葉
  const sx = (l) => (l.pos.x - center.x) * Math.cos(-0.5) + (l.pos.z - center.z) * Math.sin(-0.5);
  const waitLeaf = leaves.slice().sort((x, y) => sx(y) - sx(x))[1];
  waitLeaf.kind = 'wait';
  order.filter((l) => l !== waitLeaf).forEach((l, i) => (l.kind = want[i] || (i % 3 === 0 ? 'done' : 'msg')));

  // 今いる枝: 実行中のうち手前の葉までの経路
  const currentLeaf = order.find((l) => l.kind === 'run');
  const chain = [];
  for (let b = currentLeaf.b; b; b = b.parent) chain.unshift(b);
  const pathPts = [];
  chain.forEach((b, i) => {
    const next = chain[i + 1];
    const end = next ? next.forkAt : b.pts.length - 1;
    for (let k = i === 0 ? 0 : 1; k <= end; k++) pathPts.push(b.pts[k]);
  });

  const lineMats = [];
  const mkMat = (color, width, opacity) => {
    const m = new LineMaterial({ color, linewidth: width, transparent: true, opacity, worldUnits: false });
    m.fog = true;
    m.depthWrite = false;
    lineMats.push(m);
    return m;
  };
  const baseMat = mkMat(C.line, 1.6, 1);
  const trunkMat = mkMat(C.node, 1.6, 0.9);
  const curMat = mkMat(C.current, 3, 1);
  // 線の色と濃さ: [材質, 明るいテーマの色, 濃さ, 暗いテーマの色, 濃さ]。線の材質は 16 進の見え方で出すので、色は普通に作る
  const lineTheme = [
    [baseMat, C.line, 1, new THREE.Color(D.line), 0.55],
    [trunkMat, C.node, 0.9, new THREE.Color(D.trunk), 0.7],
    [curMat, C.current, 1, new THREE.Color(D.current), 1],
  ];

  const lines = [];
  const addLine = (pts, t0, mat, order) => {
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    const per = 6;
    const n = (pts.length - 1) * per;
    const flat = [];
    curve.getSpacedPoints(n).forEach((p) => flat.push(p.x, p.y, p.z));
    const geo = new LineGeometry();
    geo.setPositions(flat);
    const line = new Line2(geo, mat);
    line.renderOrder = order;
    line.frustumCulled = false;
    tree.add(line);
    lines.push({ geo, t0, dur: (pts.length - 1) * STEP_T, segs: n, curve });
  };
  branches.forEach((b) => addLine(b.pts, b.t0, b.depth === 0 ? trunkMat : baseMat, 1));
  addLine(pathPts, 0.25, curMat, 2);

  // 節
  // 色は役目の名前で渡し、明るいテーマ（C）と暗いテーマ（N）の両方を持たせる
  const pos = [], col = [], col2 = [], sz = [], kd = [], bt = [];
  const push = (p, kind, s, role, birth) => {
    const c = C[role], c2 = N[role];
    pos.push(p.x, p.y, p.z); col.push(c.r, c.g, c.b); col2.push(c2.r, c2.g, c2.b); sz.push(s); kd.push(kind); bt.push(birth);
  };
  branches.forEach((b) => {
    for (let i = 2; i < b.pts.length - 1; i += 2) {
      if (b.forks.includes(i)) continue;
      push(b.pts[i], KIND.msg, 6.5, 'node', b.t0 + i * STEP_T);
    }
    b.forks.forEach((i) => push(b.pts[i], KIND.fork, 10, 'ink', b.t0 + i * STEP_T));
  });
  const leafSpec = {
    run: [KIND.run, 30, 'run'],
    wait: [KIND.wait, 21, 'wait'],
    done: [KIND.done, 12, 'done'],
    msg: [KIND.msg, 7, 'node'],
  };
  leaves.forEach((l) => {
    const [k, s, c] = leafSpec[l.kind];
    push(l.pos, k, s, c, l.t);
  });
  // 最初の発言
  push(branches[0].pts[0], KIND.done, 20, 'ink', 0.2);

  // 伸びている先端の光
  const tipIndex = pos.length / 3;
  lines.forEach(() => push(new THREE.Vector3(), KIND.tip, 9, 'current', 0));

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.Float32BufferAttribute(pos, 3);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('color2', new THREE.Float32BufferAttribute(col2, 3));
  geo.setAttribute('size', new THREE.Float32BufferAttribute(sz, 1));
  geo.setAttribute('kind', new THREE.Float32BufferAttribute(kd, 1));
  const birthAttr = new THREE.Float32BufferAttribute(bt, 1);
  geo.setAttribute('birth', birthAttr);

  const uniforms = {
    uTime: { value: 0 },
    uPR: { value: 1 },
    uScale: { value: CAM_Z },
    uFogNear: { value: 13 },
    uFogFar: { value: 23 },
    uBg: { value: C.bg.clone() },
    uHead: { value: 0 },
    uTail: { value: 0 },
    uMix: { value: 0 },
  };
  const pmat = new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: frag, uniforms, transparent: true, depthWrite: false });
  const points = new THREE.Points(geo, pmat);
  points.renderOrder = 3;
  points.frustumCulled = false;
  tree.add(points);

  // ---- 暗いテーマの夜空（明るいテーマでは描かない） ----
  // 星は色を足す。不透明度は「上の値 + 下の値 ×（1 − 上の値）」で重ね、乗算済みの値を保つ
  const starBlend = {
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  };
  // 星雲は描く画素の半分の板に描き（nebRT）、枝の奥へ重ねる。星もこの板を読んで重ね方を決める
  const nebRT = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  const starMats = [];
  const mkStarMat = (core, halo, minPx) => {
    const m = new THREE.ShaderMaterial({
      vertexShader: starVert, fragmentShader: starFrag, transparent: true, depthWrite: false, depthTest: false, ...starBlend,
      uniforms: {
        uTime: { value: 0 }, uPR: { value: 1 }, uScale: { value: CAM_Z }, uTw: { value: 1 }, uMinPx: { value: minPx },
        uCore: { value: core }, uHalo: { value: halo }, uMix: { value: 0 }, uVig: { value: 0.55 }, uRes: { value: new THREE.Vector2(1, 1) },
        tNeb: { value: nebRT.texture },
      },
    });
    starMats.push(m);
    return m;
  };
  const night = [];
  const mkStars = (n, fill, mat, parent, ord) => {
    const P = new Float32Array(n * 3), S = new Float32Array(n), B = new Float32Array(n), K = new Float32Array(n), F = new Float32Array(n), Cl = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) fill(i, P, S, B, K, F, Cl);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(P, 3));
    g.setAttribute('size', new THREE.BufferAttribute(S, 1));
    g.setAttribute('birth', new THREE.BufferAttribute(B, 1));
    g.setAttribute('spike', new THREE.BufferAttribute(K, 1));
    g.setAttribute('phase', new THREE.BufferAttribute(F, 1));
    g.setAttribute('color', new THREE.BufferAttribute(Cl, 3));
    const pts = new THREE.Points(g, mat);
    pts.renderOrder = ord;
    pts.frustumCulled = false;
    parent.add(pts);
    night.push(pts);
    return pts;
  };
  const setCol = (Cl, i, c) => { Cl[i * 3] = c.r; Cl[i * 3 + 1] = c.g; Cl[i * 3 + 2] = c.b; };
  const starCols = D.star.map((h) => new THREE.Color(h));

  // 星団（Plummer 分布。中心が濃く、外へ薄くなる）。明るい 7 つは十字の光を持つ。乱数の並びは試作と同じ（星団 → 遠い星）
  const plummerA = radius * 0.42;
  mkStars(240, (i, P, S, B, K, F, Cl) => {
    let r;
    do { r = plummerA / Math.sqrt(Math.pow(starRand() * 0.98 + 0.01, -2 / 3) - 1); } while (r > radius * 2.1);
    const u = starRand() * 2 - 1, ph = starRand() * Math.PI * 2, sq = Math.sqrt(1 - u * u);
    P[i * 3] = center.x + r * sq * Math.cos(ph);
    P[i * 3 + 1] = center.y + r * u * 0.85;
    P[i * 3 + 2] = center.z + r * sq * Math.sin(ph) * 0.9;
    const bright = i < 7;
    S[i] = bright ? 54 + starRand() * 26 : 5 + Math.pow(starRand(), 3) * 16;
    K[i] = bright ? 1 : (S[i] > 15 ? 0.35 : 0);
    B[i] = 0.35 + (r / (radius * 2.1)) * 1.4 + starRand() * 0.5;
    F[i] = starRand();
    setCol(Cl, i, starCols[Math.floor(starRand() * 4)]);
  }, mkStarMat(1.3, 0.22, 1), tree, -1);

  // 遠い星（4200）。星団より先に描く
  const fieldCol = new THREE.Color(D.field);
  mkStars(4200, (i, P, S, B, K, F, Cl) => {
    const r = 24 + starRand() * 40;
    const u = starRand() * 2 - 1, ph = starRand() * Math.PI * 2, sq = Math.sqrt(1 - u * u);
    P[i * 3] = r * sq * Math.cos(ph);
    P[i * 3 + 1] = r * u;
    P[i * 3 + 2] = r * sq * Math.sin(ph) - 12;
    S[i] = 2.2 + Math.pow(starRand(), 5) * 14;
    K[i] = S[i] > 11 ? 0.25 : 0;
    B[i] = starRand() * 0.8;
    F[i] = starRand();
    starRand(); // 試作と同じ並びにする（遠い星の色は 1 色なので使わない）
    setCol(Cl, i, fieldCol);
  }, mkStarMat(1.0, 0.12, 1.1), far, -2);

  // 札の付いた葉と最初の発言に強い光
  const haloLeaves = [];
  ['wait', 'run', 'done'].forEach((k) => {
    const l = k === 'wait' ? waitLeaf : order.find((x) => x.kind === k && !haloLeaves.includes(x));
    if (l) haloLeaves.push(l);
  });
  order.filter((l) => l.kind === 'run' && !haloLeaves.includes(l)).slice(0, 1).forEach((l) => haloLeaves.push(l));
  const haloSpots = haloLeaves.map((l) => ({ p: l.pos, kind: l.kind, t: l.t, s: l.kind === 'wait' ? 150 : l.kind === 'run' ? 130 : 96 }));
  haloSpots.push({ p: branches[0].pts[0], kind: 'root', t: 0.2, s: 110 });
  mkStars(haloSpots.length, (i, P, S, B, K, F, Cl) => {
    const h = haloSpots[i];
    P[i * 3] = h.p.x; P[i * 3 + 1] = h.p.y; P[i * 3 + 2] = h.p.z;
    S[i] = h.s; B[i] = h.t; K[i] = h.kind === 'done' ? 0.4 : 0.8; F[i] = i / 7;
    setCol(Cl, i, new THREE.Color(D.halo[h.kind] || D.halo.run));
  }, mkStarMat(1.3, 0.4, 1), tree, 4);

  // 星雲
  const nebU = {
    uTime: { value: 0 }, uAspect: { value: 1 }, uAmt: { value: 0.85 }, uRotY: { value: 0 }, uRotX: { value: 0 }, uVig: { value: 0.55 },
    uA: { value: Array.from({ length: 6 }, () => new THREE.Vector3()) },
    uC0: { value: new THREE.Color(D.neb[0]) }, uC1: { value: new THREE.Color(D.neb[1]) }, uC2: { value: new THREE.Color(D.neb[2]) },
    uBgLin: { value: new THREE.Color('#0d0e13') },
  };
  const nebScene = new THREE.Scene();
  const nebQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    vertexShader: quadVert, fragmentShader: nebFrag, uniforms: nebU, blending: THREE.NoBlending, depthTest: false, depthWrite: false,
  }));
  nebQuad.frustumCulled = false;
  nebScene.add(nebQuad);
  const compU = { tNeb: { value: nebRT.texture }, uMix: { value: 0 }, uTime: { value: 0 }, uGrain: { value: 0.035 } };
  const comp = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    vertexShader: quadVert, fragmentShader: compFrag, uniforms: compU, transparent: true, blending: THREE.NoBlending, depthTest: false, depthWrite: false,
  }));
  comp.frustumCulled = false;
  comp.renderOrder = -3;
  scene.add(comp);
  night.push(comp);
  // 星雲の濃さの中心: 星団の中心と、光を持つ葉（最大 5 つ）
  const nebAnchors = [{ p: center, w: 0.55 }, ...haloSpots.slice(0, 5).map((h) => ({ p: h.p, w: h.kind === 'wait' ? 0.75 : 0.55 }))];

  // ラベル: 葉に会話のタイトル。一度に 1 つずつ
  const labeled = [];
  const used = new Set();
  labels.forEach((spec) => {
    const l = order.find((x) => x.kind === spec.kind && !used.has(x));
    if (!l) return;
    used.add(l);
    const el = document.createElement('div');
    el.className = `sky-label is-${l.kind}`;
    // 暗いテーマで色が替わるロゴは 2 枚置き、.lg-l / .lg-d（styles.css）でテーマに合う方を出す
    const logo = spec.logoDark
      ? `<img class="lg-l" src="${spec.logo}" alt="" width="14" height="14"><img class="lg-d" src="${spec.logoDark}" alt="" width="14" height="14">`
      : `<img src="${spec.logo}" alt="" width="14" height="14">`;
    el.innerHTML = `${logo}<span class="t">${spec.title}</span><span class="s">${spec.status}</span>`;
    labelsEl.appendChild(el);
    labeled.push({ el, l, o: 0, x: 0, y: 0, ok: true });
  });
  const grown = Math.max(...leaves.map((l) => l.t)) + 0.3;
  const HOLD = 3.6;
  let active = 0, since = grown;

  // 大きさと配置
  let W = 1, H = 1, fitScale = 1, avoidRect = null;
  const resize = () => {
    const r = canvas.getBoundingClientRect();
    W = r.width; H = r.height;
    let pr = Math.min(devicePixelRatio, 2);
    if (W * H * pr * pr > 4.2e6) pr = Math.max(1, Math.sqrt(4.2e6 / (W * H)));
    renderer.setPixelRatio(pr);
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    uniforms.uPR.value = renderer.getPixelRatio();
    lineMats.forEach((m) => m.resolution.set(W * renderer.getPixelRatio(), H * renderer.getPixelRatio()));
    // 夜空の層: 星の大きさと周辺減光は描く画素で、星雲の板はその半分
    const db = renderer.getDrawingBufferSize(new THREE.Vector2());
    // 狭い画面では木が小さくなるので、星の光も少し小さくする（1000px を基準に最小 0.75 倍。重なって白く霞むのを抑え、塗る画素も減る）
    const starScale = CAM_Z * THREE.MathUtils.clamp(W / 1000, 0.75, 1);
    starMats.forEach((m) => { m.uniforms.uPR.value = renderer.getPixelRatio(); m.uniforms.uRes.value.copy(db); m.uniforms.uScale.value = starScale; });
    nebRT.setSize(Math.max(1, Math.round(db.x * NEB_RES)), Math.max(1, Math.round(db.y * NEB_RES)));
    nebU.uAspect.value = W / H;
    // 広い画面では線も太らせる（1440px を基準に最大 1.4 倍）
    const lw = THREE.MathUtils.clamp(W / 1440, 1, 1.4);
    baseMat.linewidth = 1.6 * lw; trunkMat.linewidth = 1.6 * lw; curMat.linewidth = 3 * lw;
    const halfH = Math.tan(THREE.MathUtils.degToRad(15)) * CAM_Z;
    const halfW = halfH * camera.aspect;
    const wide = camera.aspect > 1.15;
    const target = wide ? Math.min(halfH * 1.02, halfW * 0.56 * Math.min(1, 1440 / W)) : Math.min(halfW * 0.78, halfH * 0.3);
    fitScale = target / radius;
    root.scale.setScalar(fitScale);
    // 横は本文の枠（最大 1440px）の右寄りに置く
    const box = Math.min(W, 1440);
    const cx = (W - box) / 2 + box * 0.66;
    root.position.set(wide ? ((cx / W) * 2 - 1) * halfW : 0, wide ? 0 : halfH * 0.44, 0);
    avoidRect = avoid ? avoid.getBoundingClientRect() : null;
    const cr = canvas.getBoundingClientRect();
    if (avoidRect) avoidRect = { l: avoidRect.left - cr.left, t: avoidRect.top - cr.top, r: avoidRect.right - cr.left, b: avoidRect.bottom - cr.top };
  };
  resize();
  // 大きさを替えると絵が消えるので描き直す（動きを減らす設定では、ここで描かないと空のままになる）
  new ResizeObserver(() => { resize(); loop(); }).observe(canvas);

  const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  addEventListener('pointermove', (e) => {
    pointer.tx = (e.clientX / innerWidth) * 2 - 1;
    pointer.ty = (e.clientY / innerHeight) * 2 - 1;
  }, { passive: true });

  let visible = true;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) loop(); }).observe(canvas);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loop(); });

  const clock = new THREE.Clock();
  let time = reduce ? 60 : 0;
  let running = false;
  let degraded = false;
  let perfDone = reduce;
  let perfFrom = 0;
  let perfFrames = 0;
  let perfReadyAt = performance.now() + PERF_SKIP_MS;
  const degrade = () => {
    if (degraded) return;
    degraded = true;
    nebRT.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    onSlow?.();
  };
  const v = new THREE.Vector3();
  const tipPos = geo.attributes.position;

  // ---- 色のテーマ。mix は 0 = 明るい、1 = 暗い。<html data-theme> が替わったら FADE_MS かけて溶かす ----
  const html = document.documentElement;
  const isDark = () => html.dataset.theme === 'dark';
  // 背景の色: 霧（線の材質が 16 進の見え方に直す）と、節が溶け込む色（節は値をそのまま出すので、明るいテーマは今までどおり線形の値）
  const fogL = new THREE.Color(), fogD = new THREE.Color(), bgL = new THREE.Color(), bgD = new THREE.Color();
  const setBg = (dark, hex) => {
    if (dark) { fogD.set(hex); bgD.setStyle(hex, THREE.LinearSRGBColorSpace); nebU.uBgLin.value.set(hex); }
    else { fogL.set(hex); bgL.set(hex); }
  };
  setBg(false, '#f5f6fa');
  setBg(true, '#0d0e13');
  // 今のテーマの --bg をページから読む（16 進で無ければ決めてある値のまま）
  const readBg = () => {
    const hex = getComputedStyle(html).getPropertyValue('--bg').trim();
    if (/^#([0-9a-f]{3}){1,2}$/i.test(hex)) setBg(isDark(), hex);
  };
  readBg();
  let mix = isDark() ? 1 : 0, mixFrom = mix, mixTo = mix, fadeAt = 0;
  const applyMix = () => {
    const m = mix;
    // 明るいテーマ（m = 0）では夜空の層を描かない。下の値も m = 0 のときは明るいテーマの値そのもの
    night.forEach((o) => (o.visible = m > 0));
    uniforms.uMix.value = m;
    uniforms.uBg.value.copy(bgL).lerp(bgD, m);
    scene.fog.color.copy(fogL).lerp(fogD, m);
    // 暗いテーマでは線の霧を遠くへ（星雲の上で奥の線が黒く沈まないように）
    scene.fog.near = 12 + 4 * m;
    scene.fog.far = 24 + 36 * m;
    lineTheme.forEach(([mat, cl, ol, cd, od]) => { mat.color.copy(cl).lerp(cd, m); mat.opacity = ol + (od - ol) * m; });
    starMats.forEach((s) => (s.uniforms.uMix.value = m));
    compU.uMix.value = m;
  };
  applyMix();
  new MutationObserver(() => {
    readBg();
    const to = isDark() ? 1 : 0;
    if (to !== mixTo) {
      mixFrom = mix; mixTo = to; fadeAt = performance.now();
      if (to === 1) perfReadyAt = performance.now() + PERF_SKIP_MS;
    }
    if (mix === mixTo) applyMix(); // 戻した直後など、溶かさずに済むときも背景の色は替える
    loop();
  }).observe(html, { attributes: true, attributeFilter: ['data-theme'] });

  function frame() {
    const dt = Math.min(clock.getDelta(), 0.05);
    if (!reduce) time += dt;
    // テーマを溶かす（時計ではなく実時間。動きを減らす設定でも、色は一瞬で替えずに溶かす）
    if (mix !== mixTo) {
      const k = Math.min((performance.now() - fadeAt) / FADE_MS, 1);
      mix = k >= 1 ? mixTo : mixFrom + (mixTo - mixFrom) * k * k * (3 - 2 * k);
      applyMix();
    }
    uniforms.uTime.value = time;
    const head = theta(time);
    uniforms.uHead.value = head % (Math.PI * 2);
    uniforms.uTail.value = uniforms.uHead.value - (head - Math.min(theta(time - 0.65), head - 0.42));

    // 枝を伸ばす
    lines.forEach((ln, i) => {
      const f = THREE.MathUtils.clamp((time - ln.t0) / ln.dur, 0, 1);
      ln.geo.instanceCount = Math.max(0, Math.floor(f * ln.segs));
      const ti = tipIndex + i;
      if (f > 0 && f < 1) {
        ln.curve.getPointAt(f, v);
        tipPos.setXYZ(ti, v.x, v.y, v.z);
        birthAttr.setX(ti, time);
      }
    });
    tipPos.needsUpdate = true;
    birthAttr.needsUpdate = true;

    pointer.x += (pointer.tx - pointer.x) * 0.04;
    pointer.y += (pointer.ty - pointer.y) * 0.04;
    const sp = Math.min(scrollY / innerHeight, 1.5);
    root.rotation.y = -0.5 + (reduce ? 0 : time * 0.045) + pointer.x * 0.22 + sp * 0.6;
    root.rotation.x = 0.08 + pointer.y * 0.1 - sp * 0.15;

    // 夜空の層（暗いテーマか、溶かしている途中だけ）
    if (mix > 0) {
      far.rotation.y = root.rotation.y * 0.3;
      far.rotation.x = root.rotation.x * 0.3;
      // 動きを減らす設定では、瞬きを止め、星雲の流れと粒子も一枚の絵に止める
      starMats.forEach((s) => { s.uniforms.uTime.value = time; s.uniforms.uTw.value = reduce ? 0 : 1; });
      compU.uTime.value = reduce ? 0 : time;
      nebU.uTime.value = reduce ? 0 : time;
      nebU.uRotY.value = root.rotation.y;
      nebU.uRotX.value = root.rotation.x;
      // 星雲の濃さの中心を、星団と葉の画面の位置へ
      root.updateMatrixWorld();
      camera.updateMatrixWorld();
      const grow = THREE.MathUtils.smoothstep(time, 0.2, grown + 0.6);
      nebAnchors.forEach((a, i) => {
        v.copy(a.p).applyMatrix4(tree.matrixWorld).project(camera);
        nebU.uA.value[i].set(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5, a.w * (i === 0 ? 1 : grow));
      });
      renderer.setRenderTarget(nebRT);
      renderer.render(nebScene, camera);
      renderer.setRenderTarget(null);
    }

    renderer.render(scene, camera);

    // ラベル
    root.updateMatrixWorld();
    // 枝の上の点を画面へ写す。ラベルの字に枝が刺さる置き方を避けるため
    const pts = [];
    branches.forEach((b) => b.pts.forEach((q, i) => {
      v.copy(q).applyMatrix4(tree.matrixWorld).project(camera);
      pts.push({ b, i, x: (v.x * 0.5 + 0.5) * W, y: (-v.y * 0.5 + 0.5) * H });
    }));
    const crossed = (l, x0, y, w) => pts.some((q) => !(q.b === l.b && q.i >= l.b.pts.length - 3) && q.x > x0 - 6 && q.x < x0 + w + 6 && Math.abs(q.y - y) < 14);
    labeled.forEach((it) => {
      const { el, l } = it;
      v.copy(l.pos).applyMatrix4(tree.matrixWorld);
      const depth = v.clone().applyMatrix4(camera.matrixWorldInverse).z;
      v.project(camera);
      const x = (v.x * 0.5 + 0.5) * W;
      const y = (-v.y * 0.5 + 0.5) * H;
      const w = el.offsetWidth || 180;
      // 右に置けなければ左。どちらも枝が刺さるなら、今回は出さない
      const right = x + 24 + w <= W - 16 && !crossed(l, x + 24, y, w);
      const left = x - w - 24 >= 8 && !crossed(l, x - w - 24, y, w);
      const flip = !right && left;
      it.x = Math.max(-8, flip ? x - w - 48 : x);
      it.y = y;
      const blocked = !right && !left;
      const fog = THREE.MathUtils.smoothstep(-depth, 15.5, 21);
      const a = avoidRect;
      const hit = a && it.x + 24 < a.r + 12 && it.x + 24 + w > a.l && y > a.t - 16 && y < a.b + 16;
      it.ok = !hit && !blocked && fog < 0.6 && x > 0 && x < W && y > 60 && y < H - 20;
      it.fog = fog;
    });
    if (time > grown) {
      const cur = labeled[active];
      if ((!reduce && time - since > HOLD) || !cur.ok) {
        for (let k = 1; k <= labeled.length; k++) {
          const n = (active + k) % labeled.length;
          if (labeled[n].ok) { active = n; break; }
        }
        since = time;
      }
    }
    labeled.forEach((it, i) => {
      const on = time > grown && i === active && it.ok;
      it.o += ((on ? 1 - it.fog : 0) - it.o) * (reduce ? 1 : 0.08);
      it.el.style.opacity = it.o.toFixed(3);
      it.el.style.transform = `translate3d(${it.x.toFixed(1)}px, ${it.y.toFixed(1)}px, 0)`;
    });

    if (!perfDone) {
      const now = performance.now();
      if (mixTo !== 1) {
        perfFrom = 0;
        perfFrames = 0;
      } else {
        if (!perfFrom && now >= perfReadyAt) perfFrom = now;
        if (perfFrom) {
          perfFrames++;
          const span = now - perfFrom;
          if (span >= PERF_SAMPLE_MS) {
            perfDone = true;
            if ((perfFrames * 1000) / span < PERF_MIN_FPS) degrade();
          }
        }
      }
    }
  }

  function loop() {
    if (running || degraded) return;
    running = true;
    clock.getDelta();
    const tick = () => {
      if (!visible || document.hidden || degraded) { running = false; return; }
      frame();
      // 動きを減らす設定では一枚だけ描く（テーマを溶かしている間は描き続ける）
      if (degraded || (reduce && mix === mixTo)) { running = false; return; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  loop();
}
