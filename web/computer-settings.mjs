// 設定 › コンピューターの操作（docs/specs/desktop.md「設定と会話のデータ」）の共通の補助。画面は web/ui/frame/settings/ComputerSettings.tsx。

/** 行に出す所在。パッケージアプリは AUMID（パスが無い）。macOS は .app のパスかバンドル ID */
export function appLocation(row) {
  return row.path || row.id.replace(/^(exe|aumid|bundle):/, '');
}
