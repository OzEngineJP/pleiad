import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { t } from '../../i18n.mjs';
import { isComposingKey } from '../../keyboard.mjs';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { Popover, type OverlayAnchor } from '../components/Popover';
import './patterns.css';

export type SettingScope = 'workspace' | 'account' | 'host' | 'folder';

export type ScopeFolderItem = {
  id: string;
  name: string;
  path: string;
  lastUsed?: string;
  changeCount?: number;
};

export type ScopeFolderSuggestion = {
  path: string;
  lastUsed?: string;
};

export type ScopeHeaderBarProps = {
  scopes: readonly SettingScope[];
  scope: SettingScope;
  onScopeChange: (scope: SettingScope) => void;
  workspaceName?: string;
  hostButton?: ReactNode;
  scopeLabels?: Partial<Record<SettingScope, string>>;
  title?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  folders?: readonly ScopeFolderItem[];
  selectedFolderId?: string;
  onSelectFolder?: (folderId: string) => void;
  /** 「別のフォルダーを選ぶ…」からパスを確定したときに呼ぶ。指定するとパス入力面を開く。 */
  onAddFolderPath?: (path: string) => void;
  /** OS のフォルダー選択ダイアログを開く操作（パス入力面内）。 */
  onBrowseFolder?: () => void;
  recentSuggestions?: readonly ScopeFolderSuggestion[];
  /** 「別のフォルダーを選ぶ…」を押したときに直接呼ぶ（パス入力面を使わないとき）。 */
  onPickOtherFolder?: () => void;
  className?: string;
};

function defaultScopeLabel(scope: SettingScope, workspaceName?: string): string {
  switch (scope) {
    case 'workspace': return workspaceName || t('pattern.scope.workspace');
    case 'account': return t('pattern.scope.account');
    case 'host': return t('pattern.scope.host');
    case 'folder': return t('pattern.scope.folder');
  }
}

function FolderIcon() {
  return <svg viewBox="0 0 16 16" className="ic" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M2 4.5c0-.6.4-1 1-1h3l1.5 1.5H13c.6 0 1 .4 1 1V12c0 .6-.4 1-1 1H3c-.6 0-1-.4-1-1z" />
  </svg>;
}

function PlusIcon() {
  return <svg viewBox="0 0 16 16" className="ic" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M8 3v10M3 8h10" />
  </svg>;
}

function CheckIcon() {
  return <svg viewBox="0 0 16 16" className="ck" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 8.5l3 3 7-7" />
  </svg>;
}

function ChevronIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="m9 6 6 6-6 6" />
  </svg>;
}

type ListEntry = { kind: 'folder'; folder: ScopeFolderItem } | { kind: 'pick' };

