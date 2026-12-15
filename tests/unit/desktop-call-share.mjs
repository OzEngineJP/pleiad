// 通話の画面共有（desktop/call-share.cjs）と、画面の取り込みの口を 1 つにまとめた所（desktop/display-media.cjs）。偽の electron
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { createCallFakes, fixtures } from '../lib/call-contract.mjs';
import { connectCallDisplay, createDesktopWindow } from '../../web/call/desktop-window.mjs';

export const name = 'desktop-call-share';
export const title = '通話の画面共有は自前の画面で選んだ 1 つだけを、開けた数秒の 1 回だけ答え、ノートテイカーの PC の音と口を分け合う';

const req = createRequire(import.meta.url);
const { createDisplayMedia, userMediaOnly } = req('../../desktop/display-media.cjs');
const { createCallShare, sourceKind, ARM_MS } = req('../../desktop/call-share.cjs');
const { attachSystemAudio } = req('../../desktop/system-audio.cjs');

const thumb = { toDataURL: () => 'data:image/png;base64,AAAA', isEmpty: () => false };
const SOURCES = [
  { id: 'screen:0:0', name: 'Screen 1', thumbnail: thumb },
  { id: 'window:42:0', name: 'Notes', thumbnail: thumb },
];

function fake({ sources = SOURCES } = {}) {
  let clock = 1000;
  const handlers = new Map();
  let displayHandler = null;
  const mainFrame = { url: 'http://127.0.0.1:5000/' };
  const sender = { mainFrame, once: () => {} };
  const ses = { setDisplayMediaRequestHandler: fn => { displayHandler = fn; } };
  const ipcMain = { handle: (channel, fn) => { if (handlers.has(channel)) throw new Error(`twice: ${channel}`); handlers.set(channel, fn); } };
  let current = sources;
  const desktopCapturer = { getSources: async () => current };
  let trustedOk = true;
  const trusted = () => { if (!trustedOk) throw new Error('Invalid sender'); };
  const isOwn = frame => frame === mainFrame;
  const now = () => clock;
  const displayMedia = createDisplayMedia({ session: ses, now });
  const share = createCallShare({ ipcMain, desktopCapturer });
  share.register(sender, { trusted, isOwn, displayMedia });
  const audio = attachSystemAudio({ ipcMain, desktopCapturer, contents: { session: ses }, trusted, isOwn, platform: 'win32', displayMedia, now });
  const event = { sender };
  return {
    share, audio, displayMedia, mainFrame,
    request: (over = {}) => new Promise(resolve => displayHandler({ videoRequested: true, audioRequested: false, frame: mainFrame, ...over }, resolve)),
    sources: () => handlers.get('pleiad:call-share-sources')(event),
    arm: id => handlers.get('pleiad:call-share-arm')(event, id),
    armAudio: () => handlers.get('pleiad:system-audio-arm')(event),
    stranger: () => handlers.get('pleiad:call-share-sources')({ sender: { mainFrame: {} } }),
    advance: ms => { clock += ms; },
    distrust: () => { trustedOk = false; },
    setSources: list => { current = list; },
  };
}

