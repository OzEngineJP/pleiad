// PC の窓の描画（web/window-frame.mjs）・窓の中の案内（web/window-notice.mjs）・脇の行と PC の一覧（web/plus-host-rows.mjs）。
// 窓の状態は web/window-model.mjs。ここは、その状態が画面になること（帯・ボタン・ドラッグ・膜・狭い画面のシート）を jsdom で確かめる。
import { createWindowModel } from '../../web/window-model.mjs';
import { createWindowLayer } from '../../web/window-frame.mjs';
import { paintWindowNotice, windowView } from '../../web/window-notice.mjs';
import { createHostRows, hostSub } from '../../web/plus-host-rows.mjs';
import { makeEnv } from '../lib/window-env.mjs';

export const name = 'window-frame';
export const title = 'PC の窓の描画（帯・最小化・最大化・ドラッグ・膜・狭い画面のシート）と窓の案内・脇の行・PC の一覧';

const t = (key, params) => (params ? `${key}${JSON.stringify(params)}` : key);

export default async function (test) {
  const env = makeEnv();
  try {
    layer(test, env);
    resizing(test, env);
    narrowLayer(test, env);
    notice(test, env);
    rows(test, env);
  } finally {
    env.restore();
  }
}

function setup(env, { narrow = () => false, onClose, onFocus } = {}) {
  const root = env.document.createElement('div');
  env.document.body.append(root);
  const model = createWindowModel({ bounds: () => ({ w: 1280, h: 800 }) });
  const layer = createWindowLayer({ model, root, narrow, onClose, onFocus, t });
  const win = id => root.querySelector(`.win[data-host="${id}"]`);
  return { root, model, layer, win };
}

