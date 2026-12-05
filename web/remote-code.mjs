// 端末がつなぎたいと言ってきたときの確認（承認のダイアログ）が使う、文言の小さな部品。
// 承認のダイアログは起動のときから画面にいるので、QR の部品（vendor/qrcode-generator.mjs）を引く web/remote-state.mjs とは分けて、
// 最初の画面の束に QR を入れない。web/remote-state.mjs が同じ名前で再び出す（呼び出し側は今までどおり）。
import { t } from './i18n.mjs';

/** 確認コードを 3 桁ずつに分ける（「482 193」）。6 桁でなければそのまま */
export function formatCode(code) {
  const s = String(code ?? '');
  return /^\d{6}$/.test(s) ? `${s.slice(0, 3)} ${s.slice(3)}` : s;
}

/** 端末の種類の名前。知らない値はそのまま */
export function platformName(platform) {
  const key = String(platform ?? '').toLowerCase();
  // i18n-dynamic: settings.remote.platform.
  return ['desktop', 'ios', 'android', 'browser'].includes(key) ? t(`settings.remote.platform.${key}`) : String(platform ?? '');
}
