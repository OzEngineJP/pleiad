// プレビューの見出し。並び: 種類・名前・大きさ | 道具 | 色 | 💬 n | 目 | 拡大 | ページ | 表示/ソース | コピー ⋮ | 窓のボタン。
// 幅が足りないと data-fold を 0→1→2→3 と上げて畳む（あふれを測って決める）。畳んだものは ⋮・倍率・道具のメニューへ移る。
// 💬 と目はいつも同じ位置・同じ幅に置く（数が変わっても並びがずれない）。
import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { Menu, type MenuItem } from '../components/Menu';
import { Popover, type OverlayAnchor } from '../components/Popover';
import { KeyList } from './EditParts';
import { InkDot, PvIcon } from './icons';
import { INK_COLORS, type InkColor } from './ink';
import { kindIcon, type PvKind } from './kinds';

export type Tool = 'select' | 'hand' | 'pencil' | 'rect' | 'comment';
export const TOOLS: readonly (readonly [Tool, string])[] = [['select', 'V'], ['hand', 'H'], ['pencil', 'P'], ['rect', 'R'], ['comment', 'C']];
export const ZSTEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8];

export type PreviewWindow = {
  close?: () => void;
  toPanel?: () => void;
  pin?: { on: boolean; toggle: () => void };
  max?: { on: boolean; toggle: () => void };
  popout?: () => void;
};
export type ZoomAction = 'in' | 'out' | 'fit' | 'one' | number;
export type HeadComments = { count: number; open: boolean; enabled: boolean; toggle?: () => void };

type Props = {
  kind: PvKind;
  name: string;
  path?: string;
  meta: string;
  where: 'panel' | 'modal';
  view: string;
  views: readonly string[];
  onView: (view: string) => void;
  readOnly?: boolean;
  tool: Tool;
  temporary: boolean;
  onTool: (tool: Tool) => void;
  color: InkColor;
  onColor: (color: InkColor) => void;
  marks: number;
  inkOff: boolean;
  onInk: () => void;
  comments: HeadComments;
  zoom: { z: number; fit: boolean };
  onZoom: (action: ZoomAction) => void;
  page?: { current: number; count: number; go: (delta: number) => void };
  copyTitle: string;
  copied: boolean;
  onCopy: () => void;
  /** 頭に出す保存（モーダルだけ。畳み 3 では ⋮ に入る） */
  save?: { label: string; onClick: () => void };
  more: (fold: number) => MenuItem[];
  win?: PreviewWindow;
  /** 今の畳みの段（0〜3）。プレビューが一覧を右の欄にするか下のシートにするかに使う */
  onFold?: (fold: number) => void;
  /** キーボードショートカットの一覧（? と ⋮ の「キーボードショートカット」）。⋮ の下に出す */
  keys?: { open: boolean; mac: boolean; onClose: () => void };
};

type Open = { which: 'pct' | 'more' | 'tool1' | 'color'; anchor: OverlayAnchor; opener: HTMLElement };

const toolLabel = (tool: Tool) => t(`preview.tool.${tool}`);
// i18n-dynamic: preview.tool.
// i18n-dynamic: preview.colors.
// i18n-dynamic: preview.view.
export const colorName = (color: InkColor) => t(`preview.colors.${color}`);

/** 表示の名前（種類で言い方が変わる: 表・木・まとめて） */
export function viewLabel(kind: PvKind, view: string) {
  if (view === 'render' && kind === 'csv') return t('preview.view.table');
  if (view === 'render' && kind === 'json') return t('preview.view.tree');
  if (view === 'render' && kind === 'diff') return t('preview.view.unified');
  return t(`preview.view.${view}`);
}

const percent = (z: number) => `${Math.round(z * 100)}%`;
/** 見出しのボタンを押してもフォーカスを中身に残す（拡大・道具の切り替えの後も、キーがそのまま効く） */
const keepFocus = (event: MouseEvent<HTMLDivElement>) => {
  if (event.currentTarget.contains(event.target as Node) && (event.target as Element).closest('button')) event.preventDefault();
};
const withKey = (label: string, key: string) => t('preview.withKey', { label, key });

