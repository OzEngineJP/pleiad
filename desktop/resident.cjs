// ホストとして常駐する（docs/specs/remote-relay.md）。リモートの常駐がオン、または有効なルーティンがあれば、窓を閉じてもトレイに残し、
// 選んだ規則でスリープを防ぐ。設定と状態はサーバーが持ち、parentPort の { type: 'resident', state } で届く
// （core/remote/resident.mjs の residentSignal）。main.cjs からは createResident と、窓の close での keepOnClose() だけを使う。
//
//   state = { remote, routines, sleep: 'working'|'off', working, running, waiting, devices, relay, locale }
//
// スリープ: 'working' はターンが走っているか承認待ちがある間だけ powerSaveBlocker.start('prevent-app-suspension')。
// 既定は 'off'（防がない）。画面は消えてよい。リモートが無効なら何もしない。

/** スリープを防ぐべきか */
function sleepWanted(state) {
  if (!state?.remote) return false;
  if (state.sleep === 'off') return false;
  return Boolean(state.working);
}

/** 窓を閉じてもホストを続けるか（トレイに残す）。リモートが有効か有効なルーティンがあれば、いつも続ける（設定ではない） */
function keepRunning(state) {
  return Boolean(state?.remote || state?.routines > 0);
}

// 文言は web/locales/<言語>/desktop.json（desktop/i18n.cjs）。言語はサーバーが送る state.locale（画面の言語）に従う
const i18n = require('./i18n.cjs');
const translator = lang => (key, vars = {}) => i18n.t(key, { ...vars, lng: lang });

/**
 * @param deps.Tray / deps.Menu / deps.powerSaveBlocker  Electron のもの（試験では差し替える）
 * @param deps.icon      トレイのアイコンのパス
 * @param deps.getWindow ローカルの窓
 * @param deps.quit      「終了」。main の closeSafely（実行中なら今と同じ確認）
 */
function createResident({ Tray, Menu, powerSaveBlocker, nativeImage, icon, getWindow, quit, platform = process.platform }) {
  let state = null, tray = null, blocker = null;
  let ringing = false, markedIcon;

  function trayIcon() {
    if (!ringing) return icon;
    if (markedIcon) return markedIcon;
    const size = 32;
    const bitmap = nativeImage.createFromPath(icon).resize({ width: size, height: size }).toBitmap();
    // 右上に白縁の赤い丸を重ねる（Windows の BGRA）。
    for (let y = 0; y < 16; y++) for (let x = 16; x < size; x++) {
      const distance = Math.hypot(x - 23.5, y - 7.5);
      if (distance <= 8) bitmap.writeUInt32LE(distance <= 6 ? 0xffef344a : 0xffffffff, (y * size + x) * 4);
    }
    markedIcon = nativeImage.createFromBitmap(bitmap, { width: size, height: size });
    return markedIcon;
  }

  function show() {
    const window = getWindow();
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show(); window.focus();
  }

  function menu() {
    const t = translator(state?.locale === 'ja' ? 'ja' : 'en');
    // i18n-dynamic: resident.relay.
    const relay = t(`resident.relay.${state?.relay ?? 'disabled'}`);
    const summary = t('resident.summary', { relay, devices: state?.devices ?? 0, running: state?.running ?? 0 });
    const routines = state?.routines > 0 ? t('resident.routines', { count: state.routines }) : null;
    return {
      tooltip: `Pleiad · ${summary}${routines ? ' · ' + routines : ''}`,
      menu: Menu.buildFromTemplate([
        { label: summary, enabled: false },
        ...(routines ? [{ label: routines, enabled: false }] : []),
        { type: 'separator' },
        { label: t('resident.open'), click: show },
        { label: t('resident.quit'), click: () => { show(); quit(); } },
      ]),
    };
  }

  function paintTray(restoreHidden = true) {
    if (!keepRunning(state) && !ringing) {
      if (!tray) return;
      tray.destroy(); tray = null;
      // トレイだけが入口だった（窓を閉じていた）なら、窓を出し直す。出さないと Pleiad に戻る道が無い
      const window = getWindow();
      if (restoreHidden && window && !window.isDestroyed() && !window.isVisible()) show();
      return;
    }
    if (!tray) {
      tray = new Tray(trayIcon());
      // Windows・Linux はアイコンを押すと開く。macOS はメニューを出す（メニューバーの作法）
      if (platform !== 'darwin') tray.on('click', show);
    }
    const { tooltip, menu: contextMenu } = menu();
    tray.setToolTip(tooltip);
    tray.setContextMenu(contextMenu);
  }

  function paintSleep() {
    const want = sleepWanted(state);
    if (want && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension');
    if (!want && blocker !== null) {
      if (powerSaveBlocker.isStarted(blocker)) powerSaveBlocker.stop(blocker);
      blocker = null;
    }
  }

  return {
    update(next) {
      state = next && typeof next === 'object' ? next : null;
      paintTray();
      paintSleep();
    },
    /** 窓の close で呼ぶ。true なら窓を隠すだけにする */
    keepOnClose: () => keepRunning(state),
    setRinging(active) {
      if (ringing === active) return;
      ringing = active;
      // 常駐しない場合は着信の間だけ置く。期限切れで窓を前に出さない。
      if (!tray || !keepRunning(state)) paintTray(false);
      else tray.setImage(trayIcon());
    },
    show,
    /** 状態（試験用） */
    get blocking() { return blocker !== null; },
    get hasTray() { return tray !== null; },
    dispose() {
      tray?.destroy(); tray = null;
      if (blocker !== null && powerSaveBlocker.isStarted(blocker)) powerSaveBlocker.stop(blocker);
      blocker = null;
    },
  };
}

/** main.cjs からの取り付け。worker の知らせを受け、macOS の Dock を押したときにも窓を出す */
function attachResident({ app, worker, ...deps }) {
  const { Tray, Menu, powerSaveBlocker, nativeImage } = require('electron');
  const resident = createResident({ Tray, Menu, powerSaveBlocker, nativeImage, ...deps });
  worker.on('message', message => { if (message?.type === 'resident') resident.update(message.state); });
  app.on('activate', () => resident.show());
  app.on('will-quit', () => resident.dispose());
  return resident;
}

module.exports = { createResident, attachResident, sleepWanted, keepRunning };
