// 設定 › 通知（docs/design.md「通知」）の、画面（web/ui/frame/settings/NotificationSettings.tsx）が使う文言と状態の取り方。
import { t, fmt } from './i18n.mjs';

/** 最後に送った時刻。今日なら時刻、それより前なら日付。無ければ「まだ送っていません」 */
export function lastSentText(iso, now = Date.now()) {
  if (!iso) return t('settings.notify.phone.never');
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return t('settings.notify.phone.never');
  const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
  const when = sameDay ? fmt.time(at, { hour: '2-digit', minute: '2-digit' })
    : fmt.dateTime(at, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return t('settings.notify.phone.lastSent', { when });
}

/**
 * スマホの行の状態。通知を受け取る設定は端末が持ち（devices[].notify.enabled）、ホスト側の停止（muted）はこの画面が切り替える。
 * { on, switchable, hint }。on は実際に届く状態、switchable はこの画面で切り替えられるか
 */
export function phoneState(device) {
  const n = device?.notify ?? {};
  if (!n.registered || !n.enabled) return { on: false, switchable: false, hint: n.registered ? t('settings.notify.phone.offOnPhone') : '' };
  return { on: n.muted !== true, switchable: true, hint: '' };
}
