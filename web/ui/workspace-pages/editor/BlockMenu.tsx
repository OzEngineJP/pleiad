import { t } from '../../../i18n.mjs';
import { Button, Input } from '../../components/Controls';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '../Icon';
import { paragraph, type Block } from '../model';
import { Popover } from './Popover';

// label・icon・group・keywords・right-hand hint・heading level. Descriptions are keywords now: the list stays one line per item.
const choices = [
  ['paragraph', t('workspacePages.properties.text'), 'text', t('workspacePages.editor.basic'), 'text paragraph テキスト 文章', '', 0], // i18n-ignore: 検索語の別名
  ['heading', t('workspacePages.editor.heading1'), 'heading', t('workspacePages.editor.basic'), 'h1 heading title 見出し', '#', 1], // i18n-ignore: 検索語の別名
  ['heading', t('workspacePages.editor.heading2'), 'heading', t('workspacePages.editor.basic'), 'h2 heading 見出し', '##', 2], // i18n-ignore: 検索語の別名
  ['heading', t('workspacePages.editor.heading3'), 'heading', t('workspacePages.editor.basic'), 'h3 heading 見出し', '###', 3], // i18n-ignore: 検索語の別名
  ['pageLink', t('workspacePages.editor.pageLink'), 'link', t('workspacePages.editor.basic'), 'link page mention ページ リンク', '@', 0], // i18n-ignore: 検索語の別名
  ['childPage', t('workspacePages.editor.childPage'), 'page', t('workspacePages.editor.basic'), 'page subpage 子ページ', '', 0], // i18n-ignore: 検索語の別名
  ['blockquote', t('workspacePages.editor.quote'), 'quote', t('workspacePages.editor.basic'), 'quote blockquote 引用', '>', 0], // i18n-ignore: 検索語の別名
  ['horizontalRule', t('workspacePages.editor.divider'), 'rule', t('workspacePages.editor.basic'), 'divider rule hr 区切り', '---', 0], // i18n-ignore: 検索語の別名
  ['bulletList', t('workspacePages.editor.bulletList'), 'list', t('workspacePages.views.list'), 'bullet list ul 箇条書き', '-', 0], // i18n-ignore: 検索語の別名
  ['orderedList', t('workspacePages.editor.numberedList'), 'list', t('workspacePages.views.list'), 'numbered list ol 番号付きリスト', '1.', 0], // i18n-ignore: 検索語の別名
  ['checklistItem', t('workspacePages.editor.checklist'), 'check', t('workspacePages.views.list'), 'todo check チェックリスト', '[]', 0], // i18n-ignore: 検索語の別名
  ['image', t('workspacePages.editor.image'), 'upload', t('workspacePages.editor.media'), 'image picture 画像', '', 0], // i18n-ignore: 検索語の別名
  ['file', t('workspacePages.editor.file'), 'upload', t('workspacePages.editor.media'), 'file attach ファイル 添付', '', 0], // i18n-ignore: 検索語の別名
  ['notetaker', t('workspacePages.notetaker.title'), 'mic', t('workspacePages.editor.media'), 'notetaker meeting minutes record 会議 録音', '', 0], // i18n-ignore: 検索語の別名
  ['codeBlock', t('workspacePages.editor.code'), 'code', t('workspacePages.editor.media'), 'code コード', '```', 0], // i18n-ignore: 検索語の別名
  ['mermaid', t('workspacePages.editor.mermaid'), 'code', t('workspacePages.editor.media'), 'mermaid diagram 図', '', 0], // i18n-ignore: 検索語の別名
  ['markdownTable', t('workspacePages.editor.markdownTable'), 'table', t('workspacePages.editor.tablesAndDatabases'), 'markdown table 表', '', 0], // i18n-ignore: 検索語の別名
  ['databaseView', t('workspacePages.database.title'), 'table', t('workspacePages.editor.tablesAndDatabases'), 'database db table データベース', '', 0], // i18n-ignore: 検索語の別名
  ['linked', t('workspacePages.views.linked'), 'link', t('workspacePages.editor.tablesAndDatabases'), 'linked view db ビュー リンクしたビュー', '', 0], // i18n-ignore: 検索語の別名
] as const;
export type BlockChoice = typeof choices[number][0];
export type BlockChoiceLevel = { choice: BlockChoice; level?: number };

