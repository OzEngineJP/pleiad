// 画面（本体の窓）が window.open・target=_blank・外のオリジンへの遷移で外へ出そうとした URL を、既定のブラウザーで開いてよい形にする。
// http と https だけ通す（設定・認証・PR のリンクは target=_blank の素の a で、会話のリンクの md-link を通らずここへ来る。
// localhost の http もここで通る）。資格情報つき・ほかのスキーム・壊れた URL は null（黙って捨てる）
function externalUrl(url) {
  try {
    const u = new URL(url);
    if ((u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password) return u.href;
  } catch {}
  return null;
}

// ページの本文のメールのリンク（mailto:）を、既定のメールアプリへ渡してよい形にする。画面のリンク（pleiad:open-external）だけで使い、
// window.open・遷移・リモートの窓の出口（externalUrl）は http と https のままにする。空白・制御文字を含むもの・ほかのスキームは null
function mailUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'mailto:' && typeof url === 'string' && !/[\s\x00-\x1f]/.test(url)) return u.href;
  } catch {}
  return null;
}

module.exports = { externalUrl, mailUrl };
