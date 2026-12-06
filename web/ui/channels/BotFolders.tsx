import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { Popover } from '../components/Popover';
import { isComposingKey } from '../../keyboard.mjs';

const folderPath = 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z';
const closePath = 'M6 6l12 12M18 6L6 18';

function Icon({ path }: { path: string }) {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={path} /></svg>;
}

export type BotFolderRow = { path: string; accessLabel: string; toggleLabel: string; removeLabel: string };
export type BotFoldersProps = {
  folders: BotFolderRow[];
  unlimited: boolean;
  allLabel: string;
  emptyLabel: string;
  toggleTitle: string;
  removeTitle: string;
  toggle: (path: string) => void;
  remove: (path: string) => void;
};

export function BotFolders({ folders, unlimited, allLabel, emptyLabel, toggleTitle, removeTitle, toggle, remove }: BotFoldersProps) {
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

export type FolderPickerProps = {
  opener: HTMLButtonElement;
  labels: { title: string; placeholder: string; path: string; choose: string };
  close: () => void;
  pick: (path: string) => void;
  check: (path: string) => Promise<string>;
  chooseFolder?: () => Promise<string | null>;
  browse: (box: HTMLElement, error: HTMLElement, done: (path: string) => void) => (path: string) => void;
};

export function FolderPicker({ opener, labels, close, pick, check, chooseFolder, browse }: FolderPickerProps) {
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const browseError = useRef<HTMLParagraphElement>(null);
  const browseFolders = useRef<ReturnType<FolderPickerProps['browse']>>(null);
  const checkRevision = useRef(0);
  const [error, setError] = useState('');
  const bounds = opener.getBoundingClientRect();

  function done(path: string) {
    if (!input.current) return;
    close();
    pick(path);
  }
  function clearErrors() {
    checkRevision.current++;
    setError('');
    if (browseError.current) browseError.current.textContent = '';
  }
  async function confirm(value: string) {
    const path = value.trim();
    if (!path) return;
    clearErrors();
    const revision = checkRevision.current;
    try {
      const selected = await check(path);
      if (revision === checkRevision.current) done(selected);
    } catch (failure) {
      if (input.current && revision === checkRevision.current) setError(failure instanceof Error ? failure.message : String(failure));
    }
  }
  async function openBrowser() {
    clearErrors();
    if (chooseFolder) {
      const path = await chooseFolder();
      if (path) done(path);
      return;
    }
    browseFolders.current ??= browse(box.current!, browseError.current!, done);
    browseFolders.current('');
  }
  return <Popover label={labels.title} className="pop cpop" opener={opener} initialFocus={input}
    anchor={{ x: bounds.left, y: bounds.bottom + 6 }} onClose={close}>
    <div id="botFolderPop" style={{ width: 'min(344px, calc(100vw - 32px))' }}>
      <div className="cpath-wrap">
        <Input className="cpath" ref={input} placeholder={labels.placeholder} aria-label={labels.path}
          autoComplete="off" spellCheck={false} aria-invalid={error ? true : undefined} onInput={clearErrors}
          onKeyDown={event => {
            if (isComposingKey(event.nativeEvent) || event.key !== 'Enter') return;
            event.preventDefault();
            void confirm(event.currentTarget.value);
          }} />
      </div>
      <Button className="caction" onClick={openBrowser}><Icon path={folderPath} /><span>{labels.choose}</span></Button>
      <div className="cbrowse" ref={box} hidden />
      <p className="cerr" role="alert" ref={browseError} />
      {error && <p className="cerr" role="alert">{error}</p>}
    </div>
  </Popover>;
}

export function createBotFolders(createRoot: MountRoot, target: HTMLElement) {
  const root = createRoot(target);
  const picker = createRoot(document.createDocumentFragment());
  return {
    render: (props: BotFoldersProps) => flushSync(() => root.render(<BotFolders {...props} />)),
    showPicker: (props: FolderPickerProps | null) => flushSync(() => picker.render(props && <FolderPicker {...props} />)),
  };
}
