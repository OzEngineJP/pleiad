import './patterns.css';

/** 設定の中で、直しが要る行の頭に置く「!」の丸（会話の画面の三角 .warn-mark とは別の印）。意味は隣の文が持つので、読み上げには出さない */
export function WarnMark() {
  return <svg className="setting-warn-mark" viewBox="0 0 14 14" aria-hidden="true">
    <circle cx="7" cy="7" r="7" /><path d="M7 3.6v4.2M7 10.3v.01" />
  </svg>;
}