export function ScopeHeaderBar({
  scopes,
  scope,
  onScopeChange,
  workspaceName,
  hostButton, scopeLabels,
  title,
  icon,
  actions,
  folders = [],
  selectedFolderId,
  onSelectFolder,
  onAddFolderPath,
  onBrowseFolder,
  recentSuggestions = [],
  onPickOtherFolder,
  className,
}: ScopeHeaderBarProps) {
  const listId = useId();
  const folderButtonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const pathInputRef = useRef<HTMLInputElement>(null);

  const [folderOpen, setFolderOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [anchor, setAnchor] = useState<OverlayAnchor>({ x: 0, y: 0 });
  const [pendingOpen, setPendingOpen] = useState(false);
  const [pathDraft, setPathDraft] = useState('');
  const [pathError, setPathError] = useState('');

  const hasPickAction = Boolean(onPickOtherFolder || onAddFolderPath || onBrowseFolder);
  const hasFolderPicker = scopes.includes('folder') && (folders.length > 0 || hasPickAction);
  const currentFolder = folders.find(item => item.id === selectedFolderId) ?? folders[0];

  const entries: ListEntry[] = [
    ...folders.map(folder => ({ kind: 'folder' as const, folder })),
    ...(hasPickAction ? [{ kind: 'pick' as const }] : []),
  ];

  function measureAnchor(): OverlayAnchor {
    const rect = folderButtonRef.current?.getBoundingClientRect();
    return rect ? { x: rect.left, y: rect.bottom + 6 } : { x: 8, y: 8 };
  }

  function openList() {
    const selectedIndex = currentFolder ? folders.findIndex(item => item.id === currentFolder.id) : 0;
    setAnchor(measureAnchor());
    setActiveIndex(Math.max(0, selectedIndex));
    setPicking(false);
    setPathError('');
    setFolderOpen(true);
  }

  function closePopover() {
    setFolderOpen(false);
    setPicking(false);
    setPathError('');
  }

  useLayoutEffect(() => {
    if (pendingOpen && scope === 'folder' && hasFolderPicker && folderButtonRef.current) {
      setPendingOpen(false);
      openList();
    }
  });

  useLayoutEffect(() => {
    if (folderOpen && picking) pathInputRef.current?.focus({ preventScroll: true });
  }, [folderOpen, picking]);

  function handleScopeSelect(next: SettingScope) {
    const changed = next !== scope;
    if (next !== 'folder') closePopover();
    if (changed) {
      onScopeChange(next);
      if (next === 'folder' && hasFolderPicker) setPendingOpen(true);
    } else if (next === 'folder' && hasFolderPicker && !folderOpen) {
      openList();
    }
  }

  function chooseEntry(entry: ListEntry) {
    if (entry.kind === 'pick') {
      if (onPickOtherFolder && !onAddFolderPath) {
        closePopover();
        onPickOtherFolder();
        return;
      }
      setPathDraft('');
      setPathError('');
      setPicking(true);
      return;
    }
    closePopover();
    onSelectFolder?.(entry.folder.id);
  }

  function handleListKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    if (!entries.length) return;
    const last = entries.length - 1;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex(current => Math.min(last, current + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex(current => Math.max(0, current - 1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(last);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const target = entries[activeIndex];
      if (target) chooseEntry(target);
    } else if (event.key === 'Tab') {
      closePopover();
    }
  }

  function submitPath(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed) {
      setPathError(t('pattern.scope.pathRequired'));
      pathInputRef.current?.focus();
      return;
    }
    closePopover();
    onAddFolderPath?.(trimmed);
  }

  const term = pathDraft.trim().toLowerCase();
  const filteredSuggestions = recentSuggestions.filter(
    item => !folders.some(folder => folder.path === item.path) && (!term || item.path.toLowerCase().includes(term)),
  );

  const folderLabel = currentFolder?.name ?? t('pattern.scope.folder');
  const activeOptionId = entries[activeIndex] ? `${listId}-${activeIndex}` : undefined;

  return <div className={className ? `band scope-header-bar ${className}` : 'band scope-header-bar'}>
    <div className="scope-header-bar-row">
      {(icon || title) && <div className="scope-header-bar-title">{icon}{title}</div>}
      <div className="scope-header-bar-controls">
        {/* フォルダーのボタンは左。出たり消えたりしても、範囲の切り替えの位置は動かない */}
        {scope === 'folder' && hasFolderPicker && (
          <div className="scope scope-header-bar-folder">
            <Button ref={folderButtonRef} className="scope-btn" aria-haspopup="listbox"
              aria-expanded={folderOpen} aria-controls={listId}
              aria-label={t('pattern.scope.folderButtonAria', { name: folderLabel })} title={currentFolder?.path}
              onClick={() => { if (folderOpen) closePopover(); else openList(); }}
              onKeyDown={event => {
                if (!folderOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                  event.preventDefault();
                  openList();
                }
              }}>
              <FolderIcon />
              <span className="nm">{folderLabel}</span>
              <ChevronIcon />
            </Button>
          </div>
        )}
        <div className="seg scope-header-bar-seg" role="group" aria-label={t('context.scope.listAria')}>
          {scopes.map(item => {
            if (item === 'host' && hostButton) return hostButton;
            const selected = scope === item;
            const label = scopeLabels?.[item] ?? defaultScopeLabel(item, workspaceName);
            return <Button key={item} className={selected ? 'btn on' : 'btn'} aria-pressed={selected}
              onClick={() => handleScopeSelect(item)}>{label}</Button>;
          })}
        </div>
        {actions}
      </div>
    </div>
    {folderOpen && (
      <Popover anchor={anchor} opener={() => folderButtonRef.current}
        initialFocus={picking ? pathInputRef : listRef}
        onClose={closePopover}
        role={picking ? 'dialog' : 'region'}
        label={picking ? t('context.scope.pickAria') : t('context.scope.folders')}
        className="scope-header-bar-popover">
        <div className="scope">
          {picking ? (
            <div className="clist" id={listId}>
              <div className="pick">
                <Input ref={pathInputRef} type="text" value={pathDraft}
                  placeholder={t('context.scope.pickPath')} aria-label={t('context.scope.pickPath')}
                  autoComplete="off" spellCheck={false}
                  onChange={event => { setPathDraft(event.currentTarget.value); setPathError(''); }}
                  onKeyDown={event => {
                    if (isComposingKey(event)) return;
                    if (event.key === 'Enter') { event.preventDefault(); submitPath(pathDraft); }
                  }} />
                <div className="cands">
                  {filteredSuggestions.length ? filteredSuggestions.map(item => (
                    <Button key={item.path} className="cand" title={item.path} onClick={() => submitPath(item.path)}>
                      <span>{item.path}</span>
                      {item.lastUsed && <span className="s">{t('context.scope.pickUsed', { date: item.lastUsed })}</span>}
                    </Button>
                  )) : <p className="cx-sub">{t('context.scope.pickNone')}</p>}
                </div>
                <p className="cx-sub">{t('context.scope.pickSaveNote')}</p>
                <p className="err" role="alert">{pathError}</p>
                <div className="acts">
                  {onBrowseFolder && <Button className="tbtn" onClick={() => { closePopover(); onBrowseFolder(); }}>{t('pattern.scope.browseFolder')}</Button>}
                  <Button className="tbtn fill" onClick={() => submitPath(pathDraft)}>{t('context.scope.pickOpen')}</Button>
                </div>
              </div>
            </div>
          ) : (
            <ul ref={listRef} className="clist" id={listId} role="listbox" aria-label={t('context.scope.folders')}
              tabIndex={-1} aria-activedescendant={activeOptionId} onKeyDown={handleListKeyDown}>
              <li className="head" role="presentation">{t('pattern.scope.recentFolders')}</li>
              {entries.map((entry, index) => {
                const isActive = index === activeIndex;
                if (entry.kind === 'pick') {
                  return <li key="__pick__" id={`${listId}-${index}`} role="option" aria-selected={false}
                    className={isActive ? 'add on' : 'add'}
                    onPointerDown={event => event.preventDefault()}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => chooseEntry(entry)}>
                    <PlusIcon />
                    <span className="body"><span className="lbl">{t('context.scope.pickOther')}</span></span>
                  </li>;
                }
                const { folder } = entry;
                const selected = folder.id === currentFolder?.id;
                const subline = folder.lastUsed
                  ? t('context.scope.used', { path: folder.path, date: folder.lastUsed })
                  : folder.path;
                return <li key={folder.id} id={`${listId}-${index}`} role="option" aria-selected={selected}
                  className={isActive ? 'two on' : 'two'}
                  onPointerDown={event => event.preventDefault()}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => chooseEntry(entry)}>
                  <FolderIcon />
                  <span className="body">
                    <span className="lbl">{folder.name}</span>
                    <span className="sub" title={folder.path}>{subline}</span>
                  </span>
                  {folder.changeCount ? <span className="hint">{t('context.scope.hint', { n: folder.changeCount })}</span> : null}
                  {selected && <CheckIcon />}
                </li>;
              })}
            </ul>
          )}
        </div>
      </Popover>
    )}
  </div>;
}
