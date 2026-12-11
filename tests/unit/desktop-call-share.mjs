// 通話の画面共有（desktop/call-share.cjs）と、画面の取り込みの口を 1 つにまとめた所（desktop/display-media.cjs）。偽の electron
import { createRequire } from 'node:module';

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

export default async function (t) {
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
