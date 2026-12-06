// パスの文字を扱う純粋な関数（入力欄の作業場所のポップ・フォルダーの簡易ブラウザーが使う。画面を持たない）。

/** ひとつ上のフォルダー（D:\work\my-app → D:\work、D:\work → D:\）。根なら null */
export function parentOf(p) {
  const s = String(p ?? "").replace(/[\\/]+$/, "");
  const at = Math.max(s.lastIndexOf("\\"), s.lastIndexOf("/"));
  if (at < 0) return null;
  const up = s.slice(0, at);
  if (/^[A-Za-z]:$/.test(up)) return `${up}\\`;
  return up || (s.startsWith("/") ? "/" : null);
}

/** パスの末尾（D:\work\my-app → my-app）。ドライブの根はそのまま */
export function baseName(p) {
  const parts = String(p ?? "").split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] + (parts.length === 1 && /:$/.test(parts[0]) ? "\\" : "") : String(p ?? "");
}
