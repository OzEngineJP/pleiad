// 右パネル「Claude の Chrome」の固定タブの道具の列に置く、プロフィールの選択 pill（docs/specs/web.md「プロフィール」）。
// .cp-profile-slot へ差し込み、今のプロフィールの名前（メモがあれば弱い字）を出す。
// 押すと web/chrome-profile-menu.mjs の profileMenuItems でメニューを出し、選ぶと browser.useProfile を呼ぶ。
import { t as translate } from './i18n.mjs';
import { notify } from './file-actions.mjs';
import { profileMenuItems } from './chrome-profile-menu.mjs';
import { noteOf, profileLabel } from './chrome-profile-model.mjs';

/**
 * プロフィール選択の pill とメニューを管理する。
 * @param {object} options
 * @param {HTMLElement} options.slot 差し込み口（.cp-profile-slot）
 * @param {Function} options.mount プロフィール選択の表示を取り付ける
 * @param {(command: string, args: object) => Promise<any>} options.operations プロフィールの操作
 * @param {(x: number, y: number, items: any[], title: string, opts?: object) => void} options.showMenu コンテキストメニュー表示
 * @param {() => string | null} options.getSessionId 今の会話の id
 * @param {() => object} [options.getPrefs] 設定
 * @param {() => object} [options.getHostCaps] ホストの能力
 * @param {() => void} [options.openSettings] 設定 › ブラウザーを開く
 * @param {() => boolean} [options.canUseProfile] プロフィール選択が可能かどうかの追加判定
 * @param {(ref: { browser: string, dir: string }) => void} [options.onPick] プロフィール選択時コールバック
 * @param {(key: string, vars?: object) => string} [options.t]
 */
export function setupChromeProfilePill({
  slot,
  mount,
  operations,
  showMenu,
  getSessionId,
  getPrefs = () => ({}),
  getHostCaps = () => null,
  openSettings = null,
  canUseProfile = null,
  onPick = null,
  t = translate,
} = {}) {
  let profiles = null;   // [{ browser, dir, name, note }] | null
  let current = null;    // { browser, dir } | null
  let busy = null;       // 'operating' | 'waiting' | 'human' | null
  let open = false;
  let disposed = false;
  let loadSeq = 0;
  const view = slot && mount(slot, { profile: null, onOpen });

  function hide() {
    profiles = null;
    current = null;
    busy = null;
    open = false;
    view?.update({ profile: null, onOpen });
  }

  function activeProfile() {
    if (!profiles?.length) return null;
    if (current) {
      const found = profiles.find(p => p.browser === current.browser && p.dir === current.dir);
      if (found) return found;
    }
    const prefs = getPrefs?.() ?? {};
    const want = prefs.chromeNewProfile;
    if (want) {
      const found = profiles.find(p => p.browser === want.browser && p.dir === want.dir);
      if (found) return found;
    }
    return profiles[0] ?? null;
  }

  function paint() {
    if (disposed || !view) return;
    if (!profiles?.length) {
      hide();
      return;
    }

    const profile = activeProfile();
    const label = profile ? profileLabel(profile, profiles) : (current?.dir || 'Chrome');
    const prefs = getPrefs?.() ?? {};
    const notes = Array.isArray(prefs.chromeProfileNotes) ? prefs.chromeProfileNotes : [];
    const note = profile ? (noteOf(notes, profile) || profile.note || '') : '';

    const fullTitle = note ? `${label} (${note})` : label;
    const busyReason = busy ? t(`chromeProfiles.busy.${busy}`) : '';
    view.update({ profile: {
      label, note, busy, open, title: busyReason || fullTitle,
      accessibleLabel: busy ? `${fullTitle} · ${busyReason || busy}` : fullTitle,
    }, onOpen });
  }

  function onOpen(anchor) {
    const sessionId = getSessionId?.();
    if (disposed || !profiles?.length || !sessionId) return;
    const r = anchor.getBoundingClientRect();
    open = true;
    paint();
    const items = profileMenuItems({
      profiles,
      notes: (getPrefs?.() ?? {}).chromeProfileNotes ?? [],
      current,
      busy,
      onPick: async (ref) => {
        if (disposed || getSessionId?.() !== sessionId) return;
        try {
          const res = await operations.useProfile({ sessionId, browser: ref.browser, profile: ref.dir });
          if (disposed || getSessionId?.() !== sessionId) return;
          current = res?.dir ? { browser: res.browser, dir: res.dir } : ref;
          paint();
          onPick?.(ref);
        } catch (error) {
          if (!disposed && getSessionId?.() === sessionId) notify?.(error?.message || t('chromeProfiles.switchFailed'));
        }
      },
      onManage: openSettings ? () => openSettings() : null,
      t,
    });
    const title = t('browser.chromeWindow.profileActions') || t('browser.chromeWindow.panel');
    showMenu?.(r.left, r.bottom + 4, items, title, {
      onClose: () => {
        open = false;
        paint();
      },
    });
  }

  async function load() {
    if (disposed) return;
    const seq = ++loadSeq;
    const id = getSessionId?.();
    if (!id) {
      hide();
      return;
    }

    const caps = getHostCaps?.();
    if (caps && caps.chromeBrowser === false && caps.chromeWindow === false) {
      hide();
      return;
    }

    if (canUseProfile && !canUseProfile()) {
      hide();
      return;
    }

    try {
      const res = await operations.listProfiles({ sessionId: id });
      if (seq !== loadSeq) return;
      if (!res || !Array.isArray(res.profiles)) {
        hide();
        return;
      }
      profiles = res.profiles;
      current = res.current ?? null;
      busy = res.busy ?? null;
      paint();
    } catch {
      if (seq !== loadSeq) return;
      hide();
    }
  }

  return {
    dispose() { disposed = true; loadSeq++; view?.dispose(); },
    refresh: load,
    onProfileEvent(ev) {
      const id = getSessionId?.();
      if (!id || ev?.sessionId !== id) return;
      if (ev?.profile) {
        current = { browser: ev.profile.browser, dir: ev.profile.dir };
        paint();
      }
      return load();
    },
    onStateChange: load,
  };
}
