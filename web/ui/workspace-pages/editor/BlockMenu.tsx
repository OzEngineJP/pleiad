import { t } from '../../../i18n.mjs';
import { Button, Input } from '../../components/Controls';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '../Icon';
import { paragraph, type Block } from '../model';
import { Popover } from './Popover';

const choices = [
  ['paragraph', t('workspacePages.properties.text'), 'text', t('workspacePages.editor.basic'), t('workspacePages.editor.textHint'), 'text'],
  ['heading', t('workspacePages.editor.heading'), 'heading', t('workspacePages.editor.basic'), t('workspacePages.editor.headingHint'), 'h1 h2 h3 heading'],
  ['childPage', t('workspacePages.editor.childPage'), 'page', t('workspacePages.editor.basic'), t('workspacePages.editor.childPageHint'), 'page'],
  ['blockquote', t('workspacePages.editor.quote'), 'quote', t('workspacePages.editor.basic'), t('workspacePages.editor.quoteHint'), 'quote'],
  ['horizontalRule', t('workspacePages.editor.divider'), 'rule', t('workspacePages.editor.basic'), t('workspacePages.editor.dividerHint'), 'divider rule'],
  ['bulletList', t('workspacePages.editor.bulletList'), 'list', t('workspacePages.views.list'), t('workspacePages.editor.bulletListHint'), 'bullet'],
  ['orderedList', t('workspacePages.editor.numberedList'), 'list', t('workspacePages.views.list'), t('workspacePages.editor.numberedListHint'), 'numbered list'],
  ['checklistItem', t('workspacePages.editor.checklist'), 'check', t('workspacePages.views.list'), t('workspacePages.editor.checklistHint'), 'todo check'],
  ['image', t('workspacePages.editor.image'), 'upload', t('workspacePages.editor.media'), t('workspacePages.editor.imageHint'), 'image'],
  ['file', t('workspacePages.editor.file'), 'upload', t('workspacePages.editor.media'), t('workspacePages.editor.fileHint'), 'file'],
  ['notetaker', t('workspacePages.notetaker.title'), 'mic', t('workspacePages.editor.media'), t('workspacePages.notetaker.hint'), 'notetaker meeting minutes record'],
  ['codeBlock', t('workspacePages.editor.code'), 'code', t('workspacePages.editor.media'), t('workspacePages.editor.codeHint'), 'code'],
  ['mermaid', t('workspacePages.editor.mermaid'), 'code', t('workspacePages.editor.media'), t('workspacePages.editor.mermaidHint'), 'mermaid diagram'],
  ['markdownTable', t('workspacePages.editor.markdownTable'), 'table', t('workspacePages.editor.tablesAndDatabases'), t('workspacePages.editor.markdownTableHint'), 'markdown table'],
  ['databaseView', t('workspacePages.database.title'), 'table', t('workspacePages.editor.tablesAndDatabases'), t('workspacePages.editor.databaseHint'), 'db table'],
  ['linked', t('workspacePages.views.linked'), 'link', t('workspacePages.editor.tablesAndDatabases'), t('workspacePages.editor.linkedDatabaseHint'), 'db view'],
] as const;
export type BlockChoice = typeof choices[number][0];

export const blockLabel = (type: string) => choices.find(item => item[0] === type)?.[1] ?? t('workspacePages.properties.text');
export function makeBlock(type: BlockChoice): Block {
  switch (type) {
    case 'heading': return { type, attrs: { level: 2 }, content: [] };
    case 'bulletList':
    case 'orderedList': return { type, content: [{ type: 'listItem', content: [paragraph()] }] };
    case 'blockquote': return { type, content: [paragraph()] };
    case 'checklistItem': return { type, attrs: { checked: false }, content: [] };
    case 'markdownTable': return { type, attrs: { header: [t('workspacePages.editor.item'), t('workspacePages.editor.content')], rows: [['', '']], align: [null, null] } };
    case 'notetaker': return { type, attrs: {} };
    default: return { type, content: [] };
  }
}

export const normalizeBlockQuery = (query: string) => query.replace(/^\/+/, '').toLocaleLowerCase();

function choiceScore(choice: typeof choices[number], term: string) {
  if (!term) return 0;
  const [key, label, icon, group, description, keywords] = choice;
  const lower = (value: string) => value.toLocaleLowerCase();
  const labelText = lower(label);
  const keywordList = [keywords, ...keywords.split(/\s+/).filter(Boolean)].map(lower);
  if (labelText === term) return 0;
  if (labelText.startsWith(term)) return 1;
  if (keywordList.includes(term) || lower(key) === term) return 2;
  if (labelText.includes(term)) return 3;
  if (keywordList.some(keyword => keyword.startsWith(term))) return 4;
  if (keywordList.some(keyword => keyword.includes(term)) || lower(key).includes(term)) return 5;
  if (lower(description).includes(term)) return 6;
  if (lower(group).includes(term)) return 7;
  if (lower(icon).includes(term)) return 8;
  return null;
}

