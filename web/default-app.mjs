// 「既定のアプリで開く」で開いてよい拡張子の正本。
// 画面（メニューに出すか）とサーバー・デスクトップ版の本体（実行を許すか）が同じ一覧を使う。
// 足すのは、既定のアプリで開いても中身が実行されない種類だけ。.js .py .ps1 .bat .cmd .vbs .wsf .hta .reg .url .lnk .scr .com
// .exe .msi .jar などは入れない。マクロを含みうる .docm .xlsm .pptm も入れない。HTML は「ブラウザーで開く」の側
export const DEFAULT_APP_EXTENSIONS = Object.freeze([
  // 文書
  '.txt', '.md', '.pdf', '.rtf', '.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp', '.csv', '.tsv',
  // 文字のデータ（開くと中身を見せるだけ）
  '.log', '.json', '.jsonl', '.yaml', '.yml', '.xml', '.toml', '.ini',
  // 画像
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.heic', '.tiff',
  // 音・動画
  '.mp3', '.wav', '.flac', '.m4a', '.ogg', '.mp4', '.mov', '.webm', '.mkv',
]);
const DEFAULT_APP_SET = new Set(DEFAULT_APP_EXTENSIONS);

/**
 * 既定のアプリで開いてよいファイルの名前か。名前だけを見る（フォルダーかどうか・リンクの実体は呼び出し側が確かめる）。
 * 最後の拡張子で決める（a.pdf.exe は .exe）。大文字小文字は区別しない。
 * 名前の見かけと開かれる物がずれる形は断る: NTFS の代替ストリーム（a.txt:x.exe）、末尾の . と空白（Windows が落として別の名前で開く）
 */
export function defaultAppAllowed(file) {
  if (typeof file !== 'string' || !file || /[\u0000-\u001f]/.test(file)) return false;
  const name = file.split(/[\\/]/).pop();
  if (!name || name.includes(':') || /[.\s]$/.test(name)) return false;
  const dot = name.lastIndexOf('.');
  return dot > 0 && DEFAULT_APP_SET.has(name.slice(dot).toLowerCase());
}
