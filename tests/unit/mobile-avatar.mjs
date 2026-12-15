// スマホの殻（mobile/www）の Plus のプロフィール画像: 切り抜きの計算と失敗の種類がデスクトップ（web/plus-avatar.mjs）と同じ・
// 顔の画像の重ね方（画像の口が無い Plus・画像なし・読めないときは 1 字のまま）・変える・Google の写真・削除の流れ。
// 殻は古い形の script で web/ を import できないので、mobile/www/avatar.js に写した計算がずれていないことをここで縛る。
import { mobilePage } from '../lib/mobile-page.mjs';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  AVATAR_MASK_INSET, AVATAR_MAX_BYTES, AVATAR_PAN_LIMIT, AVATAR_SIZE, AVATAR_ZOOM, avatarFailure, clampPan, clampZoom, cropRect, previewRect,
} from '../../web/plus-avatar.mjs';

export const name = 'mobile-avatar';
export const title = 'スマホの殻のプロフィール画像: デスクトップと同じ切り抜き・顔の重ね方・変える・Google の写真・削除';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const AVATAR = read('mobile/www/avatar.js');
const APP = read('mobile/www/app.js');
const MOTION = read('mobile/www/motion.js');

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function element(tag = 'div') {
  const listeners = new Map();
  const el = {
    tagName: tag.toUpperCase(), children: [], style: {}, dataset: {}, value: '', attrs: {},
    classList: { add() {}, remove() {}, toggle() {} },
    hidden: false, textContent: '', innerHTML: '', disabled: false,
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    remove() {},
    setAttribute(k, v) { this.attrs[k] = v; }, focus() {},
    addEventListener(ev, fn) { (listeners.get(ev) ?? listeners.set(ev, []).get(ev)).push(fn); },
    dispatch(ev, event = {}) { for (const fn of listeners.get(ev) ?? []) fn({ currentTarget: el, preventDefault() {}, ...event }); },
    click() { this.onclick?.({ currentTarget: el }); },
    querySelector() { return null; }, closest() { return null; },
    getBoundingClientRect: () => ({ width: 320 }),
  };
  if (tag === 'canvas') {
    el.draws = [];
    el.getContext = () => ({
      clearRect() {}, save() {}, restore() {}, beginPath() {}, rect() {}, arc() {}, fill() {},
      drawImage: (...args) => { el.draws.push(args); },
    });
    el.toBlob = (done, type, quality) => {
      el.blobs = [...(el.blobs ?? []), [type, quality]];
      done({ type, size: 2000, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer });
    };
  }
  return el;
}

function loadAvatar(extra = {}) {
  const window = {};
  vm.runInNewContext(AVATAR, { window, document: { createElement: element }, btoa, ...extra });
  return window.shellAvatar;
}

async function runShell({ state, plus = {} } = {}) {
  const nodes = new Map();
  const document = {
    hidden: false,
    documentElement: element('html'),
    body: element('body'),
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, element(id === 'avatarCanvas' ? 'canvas' : 'div'));
      return nodes.get(id);
    },
    createElement: element,
    addEventListener() {},
    querySelectorAll: () => [],
  };
  const calls = [];
  const plusListeners = [];
  const Remote = {
    boot: async () => ({ status: 'opened' }),
    takePairLink: async () => ({ payload: null }),
    takeOpenPair: async () => ({ open: false }),
    addListener() {},
    info: async () => ({ encrypted: true }),
  };
  const Plus = {
    state: async () => state,
    addListener(ev, fn) { if (ev === 'state') plusListeners.push(fn); },
    avatarImage: async args => { calls.push(['image', args]); return { src: `data:image/webp;base64,V${args.version}` }; },
    avatarSet: async args => { calls.push(['set', args]); return { avatarVersion: 9 }; },
    avatarGoogle: async args => { calls.push(['google', args]); return { avatarVersion: 8 }; },
    avatarDelete: async args => { calls.push(['delete', args]); return { avatarVersion: null }; },
    ...plus,
  };
  const window = {
    shellI18n: { t: key => key, apply() {}, ago: () => '', lang: 'ja' },
    Capacitor: { getPlatform: () => 'android', Plugins: { PleiadRemote: Remote, PleiadPlus: Plus } },
    scrollY: 0, innerWidth: 360, addEventListener() {},
  };
  const sandbox = vm.createContext({
    window, document, console, Date, Map, Promise, WeakMap, btoa,
    createImageBitmap: async () => ({ width: 400, height: 300, close() {} }),
    setTimeout: () => 1, clearTimeout() {},
  });
  vm.runInContext(MOTION, sandbox);
  vm.runInContext(AVATAR, sandbox);
  vm.runInContext(APP, sandbox);
  const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };
  await flush();
  const node = id => document.getElementById(id);
  const img = id => node(id).children.find(c => c && typeof c === 'object' && c.tagName === 'IMG');
  return {
    calls, node, img, flush,
    emitPlus: s => { for (const fn of plusListeners) fn(s); return flush(); },
    click: id => { node(id).click(); return flush(); },
  };
}

