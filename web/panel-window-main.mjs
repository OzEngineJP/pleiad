// メインの画面の側の「右パネルを別ウィンドウで開く」（docs/specs/web.md「右パネルの別ウィンドウ」）。
// 別ウィンドウとのやり取りは web/panel-window-link.mjs、別ウィンドウの中身は web/panel-window.mjs。
// 出すのは自分の PC の画面（web・デスクトップ）で、幅 760px を超える通常の表示だけ。狭い画面・会話だけの窓・Plus のブラウザー・
// 遠隔のホストの窓・作業のダイアログ（右パネルの側が出さない）には出さない。
// 切り出している間、メインの #filePreview は閉じたまま。ファイル・git・ブラウザーを開く頼みは別ウィンドウへ回り、そちらを前に出す。
import { createPanelWindowHost, panelWindowUrl } from './panel-window-link.mjs';

const NARROW = '(max-width:760px)';
// web の別ウィンドウの大きさ（デスクトップは主プロセスが決める）
const WEB_WINDOW = 'popup,width=720,height=860';

/**
 * @param {{ state: { current: string|null, cwd?: string|null }, runtime: { osActions: boolean, conversationOnly?: boolean },
 *   plusBrowser: () => unknown, panels: () => any, useFile: (file: object, sessionId: string) => unknown,
 *   useText: (text: string, sessionId: string) => unknown, jump: (event: object, sessionId: string) => unknown,
 *   onChange?: () => void, desktop?: any, storage?: Storage, media?: (query: string) => MediaQueryList }} options
 */
export function createMainPanelWindow({ state, runtime, plusBrowser, panels, useFile, useText, jump, onChange = () => {},
  desktop = globalThis.plyDesktop, storage = globalThis.sessionStorage, media = query => globalThis.matchMedia(query) }) {
  const narrow = media(NARROW);
  let selected = null;
  const bridge = desktop?.panelWindow ?? null;
  const allowed = () => runtime.osActions === true && !globalThis.plyRemote && !plusBrowser() && !runtime.conversationOnly && !narrow.matches;

  function openWebWindow(pairId) {
    const token = new URL(location.href).searchParams.get('token');
    const opened = globalThis.open(panelWindowUrl(location.origin, pairId, token), `pleiad-panel-${pairId}`, WEB_WINDOW);
    return Boolean(opened);
  }

  // 主プロセスが窓を作る。断られた・失敗したら、窓が消えたのと同じ扱いで右パネルをこの窓へ戻す
  function openDesktopWindow(pairId) {
    Promise.resolve(bridge.open(pairId)).then(ok => { if (ok === false) host.windowGone(pairId); }, () => host.windowGone(pairId));
    return true;
  }

  const host = createPanelWindowHost({
    storage,
    current: () => ({ sessionId: state.current ?? null, cwd: state.cwd ?? null }),
    openWindow: pairId => (bridge ? openDesktopWindow(pairId) : openWebWindow(pairId)),
    // web の窓は別ウィンドウが自分で前に出る（focus の知らせ）。デスクトップは主プロセスが前に出す
    focusWindow: pairId => bridge?.focus(pairId),
    onOut() { panels().close(false); panels().windowChanged(); onChange(); },
    async onReturn(snapshot) {
      panels().windowChanged();
      onChange();
      if (!snapshot || !state.current) return;
      const opened = await panels().restore(snapshot, state.current);
      // ファイル・コンテキストは持ち帰らない。中身を開いていた窓を OS の ✕ で閉じたら、パネル（ブラウザー）を開き直す
      if (!opened && snapshot.panel) await panels().openBrowser(state.current);
    },
    useFile, useText, jump,
  });
  // デスクトップの主プロセスが、OS の ✕ で閉じた窓を知らせる（窓が知らせる前に消えたときの控え）
  bridge?.onClosed?.(pairId => host.windowGone(pairId));
  narrow.addEventListener('change', () => panels().windowChanged());
  addEventListener('pagehide', event => { if (!event.persisted) host.leave(); });

  return {
    /** 右パネルの見出しに出すボタン（web/side-panel.mjs の withWindowButton） */
    windowButton: () => (allowed() ? 'popout' : null),
    onWindowButton(kind) {
      if (kind !== 'popout' || !allowed()) return;
      if (host.state !== 'docked') { host.focus(); return; }
      const snapshot = panels().snapshot();
      if (host.popout(snapshot)) { panels().close(false); onChange(); }
    },
    /** 開く頼みを別ウィンドウへ回す。回したら true（web/ui/side-tools/panel.mjs の sendElsewhere） */
    sendElsewhere: request => host.state !== 'docked' && request.sessionId === state.current && host.open(request),
    get out() { return host.state !== 'docked'; },
    /** 会話・作業場所が替わったら別ウィンドウへ知らせる（頭の行の描き直しのたびに呼ばれるので、替わったときだけ） */
    sessionChanged() {
      const key = `${state.current ?? ''}\n${state.cwd ?? ''}`;
      if (key === selected && host.state === 'out') return;
      selected = key;
      host.select();
    },
    rejoin: () => host.rejoin(),
    focus: () => host.focus(),
  };
}