async function verifyWindow(t) {
  const trust = req('../../desktop/window-trust.cjs').createWindowTrust();
  const { attachCallWindows } = req('../../desktop/call-window.cjs');
  let open, child;
  const ipcMain = new EventEmitter();
  ipcMain.handle = (_, fn) => { open = fn; };
  const createOwner = () => {
    const window = new EventEmitter();
    const sender = window.webContents = new EventEmitter();
    sender.isDestroyed = () => false;
    sender.send = () => {};
    sender.mainFrame = { url: 'http://localhost/' };
    window.getBounds = () => ({ x: 0, y: 0, width: 900, height: 800 });
    trust.register(window, { kind: 'local', origin: sender.mainFrame.url });
    return { sender, senderFrame: sender.mainFrame };
  };
  class Window extends EventEmitter {
    constructor() {
      super();
      child = this;
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {}, setAudioMuted() {}, send() {},
        mainFrame: { url: 'https://call.invalid/' },
      });
    }
    setMinimumSize() {}
    setBounds(bounds) { this.bounds = bounds; }
    getNormalBounds() { return this.bounds; }
    setContentSize() {}
    getSize() { return [320, 318]; }
    setPosition() {}
    isMaximized() { return false; }
    setResizable() {}
    setMinimizable() {}
    setAlwaysOnTop(value) { this.mini = value; }
    show() { this.shown = true; }
    isVisible() { return true; }
    isMinimized() { return false; }
    focus() { this.focused = true; }
    async loadURL() {}
    close() { this.destroy(); }
    destroy() { this.dead = true; this.emit('closed'); }
    isDestroyed() { return this.dead; }
  }
  attachCallWindows({ trust, ipcMain, BrowserWindow: Window,
    screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1400, height: 900 } }) },
    session: { fromPartition: () => ({
      protocol: { handle() {} }, setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
    }) },
  });
  const owner = createOwner(), stranger = createOwner();
  const controller = createCallFakes();
  const request = fixtures.windows['callWindow.open'];
  const messages = [];
  let closed = 0;
  const bridge = {
    open: args => Promise.resolve(open(owner, args)),
    send: (...args) => ipcMain.emit('callWindow.owner', owner, ...args),
    listen(fn) { owner.sender.send = (_, ...args) => fn(...args); },
  };
  const display = createDesktopWindow(controller, { bridge,
    getPerson: () => ({ src: 'self', url: uid => uid }),
    read: async () => 'data:image/png;base64,YQ==',
    onClosed: () => { closed++; } });
  await display.open(request);
  const ref = open(owner, request);
  const sender = child.webContents;
  const event = { sender, senderFrame: sender.mainFrame };
  sender.send = (_, type, data) => messages.push({ type, data });
  const send = (type, data) => ipcMain.emit('callWindow.child', event, ref, type, data);
  send('ready', ref);
  t.ok('開いた窓に最初の状態を送る', messages.at(-1)?.data.revision === 1);
  controller.emitView({ ...fixtures.view, revision: 2, tab: 'people' });
  t.ok('次の版は変えた欄だけ送る', messages.at(-1).type === 'patch' && !('tiles' in messages.at(-1).data));
  await Promise.resolve();
  const delivered = () => messages.filter(m => m.type === 'faces').flatMap(m => m.data);
  t.ok('同じ版の顔は自分と相手それぞれ一度だけ', delivered().length === 2 && delivered().some(f => f.uid === null));
  const face = delivered().find(f => f.uid !== null);
  for (const src of ['https://example.invalid/a', 'data:image/svg+xml;base64,YQ==', 'data:image/png;base64,' + 'A'.repeat(524288)]) {
    bridge.send(ref, 'faces', [{ ...face, src }]);
  }
  bridge.send(ref, 'faces', Array(10).fill({ ...face, src: 'data:image/png;base64,' + 'A'.repeat(480000) }));
  t.ok('画像以外の URL、許可外の形式、1枚・合計の上限超過を拒否', delivered().length === 2);
  controller.emitView({ ...fixtures.view, revision: 3, people: fixtures.view.people.map(p => p.uid ? { ...p, avatarVersion: 2 } : p) });
  await Promise.resolve();
  t.ok('変わった版だけ再送', delivered().length === 3 && delivered().at(-1).version === 2);
  send('ready', ref);
  t.ok('取り直しは全体', messages.at(-1).type === 'view' && messages.at(-1).data.tiles.length > 0);
  await Promise.resolve();
  t.ok('状態の取り直しでも同じ版の画像を送らない', delivered().length === 3);
  const requests = [];
  let receive;
  const disconnect = connectCallDisplay({
    ref, send: type => requests.push(type), listen: fn => { receive = fn; },
  }, () => {});
  receive('view', messages.at(-1).data);
  receive('patch', { ...ref, revision: 5 });
  t.ok('子窓で版が飛んだら取り直す', requests.join(',') === 'ready,ready');
  disconnect();
  controller.emitView({ ...fixtures.view, revision: 4, permissions: { chat: false, invite: false, bots: false } });
  const hidden = messages.at(-1).data;
  t.ok('チャットを見られない参加者には本文を渡さない', !hidden.permissions.chat && !hidden.chatRows?.length);
  const source = { id: 'screen:1:0', kind: 'screen', name: 'Screen', thumbnail: thumb.toDataURL() };
  const picker = { requestId: 'pick', sources: [source] };
  const picked = { ...ref, requestId: picker.requestId, id: source.id };
  const sent = () => messages.filter(m => m.type === 'picker');
  for (const sources of [
    [{ ...source, thumbnail: 'data:image/svg+xml;base64,AAAA' }],
    [{ ...source, id: 'x'.repeat(201) }], Array(129).fill(source),
    Array(36).fill({ ...source, thumbnail: 'data:image/png;base64,' + 'A'.repeat(480000) }),
  ]) bridge.send(ref, 'picker', { ...picker, sources });
  t.ok('許可外の縮小画像、長すぎる識別子、件数・合計の上限超過を拒否', !sent().length);
  controller.emitView({ ...fixtures.view, revision: 5, mode: 'mini' });
  child.focused = false;
  const answers = [];
  const callbacks = { onPick: item => answers.push(item), onCancel: () => answers.push(null) };
  display.pick({ ...picker, ...callbacks, sources: null });
  t.ok('一覧を待つ間から通常サイズで前面に出す', child.shown && child.focused && !child.mini);
  send('picked', picked);
  display.pick({ ...picker, ...callbacks });
  controller.emitView({ ...fixtures.view, revision: 6, mode: 'mini' });
  send('picked', { ...picked, id: 'window:1:0' });
  send('picked', { ...picked, requestId: 'old' });
  t.ok('読み込み中、一覧外、前の選択への返事は無視し、更新でも縮めない', !answers.length && !child.mini);
  send('picked', picked);
  display.pick(null);
  t.ok('一覧の候補だけを返し、閉じるとミニに戻す', answers[0] === source && child.mini && sent().at(-1).data === null);
  display.pick({ ...picker, ...callbacks });
  send('picked', { ...picked, id: null });
  t.ok('取り消しを本体へ返す', answers[1] === null);
  display.pick(null);
  const action = { ...fixtures.windows['callWindow.action'], ...ref };
  for (const bad of [{ ...ref, callId: 'other' }, { ...ref, windowId: 'other' }]) {
    ipcMain.emit('callWindow.child', event, bad, 'action', { ...action, ...bad });
    send('action', { ...action, ...bad });
  }
  ipcMain.emit('callWindow.child', stranger, ref, 'action', action);
  ipcMain.emit('callWindow.owner', stranger, ref, 'end', fixtures.windows['callWindow.end']);
  send('action', { ...action, action: 'start' });
  t.ok('別の送り元、窓、通話、許していない操作を断る', !child.dead && !controller.calls.length);
  send('action', action);
  send('action', action);
  await Promise.resolve();
  t.ok('再送は結果だけ返す', controller.calls.length === 1 && messages.filter(m => m.type === 'result').length === 2);
  display.pick({ ...picker, ...callbacks });
  child.close();
  t.ok('閉じた窓で待っていた選択を取り消す', answers[2] === null);
  t.ok('窓を閉じても退出しない', closed === 1 && controller.calls.length === 1);
  await display.open(request);
  display.end();
  t.ok('所有画面からの終了で閉じる', child.dead && closed === 2);
  await display.open(request);
  const navigate = (isMainFrame, isSameDocument) => owner.sender.emit('did-start-navigation',
    { isMainFrame, isSameDocument }, 'http://localhost/', isSameDocument, isMainFrame);
  navigate(true, true);
  navigate(false, false);
  t.ok('同じ文書内の移動と子フレームの移動では閉じない', !child.dead);
  navigate(true, false);
  t.ok('所有画面の主フレームを読み直したら子の窓を破棄', child.dead && closed === 3);
  await display.open(request);
  owner.sender.emit('destroyed');
  t.ok('所有画面が消えたら子の窓も破棄', child.dead && closed === 4);
  display.dispose();
}