function layer(test, env) {
  const closed = [], focused = [];
  const { root, model, layer, win } = setup(env, { onClose: id => closed.push(id), onFocus: id => focused.push(id) });
  test.ok('窓が無いうちは、面は何も持たない（data-open が無い）', !root.hasAttribute('data-open') && root.querySelectorAll('.win').length === 0);

  model.open('a', { label: 'Studio Mac' });
  model.open('b', { label: 'Desk PC' });
  test.ok('窓を開くと、帯に ⇄ とホスト名・最小化・最大化・閉じるが出る',
    root.hasAttribute('data-open') && win('a').querySelector('.win-bar .host').textContent === 'Studio Mac'
    && win('a').querySelector('.win-bar svg.s') && ['min', 'max', 'close'].every(kind => win('a').querySelector(`.wbtn[data-w="${kind}"]`)));
  test.ok('窓の中身の面（.win-body）と、前に出ていない窓の膜（.win-shield）と、右下の隅（.win-grip）がある',
    win('a').querySelector('.win-body .win-shield') && win('a').querySelector('.win-grip'));
  test.ok('最後に開いた窓が前（.front）。重なり順が z-index（40 から）になる',
    win('b').classList.contains('front') && !win('a').classList.contains('front')
    && win('a').style.zIndex === '40' && win('b').style.zIndex === '41');
  test.ok('位置と大きさがモデルの値で入る',
    win('a').style.width === `${model.get('a').w}px` && win('a').style.left === `${model.get('a').x}px`);
  test.ok('後ろの窓は、前の窓に隠れていないので描き続ける（data-paused が無い）', !win('a').hasAttribute('data-paused'));

  test.ok('body(id) は窓の中身の面。無い窓は null', layer.body('a') === win('a').querySelector('.win-body') && layer.body('zz') === null);
  const frame = env.document.createElement('iframe');
  layer.body('a').prepend(frame);

  layer.setState('a', 'ホストがオフライン');
  const state = win('a').querySelector('.state');
  test.ok('帯の状態の文字を出し入れできる', state.textContent === 'ホストがオフライン' && state.hidden === false);
  layer.setState('a', '');
  test.ok('空にすると隠れる', state.hidden === true);

  // 押すと前へ
  env.pointer(win('a'), 'pointerdown');
  test.ok('前に出ていない窓を押すと前に出る（onFocus も呼ぶ）', model.front === 'a' && focused.at(-1) === 'a'
    && win('a').classList.contains('front') && win('a').style.zIndex === '41');
  test.ok('窓の状態が変わっても、呼び出し側の iframe と膜は同じ面に残る',
    frame.parentElement === layer.body('a') && layer.body('a').lastElementChild.className === 'win-shield');
  const count = focused.length;
  env.pointer(win('a'), 'pointerdown');
  test.ok('すでに前の窓を押しても、何も起きない', focused.length === count);

  // 最小化・最大化
  win('a').querySelector('.wbtn[data-w="min"].mn').click();
  test.ok('最小化: .min が付き、描画を止める（data-paused）。窓は残る',
    model.get('a').min && win('a').classList.contains('min') && win('a').hasAttribute('data-paused') && model.has('a'));
  model.focus('a');
  win('a').querySelector('.wbtn[data-w="max"]').click();
  test.ok('最大化: .max が付き、ボタンは「元に戻す」に変わる',
    model.get('a').max && win('a').classList.contains('max') && win('a').querySelector('.wbtn.mx').title === 'app.hostWindow.restore');
  test.ok('最大化の窓の下にある窓は描画を止める（接続は保つ）', win('b').hasAttribute('data-paused') && model.has('b'));
  win('a').querySelector('.wbtn[data-w="max"]').click();
  test.ok('もう一度押すと元の大きさ', !model.get('a').max && !win('a').classList.contains('max')
    && win('a').querySelector('.wbtn.mx').title === 'app.hostWindow.maximize' && !win('b').hasAttribute('data-paused'));

  // 帯のダブルクリック
  win('a').querySelector('.win-bar').dispatchEvent(new env.window.MouseEvent('dblclick', { bubbles: true }));
  test.ok('帯のダブルクリックで最大化', model.get('a').max);
  win('a').querySelector('.win-bar .wbtn.x').dispatchEvent(new env.window.MouseEvent('dblclick', { bubbles: true }));
  test.ok('ボタンの上のダブルクリックは最大化しない', model.get('a').max);
  win('a').querySelector('.win-bar').dispatchEvent(new env.window.MouseEvent('dblclick', { bubbles: true }));
  test.ok('もう一度で元に戻る', !model.get('a').max);

  // 閉じる
  win('b').querySelector('.wbtn[data-w="close"]').click();
  test.ok('閉じるは、呼ぶ側（onClose）に任せる（接続を切るのは呼ぶ側）。窓はまだモデルにある', closed.join() === 'b' && model.has('b'));
  model.close('b');
  test.ok('モデルから消えると、画面の窓も消える', win('b') === null);

  // ドラッグ
  const from = { ...model.get('a') };
  const bar = win('a').querySelector('.win-bar');
  env.pointer(bar, 'pointerdown', { clientX: 300, clientY: 20 });
  test.ok('帯をつかむと、動かしている印（.moving）が面に付く（iframe が動きを奪わない）', root.classList.contains('moving'));
  env.pointer(bar, 'pointermove', { clientX: 350, clientY: 50 });
  test.ok('帯のドラッグで位置が動く', model.get('a').x === from.x + 50 && model.get('a').y === from.y + 30
    && win('a').style.left === `${from.x + 50}px`);
  env.pointer(bar, 'pointermove', { clientX: 360, clientY: 60 });
  test.ok('ドラッグ中の次の移動もつかんだ位置からの差で決まる',
    model.get('a').x === from.x + 60 && model.get('a').y === from.y + 40);
  env.pointer(bar, 'pointerup');
  test.ok('離すと印が外れる', !root.classList.contains('moving'));
  env.pointer(bar, 'pointermove', { clientX: 600, clientY: 400 });
  test.ok('離したあとの動きは追わない', model.get('a').x === from.x + 60);
  env.pointer(win('a').querySelector('.wbtn.x'), 'pointerdown', { clientX: 10, clientY: 10 });
  test.ok('ボタンの上でつかんでも動かさない', !root.classList.contains('moving'));

  // リサイズ
  const grip = win('a').querySelector('.win-grip');
  const size = { ...model.get('a') };
  env.pointer(grip, 'pointerdown', { clientX: 900, clientY: 500 });
  env.pointer(grip, 'pointermove', { clientX: 940, clientY: 530 });
  env.pointer(grip, 'pointerup');
  test.ok('右下の隅のドラッグで大きさが変わる', model.get('a').w === size.w + 40 && model.get('a').h === size.h + 30);
  env.pointer(grip, 'pointerdown', { clientX: 900, clientY: 500 });
  env.pointer(grip, 'pointermove', { clientX: -2000, clientY: -2000 });
  env.pointer(grip, 'pointerup');
  test.ok('最小の大きさより小さくはならない', model.get('a').w >= 420 && model.get('a').h >= 300);

  // 最大化の間は動かさない
  model.toggleMax('a');
  const maxed = { ...model.get('a') };
  env.pointer(bar, 'pointerdown', { clientX: 300, clientY: 20 });
  env.pointer(bar, 'pointermove', { clientX: 380, clientY: 80 });
  env.pointer(bar, 'pointerup');
  test.ok('最大化の間は、ドラッグしても動かない', model.get('a').x === maxed.x && model.get('a').y === maxed.y && !root.classList.contains('moving'));

  layer.dispose();
  test.ok('dispose: 窓が全部消え、モデルの変化にもう追従しない', root.querySelectorAll('.win').length === 0
    && (model.open('c'), root.querySelectorAll('.win').length === 0));
}

