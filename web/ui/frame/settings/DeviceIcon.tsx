import './remote-settings.css';

/** 中継先・端末・データの保存先の絵。Pleiad Plus は色つきのロゴ、そのほかは線の絵 */
export function DeviceIcon({ name }: { name: string }) {
  if (name === 'plus') {
    return <svg className="hs-icon" viewBox="0 0 96 96" width="18" height="18" aria-hidden="true">
      <g transform="translate(0 -3)">
        <path className="hs-icon-fill-ink" d="M8 8H57C77 8 88 22 88 42C88 48 87 53 84 58C78 68 65 72 48 75L30 78C30 85 20 91 8 94V73C8 64 16 58 30 55L50 50C61 47 66 36 55 32H31C16 32 8 24 8 8Z" />
        <path className="hs-icon-fill-accent" d="M55 32C68 33 80 44 84 58C78 68 65 72 48 75L30 78V55L50 50C61 47 66 36 55 32Z" />
        <path className="hs-icon-fill-primary" d="M30 55V78C30 85 20 91 8 94V73C8 64 16 58 30 55Z" />
      </g>
    </svg>;
  }
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
    {name === 'server' && <><rect x="3" y="4" width="18" height="6" rx="2" /><rect x="3" y="14" width="18" height="6" rx="2" /><path d="M7 7h.01M7 17h.01" /></>}
    {name === 'phone' && <><rect x="7" y="2.5" width="10" height="19" rx="2" /><path d="M11 18h2" /></>}
    {name === 'tablet' && <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M11 18h2" /></>}
    {name === 'laptop' && <path d="M5 17V7a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v10M2.5 19.5h19" />}
    {name === 'monitor' && <><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M9 20h6M12 16v4" /></>}
  </svg>;
}
