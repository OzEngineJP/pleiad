// ノートテイカーの PC の音（desktop/system-audio.cjs）: 画面が開けた数秒の間の 1 回だけ、主画面＋loopback で答える。ほかは断る（偽の electron）
import { createRequire } from 'node:module';

export const name = 'desktop-system-audio';
export const title = 'ノートテイカーの PC の音は、画面が開けた数秒の間の 1 回だけ取れる';

const { attachSystemAudio, enableSystemAudioFeatures, systemAudioSupported, ARM_MS, MAC_FEATURES } = createRequire(import.meta.url)('../../desktop/system-audio.cjs');

function fake(platform, { sources = [{ id: 'screen:0:0' }] } = {}) {
  let clock = 1000;
  const handlers = new Map();
  let displayHandler = null;
  const mainFrame = { url: 'http://127.0.0.1:5000/' };
  const contents = { mainFrame, session: { setDisplayMediaRequestHandler: fn => { displayHandler = fn; } } };
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn) };
  const desktopCapturer = { getSources: async () => sources };
  let trustedOk = true;
  const trusted = () => { if (!trustedOk) throw new Error('Invalid sender'); };
  const audio = attachSystemAudio({ ipcMain, desktopCapturer, contents, trusted, platform, now: () => clock, isOwn: frame => frame === mainFrame });
  const request = (over = {}) => new Promise(resolve => displayHandler({ videoRequested: true, audioRequested: true, frame: mainFrame, ...over }, resolve));
  return {
    audio, mainFrame, request,
    arm: () => handlers.get('pleiad:system-audio-arm')({}),
    advance: ms => { clock += ms; },
    distrust: () => { trustedOk = false; },
    hasHandler: () => typeof displayHandler === 'function',
  };
}

export default async function (t) {
  t.ok('Windows と macOS だけ', systemAudioSupported('win32') && systemAudioSupported('darwin') && !systemAudioSupported('linux'));

  {
    const f = fake('win32');
    t.ok('画面の取り込みの口を付ける', f.hasHandler());
    t.ok('開けていない要求は断る（空で答える）', Object.keys(await f.request()).length === 0);
    t.ok('開けていない間の権限（media で種類が空）は通さない', !f.audio.allowsPermission('media', { mediaTypes: [] }));
    t.ok('信頼できる画面から開ける', await f.arm() === true);
    t.ok('開けた間の権限（media で種類が空）は通す', f.audio.allowsPermission('media', { mediaTypes: [] }));
    t.ok('開けた間でも映像・音声の種類付きの権限やほかの権限はこの口では通さない',
      !f.audio.allowsPermission('media', { mediaTypes: ['video'] }) && !f.audio.allowsPermission('notifications', { mediaTypes: [] }));
    const answer = await f.request();
    t.ok('開けた間の 1 回は、主画面＋loopback で答える', answer.video?.id === 'screen:0:0' && answer.audio === 'loopback');
    t.ok('1 回で閉じる（2 本目は断る）', Object.keys(await f.request()).length === 0 && !f.audio.allowsPermission('media', { mediaTypes: [] }));
  }
  {
    const f = fake('win32');
    await f.arm();
    f.advance(ARM_MS + 1);
    t.ok('数秒を過ぎたら閉じる', Object.keys(await f.request()).length === 0);
  }
  {
    const f = fake('win32');
    await f.arm();
    t.ok('ほかの枠（埋め込み）からの要求は断る', Object.keys(await f.request({ frame: { url: 'http://127.0.0.1:5000/' } })).length === 0);
    await f.arm();
    t.ok('音声を求めない要求は断る', Object.keys(await f.request({ audioRequested: false })).length === 0);
  }
  {
    const f = fake('win32', { sources: [] });
    await f.arm();
    t.ok('画面が見つからなければ断る', Object.keys(await f.request()).length === 0);
  }
  {
    const f = fake('win32');
    f.distrust();
    let threw = false;
    try { await f.arm(); } catch { threw = true; }
    t.ok('信頼できない送り元は開けられない', threw && !f.audio.allowsPermission('media', { mediaTypes: [] }));
  }
  {
    const f = fake('linux');
    t.ok('Linux は開けない（画面はマイクだけにする）', await f.arm() === false && !f.audio.allowsPermission('media', { mediaTypes: [] }) && f.audio.supported === false);
  }
  {
    const switches = new Map([['enable-features', 'Foo']]);
    const app = { commandLine: { getSwitchValue: k => switches.get(k) ?? '', appendSwitch: (k, v) => switches.set(k, v) } };
    enableSystemAudioFeatures({ app, platform: 'darwin' });
    const list = switches.get('enable-features').split(',');
    t.ok('macOS: loopback の機能を足す（前の切り替えを残す）', list.includes('Foo') && MAC_FEATURES.every(f => list.includes(f)));
    const before = switches.get('enable-features');
    enableSystemAudioFeatures({ app, platform: 'win32' });
    t.ok('Windows では足さない', switches.get('enable-features') === before);
  }
}
