// 試験の HTTP サーバーを、空いている番号で開く。
//
// OS が選ぶ番号には、fetch とブラウザーが断る番号（6667・10080 など）が混ざることがある（空き番号の範囲を 1024 からに広げた PC）。
// 当たると、サーバーは動いているのに「つながらない」で落ちるので、別の番号を取り直す。

/** fetch が断る番号のうち、1024 以上の物（https://fetch.spec.whatwg.org/#port-blocking） */
export const BLOCKED_PORTS = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

/** @param {import("node:net").Server} server @returns {Promise<number>} 開いた番号 */
export async function listenLocal(server) {
  for (;;) {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
    });
    const { port } = server.address();
    if (!BLOCKED_PORTS.has(port)) return port;
    await new Promise((resolve) => server.close(resolve));
  }
}
