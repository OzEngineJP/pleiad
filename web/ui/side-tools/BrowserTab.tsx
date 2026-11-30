import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { tabFavicon } from '../../browser-icon-paths.mjs';
import { Button } from '../components/Button';
import { RunArc } from '../history/ConversationHeader';
import { BrowserIcon } from './BrowserIcon';

export type BrowserTabProps = {
  tab: { page?: { kind: string }; favicon?: string; loading?: boolean };
  name: string;
  closeName: string;
  runningLabel: string | null;
  selected: boolean;
  tabIndex: number;
  pickRef: (node: HTMLButtonElement | null) => void;
  onPick: () => void;
  onKey: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onClose: (event: MouseEvent<HTMLButtonElement>) => void;
  onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
};

export function BrowserTab({ tab, name, closeName, runningLabel, selected, tabIndex, pickRef, onPick, onKey, onClose, onPointerDown }: BrowserTabProps) {
  const kind = tab.page?.kind ?? 'web';
  const favicon = tabFavicon(tab);
  const iconClass = `bu-favicon${tab.loading ? ' bu-loading' : ''}`;
  return <>
    <Button className="bu-tab-pick" role="tab" ref={pickRef} title={name} aria-label={runningLabel ?? undefined}
      aria-selected={selected} tabIndex={tabIndex} onClick={onPick} onKeyDown={onKey}>
      {kind === 'new' ? <span className="bu-favicon" aria-hidden="true" />
        : favicon ? <img src={favicon} className={iconClass} alt="" /> : <BrowserIcon name={kind} className={iconClass} />}
      {runningLabel && <span className="bu-agent" aria-hidden="true"><span className="run"><RunArc /></span></span>}
      <span className="bu-tab-title">{name}</span>
    </Button>
    <Button className="bu-tab-close" title={closeName} aria-label={closeName} tabIndex={tabIndex}
      onPointerDown={onPointerDown} onClick={onClose}><BrowserIcon name="close" closeTab /></Button>
  </>;
}
