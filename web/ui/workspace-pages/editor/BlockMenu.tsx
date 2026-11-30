import { Button, Input } from '../../components/Controls';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '../Icon';
import { paragraph, type Block } from '../model';
import { Popover } from './Popover';

const choices = [
  ['paragraph', 'テキスト', 'text', '基本', '文章を書く', 'text'],
  ['heading', '見出し', 'heading', '基本', '節の題を付ける', 'h1 h2 h3 heading'],
  ['childPage', '子ページ', 'page', '基本', 'このページの下にページを作る', 'page'],
  ['blockquote', '引用', 'quote', '基本', '引用した文章を示す', 'quote'],
  ['horizontalRule', '区切り線', 'rule', '基本', '文章を横線で区切る', 'divider rule'],
  ['bulletList', '箇条書き', 'list', 'リスト', '項目を箇条書きにする', 'bullet'],
  ['orderedList', '番号付きリスト', 'list', 'リスト', '番号を付けて順番に並べる', 'numbered list'],
  ['checklistItem', 'チェックリスト', 'check', 'リスト', '完了した項目に印を付ける', 'todo check'],
  ['image', '画像', 'upload', 'メディア', '端末の画像を貼る', 'image'],
  ['file', 'ファイル', 'upload', 'メディア', '端末のファイルを添付する', 'file'],
  ['codeBlock', 'コード', 'code', 'メディア', 'コードを表示する', 'code'],
  ['mermaid', 'Mermaid の図', 'code', 'メディア', 'コードから図を描く', 'mermaid diagram'],
  ['markdownTable', 'Markdown の表', 'table', '表とデータベース', 'セルに文字を書く', 'markdown table'],
  ['databaseView', 'データベース', 'table', '表とデータベース', 'データをまとめて別の形式で表示する', 'db table'],
  ['linked', 'リンクしたビュー', 'link', '表とデータベース', '別の場所にあるデータを表示する', 'db view'],
] as const;
export type BlockChoice = typeof choices[number][0];

export const blockLabel = (type: string) => choices.find(item => item[0] === type)?.[1] ?? 'テキスト';
export function makeBlock(type: BlockChoice): Block {
  switch (type) {
    case 'heading': return { type, attrs: { level: 2 }, content: [] };
    case 'bulletList':
    case 'orderedList': return { type, content: [{ type: 'listItem', content: [paragraph()] }] };
    case 'blockquote': return { type, content: [paragraph()] };
    case 'checklistItem': return { type, attrs: { checked: false }, content: [] };
    case 'markdownTable': return { type, attrs: { header: ['項目', '内容'], rows: [['', '']], align: [null, null] } };
    default: return { type, content: [] };
  }
}

export function BlockMenu({ anchor, query, choose, close, mentionNames, mention, manual, id }: {
  anchor: DOMRect | HTMLElement; query: string; choose: (choice: BlockChoice) => void; close: () => void;
  mentionNames?: string[]; mention: (name: string) => void; manual: boolean; id: string;
}) {
  const [manualQuery, setManualQuery] = useState('');
  const term = (manual ? manualQuery : query).toLocaleLowerCase();
  const items = mentionNames
    ? mentionNames.filter(name => name.toLocaleLowerCase().includes(term))
      .map(name => ({ label: name, icon: 'text' as const, group: 'メンション', description: '', run: () => mention(name) }))
    : choices.filter(choice => choice.some(value => value.toLocaleLowerCase().includes(term)))
      .map(([key, label, icon, group, description]) => ({ label, icon, group, description, run: () => choose(key) }));
  const [index, setIndex] = useState(0);
  const options = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = Math.min(index, Math.max(0, items.length - 1));
  const title = mentionNames ? 'メンション' : 'ブロックを追加';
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
    {manual && <Input autoFocus type="search" className="wp-menu-search" aria-label="ブロックを検索" placeholder="ブロックを検索"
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
      {!items.length && <p role="status">一致する候補がありません</p>}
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