export function Head(props: Props) {
  const { kind, name, path, meta, where, view, views, onView, readOnly, tool, temporary, onTool, color, onColor, marks, inkOff, onInk,
    comments, zoom, onZoom, page, copyTitle, copied, onCopy, save, more, win, onFold, keys } = props;
  const head = useRef<HTMLDivElement>(null);
  const [fold, setFold] = useState(0);
  const [open, setOpen] = useState<Open>();
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = head.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const pct = percent(zoom.z);
  const saving = Boolean(save);
  useLayoutEffect(() => {
    const node = head.current;
    if (!node) return;
    const cutOff = (el: Element | null) => el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 1;
    let next = 0;
    for (; next < 3; next++) {
      node.dataset.fold = String(next);
      // 名前や大きさの文字が切れるときも、段を上げる
      const idCut = next === 0 && Array.from(node.firstElementChild?.children ?? []).some(cutOff);
      if (node.scrollWidth <= node.clientWidth + 1 && !idCut) break;
    }
    node.dataset.fold = String(next);
    setFold(next);
    onFold?.(next);
  }, [width, pct, views.length, page?.current, page?.count, comments.count, name, meta, where, saving, marks > 0, onFold]);

  // キーの一覧は ⋮ の下に右をそろえて出す（? で開いたときも同じ所）
  const [keysAt, setKeysAt] = useState<{ anchor: OverlayAnchor; opener?: HTMLElement }>();
  const moreRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!keys?.open) { setKeysAt(undefined); return; }
    const button = moreRef.current ?? undefined;
    const box = button?.getBoundingClientRect();
    setKeysAt({ opener:button, anchor:{ x:box?.right ?? 0, y:(box?.bottom ?? 0) + 4, alignRight:true } });
  }, [keys?.open]);

  const opener = (which: Open['which'], alignRight = false) => (event: MouseEvent<HTMLButtonElement>) => {
    const button = event.currentTarget;
    if (open?.which === which) { setOpen(undefined); return; }
    const rect = button.getBoundingClientRect();
    setOpen({ which, opener:button, anchor:{ x:alignRight ? rect.right : rect.left, y:rect.bottom + 4, alignRight } });
  };
  const close = () => setOpen(undefined);
  const tools = readOnly ? TOOLS.filter(([key]) => key === 'select' || key === 'hand') : TOOLS;
  const drawing = tool === 'pencil' || tool === 'rect' || tool === 'comment';
  const eyeDisabled = marks === 0 && !inkOff;
  const eyeLabel = inkOff ? t('preview.ink.show') : t('preview.ink.hide');
  const count = comments.count;
  const commentsTitle = comments.open ? t('preview.comments.close')
    : count ? t('preview.comments.count', { count }) : t('preview.comments.none');
  // コメントを出さない会話では、非活性の理由を道具の説明に出す
  const commentOffTitle = t('preview.comment.mainOpen');
  const oneOn = !zoom.fit && Math.abs(zoom.z - 1) < .005;

  const pctItems = (): MenuItem[] => [
    ...(fold >= 1 ? [
      { label:t('preview.zoom.inItem'), hint:'+', onClick:() => onZoom('in') },
      { label:t('preview.zoom.outItem'), hint:'−', onClick:() => onZoom('out') },
      { sep:true } as const,
    ] : []),
    { label:t('preview.zoom.fitItem'), hint:'Shift+1', checked:zoom.fit, radio:true, onClick:() => onZoom('fit') },
    { label:'50%', checked:!zoom.fit && Math.abs(zoom.z - .5) < .005, radio:true, onClick:() => onZoom(.5) },
    { label:'100%', hint:'Shift+0', checked:oneOn, radio:true, onClick:() => onZoom('one') },
    { label:'200%', checked:!zoom.fit && Math.abs(zoom.z - 2) < .005, radio:true, onClick:() => onZoom(2) },
  ];
  const toolItems = (): MenuItem[] => {
    const items = tools.map<MenuItem>(([key, letter]) => ({ label:toolLabel(key), icon:<PvIcon name={key} />, hint:letter, checked:tool === key, radio:true,
      disabled:key === 'comment' && !comments.enabled, title:key === 'comment' && !comments.enabled ? commentOffTitle : undefined,
      onClick:() => onTool(key) }));
    if (readOnly) return items;
    items.push(
      { sep:true },
      { label:t('preview.colorMenu'), icon:<InkDot color={color} />, hint:colorName(color), onClick:() => {
        const button = open?.opener;
        if (!button) return;
        const rect = button.getBoundingClientRect();
        setOpen({ which:'color', opener:button, anchor:{ x:rect.left, y:rect.bottom + 4 } });
      }, keepOpen:true },
    );
    return items;
  };

  let menu: ReactNode = null;
  if (open && open.which !== 'color') {
    const items = open.which === 'pct' ? pctItems() : open.which === 'tool1' ? toolItems() : more(fold);
    const label = open.which === 'pct' ? t('preview.zoom.level') : open.which === 'tool1' ? t('preview.toolMenu') : t('preview.more');
    menu = <Menu label={label} items={items} anchor={open.anchor} opener={open.opener} onClose={close} className="pop pv-menu" />;
  }
  if (open?.which === 'color') menu = <Popover label={t('preview.color')} anchor={open.anchor} opener={open.opener} onClose={close}
    role="dialog" className="pop pv-pal">
    {INK_COLORS.map(value => <Button key={value} className={`sw${value === color ? ' on' : ''}`} aria-pressed={value === color}
      title={colorName(value)} aria-label={colorName(value)} onClick={() => { onColor(value); close(); }}>
      <InkDot color={value} size={18} />
    </Button>)}
  </Popover>;
  const keyList = keys?.open && keysAt && <KeyList mac={keys.mac} opener={keysAt.opener} anchor={keysAt.anchor} onClose={keys.onClose} />;

  return <div ref={head} className="pv-head" data-fold="0" data-where={where} data-marks={marks > 0 ? '1' : undefined} onMouseDown={keepFocus}
    onDoubleClick={event => {
      if (where === 'modal' && event.currentTarget.contains(event.target as Node) && !(event.target as Element).closest('button')) win?.max?.toggle();
    }}>
    <div className="pv-id" title={path || name}>
      <PvIcon name={kindIcon(kind)} />
      <span className="nm">{name}</span>
      {meta && <span className="mt">{meta}</span>}
    </div>
    <div className="seg pv-tools" role="group" aria-label={t('preview.tools')}>
      {tools.map(([key, letter]) => <Button key={key} className={tool === key ? temporary ? 'tmp' : 'on' : ''}
        aria-pressed={tool === key} title={key === 'comment' && !comments.enabled ? commentOffTitle : withKey(toolLabel(key), letter)} aria-label={toolLabel(key)}
        disabled={key === 'comment' && !comments.enabled} onClick={() => onTool(key)}>
        <PvIcon name={key} />
      </Button>)}
    </div>
    <Button className="btn pv-tool1" aria-haspopup="menu" aria-expanded={open?.which === 'tool1'} title={t('preview.toolMenu')}
      aria-label={t('preview.toolMenu')} onClick={opener('tool1')}>
      <PvIcon name={tool} />{drawing && <InkDot color={color} size={8} />}<PvIcon name="down" className="cv" />
    </Button>
    {!readOnly && <>
      <Button className="btn btn-icon pv-color" aria-haspopup="dialog" aria-expanded={open?.which === 'color'}
        title={t('preview.colorTitle', { name:colorName(color) })} aria-label={`${t('preview.color')}: ${colorName(color)}`} onClick={opener('color')}>
        <InkDot color={color} />
      </Button>
      <Button className={`btn pv-clist-btn${count ? '' : ' zero'}${comments.open ? ' on' : ''}`} aria-pressed={comments.open}
        title={comments.enabled ? commentsTitle : commentOffTitle} aria-label={commentsTitle} disabled={!comments.enabled} onClick={comments.toggle}>
        <PvIcon name="chat" /><span className="n">{count ? count > 99 ? '99+' : count : ''}</span>
      </Button>
      <Button className={`btn btn-icon pv-vis${inkOff ? ' on' : ''}`} aria-pressed={inkOff} disabled={eyeDisabled}
        title={eyeDisabled ? t('preview.ink.none') : eyeLabel} aria-label={eyeLabel} onClick={onInk}>
        <PvIcon name={inkOff ? 'eye-off' : 'eye'} />
      </Button>
    </>}
    <div className="pv-zoom" role="group" aria-label={t('preview.zoom.level')}>
      <Button className="btn btn-icon z-x" title={t('preview.zoom.out')} aria-label={t('preview.zoom.outItem')} onClick={() => onZoom('out')}>
        <PvIcon name="minus" />
      </Button>
      <Button className="btn pv-pct" aria-haspopup="menu" aria-expanded={open?.which === 'pct'} title={t('preview.zoom.level')}
        onClick={opener('pct')}>{pct}</Button>
      <Button className="btn btn-icon z-x" title={t('preview.zoom.in')} aria-label={t('preview.zoom.inItem')} onClick={() => onZoom('in')}>
        <PvIcon name="plus" />
      </Button>
      <Button className={`btn btn-icon z-x${zoom.fit ? ' on' : ''}`} aria-pressed={zoom.fit} title={t('preview.zoom.fit')}
        aria-label={t('preview.zoom.fitItem')} onClick={() => onZoom('fit')}>
        <PvIcon name="fit" />
      </Button>
      <Button className={`btn pv-one z-x${oneOn ? ' on' : ''}`} aria-pressed={oneOn} title={t('preview.zoom.actual')}
        onClick={() => onZoom('one')}>1:1</Button>
    </div>
    {page && <div className="pv-page" role="group" aria-label={t('preview.page.label')}>
      <Button className="btn btn-icon" title={t('filePreview.pdf.prev')} aria-label={t('filePreview.pdf.prev')}
        disabled={page.current <= 1} onClick={() => page.go(-1)}><PvIcon name="left" /></Button>
      <span className="pn">{page.current} / {page.count}</span>
      <Button className="btn btn-icon" title={t('filePreview.pdf.next')} aria-label={t('filePreview.pdf.next')}
        disabled={page.current >= page.count} onClick={() => page.go(1)}><PvIcon name="right" /></Button>
    </div>}
    {views.length > 1 && <div className="seg txt pv-views" role="group" aria-label={t('preview.view.label')}>
      {views.map(value => <Button key={value} className={value === view ? 'on' : ''} aria-pressed={value === view}
        onClick={() => onView(value)}>{viewLabel(kind, value)}</Button>)}
    </div>}
    <span className="pv-gap" />
    {copyTitle && <Button className={`btn btn-icon pv-copy${copied ? ' done' : ''}`} title={copied ? t('preview.copied') : copyTitle}
      aria-label={copied ? t('preview.copied') : copyTitle} onClick={onCopy}>
      <PvIcon name="copy" /><PvIcon name="check" className="ok" />
    </Button>}
    {save && <Button className="btn btn-icon pv-save" title={save.label} aria-label={save.label} onClick={save.onClick}>
      <PvIcon name="download" />
    </Button>}
    <Button ref={moreRef} className="btn btn-icon pv-more" aria-haspopup="menu" aria-expanded={open?.which === 'more'} title={t('preview.more')}
      aria-label={t('preview.more')} onClick={opener('more', true)}>
      <PvIcon name="more" />
    </Button>
    {win && <div className="pv-win" role="group" aria-label={t('preview.win.label')}>
      {where === 'panel' ? win.popout && <Button className="btn btn-icon" title={t('preview.win.popout')} aria-label={t('preview.win.popout')}
        onClick={win.popout}><PvIcon name="popout" /></Button>
        : <>
          {win.toPanel && <Button className="btn btn-icon" title={t('preview.win.panel')} aria-label={t('preview.win.panel')}
            onClick={win.toPanel}><PvIcon name="panel" /></Button>}
          {win.pin && <Button className={`btn btn-icon w-pin${win.pin.on ? ' on' : ''}`} aria-pressed={win.pin.on}
            title={t('preview.win.pin')} aria-label={t('preview.win.pin')} onClick={win.pin.toggle}>
            <PvIcon name={win.pin.on ? 'pin-on' : 'pin'} /></Button>}
          {win.max && <Button className="btn btn-icon w-max" title={win.max.on ? t('preview.win.restore') : t('preview.win.max')}
            aria-label={win.max.on ? t('preview.win.restore') : t('preview.win.max')} onClick={win.max.toggle}>
            <PvIcon name={win.max.on ? 'restore' : 'max'} /></Button>}
          {win.close && <Button className="btn btn-icon w-close" title={t('dialog.closeEsc')} aria-label={t('filePreview.close')}
            onClick={win.close}><PvIcon name="close" /></Button>}
        </>}
    </div>}
    {menu}
    {keyList}
  </div>;
}
