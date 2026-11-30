import { Button } from '../components/Button';
import { BrowserIcon } from './BrowserIcon';
import { ToolIcon } from './ToolIcon';

export type FileTreeRowProps = {
  name: string;
  directory: boolean;
  menuLabel: string;
  browser?: boolean;
  onMenu: (x: number, y: number) => void;
};

export function FileTreeRow({ name, directory, menuLabel, browser, onMenu }: FileTreeRowProps) {
  return <>
    {browser ? <BrowserIcon name={directory ? 'dir' : 'file'} /> : <span className="ic"><ToolIcon name={directory ? 'folder' : 'file'} /></span>}
    <span className="nm">{name}</span>
    <Button className={browser ? 'bu-icon bu-tree-more' : 'btn btn-icon tree-more'} tabIndex={-1}
      title={menuLabel} aria-label={menuLabel} aria-hidden={browser ? undefined : true}
      onClickCapture={event => {
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        onMenu(rect.left, rect.bottom + (browser ? 0 : 4));
      }}
      onDoubleClickCapture={event => event.stopPropagation()}>
      {browser ? <BrowserIcon name="more" /> : <ToolIcon name="more" />}
    </Button>
  </>;
}
