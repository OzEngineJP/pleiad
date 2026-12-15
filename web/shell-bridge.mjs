// 旧アプリの固定プロパティは書き換えず、窓ごとに一方だけを読む。初回描画前は index.html でも同じ順で選ぶ。
// TypeScript の画面で使う機能。古い版のフォルダー選択は文字列以外の形でも返る。
/** @typedef {{ chooseFolder?: () => Promise<string | {path?: string, 0?: string} | null> }} DesktopBridge */
/** @typedef {import('./ui/frame/MobileMenuDialogs').MobileRemoteBridge} RemoteBridge */

/** @param {(Window & {pleiadDesktop?: DesktopBridge, plyDesktop?: DesktopBridge}) | undefined} host */
export const desktopBridge = host => host?.pleiadDesktop ?? host?.plyDesktop;
/** @param {(Window & {pleiadRemote?: RemoteBridge, plyRemote?: RemoteBridge}) | undefined} host */
export const remoteBridge = host => host?.pleiadRemote ?? host?.plyRemote;
