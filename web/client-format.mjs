import { t } from './i18n.mjs';
import { toolTimeShort } from './server-clock.mjs';

export const escText = (s) => {
  const n = document.createElement("span");
  n.textContent = String(s ?? "");
  return n.innerHTML;
};

/** @param {string | number | Date | null | undefined} at */
export const hhmm = at => at ? toolTimeShort(at) : '';

/**
 * 訳文を sys() に渡す HTML にする。訳文も差し込みの値もエスケープし、bold に挙げた差し込みだけ <b> で包む。
 * 訳文と HTML を混ぜないため、差し込みは印に置き換えて訳してから、エスケープした値に戻す
 */
function tHtml(key, params = {}, bold = []) {
  const slots = [];
  const opts = {};
  for (const [k, v] of Object.entries(params)) {
    if (k === "count") { opts.count = v; continue; }   // 複数形の選択に使う数。数字だけなのでそのまま
    opts[k] = `\u{E000}${slots.length}\u{E001}`;
    slots.push(bold.includes(k) ? `<b>${escText(v)}</b>` : escText(v));
  }
  return escText(t(key, opts)).replace(/\u{E000}(\d+)\u{E001}/gu, (_, i) => slots[Number(i)]);
}
/** sys(html.t('キー', 差し込み, 太字にする差し込み))。.t の形にしておくと tests/lint-i18n.mjs がキーを拾う */
export const html = { t: tHtml };
