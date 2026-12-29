// 主の画面から、別ホストの会話のファイル・HTML・可視化をプレビューの窓で開くときの行き先（docs/specs/desktop.md）。
// 行き先（origin・隔離のポート・partition）は、main が持つ接続の記録（主の画面が開いた口の DeviceProxy）だけから決める。
// 画面が言うのは「どのホストの・どのページか」まで。リモートの窓を開いたことが無くても使える。
const { originOf } = require('./window-trust.cjs');

const HOST_ID = /^[a-z2-7]{26}$/;
const PROXY_COOKIE = 'pleiad_remote_token'; // core/remote/device-proxy.mjs の PROXY_COOKIE と同じ

/**
 * @param {object} o
 * @param {any} o.session                                  Electron の session
 * @param {(hostId: string) => string} o.partitionFor
 * @param {() => Promise<any>} o.device                    接続の記録（core/remote/device.mjs）
 * @param {(hostId: string) => boolean} o.opened           主の画面がそのホストへの口を開いているか
 * @param {(hostId: string) => { origin: string, contents: any } | null} [o.windowOf]  そのホストのリモートの窓
 * @param {(hostId: string) => void} [o.onStale]           行き先が替わった・使えなくなった（出ているタブを閉じる）
 */
function createHostPages({ session, partitionFor, device, opened, windowOf = () => null, onStale = () => {} }) {
  const pages = new Map(); // hostId -> { origin, proxy }

  /** 今の行き先（用意していなければ null）。出ているタブのページの頼みの検査に使う */
  function context(hostId) {
    const page = pages.get(hostId);
    return page ? { hostId, origin: page.origin, isolatedPort: page.proxy.isolatedPort || null, partition: partitionFor(hostId) } : null;
  }

  /**
   * partition の権限。断るのが基本で、コピーのボタン（clipboard-sanitized-write）だけ、このホストの origin をメインフレームに読んだものに通す
   * （プレビューの窓の view も、同じ partition・origin のホストの画面なので同じ扱い）。
   * 通話のマイク（media で audio だけ。映像は断る）は、リモートの窓の本体にだけ通す（main.cjs と同じ）
   */
  function limitPermissions(ses, hostId) {
    ses.setPermissionRequestHandler((contents, permission, callback, details) => {
      let own = false, screen = false;
      try {
        const from = details.isMainFrame ? originOf(details.requestingUrl) : null, win = windowOf(hostId);
        own = Boolean(from) && (from === win?.origin || from === pages.get(hostId)?.origin);
        screen = Boolean(win) && from === win.origin && contents === win.contents;
      } catch {}
      const audioOnly = permission === 'media' && Array.isArray(details?.mediaTypes) && details.mediaTypes.length > 0 && details.mediaTypes.every(type => type === 'audio');
      callback((own && permission === 'clipboard-sanitized-write') || (screen && audioOnly));
    });
  }

  /** 新しいタブを開く前に呼ぶ。つながっていれば、そのホストの partition に接続の資格を入れて行き先を返す。つながっていなければ null */
  async function prepare(hostId) {
    if (!HOST_ID.test(String(hostId)) || !opened(hostId)) return null;
    const proxy = await (await device()).proxy(hostId);
    if (!proxy?.port || proxy.status?.state !== 'connected') return null;
    const origin = `http://127.0.0.1:${proxy.port}`;
    if (pages.has(hostId) && pages.get(hostId).proxy !== proxy) drop(hostId); // つなぎ直しで口が作り直された。前の口のタブはもう読めない
    const ses = session.fromPartition(partitionFor(hostId));
    limitPermissions(ses, hostId);
    // プロキシが ?token= の応答で付けるものと同じ Cookie。ファイルのページの口は URL のトークンを受けない
    await ses.cookies.set({ url: origin, name: PROXY_COOKIE, value: proxy.token, path: '/', httpOnly: true, sameSite: 'strict' });
    if (!opened(hostId)) return null; // 待つ間に主の画面が口を閉じた・登録を外した
    pages.set(hostId, { origin, proxy });
    return context(hostId);
  }

  /** 行き先を忘れ、出ているタブを閉じる（登録解除・取り消し・Plus を使わない設定） */
  function drop(hostId) {
    if (!pages.delete(hostId)) return;
    onStale(hostId);
  }

  return {
    context, prepare, drop, limitPermissions,
    dropVia(via) { for (const [hostId, page] of [...pages]) if ((page.proxy.link?.via ?? 'own') === via) drop(hostId); },
  };
}

module.exports = { createHostPages };
