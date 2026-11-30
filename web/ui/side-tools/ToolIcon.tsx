import { COPY_PATHS } from '../../icons.mjs';

const paths = {
  copy: COPY_PATHS,
  folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  file: ['M4 4h10l6 6v10H4z', 'M14 4v6h6'],
  close: ['M6 6l12 12M18 6L6 18'],
  gap: ['M5 12h.01M12 12h.01M19 12h.01'],
  archive: ['M3.5 5h17v4h-17zM5 9v10h14V9M10 13h4'],
  undo: ['M9 14L4 9l5-5', 'M4 9h10a6 6 0 0 1 0 12h-3'],
};

export function ToolIcon({ name }: { name: keyof typeof paths }) {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
    {paths[name].map(path => <path key={path} d={path} strokeWidth={name === 'gap' ? 2.6 : undefined} />)}
  </svg>;
}
