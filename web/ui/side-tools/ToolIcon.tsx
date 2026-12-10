import { COPY_PATHS, GAP_PATH, MORE_PATH } from '../../icons.mjs';

const paths = {
  copy: COPY_PATHS,
  folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  file: ['M4 4h10l6 6v10H4z', 'M14 4v6h6'],
  close: ['M6 6l12 12M18 6L6 18'],
  back: ['M15 5l-7 7 7 7'],
  expand: ['M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7'],
  collapse: ['M20 10h-6V4M4 14h6v6M14 10l6-6M10 14l-6 6'],
  // 別ウィンドウで開く（窓から右上へ出る矢印）と、元のウィンドウに戻す（右上から窓へ入る矢印）
  popout: ['M10 5H5v14h14v-5', 'M14 4h6v6M20 4l-9 9'],
  dock: ['M10 5H5v14h14v-5', 'M12 6v6h6M12 12l8-8'],
  refresh: ['M19.5 12a7.5 7.5 0 1 1-2.2-5.3', 'M19.5 4.5v4.8h-4.8'],
  collapseAll: ['M7 4l5 5 5-5M7 20l5-5 5 5'],
  locate: ['M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3'],
  graphTab: ['M7 7.7v8.6M14.8 12H12a5 5 0 0 1-5-5'],
  worktreeTab: ['M2.5 12H8M19 5.5h-9a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9M16.5 3 19.2 5.5 16.5 8M16.5 16l2.7 2.5-2.7 2.5'],
  gap: [GAP_PATH],
  archive: ['M3.5 5h17v4h-17zM5 9v10h14V9M10 13h4'],
  undo: ['M9 14L4 9l5-5', 'M4 9h10a6 6 0 0 1 0 12h-3'],
  branch: ['M6.75 7.8v8.4M17.25 10.5c0 3.3-2.4 4.35-5.4 4.8-2.85.45-5.1 1.05-5.1 2.1'],
  tag: ['M3.5 11.6V4.5a1 1 0 0 1 1-1h7.1l9 9-8.1 8.1z'],
  cloud: ['M7 18.5h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 9.6 4.5 4.5 0 0 0 7 18.5z'],
  chevron: ['M9 5l7 7-7 7'],
  diff: ['M8 4v7M4.5 7.5h7M12.5 18h7', 'M19 5 5 19'],
  chat: ['M4.5 5.5h15v10.5H10l-5.5 4z', 'M12 8.2v5M9.5 10.7h5'],
  jump: ['M18.75 5.25v6a3 3 0 0 1-3 3H5.25M9.75 9l-4.5 5.25 4.5 5.25'],
  list: ['M9 6.5h11M9 12h11M9 17.5h11'],
  tree: ['M4 5h7M7 5v13.5h4M7 12h4', 'M14 12h6M14 18.5h6M14 5h6'],
  more: [MORE_PATH],
};

export function ToolIcon({ name }: { name: keyof typeof paths }) {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
    {name === 'branch' && <><circle cx="6.75" cy="5.4" r="2.4" /><circle cx="6.75" cy="18.6" r="2.4" /><circle cx="17.25" cy="8.1" r="2.4" /></>}
    {name === 'tag' && <circle cx="8" cy="8" r="1.4" />}
    {name === 'locate' && <><circle cx="12" cy="12" r="6.5" /><circle cx="12" cy="12" r="1.6" /></>}
    {name === 'graphTab' && <><circle cx="7" cy="5.5" r="2.2" /><circle cx="7" cy="18.5" r="2.2" /><circle cx="17" cy="12" r="2.2" /></>}
    {name === 'list' && [6.5, 12, 17.5].map(y => <circle key={y} cx="4.8" cy={y} r=".9" />)}
    {paths[name].map(path => <path key={path} d={path} strokeWidth={name === 'gap' || name === 'more' ? 2.6 : undefined} />)}
  </svg>;
}
