// PC の音（会議の相手の声）の取り込み。ページのノートテイカーだけが使う。
// 画面は getDisplayMedia({ video: true, audio: { restrictOwnAudio: true } }) を呼ぶ直前に plyDesktop.systemAudio.arm() で、その窓に数秒だけ許しを開ける。
// 開いている間の 1 回だけ、画面の選択を出さずに「主画面＋loopback（PC 全体の出力の音）」で答える。映像のトラックは画面がすぐ止めて使わない。
// 開いていない要求（ほかの画面・埋め込みの枠・リモートの窓）は今までどおり断る。
// loopback が使えるのは Windows と macOS（13 以降。下の機能の切り替えを main が起動の前に入れる）。Linux は arm が false を返し、画面はマイクだけにする。
const { createDisplayMedia } = require('./display-media.cjs');

const ARM_MS = 5000;
// macOS の loopback は Chromium の機能の切り替えが要る（14.2 以降は CoreAudio のタップ、13〜14.1 は ScreenCaptureKit）
const MAC_FEATURES = ['MacLoopbackAudioForScreenShare', 'MacCatapLoopbackAudioForScreenShare'];

function systemAudioSupported(platform) { return platform === 'win32' || platform === 'darwin'; }

/** 起動の前（app ready より前）に呼ぶ。macOS だけ機能の切り替えを足す（ほかの切り替えと混ぜずに足す） */
function enableSystemAudioFeatures({ app, platform }) {
  if (platform !== 'darwin') return;
  const current = app.commandLine.getSwitchValue('enable-features');
  const list = [...new Set([...current.split(',').filter(Boolean), ...MAC_FEATURES])];
  app.commandLine.appendSwitch('enable-features', list.join(','));
}

/**
 * ローカルの窓に PC の音の取り込みを付ける。
 * isOwn(contents, frame) は「Pleiad 自身の画面の本体フレームか」を答える（main の権限の確かめと同じ決まり）。
 * 戻り値の allowsPermission は権限の要求のうち「開いている間の画面の取り込み（media で種類が空）」を通すかを答える
 */
// 画面の取り込みの口はセッションに 1 つ（desktop/display-media.cjs）。通話の画面共有と分け合うので、displayMedia を受け取る。
// 渡されなければ、ここで作る（ノートテイカーだけの窓・試験）
function attachSystemAudio({ ipcMain, desktopCapturer, contents, trusted, isOwn, platform, displayMedia, now = Date.now, log = () => {} }) {
  const supported = systemAudioSupported(platform);
  const media = displayMedia ?? createDisplayMedia({ session: contents.session, now, log });

  ipcMain.handle('pleiad:system-audio-arm', event => {
    trusted(event);
    if (!supported) return false;
    media.arm('system-audio', {
      ms: ARM_MS,
      accepts: request => Boolean(request.videoRequested && request.audioRequested && isOwn(request.frame)),
      answer: async () => {
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
        return sources.length ? { video: sources[0], audio: 'loopback' } : {};
      },
    });
    return true;
  });

  return {
    supported,
    displayMedia: media,
    /** 権限の要求のうち、開いている間の画面の取り込み（getDisplayMedia は media で種類が空になる）を通すか */
    allowsPermission(permission, details) {
      return supported && media.allowsPermission(permission, details, 'system-audio');
    },
  };
}

module.exports = { attachSystemAudio, enableSystemAudioFeatures, systemAudioSupported, ARM_MS, MAC_FEATURES };
