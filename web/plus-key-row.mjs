// 仮想のキー「Pleiad Plus」の見せ方の小さな決まり。選ぶ行そのものは web/ui/patterns/AiChoiceRow.tsx。
// 状態はサーバーの delegationRouting の plus（core/server.mjs の plusKeyInfo）。
import { lang } from './i18n.mjs';

/** 「{date} に戻ります」の date（resetAt を画面の言語の日付に。例 11月1日・Nov 1） */
export const resetDateText = resetAt =>
  resetAt ? new Intl.DateTimeFormat(lang, { month: 'long', day: 'numeric' }).format(new Date(resetAt)) : '';

/** Plus の行を出すか（state: off・PLEIAD_PLUS=0 のときは行ごと出さない） */
export const plusRowVisible = info => info && info.available !== false && info.state !== 'off';
