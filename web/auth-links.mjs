import { el } from './dom.mjs';
import { loadReactEntry } from './react-entry.mjs';

// ログインの値は URL または端末で打つコマンド。ブラウザーで開くのは http(s) だけ。
export const isLoginUrl = value => /^https?:\/\//i.test(value);

/** 設定のカードが React のログイン操作を差し込むための取り付け先。 */
export function authLinks(url, { cls = 'btn' } = {}) {
  const value = String(url ?? '');
  if (!value) return null;
  const row = el('div', 'auth-links');
  void loadReactEntry().then(({ mountAuthLinks }) => {
    if (row.isConnected) mountAuthLinks(row, value, cls);
  });
  return row;
}
