// 旧アプリの固定プロパティは書き換えず、窓ごとに一方だけを読む。初回描画前は index.html でも同じ順で選ぶ。
/** @param {any} host */
export const desktopBridge = host => host?.pleiadDesktop ?? host?.plyDesktop;
/** @param {any} host */
export const remoteBridge = host => host?.pleiadRemote ?? host?.plyRemote;