function resizing(test, env) {
  const root = env.document.createElement('div');
  env.document.body.append(root);
  let frame = { w: 1280, h: 800 };
  const model = createWindowModel({ bounds: () => frame });
  const layer = createWindowLayer({ model, root, t });
  model.open('a');
  model.move('a', 900, 600);
  frame = { w: 700, h: 500 };
  env.window.dispatchEvent(new env.window.Event('resize'));
  const { x, y, w, h } = model.get('a');
  test.ok('画面の大きさが変わったら、窓を枠の中へ収め直す', w <= 700 && h <= 500 && x <= 700 - 80 && y <= 500 - 38
    && root.querySelector('.win').style.left === `${x}px`);
  layer.dispose();
  const kept = { ...model.get('a') };
  frame = { w: 450, h: 320 };
  env.window.dispatchEvent(new env.window.Event('resize'));
  test.ok('dispose したあとは、画面の大きさの変化を追わない', model.get('a').w === kept.w && model.get('a').h === kept.h);
}

function narrowLayer(test, env) {
  const { root, model, layer, win } = setup(env, { narrow: () => true });
  model.open('a', { label: 'A' });
  model.open('b', { label: 'B' });
  test.ok('狭い画面: 前の 1 枚だけを見せる（ほかは data-behind）', win('b').hasAttribute('data-behind') === false && win('a').hasAttribute('data-behind'));
  test.ok('狭い画面: 見えない窓は描画も止める', win('a').hasAttribute('data-paused') && !win('b').hasAttribute('data-paused'));
  model.toggleMax('b');
  test.ok('狭い画面: 最大化の印は付けない（もともと全画面のシート）', !win('b').classList.contains('max'));
  const from = { ...model.get('b') };
  const bar = win('b').querySelector('.win-bar');
  env.pointer(bar, 'pointerdown', { clientX: 300, clientY: 20 });
  env.pointer(bar, 'pointermove', { clientX: 380, clientY: 80 });
  env.pointer(bar, 'pointerup');
  test.ok('狭い画面: 動かせない', model.get('b').x === from.x && model.get('b').y === from.y);
  const before = model.get('b').max;
  bar.dispatchEvent(new env.window.MouseEvent('dblclick', { bubbles: true }));
  test.ok('狭い画面: ダブルクリックで最大化しない', model.get('b').max === before);
  win('b').querySelector('.wbtn.back').click();
  test.ok('‹ は最小化（土台へ戻る）。窓は全部しまわれる', model.get('b').min && model.front === null
    && win('a').hasAttribute('data-behind') && win('b').hasAttribute('data-behind'));
  model.focus('a');
  test.ok('行を押して戻すと、その 1 枚が出る', !win('a').hasAttribute('data-behind') && win('b').hasAttribute('data-behind'));
  layer.dispose();
  test.ok('dispose で面が空になる', root.querySelectorAll('.win').length === 0);
}

