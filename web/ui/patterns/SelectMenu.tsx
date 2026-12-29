import { useRef, useState, type Ref } from 'react';
import { CHEV } from '../../api-key-ui.mjs';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';
import { Menu, type MenuItem } from '../components/Menu';
import './patterns.css';

/** 設定の行の右に置く選択。今の値のボタンを押すと候補が開く（見た目は「使う AI」の選択と同じ） */
export function SelectMenu({ label, value, items, disabled, buttonRef }: {
  /** 読み上げ名と、開いた候補の名前（行の名前と同じ） */
  label: string;
  /** 今の値 */
  value: string;
  /** 候補。開くときに作る */
  items: () => MenuItem[];
  disabled?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  return <>
    <Button className="ak-selbtn ai-choice-btn" aria-haspopup="menu" aria-expanded={anchor !== null} aria-label={`${label}: ${value}`} disabled={disabled}
      ref={node => {
        button.current = node;
        if (typeof buttonRef === 'function') buttonRef(node); else if (buttonRef) buttonRef.current = node;
      }}
      onClick={event => {
        const box = event.currentTarget.getBoundingClientRect();
        setAnchor(open => open ? null : { x: box.right, y: box.bottom + 4 });
      }}>
      <span className="ak-seltxt">{value}</span><span className="ak-chev" aria-hidden="true"><Glyph markup={CHEV} /></span>
    </Button>
    {anchor && <Menu label={label} items={items()} anchor={{ ...anchor, alignRight: true }} opener={button.current} onClose={() => setAnchor(null)} />}
  </>;
}