export default async function (t) {
  await verifyWindow(t);
  t.ok('種類: screen: は画面、ほかは窓', sourceKind('screen:1:0') === 'screen' && sourceKind('window:9:0') === 'window');
  t.ok('入力の権限: audio・video だけを通し、画面の取り込み（種類が空）と ほかの権限は通さない',
    userMediaOnly('media', { mediaTypes: ['audio'] }) && userMediaOnly('media', { mediaTypes: ['video'] }) && userMediaOnly('media', { mediaTypes: ['audio', 'video'] })
    && !userMediaOnly('media', { mediaTypes: [] }) && !userMediaOnly('notifications', { mediaTypes: ['audio'] }) && !userMediaOnly('media', {}));

  {
    const f = fake();
    const list = await f.sources();
    t.ok('一覧: 画面と窓を、名前・種類・小さな絵（data URL）で返す',
      list.length === 2 && list[0].kind === 'screen' && list[1].kind === 'window' && list[1].name === 'Notes' && list[0].thumbnail.startsWith('data:image/png'));
    t.ok('開けていない要求は断る', Object.keys(await f.request()).length === 0);
    t.ok('開けていない間の権限（media で種類が空）は通さない', !f.share.allowsPermission(f.displayMedia, 'media', { mediaTypes: [] }));
    t.ok('おかしな id では開けない', await f.arm('') === false && await f.arm(42) === false && await f.arm('x'.repeat(201)) === false);
    t.ok('選んだ id で開ける', await f.arm('window:42:0') === true);
    t.ok('開けた間の権限は通す（ノートテイカーの用途では通さない）',
      f.share.allowsPermission(f.displayMedia, 'media', { mediaTypes: [] }) && !f.audio.allowsPermission('media', { mediaTypes: [] }));
    const answer = await f.request();
    t.ok('開けた間の 1 回は、選んだ窓だけで答える（音は付けない）', answer.video?.id === 'window:42:0' && !('audio' in answer));
    t.ok('1 回で閉じる', Object.keys(await f.request()).length === 0);
  }
  {
    const f = fake();
    await f.arm('screen:0:0');
    t.ok('音を求める要求は断る（共有の音は送らない）', Object.keys(await f.request({ audioRequested: true })).length === 0);
    await f.arm('screen:0:0');
    t.ok('ほかの枠からの要求は断る', Object.keys(await f.request({ frame: { url: 'http://127.0.0.1:5000/' } })).length === 0);
    await f.arm('screen:0:0');
    f.advance(ARM_MS + 1);
    t.ok('数秒を過ぎたら閉じる', Object.keys(await f.request()).length === 0);
    await f.arm('window:42:0');
    f.setSources([SOURCES[0]]);
    t.ok('選んだ後に閉じた窓は答えない', Object.keys(await f.request()).length === 0);
  }
  {
    const f = fake();
    await f.armAudio();
    const audio = await f.request({ audioRequested: true });
    t.ok('同じ口でノートテイカーの PC の音は今までどおり（主画面＋loopback）', audio.video?.id === 'screen:0:0' && audio.audio === 'loopback');
    await f.armAudio();
    await f.arm('window:42:0');
    t.ok('後から開けた方が勝つ（ノートテイカーの許しは閉じる）', !f.audio.allowsPermission('media', { mediaTypes: [] }) && (await f.request()).video?.id === 'window:42:0');
    await f.arm('window:42:0');
    t.ok('通話の許しでは PC の音を取らせない（音を求める要求は断る）', Object.keys(await f.request({ audioRequested: true })).length === 0);
  }
  {
    const f = fake();
    let threw = 0;
    try { await f.stranger(); } catch { threw++; }
    f.distrust();
    try { await f.sources(); } catch { threw++; }
    try { await f.arm('screen:0:0'); } catch { threw++; }
    t.ok('登録していない窓・信頼できない送り元は一覧も開けもできない', threw === 3 && !f.displayMedia.armed());
  }
}