function notice(test, env) {
  test.ok('つながっている: 案内も帯の文字も無い', (() => { const v = windowView({ state: 'ready' }, t); return v.overlay === null && v.label === ''; })());
  const reconnecting = windowView({ state: 'reconnecting' }, t);
  test.ok('つなぎ直している: 窓の中身は残し、帯に出す（案内で覆わない）', reconnecting.overlay === null && reconnecting.label === 'app.hostWindow.reconnecting');
  const connecting = windowView({ state: 'connecting' }, t);
  test.ok('つなぐ途中: 待ちの表示と帯の文字', connecting.overlay?.kind === 'wait' && connecting.label === 'app.hostWindow.connecting');

  const offline = windowView({ state: 'host-offline', host: { name: 'Desk PC' } }, t);
  test.ok('ホストがオフライン: 帯に出し、窓の中央に hostOffline の案内（もう一度確かめる）',
    offline.label === 'app.hostWindow.offline' && offline.overlay.id === 'hostOffline' && offline.overlay.action === 'retry' && offline.overlay.poll === true
    && offline.overlay.title === 'app.hostNotice.hostOffline.title' && offline.overlay.actionLabel === 'app.hostNotice.hostOffline.action');

  const approve = windowView({ state: 'approval-required', host: { name: 'Desk PC' } }, t);
  test.ok('許可が要る: 「許可を頼む」（approve）。PC の名前を文に入れる',
    approve.overlay.id === 'approve' && approve.overlay.action === 'approve' && approve.overlay.title.includes('Desk PC'));
  const waiting = windowView({ state: 'approval-waiting', host: { name: 'Desk PC' }, code: '482913' }, t);
  test.ok('許可を待っている: 確認コードを大きく別に出す', waiting.overlay.id === 'approving' && waiting.overlay.code === '482913'
    && waiting.overlay.body === 'app.hostWindow.approvingBody' && waiting.overlay.action === '');
  const update = windowView({ state: 'update-required', name: 'Old Mac' }, t);
  test.ok('PC の版が古い: 更新の案内とやり直し', update.overlay.id === 'updatePc' && update.overlay.action === 'retry' && update.overlay.title.includes('Old Mac'));
  const signedOut = windowView({ state: 'sign-in-required' }, t);
  test.ok('ログアウト: 読み込み直しの案内', signedOut.overlay.id === 'signedOut' && signedOut.overlay.action === 'reload');
  const removed = windowView({ state: 'access-denied', reason: 'host_removed' }, t);
  test.ok('PC が一覧から消えた: 止まった案内（待たない）', removed.overlay.id === 'removed' && removed.overlay.action === '');
  const unavailable = windowView({ state: 'access-denied', reason: 'host_unavailable' }, t);
  test.ok('一覧に残る PC の 404: 外されたと言わず、やり直しの案内', unavailable.overlay.id === 'hostUnavailable' && unavailable.overlay.action === 'retry');
  const blocked = windowView({ state: 'access-denied', reason: 'forbidden' }, t);
  test.ok('権限が無い: 止まった案内', blocked.overlay.id === 'blocked');
  const unknown = windowView({ state: 'something-new' }, t);
  test.ok('知らない状態でも、窓は固まらず待ちの表示になる', unknown.overlay?.kind === 'wait');

  const root = env.document.createElement('div');
  const actions = [];
  paintWindowNotice(root, offline.overlay, action => actions.push(action));
  const button = root.querySelector('button.btn-primary');
  test.ok('案内は h6 とボタンで描かれ、role=alert', root.hidden === false && root.dataset.notice === 'hostOffline'
    && root.querySelector('h6') && button && root.getAttribute('role') === 'alert');
  button.click();
  test.ok('ボタンは action を渡す', actions.join() === 'retry');
  paintWindowNotice(root, waiting.overlay, () => {});
  test.ok('確認コードは .code に出る。本文もある', root.querySelector('.code').textContent === '482913' && root.querySelector('p') && !root.querySelector('button'));
  paintWindowNotice(root, connecting.overlay, () => {});
  test.ok('待ちは回る印と文（role=status）で、ボタンは無い', root.querySelector('.wait svg.rm-spin') && root.getAttribute('role') === 'status' && !root.querySelector('button'));
  paintWindowNotice(root, null, () => {});
  test.ok('overlay が無ければ、面は空で隠れる', root.hidden === true && root.childElementCount === 0);
  paintWindowNotice(root, { ...offline.overlay, action: 'format-disk', actionLabel: 'x' }, () => actions.push('bad'));
  test.ok('知らない action のボタンは出さない', !root.querySelector('button'));
}

