import { copyIcon, checkIcon } from './icons.mjs';
import { t } from './i18n.mjs';
import { writeClipboard } from './clipboard.mjs';

// 結果を1.8秒だけボタンに出し、元のアイコンとラベルへ戻す。
// 連打しても最後の1回だけが残るよう、タイマーはボタンに持たせる。
function flash(button, { icon, title, restoreIcon = copyIcon, restoreTitle }) {
  const label = (node, text) => { node.title = text; node.setAttribute('aria-label', text); };
  button.innerHTML = icon;
  label(button, title);
  clearTimeout(button.copyTimer);
  button.copyTimer = setTimeout(() => { button.innerHTML = restoreIcon; label(button, restoreTitle); }, 1800);
}

/**
 * Copy a path from a file action and report the result on its button.
 */
export async function copyText(button, text, label) {
  if (await writeClipboard(text)) flash(button, { icon: checkIcon, title: t('timeline.code.copied'), restoreTitle: label });
  else flash(button, { icon: copyIcon, title: t('timeline.code.copyFailed'), restoreTitle: label });
}
