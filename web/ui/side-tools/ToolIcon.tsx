import { COPY_PATHS, MORE_PATH } from '../../icons.mjs';

const paths = {
  copy: COPY_PATHS,
  folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  file: ['M4 4h10l6 6v10H4z', 'M14 4v6h6'],
  close: ['M6 6l12 12M18 6L6 18'],
  gap: ['M5 12h.01M12 12h.01M19 12h.01'],
  archive: ['M3.5 5h17v4h-17zM5 9v10h14V9M10 13h4'],
  undo: ['M9 14L4 9l5-5', 'M4 9h10a6 6 0 0 1 0 12h-3'],
  branch: ['M6.75 7.8v8.4M17.25 10.5c0 3.3-2.4 4.35-5.4 4.8-2.85.45-5.1 1.05-5.1 2.1'],
  chevron: ['M9 5l7 7-7 7'],
  diff: ['M8 4v7M4.5 7.5h7M12.5 18h7', 'M19 5 5 19'],
  chat: ['M4.5 5.5h15v10.5H10l-5.5 4z', 'M12 8.2v5M9.5 10.7h5'],
  more: [MORE_PATH],
};

export function ToolIcon({ name }: { name: keyof typeof paths }) {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
    {name === 'branch' && <><circle cx="6.75" cy="5.4" r="2.4" /><circle cx="6.75" cy="18.6" r="2.4" /><circle cx="17.25" cy="8.1" r="2.4" /></>}
    {paths[name].map(path => <path key={path} d={path} strokeWidth={name === 'gap' || name === 'more' ? 2.6 : undefined} />)}
  </svg>;
}