function rows(test, env) {
  const model = createWindowModel({ bounds: () => ({ w: 1280, h: 800 }) });
  const side = env.document.createElement('aside');
  env.document.body.append(side);
  const calls = { toggle: [], open: [], list: 0 };
  let hosts = [
    { id: 'cloud', kind: 'cloud', name: 'Pleiad Cloud' },
    { id: 'a', kind: 'pc', name: 'Studio Mac', status: 'online', approved: true },
    { id: 'b', kind: 'pc', name: 'Desk PC', status: 'offline' },
    { id: 'c', kind: 'pc', name: 'Old Mac', status: 'online', updateRequired: true },
    { id: 'd', kind: 'pc', name: 'New PC', status: 'online', approved: false },
  ];
  let updatesRequired = [];
  let workspace = { kind: 'organization', name: 'Oz Engine' };
  const view = createHostRows({ doc: env.document, side, model, hosts: () => hosts,
    updatesRequired: () => updatesRequired, workspace: () => workspace,
    t, narrow: () => false,
    stateOf: id => (id === 'b' ? 'offline-label' : ''),
    onToggle: id => { calls.toggle.push(id); model.toggleMin(id); }, onOpenHost: id => calls.open.push(id),
    onOpenList: () => { calls.list++; } });

  test.ok('脇のいちばん下に行の面（#plusHostRows）と入口（リモート ›）が付く', side.lastElementChild === view.area && view.area.id === 'plusHostRows'
    && view.area.querySelector('#plusHostEntry'));
  test.ok('窓が無いうちは、入口の行だけ', view.area.querySelectorAll('.win-row').length === 0);
  test.ok('一覧の面は body の直下にあり、最初は閉じている', view.pop.parentElement === env.document.body && view.pop.hidden === true);

  model.open('a', { label: 'Studio Mac' });
  model.open('b', { label: 'Desk PC' });
  const win = id => view.area.querySelector(`.win-row[data-host="${id}"]`);
  test.ok('開いた窓が、開いた順に ⇄ ホスト名の行で並ぶ。入口は最後', [...view.area.children].map(node => node.dataset.host ?? node.id).join() === 'a,b,plusHostEntry');
  test.ok('前の窓の行が .cur（aria-pressed）、後ろの窓は違う', win('b').classList.contains('cur') && win('b').getAttribute('aria-pressed') === 'true'
    && !win('a').classList.contains('cur'));
  test.ok('窓の状態の文字が行に出る（オフラインの窓など）', win('b').querySelector('.state')?.textContent === 'offline-label' && !win('a').querySelector('.state'));
  win('b').click();
  test.ok('前に出ている窓の行を押すと最小化（行は残り .minned になる）', model.get('b').min && win('b').classList.contains('minned') && !win('b').classList.contains('cur'));
  win('b').click();
  test.ok('最小化した窓の行を押すと、戻して前へ', !model.get('b').min && win('b').classList.contains('cur'));
  win('a').click();
  test.ok('後ろの窓の行を押すと、前へ（最小化しない）', model.front === 'a' && !model.get('a').min);
  test.ok('onToggle に窓の id が渡る', calls.toggle.join() === 'b,b,a');
  model.close('a');
  test.ok('窓を閉じると行が消える', win('a') === null);

  view.entry.click();
  test.ok('入口を押すと、一覧を読み直して面が開く（aria-expanded）', view.pop.hidden === false && calls.list === 1
    && view.entry.getAttribute('aria-expanded') === 'true' && view.entry.classList.contains('on'));
  const names = [...view.pop.querySelectorAll('.rm-row')].map(row => row.dataset.host);
  test.ok('一覧は PC だけ（クラウドは土台なので載せない）', names.join() === 'a,b,c,d');
  test.ok('「リモートの設定」のボタン（.foot）は出さない', view.pop.querySelector('.foot') === null);
  test.ok('行の補足: オフライン・版が古い・許可が要る。許可済みの起動中は空',
    hostSub(hosts[1], t) === '' && hostSub(hosts[2], t) === 'app.hostRows.offline'
    && hostSub(hosts[3], t) === 'app.hostRows.update' && hostSub(hosts[4], t) === 'app.hostRows.approve');
  test.ok('補足は行に .sb で出る', view.pop.querySelector('.rm-row[data-host="b"] .sb').textContent === 'app.hostRows.offline'
    && !view.pop.querySelector('.rm-row[data-host="a"] .sb'));
  view.pop.querySelector('.rm-row[data-host="d"]').click();
  test.ok('PC の行を押すと、面を閉じてその PC の窓を開く（onOpenHost）', calls.open.join() === 'd' && view.pop.hidden === true);

  // 0 件: 組織（名前入り）・個人・未確定
  hosts = [];
  updatesRequired = [];
  workspace = { kind: 'organization', name: 'Oz Engine' };
  view.setOpen(true);
  test.ok('0 件（組織）: ワークスペース名を入れた案内を出し、行は無い',
    view.pop.querySelector('p.none')?.textContent === 'app.hostRows.noneOrg{"name":"Oz Engine"}'
    && view.pop.querySelectorAll('.rm-row').length === 0);

  workspace = { kind: 'personal', name: 'Personal' };
  view.paint();
  test.ok('0 件（個人）: 個人ワークスペース用の案内を出す',
    view.pop.querySelector('p.none')?.textContent === 'app.hostRows.nonePersonal');

  workspace = null;
  view.paint();
  test.ok('0 件（ワークスペース未確定）: 汎用の案内を出す',
    view.pop.querySelector('p.none')?.textContent === 'app.hostRows.none');

  // updatesRequired: 古い版の PC だけある場合・使える PC と並ぶ場合
  updatesRequired = ['Team Mac', 'Office PC'];
  workspace = { kind: 'organization', name: 'Oz Engine' };
  view.paint();
  const staleRows = [...view.pop.querySelectorAll('.rm-row-static[data-update-required]')];
  const openCountBefore = calls.open.length;
  staleRows[0]?.click();
  test.ok('updatesRequired があるときは PC 名付きの更新案内行を出し、選べない（ボタンでなく押しても開かない）',
    staleRows.length === 2
    && staleRows[0].tagName === 'DIV'
    && staleRows[0].textContent === 'app.hostRows.updateRequired{"name":"Team Mac"}'
    && staleRows[1].textContent === 'app.hostRows.updateRequired{"name":"Office PC"}'
    && view.pop.querySelector('p.none') === null
    && calls.open.length === openCountBefore);

  hosts = [{ id: 'a', kind: 'pc', name: 'Studio Mac', status: 'online', approved: true }];
  view.paint();
  test.ok('使える PC と updatesRequired が両方あるときは両方並ぶ',
    view.pop.querySelectorAll('button.rm-row[data-host]').length === 1
    && view.pop.querySelectorAll('.rm-row-static[data-update-required]').length === 2);
  hosts = [];
  updatesRequired = [];
  view.setOpen(false);

  view.setOpen(true);
  env.document.body.dispatchEvent(new env.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
  test.ok('面の外を押すと閉じる', view.pop.hidden === true);
  view.setOpen(true);
  env.document.dispatchEvent(new env.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  test.ok('Esc で閉じる', view.pop.hidden === true);

  const before = view.area.querySelectorAll('.win-row').length;
  view.dispose();
  model.open('z');
  test.ok('dispose: 行の面も一覧の面も消え、モデルの変化にもう追従しない',
    !side.contains(view.area) && !env.document.body.contains(view.pop) && view.area.querySelectorAll('.win-row').length === before);

  const small = createHostRows({ doc: env.document, side, model: createWindowModel(), hosts: () => hosts, t, narrow: () => true,
    onToggle() {}, onOpenHost() {} });
  small.setOpen(true);
  test.ok('狭い画面: 面の位置は CSS に任せる（style の left・bottom を入れない）', small.pop.style.left === '' && small.pop.style.bottom === '');
  small.dispose();
}
