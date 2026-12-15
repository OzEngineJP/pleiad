// 設定 › プラグインのフォルダー別の設定で使う、場所の名前（フォルダー名）の取り方。

/** パスの最後の名前（フォルダー名）。C:\dev\website → website */
export const placeName = (p) => {
  const s = String(p ?? '').replace(/[\\/]+$/, '');
  const m = s.match(/[^\\/]+$/);
  return m ? m[0] : s;
};
