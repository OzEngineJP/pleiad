import { useState, type CSSProperties } from 'react';
import './avatar.css';

/** 顔に出す名前の 1 字（表示名、無ければメールの先頭）。空なら ? */
export function accountInitial(name: string | undefined) {
  return Array.from((name ?? '').trim())[0]?.toUpperCase() || '?';
}

/**
 * Plus のアカウントの顔（脇の下の丸・アカウントのメニューの頭・設定の行・スマホのアカウントの画面）。
 * 名前の 1 字をいつも描き、画像（src）が読めたらその上に重ねる。読み込み中と読めなかったときは 1 字のまま
 * （くるくる・壊れた画像の印は出さない）。版が替わったときは、新しい画像が読めるまで前の画像を出しておく。
 * 見た目（大きさ・地の色・字）は className の今の部品（side-av・rm-av）が決める。画像は描いた所の分だけ読む。
 */
export function AccountFace({ name, src, className, style }: { name: string | undefined; src?: string; className: string; style?: CSSProperties }) {
  const [loaded, setLoaded] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const shown = src && loaded === src ? src : src && failed !== src ? loaded : undefined;
  const pending = src && loaded !== src && failed !== src ? src : undefined;
  return <span className={`account-face ${className}`} style={style} aria-hidden="true">
    {accountInitial(name)}
    {shown && <img key={shown} className="account-face-img" src={shown} alt="" draggable={false} />}
    {pending && <img key={pending} className="account-face-img" data-pending="" src={pending} alt="" draggable={false} decoding="async"
      onLoad={() => setLoaded(pending)} onError={() => setFailed(pending)} />}
  </span>;
}
