// チャンネルの通話の画面共有（web/call/）。デスクトップ版だけ。
// 画面の選択は Pleiad の自前の画面で出す（決定 24。OS の選ぶ画面 useSystemPicker は使わない）。流れ:
//   1. 画面が pleiad:call-share-sources で画面と窓の一覧（名前と小さな絵）を読み、自前の選ぶ画面に並べる
//   2. 人が選ぶと、pleiad:call-share-arm(id) で、その窓に数秒だけ「この画面か窓 1 つだけ」の許しを開ける
//   3. 画面が getDisplayMedia({ video: true, audio: false }) を呼ぶ。口（desktop/display-media.cjs）は選んだものを一覧から引き直して答える
// 共有の音は送らない（音を求める要求は断る）。開けていない要求・ほかの枠からの要求も断る。
// 口は窓（webContents）ごとに登録する。登録するのは手元の窓（desktop/main.cjs）だけ。リモートの窓（desktop/remote-windows.cjs）は
// ホストが配るコードが動くので、この PC の画面の一覧も取り込みも渡さない（マイクだけ）。ほかのホストとの通話は、手元の画面から
// ホストを切り替える形（手元のコードが動く）で使う。
const ARM_MS = 5000;
const THUMB = { width: 320, height: 180 };
const MAX_ID = 200;

function sourceKind(id) { return String(id).startsWith('screen:') ? 'screen' : 'window'; }

/**
 * @param {object} o
 * @param {{ handle(channel: string, fn: Function): void }} o.ipcMain
 * @param {{ getSources(options: object): Promise<any[]> }} o.desktopCapturer
 */
function createCallShare({ ipcMain, desktopCapturer }) {
  // webContents -> { trusted(event), isOwn(frame), displayMedia }
  const table = new Map();
  const entryOf = event => {
    const entry = table.get(event?.sender);
    if (!entry) throw new Error('Invalid sender');
    entry.trusted(event);
    return entry;
  };
  const list = () => desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: THUMB, fetchWindowIcons: false });

  ipcMain.handle('pleiad:call-share-sources', async event => {
    entryOf(event);
    const sources = await list();
    return sources.map(s => ({
      id: String(s.id),
      name: typeof s.name === 'string' ? s.name.slice(0, 200) : '',
      kind: sourceKind(s.id),
      thumbnail: typeof s.thumbnail?.toDataURL === 'function' && !s.thumbnail.isEmpty?.() ? s.thumbnail.toDataURL() : '',
    }));
  });

  ipcMain.handle('pleiad:call-share-arm', (event, id) => {
    const entry = entryOf(event);
    if (typeof id !== 'string' || !id || id.length > MAX_ID) return false;
    entry.displayMedia.arm('call-share', {
      ms: ARM_MS,
      accepts: request => Boolean(request.videoRequested && !request.audioRequested && entry.isOwn(request.frame)),
      answer: async () => {
        // 選んだ後に閉じた窓は答えない（一覧から引き直す）
        const source = (await list()).find(s => String(s.id) === id);
        return source ? { video: source } : {};
      },
    });
    return true;
  });

  return {
    /** 窓を載せる。窓が閉じたら消す */
    register(contents, { trusted, isOwn, displayMedia }) {
      table.set(contents, { trusted, isOwn, displayMedia });
      contents.once?.('destroyed', () => { if (table.get(contents)?.displayMedia === displayMedia) table.delete(contents); });
    },
    /** 権限の要求のうち、開いている間の共有（media で種類が空）を通すか */
    allowsPermission(displayMedia, permission, details) {
      return displayMedia.allowsPermission(permission, details, 'call-share');
    },
  };
}

module.exports = { createCallShare, sourceKind, ARM_MS };