export function filterBlockChoices(term: string, allowed?: readonly string[], hidden?: readonly string[]) {
  const normalized = normalizeBlockQuery(term);
  return choices.flatMap((choice, index) => {
    if ((allowed && !allowed.includes(choice[0])) || hidden?.includes(choice[0])) return [];
    const score = choiceScore(choice, normalized);
    return score === null ? [] : [{ choice, index, score }];
  }).sort((left, right) => left.score - right.score || left.index - right.index).map(item => item.choice);
}

export function BlockMenu({ anchor, query, choose, close, mentionNames, mention, manual, id, allowed, hidden }: {
  anchor: DOMRect | HTMLElement; query: string; choose: (choice: BlockChoice) => void; close: () => void;
  mentionNames?: string[]; mention: (name: string) => void; manual: boolean; id: string;
  /** The entries the host can save; absent means all of them */
  allowed?: readonly string[];
  /** Entries to leave out whatever the host saves (the ones that create a page or a database, where the person cannot) */
  hidden?: readonly string[];
}) {
  const [manualQuery, setManualQuery] = useState('');
  const term = normalizeBlockQuery(manual ? manualQuery : query);
  const items = mentionNames
    ? mentionNames.filter(name => name.toLocaleLowerCase().includes(term))
      .map(name => ({ label: name, icon: 'text' as const, group: t('workspacePages.editor.mention'), description: '', run: () => mention(name) }))
    : filterBlockChoices(term, allowed, hidden)
      .map(([key, label, icon, group, description]) => ({ label, icon, group, description, run: () => choose(key) }));
  const [index, setIndex] = useState(0);
  const options = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = Math.min(index, Math.max(0, items.length - 1));
  const title = mentionNames ? t('workspacePages.editor.mention') : t('workspacePages.editor.addBlock');
  const titleId = useId();

  function keys(event: globalThis.KeyboardEvent | KeyboardEvent) {
    const native = 'nativeEvent' in event ? event.nativeEvent : event;
    if (native.isComposing || !['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') return close();
    if (event.key === 'Enter') return items[selected]?.run();
    if (!items.length) return;
    const next = (selected + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    setIndex(next);
    options.current[next]?.scrollIntoView({ block: 'nearest' });
  }

  return <Popover anchor={anchor} label={title} className="wp-block-menu" close={close} above>
    {manual && <Input autoFocus type="search" className="wp-menu-search" aria-label={t('workspacePages.editor.searchBlocks')} placeholder={t('workspacePages.editor.searchBlocks')}
      role="combobox" aria-expanded aria-controls={id} aria-activedescendant={items.length ? `${id}-${selected}` : undefined}
      value={manualQuery} onChange={event => { setIndex(0); setManualQuery(event.target.value); }} onKeyDown={keys} />}
    {!manual && <KeyboardOptions handle={keys} activeId={items.length ? `${id}-${selected}` : undefined} />}
    <div id={id} role="listbox" aria-labelledby={titleId}>
      <span id={titleId} className="wp-sr-only">{title}</span>
      {items.map((item, i) => <div key={item.label} role="presentation">
        {items[i - 1]?.group !== item.group && <div className="wp-menu-group" aria-hidden="true">{item.group}</div>}
        <Button ref={element => { options.current[i] = element; }} type="button" id={`${id}-${i}`} role="option" tabIndex={-1} aria-selected={i === selected}
          onPointerMove={() => setIndex(i)} onPointerDown={event => event.preventDefault()} onClick={item.run}>
          <Icon name={item.icon} /><span>{item.label}{item.description && <small>{item.description}</small>}</span>
        </Button>
      </div>)}
      {!items.length && <p role="status">{t('workspacePages.editor.noMatches')}</p>}
    </div>
  </Popover>;
}

function KeyboardOptions({ handle, activeId }: { handle: (event: globalThis.KeyboardEvent) => void; activeId?: string }) {
  useLayoutEffect(() => {
    const field = document.activeElement;
    if (activeId) field?.setAttribute('aria-activedescendant', activeId);
    document.addEventListener('keydown', handle, true);
    return () => {
      field?.removeAttribute('aria-activedescendant');
      document.removeEventListener('keydown', handle, true);
    };
  }, [handle, activeId]);
  return null;
}