export default async function (t) {
  // 1. 写した数と計算がデスクトップと同じ
  const a = loadAvatar();
  t.ok('大きさ・上限・つまみの幅・ずらせる幅・丸の寄せがデスクトップと同じ',
    a.SIZE === AVATAR_SIZE && a.MAX_BYTES === AVATAR_MAX_BYTES && same(a.ZOOM, AVATAR_ZOOM)
      && a.PAN_LIMIT === AVATAR_PAN_LIMIT && a.MASK_INSET === AVATAR_MASK_INSET);
  const images = [{ width: 400, height: 300 }, { width: 300, height: 900 }, { width: 256, height: 256 }, { width: 4032, height: 3024 }];
  const views = [
    { zoom: 1, x: 0, y: 0 }, { zoom: 1.25, x: 0.1, y: -0.2 }, { zoom: 2.5, x: 0.4, y: 0.4 }, { zoom: 3, x: -1, y: 1 },
    { zoom: 0.5, x: 0.05, y: 0.3 }, { zoom: NaN, x: NaN, y: 0.1 },
  ];
  let mismatch = null;
  for (const image of images) {
    for (const view of views) {
      const pairs = [
        ['clampZoom', a.clampZoom(view.zoom), clampZoom(view.zoom)],
        ['clampPan', a.clampPan(view, image, view.zoom), clampPan(view, image, view.zoom)],
        ['clampPan (画像なし)', a.clampPan(view), clampPan(view)],
        ['previewRect', a.previewRect(image, view, 320), previewRect(image, view, 320)],
        ['cropRect', a.cropRect(image, view), cropRect(image, view)],
      ];
      for (const [label, mine, theirs] of pairs) if (!mismatch && !same(mine, theirs)) mismatch = `${label} ${JSON.stringify({ image, view, mine, theirs })}`;
    }
  }
  t.ok('拡大・ずらし・枠の絵・切り抜く所がデスクトップと同じ答えになる', mismatch === null, mismatch ?? '');
  t.ok('HTTP の状態から決める失敗の種類がデスクトップと同じ（届かない 0 は failed）',
    [0, 400, 409, 413, 429, 500, 503].every(status => a.failure(status) === avatarFailure(status).code));

  // 2. 書き出し: WebP を書けない WebView は JPEG へ、100 KB を超えたら品質を下げる
  let tries = [];
  const fake = (sizes, written) => ({
    createElement: () => ({
      getContext: () => ({ drawImage() {} }),
      toBlob: (done, type, quality) => { tries.push([type, quality]); done({ type: written(type), size: sizes.shift() ?? 1 }); },
    }),
  });
  let blob = await loadAvatar({ document: fake([200_000, 150_000, 90_000], type => type) }).encode({ width: 300, height: 300 }, { zoom: 1, x: 0, y: 0 });
  t.ok('WebP で 100 KB を超える間は品質を 0.9 → 0.8 → 0.7 と下げる', blob.type === 'image/webp' && same(tries, [['image/webp', 0.9], ['image/webp', 0.8], ['image/webp', 0.7]]), JSON.stringify(tries));
  tries = [];
  blob = await loadAvatar({ document: fake([], type => (type === 'image/webp' ? 'image/png' : type)) }).encode({ width: 300, height: 300 }, { zoom: 1, x: 0, y: 0 });
  t.ok('WebP を書けない（PNG が返る）ときは JPEG で書く', blob.type === 'image/jpeg' && tries[0][0] === 'image/webp' && tries[1][0] === 'image/jpeg', JSON.stringify(tries));
  const tooLarge = await loadAvatar({ document: fake(Array(8).fill(500_000), type => type) }).encode({ width: 300, height: 300 }, { zoom: 1, x: 0, y: 0 }).then(() => null, e => e);
  t.ok('どの品質でも 100 KB を超えるときは tooLarge', tooLarge?.code === 'tooLarge');

  // 3. 画面の決まり: 選ぶ欄は画像だけ・文言はデスクトップと同じ鍵の並び
  const page = await mobilePage();
  const input = page.window.document.getElementById('avatarFile');
  t.ok('画像を選ぶ欄は画像ファイルだけを受け付ける', input?.type === 'file' && input.accept === 'image/*');
  page.window.close();

  // 4. 画像の口を持たない Plus（avatarVersion が無い）: 1 字のまま・読みに行かない・操作を出さない
  const base = { plus: 'on', login: 'in', status: 'plus', uid: 'u1', email: 'ann@example.com' };
  let r = await runShell({ state: { ...base } });
  r.node('plusAccount').click();
  await r.flush();
  t.ok('画像の口が無い Plus では 1 字のまま・画像を読まない・変える／削除を出さない',
    same(r.node('plusAccount').children, ['A']) && r.calls.length === 0 && r.node('acctImage').hidden === true, JSON.stringify(r.calls));

  // 5. 画像なし（null）: 1 字のまま・変えるは出す・削除は出さない
  r = await runShell({ state: { ...base, avatarVersion: null, googlePhoto: false } });
  await r.click('plusAccount');
  t.ok('画像が無いときは 1 字のまま、「画像を変える」だけ出して削除は出さない',
    !r.img('plusAccount') && r.node('acctImage').hidden === false && r.node('acctImageDelete').hidden === true && r.calls.length === 0);

  // 6. 画像あり: 版ごとに読み、1 字の上に重ねる。新しい版を読む間は前の画像のまま
  let resolveImage;
  r = await runShell({
    state: { ...base, avatarVersion: 3, googlePhoto: true },
    plus: {
      avatarImage: args => (args.version === 4
        ? new Promise(resolve => { resolveImage = () => resolve({ src: 'data:image/webp;base64,V4' }); })
        : Promise.resolve({ src: `data:image/webp;base64,V${args.version}` })),
    },
  });
  t.ok('画像があると版の画像を 1 字の丸の上に重ねる',
    r.node('plusAccount').children[0] === 'A' && r.img('plusAccount')?.src === 'data:image/webp;base64,V3');
  await r.emitPlus({ ...base, avatarVersion: 4, googlePhoto: true });
  t.ok('新しい版を読んでいる間は前の画像のまま', r.img('plusAccount')?.src === 'data:image/webp;base64,V3');
  resolveImage();
  await r.flush();
  t.ok('読み終えたら新しい版に替える', r.img('plusAccount')?.src === 'data:image/webp;base64,V4');
  await r.emitPlus({ ...base, avatarVersion: null, googlePhoto: true });
  t.ok('画像が消えたら（null）1 字に戻す', !r.img('plusAccount') && same(r.node('plusAccount').children, ['A']));

  r = await runShell({ state: { ...base, avatarVersion: 5 }, plus: { avatarImage: async () => ({ src: 'https://example.com/a.png' }) } });
  t.ok('画像でない答え（data:image でない）は使わず 1 字のまま', !r.img('plusAccount'));
  r = await runShell({ state: { ...base, avatarVersion: 5 }, plus: { avatarImage: async () => { throw new Error('x'); } } });
  t.ok('読めないときは 1 字のまま', !r.img('plusAccount') && same(r.node('plusAccount').children, ['A']));

  // 7. 削除: 確かめ → 送る → 1 字へ。失敗は確かめの中に出して閉じない
  r = await runShell({ state: { ...base, avatarVersion: 3 } });
  await r.click('plusAccount');
  await r.click('acctImageDelete');
  t.ok('削除を押すと確かめ（画像 → 1 字）を出し、アカウントのシートは隠す',
    r.node('avatarDelete').hidden === false && r.node('acctSheet').hidden === true
      && r.img('avatarDeleteFrom')?.src === 'data:image/webp;base64,V3' && !r.img('avatarDeleteTo'));
  await r.click('avatarDeleteOk');
  t.ok('削除を確かめると uid を付けて消し、1 字に戻してアカウントのシートへ戻る',
    same(r.calls.at(-1), ['delete', { uid: 'u1' }]) && !r.img('plusAccount')
      && r.node('avatarDelete').hidden === true && r.node('acctSheet').hidden === false && r.node('acctImageDelete').hidden === true,
    JSON.stringify(r.calls));

  r = await runShell({ state: { ...base, avatarVersion: 3 }, plus: { avatarDelete: async () => ({ status: 429 }) } });
  await r.click('plusAccount');
  await r.click('acctImageDelete');
  await r.click('avatarDeleteOk');
  t.ok('削除に失敗したら確かめの中に理由を出し、画像はそのまま',
    r.node('avatarDelete').hidden === false && r.node('avatarDeleteError').textContent === 'avatar.errors.busy'
      && r.img('plusAccount')?.src === 'data:image/webp;base64,V3' && r.node('avatarDeleteOk').disabled === false);

  // 8. Google の写真: Google の写真があるときだけ出す。失敗は知らせ（toast）で
  r = await runShell({ state: { ...base, avatarVersion: null, googlePhoto: false } });
  await r.click('plusAccount');
  await r.click('acctImageChange');
  t.ok('選び方のシートは Google の写真が無ければ「ファイルを選ぶ」だけ',
    r.node('avatarPick').hidden === false && r.node('avatarPickGoogle').hidden === true && r.node('avatarPickFile').hidden === false);
  r = await runShell({ state: { ...base, avatarVersion: null, googlePhoto: true }, plus: { avatarGoogle: async args => { r.calls.push(['google', args]); return { status: 409 }; } } });
  await r.click('plusAccount');
  await r.click('acctImageChange');
  t.ok('Google の写真があれば「Google の写真を使う」も出す', r.node('avatarPickGoogle').hidden === false);
  await r.click('avatarPickGoogle');
  t.ok('Google の写真に失敗したら理由を知らせに出し、アカウントのシートへ戻る',
    same(r.calls.at(-1), ['google', { uid: 'u1' }]) && r.node('toast').textContent === 'avatar.errors.noGooglePhoto'
      && r.node('avatarPick').hidden === true && r.node('acctSheet').hidden === false, JSON.stringify(r.calls));

  // 9. ファイル: 位置合わせ → 保存で 256×256 に切り抜いて base64 で送る
  r = await runShell({ state: { ...base, avatarVersion: null, googlePhoto: false } });
  await r.click('plusAccount');
  await r.click('acctImageChange');
  await r.click('avatarPickFile');
  const file = r.node('avatarFile');
  file.files = [{ name: 'me.jpg' }];
  file.onchange({ currentTarget: file });
  await r.flush();
  t.ok('ファイルを選ぶと位置合わせのシートを出し、つまみはデスクトップと同じ幅',
    r.node('avatarCrop').hidden === false && r.node('avatarZoom').min === '1' && r.node('avatarZoom').max === '2.5'
      && r.node('avatarZoom').value === '1.25' && r.node('avatarCropSave').disabled === false && file.value === '');
  const canvas = r.node('avatarCanvas');
  canvas.dispatch('keydown', { key: 'ArrowRight' });
  canvas.dispatch('pointerdown', { pointerId: 1, clientX: 100, clientY: 100 });
  canvas.dispatch('pointermove', { pointerId: 1, clientX: 132, clientY: 100 });
  canvas.dispatch('pointerup', { pointerId: 1 });
  const view = { zoom: 1.25, ...clampPan({ x: 0.02 + 0.1, y: 0 }, { width: 400, height: 300 }, 1.25) };
  const last = canvas.draws.at(-1);
  const expected = previewRect({ width: 400, height: 300 }, view, 320);
  t.ok('矢印とドラッグで動かした所を描く（デスクトップと同じ計算）',
    Math.abs(last[1] - expected.dx) < 1e-9 && Math.abs(last[2] - expected.dy) < 1e-9, JSON.stringify({ last: last.slice(1), expected }));
  await r.click('avatarCropSave');
  t.ok('保存すると切り抜いた画像を base64 で送り、顔を新しい版にしてアカウントのシートへ戻る',
    r.calls.some(c => c[0] === 'set' && same(c[1], { uid: 'u1', image: 'AQID' }))
      && r.node('avatarCrop').hidden === true && r.node('acctSheet').hidden === false
      && r.img('plusAccount')?.src === 'data:image/webp;base64,V9', JSON.stringify(r.calls));

  r = await runShell({ state: { ...base, avatarVersion: null }, plus: { avatarSet: async () => ({ status: 413 }) } });
  await r.click('plusAccount');
  await r.click('acctImageChange');
  await r.click('avatarPickFile');
  r.node('avatarFile').files = [{}];
  r.node('avatarFile').onchange({ currentTarget: r.node('avatarFile') });
  await r.flush();
  await r.click('avatarCropSave');
  t.ok('保存に失敗したら位置合わせの中に理由を出し、閉じない',
    r.node('avatarCrop').hidden === false && r.node('avatarCropError').textContent === 'avatar.errors.tooLarge' && r.node('avatarCropSave').disabled === false);

  // 10. アカウントが変わったら開いている画像のシートを閉じる
  await r.emitPlus({ ...base, uid: 'u2', avatarVersion: null });
  t.ok('別のアカウントに変わると位置合わせのシートを閉じる', r.node('avatarCrop').hidden === true);
}
