import type { ReactNode } from 'react';
import { MORE_PATH } from '../../icons.mjs';
import { inkVar, type InkColor } from './ink';

// プレビューの印（モック pages/02/icons.html と同じ形。24 の枠、線 1.6）
const ICONS: Record<string, ReactNode> = {
  select: <path d="M6 4l12 7.5-5.4 1.3 3.1 5.7-2.3 1.2-3.1-5.7L6 18z" />,
  hand: <path d="M8 13V6.5a1.5 1.5 0 0 1 3 0V12M11 11V4.5a1.5 1.5 0 0 1 3 0V12M14 11V5.5a1.5 1.5 0 0 1 3 0V13M17 12V8.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1.5a6 6 0 0 1-4.8-2.4L4.3 14.4a1.5 1.5 0 0 1 2.3-1.9L8 14" />,
  pencil: <path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4" />,
  rect: <rect x="4.5" y="6" width="15" height="12" rx="1.5" />,
  comment: <><path d="M20 11.5a7.5 7.5 0 0 1-10.9 6.7L4 19.5l1.3-4.6A7.5 7.5 0 1 1 20 11.5z" /><path d="M12.5 8.5v6M9.5 11.5h6" /></>,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" /></>,
  'eye-off': <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" /><path d="M4 4l16 16" /></>,
  minus: <path d="M5 12h14" />,
  plus: <path d="M12 5v14M5 12h14" />,
  fit: <path d="M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3" />,
  copy: <><path d="M10 8h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>,
  share: <path d="M12 4v11M8 8l4-4 4 4M6 12v6a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-6" />,
  // メニューの「…」はどこでも縦の 3 点（web/icons.mjs の MORE_PATH。tests/unit/more-icon.mjs が見る）
  more: <path d={MORE_PATH} />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  /** 消す（発言・bot を消すのと同じ形。web/icons.mjs の trashIcon） */
  trash: <path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" />,
  check: <path d="m5 12 4 4L19 6" />,
  pin: <path d="M9 4h6l-1 5 3.5 3.5V14h-11v-1.5L10 9zM12 14v6" />,
  'pin-on': <><path className="solid" d="M9 4h6l-1 5 3.5 3.5V14h-11v-1.5L10 9z" /><path d="M12 14v6" /></>,
  max: <rect x="5" y="5" width="14" height="14" rx="3" />,
  restore: <><rect x="5" y="8.5" width="10.5" height="10.5" rx="2.5" /><path d="M8.5 5.5h7.5a3 3 0 0 1 3 3V16" /></>,
  panel: <><rect x="3" y="4.5" width="18" height="15" rx="3.5" /><path d="M14 4.5v15" /></>,
  popout: <><path d="M14 4h6v6M20 4l-8 8" /><path d="M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4" /></>,
  file: <><path d="M4 4h10l6 6v10H4z" /><path d="M14 4v6h6" /></>,
  image: <><path d="M4 5h16v14H4z" /><path d="M4 16l5-5 4 4 2-2 5 5" /><path d="M15.5 9.5h.01" /></>,
  film: <><rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="M10 9.5v5l4.5-2.5z" /></>,
  code: <path d="M9 7l-5 5 5 5M15 7l5 5-5 5" />,
  doc: <><path d="M5 4h14v16H5z" /><path d="M8.5 9h7M8.5 12.5h7M8.5 16h4" /></>,
  flow: <><rect x="3.5" y="4" width="7" height="5" rx="1.5" /><rect x="13.5" y="15" width="7" height="5" rx="1.5" /><path d="M7 9v4a2 2 0 0 0 2 2h4.5" /></>,
  pdf: <><path d="M4 4h10l6 6v10H4z" /><path d="M14 4v6h6M8 15h8M8 12h4" /></>,
  globe: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.2 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.2-3.5-8.5S9.6 5.9 12 3.5z" /></>,
  table: <path d="M3 5h18v14H3zM3 10h18M3 15h18M10 5v14" />,
  braces: <path d="M9 4H8a2 2 0 0 0-2 2v3.5a2 2 0 0 1-2 2.5 2 2 0 0 1 2 2.5V18a2 2 0 0 0 2 2h1M15 4h1a2 2 0 0 1 2 2v3.5a2 2 0 0 0 2 2.5 2 2 0 0 0-2 2.5V18a2 2 0 0 1-2 2h-1" />,
  diff: <path d="M8 4v8M4 8h8M4 18h8M16 4v16M13 17l3 3 3-3" />,
  play: <path className="solid" d="M8 5.5v13l10.5-6.5z" />,
  pause: <path d="M8 5.5v13M16 5.5v13" />,
  left: <path d="M15 5l-7 7 7 7" />,
  right: <path d="M9 5l7 7-7 7" />,
  down: <path d="M6 9l6 6 6-6" />,
  chat: <path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12z" />,
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  download: <path d="M12 4v11M8 12l4 4 4-4M5 19h14" />,
};

export function PvIcon({ name, className = '' }: { name: string; className?: string }) {
  return <svg className={`pv-i ${className}`.trim()} viewBox="0 0 24 24" aria-hidden="true">{ICONS[name] ?? ICONS.file}</svg>;
}

/** 書き込みの色の丸（色は svg の fill にだけ置く） */
export function InkDot({ color, size = 14, className = 'dot' }: { color: InkColor; size?: number; className?: string }) {
  return <svg className={className} width={size} height={size} viewBox="0 0 14 14" aria-hidden="true">
    <circle cx="7" cy="7" r="7" style={{ fill:inkVar(color) }} />
  </svg>;
}