export const blockLabel = (type: string, level?: number) => type === 'heading' && level
  ? t(`workspacePages.editor.heading${level}`)
  : choices.find(item => item[0] === type)?.[1] ?? t('workspacePages.properties.text');
export function makeBlock(type: BlockChoice, level?: number): Block {
  switch (type) {
    case 'heading': return { type, attrs: { level: level ?? 2 }, content: [] };
    case 'bulletList':
    case 'orderedList': return { type, content: [{ type: 'listItem', content: [paragraph()] }] };
    case 'blockquote': return { type, content: [paragraph()] };
    case 'checklistItem': return { type, attrs: { checked: false }, content: [] };
    case 'markdownTable': return { type, attrs: { header: [t('workspacePages.editor.item'), t('workspacePages.editor.content')], rows: [['', '']], align: [null, null] } };
    case 'notetaker': return { type, attrs: {} };
    default: return { type, content: [] };
  }
}

/** The query after the leading slash the menu was opened with, so "/リ" and "リ" find the same things */
export const normalizeBlockQuery = (query: string) => query.replace(/^\/+/, '').toLocaleLowerCase();

function ranked(term: string) {
  const query = term.toLocaleLowerCase();
  const entries = choices.map((choice, index) => ({ choice, index }));
  if (!query) return entries.map(({ choice, index }) => ({ choice, index, rank: 0, grouped: true }));
  return entries.flatMap(({ choice, index }) => {
    const [, label, , , keywords] = choice;
    const name = label.toLocaleLowerCase();
    const words = name.split(/\s+/u);
    const rank = name.startsWith(query) ? 0
      : words.some(word => word.startsWith(query)) ? 1
      : keywords.toLocaleLowerCase().split(/\s+/u).some(word => word.startsWith(query)) ? 2 : -1;
    return rank < 0 ? [] : [{ choice, index, rank, grouped: false }];
  }).sort((left, right) => left.rank - right.rank || left.index - right.index);
}

export function BlockMenu({ anchor, query, choose, close, mentionNames, mention, manual, id, allowed, hidden }: {
  anchor: DOMRect | HTMLElement; query: string; choose: (choice: BlockChoice, level?: number) => void; close: () => void;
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
      .map(name => ({ label: name, icon: 'text' as const, group: t('workspacePages.editor.mention'), hint: '', grouped: false, run: () => mention(name) }))
    : ranked(term).flatMap(({ choice, grouped }) => {
      const [key, label, icon, group, , hint, level] = choice;
      // pageLink opens the page picker rather than writing a block, so it is not part of the host's block capability list.
      const available = key === 'pageLink' || (!allowed || allowed.includes(key));
      return !available || hidden?.includes(key) ? [] : [{ label, icon, group, hint, grouped, run: () => choose(key, level || undefined) }];
    });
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
      {items.map((item, i) => <div key={`${item.label}-${i}`} role="presentation">
        {item.grouped !== false && items[i - 1]?.group !== item.group && <div className="wp-menu-group" aria-hidden="true">{item.group}</div>}
        <Button ref={element => { options.current[i] = element; }} type="button" id={`${id}-${i}`} role="option" tabIndex={-1} aria-selected={i === selected}
          onPointerMove={() => setIndex(i)} onPointerDown={event => event.preventDefault()} onClick={item.run}>
          <Icon name={item.icon} /><span className="wp-menu-label">{item.label}</span>{item.hint && <kbd>{item.hint}</kbd>}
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
