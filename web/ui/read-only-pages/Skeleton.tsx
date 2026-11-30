import { fileIcon, folderIcon } from '../../icons.mjs';
import { Glyph } from './Links';

const line = (width?: number, height?: number, kind = '', key?: number) =>
  <span key={key} className={`history-line ${kind}`} style={{ width:width == null ? undefined : `${width}%`, height }} />;

const grid = () => <div className="sk-grid">{[44, 30, 52, 40, 46, 26].map((width, i) =>
  <div className="sk-row" key={i}><Glyph markup={fileIcon} className="file-icon" />{line(width)}</div>)}</div>;

export function Skeleton({ kind }: { kind: string }) {
  switch (kind) {
    case 'recent': return <div className="sk sk-recent" aria-hidden="true">{[40, 30, 34].map((width, i) =>
      <div className="sk-row" key={i}><Glyph markup={fileIcon} className="file-icon" />{line(width)}{line(22, undefined, 'src')}</div>)}</div>;
    case 'folders': return <div className="sk sk-folders" aria-hidden="true">
      <div className="sk-row"><Glyph markup={folderIcon} className="file-icon folder" />{line(undefined, undefined, 'nm')}</div>{grid()}
    </div>;
    case 'grid': return <div className="sk sk-grid-only" aria-hidden="true">{grid()}</div>;
    case 'dir': return <div className="sk sk-dir" aria-hidden="true">
      <div className="r h">{line(8)}{line()}</div>
      {[52, 34, 41, 30, 47, 36].map((width, i) =>
        <div className="r" key={i}><Glyph markup={fileIcon} className="file-icon" />{line(width)}{line(40)}</div>)}
    </div>;
    case 'plugins': return <div className="sk sk-plug" aria-hidden="true">
      {line(32, 11, 't')}{line(undefined, undefined, 'b')}{line(undefined, undefined, 'b')}
      {line(24, 11, 't')}{[0, 1, 2].map(key => line(undefined, undefined, 'b', key))}
    </div>;
    case 'img': return <div className="sk sk-img" aria-hidden="true">{line()}</div>;
    case 'pdf': return <div className="sk sk-pdf" aria-hidden="true">
      <div className="c">{line(84, 11)}{line(70, 11)}{line(84, 11)}</div>{line()}
    </div>;
    case 'table': return <div className="sk sk-table" aria-hidden="true">{Array.from({ length:7 }, (_, row) =>
      <div className={row ? 'r' : 'r h'} key={row}>{[40, 56, 34, 48].map(width =>
        <div className="c" key={width}>{line(row ? width : 60)}</div>)}</div>)}</div>;
    case 'code': return <div className="sk sk-code" aria-hidden="true">{[46, 30, 0, 72, 80, 38, 12, 0, 34, 58, 22].map((width, i) =>
      <div className="r" key={i}>{line(16, 11, 'g')}{width ? line(width, 11) : null}</div>)}</div>;
    default: return <div className="sk sk-doc" aria-hidden="true">
      {[[44, 20], [94], [98], [61], [28, 15], [96], [90], [97], [43]].map(([width, height], i) => line(width, height, '', i))}
    </div>;
  }
}

export function skeletonKind(page: string, path: string) {
  if (page === 'dir' || page === 'plugins') return page;
  if (page === 'attachment') return 'doc';
  const ext = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
  if (/^(png|jpg|jpeg|gif|webp|bmp|svg|avif|ico)$/.test(ext)) return 'img';
  if (/^(csv|tsv|xlsx|xls|ods)$/.test(ext)) return 'table';
  if (ext === 'pdf') return 'pdf';
  if (/^(js|mjs|cjs|ts|tsx|jsx|json|yaml|yml|toml|css|scss|py|rb|go|rs|java|c|h|cpp|cs|sh|ps1|sql|xml|vue|svelte|php|lua|kt|swift|ini|env|log)$/.test(ext)) return 'code';
  return 'doc';
}
