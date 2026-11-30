import { flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { Button } from '../components/Button';

const folderPath = 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z';
const closePath = 'M6 6l12 12M18 6L6 18';

function Icon({ path }: { path: string }) {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={path} /></svg>;
}

type Folder = { path: string; accessLabel: string; toggleLabel: string; removeLabel: string };
type Props = {
  folders: Folder[];
  unlimited: boolean;
  allLabel: string;
  emptyLabel: string;
  toggleTitle: string;
  removeTitle: string;
  toggle: (path: string) => void;
  remove: (path: string) => void;
};

function BotFolders({ folders, unlimited, allLabel, emptyLabel, toggleTitle, removeTitle, toggle, remove }: Props) {
  const rows = folders.map(({ path, accessLabel, toggleLabel, removeLabel }) => (
    <div className="bp-fold" data-path={path} key={path}>
      <Icon path={folderPath} />
      <span className="p" title={path}>{path}</span>
      <Button className="bp-fold-acc" title={toggleTitle} aria-label={toggleLabel}
        disabled={unlimited} onClick={() => toggle(path)}>{accessLabel}</Button>
      <Button className="bp-fold-rm" title={removeTitle} aria-label={removeLabel}
        disabled={unlimited} onClick={() => remove(path)}><Icon path={closePath} /></Button>
    </div>
  ));
  if (unlimited) return <>
    <div className="bp-fold allf"><Icon path={folderPath} /><span className="p all-name">{allLabel}</span></div>
    {rows.length > 0 && <div className="folders-off" aria-disabled="true">{rows}</div>}
  </>;
  return rows.length > 0 ? rows : <p className="bp-empty">{emptyLabel}</p>;
}

export function createBotFolders(createRoot: MountRoot, target: HTMLElement) {
  const root = createRoot(target);
  return (props: Props) => flushSync(() => root.render(<BotFolders {...props} />));
}
