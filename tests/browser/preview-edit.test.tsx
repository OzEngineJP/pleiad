// @vitest-environment jsdom
// プレビューの書き込み・コメントの編集（モック preview-edit-objects）:
// 消す（選んだ物のバー・Delete・欄のごみ箱・一覧）と「元に戻す」の知らせ、元に戻す・やり直し、矢印で動かす、Tab で選ぶ、一覧の目、キーの一覧
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { dismissPopup } from '../../web/dismiss-popup.mjs';
import { Preview, type PreviewFile } from '../../web/ui/preview/Preview';
import { commentsGet, commentsSet, commentUpdate, type PvComment } from '../../web/ui/preview/comments';
import { rebase, useEdits } from '../../web/ui/preview/edits';
import { fileKey } from '../../web/ui/preview/kinds';
import { inkClearSent, inkGet, inkRemoveItem, inkSet, inkSnapshot, type InkItem } from '../../web/ui/preview/ink';

// 文言はキーのまま。差し込む値があれば後ろに付ける（どのコメント・どこかを確かめられるように）
vi.mock('../../web/i18n.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  t: (key: string, options?: Record<string, unknown>) => options && Object.keys(options).length ? `${key} ${JSON.stringify(options)}` : key,
}));

const STAGE = { w: 800, h: 600 };
const DOC = { w: 800, h: 600 };
const SIZED = ['clientWidth', 'clientHeight', 'offsetWidth', 'offsetHeight'] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    pointerId: number; pointerType: string; isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? '';
      this.isPrimary = init.isPrimary ?? false;
    }
  });
  const has = (el: Element, name: string) => el.classList?.contains(name);
  for (const name of SIZED) saved.set(name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable:true, get() { return has(this, 'pv-stage') ? STAGE.w : 0; } });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable:true, get() { return has(this, 'pv-stage') ? STAGE.h : 0; } });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable:true, get() { return has(this, 'pv-doc') ? DOC.w : 0; } });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable:true, get() { return has(this, 'pv-doc') ? DOC.h : 0; } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const name of SIZED) {
    const descriptor = saved.get(name);
    if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
  }
  document.querySelector('.file-toast')?.remove();
});

const image: PreviewFile = { id:'figure.png', name:'figure.png', kind:'image', src:'data:image/png;base64,' };
const line: InkItem = { t:'line', c:'red', pts:[[100, 100], [200, 150]] };
const rect: InkItem = { t:'rect', c:'blue', x:400, y:300, w:120, h:80 };
const comment = (id: string, x = .5): PvComment => ({ id, file:image.id, path:'', name:image.name, fileKind:'image', view:'render',
  kind:'point', x, y:.5, w:0, h:0, text:'' });
let n = 0;
test('POSIX paths keep literal backslashes', () => {
  expect(fileKey('/w/a\\b.png')).not.toBe(fileKey('/w/a/b.png'));
});

test('trash removes just the selected copy of a rectangle', () => {
  const first = { ...rect }, second = { ...rect };
  inkSet('copies', image.id, 'render', [first, second]);
  inkRemoveItem('copies', image.id, 'render', second);
  const kept = inkGet('copies', image.id, 'render');
  expect(kept).toHaveLength(1);
  expect(kept[0]).toBe(first);
});

test('redo restores the text typed after placing a pin', () => {
  const { result } = renderHook(() => useEdits('redo', image.id, 'render', { current:null }));
  const pin = comment('note');
  act(() => { result.current.commit({ cm:[pin] }); });
  commentsSet('redo', [{ ...pin, text:'修正' }]);
  act(() => { result.current.undo(); });
  expect(commentsGet('redo')).toEqual([]);
  act(() => { result.current.redo(); });
  expect(commentsGet('redo')[0].text).toBe('修正');
});

test('sending a rectangle does not clear an identical replacement', () => {
  inkSet('replace', image.id, 'render', [rect]);
  const sent = inkSnapshot('replace');
  inkSet('replace', image.id, 'render', [{ ...rect }]);
  inkClearSent('replace', sent);
  expect(inkGet('replace', image.id, 'render')).toHaveLength(1);
});

/** 書き込みとコメントの保管は文書ごとに 1 つなので、試験ごとに会話を分ける */
async function open(ink: InkItem[], comments: PvComment[] = [], host = {}) {
  const scope = `edit-${++n}`;
  inkSet(scope, image.id, 'render', ink);
  commentsSet(scope, comments);
  render(<Preview file={image} where="panel" scope={scope} host={host} />);
  await act(async () => {});
  return scope;
}
const stageOf = () => document.querySelector<HTMLElement>('.pv-stage')!;
/** 書き込みを押して選ぶ（動かさずに離す） */
function pick(index: number) {
  const mark = document.querySelector(`[data-mark="${index}"]`)!;
  fireEvent.pointerDown(mark, { button:0, pointerId:1, clientX:0, clientY:0 });
  fireEvent.pointerUp(stageOf(), { button:0, pointerId:1, clientX:0, clientY:0 });
}
const key = (init: KeyboardEventInit, target: Element = document.activeElement ?? document.body) => fireEvent.keyDown(target, init);
const toast = () => document.querySelector('.file-toast');
const z = () => Number(/scale\(([\d.]+)\)/.exec(document.querySelector<HTMLElement>('.pv-world')!.style.transform)?.[1]);
const pan = () => {
  const match = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(document.querySelector<HTMLElement>('.pv-world')!.style.transform);
  return [Number(match?.[1]), Number(match?.[2])];
};

test('a one-finger touch on a text document pans it with the select tool, while a mouse drag inside stays selection', async () => {
  const file: PreviewFile = { id:'note.md', name:'note.md', kind:'md', text:'# 見出し\n\n本文' };
  render(<Preview file={file} where="panel" scope={`touch-${++n}`} host={{}} />);
  await act(async () => {});
  const stage = stageOf(), doc = document.querySelector<HTMLElement>('.pv-doc')!;
  const before = pan();
  fireEvent.pointerDown(doc, { button:0, pointerId:31, pointerType:'touch', clientX:400, clientY:300 });
  fireEvent.pointerMove(stage, { button:0, pointerId:31, pointerType:'touch', clientX:340, clientY:220 });
  fireEvent.pointerUp(stage, { button:0, pointerId:31, pointerType:'touch', clientX:340, clientY:220 });
  const touched = pan();
  expect(touched[0]).toBeLessThan(before[0] - 30);
  expect(touched[1]).toBeLessThan(before[1] - 30);
  // PC のマウスは、選択の道具では中身の文字を選ぶ操作のまま（ドラッグで移動しない）。
  // jsdom はドラッグから document の選択を作らないので、選べることそのものは tests/browser/html-paper.mjs の実ブラウザーで確かめる
  const reset = pan();
  fireEvent.pointerDown(doc, { button:0, pointerId:32, pointerType:'mouse', clientX:400, clientY:300 });
  fireEvent.pointerMove(stage, { button:0, pointerId:32, pointerType:'mouse', clientX:340, clientY:220 });
  fireEvent.pointerUp(stage, { button:0, pointerId:32, pointerType:'mouse', clientX:340, clientY:220 });
  expect(pan()).toEqual(reset);
});

test('the selected markup shows a delete bar with only a trash button; deleting shows the undo toast for 6 seconds', async () => {
  const scope = await open([line, rect]);
  // 選ぶ前は出さない
  expect(screen.queryByRole('toolbar', { name:'preview.edit.line' })).toBeNull();
  pick(0);
  const bar = screen.getByRole('toolbar', { name:'preview.edit.line' });
  const trash = within(bar).getAllByRole('button');
  expect(trash).toHaveLength(1);
  expect(trash[0].getAttribute('aria-label')).toBe('preview.edit.delete');
  expect(trash[0].title).toContain('Delete');
  fireEvent.click(trash[0]);
  await act(async () => {});
  expect(inkGet(scope, image.id, 'render')).toEqual([rect]);
  expect(screen.queryByRole('toolbar')).toBeNull();
  // 発言を消したときと同じ知らせ（6 秒）。「元に戻す」で戻る
  expect(toast()?.querySelector('.file-toast-text')?.textContent).toBe('preview.edit.removedLine');
  const undo = toast()?.querySelector<HTMLButtonElement>('.file-toast-action');
  expect(undo?.textContent).toBe('preview.edit.undo');
  fireEvent.click(undo!);
  expect(inkGet(scope, image.id, 'render')).toEqual([line, rect]);
});

test('Delete removes the selected markup, Ctrl+Z puts it back, and Ctrl+Shift+Z and Ctrl+Y redo it', async () => {
  const scope = await open([line, rect]);
  pick(1);
  key({ key:'Delete' }, stageOf());
  expect(inkGet(scope, image.id, 'render')).toEqual([line]);
  expect(toast()?.querySelector('.file-toast-text')?.textContent).toBe('preview.edit.removedRect');
  expect(key({ key:'z', ctrlKey:true }, stageOf())).toBe(false);
  expect(inkGet(scope, image.id, 'render')).toEqual([line, rect]);
  key({ key:'Z', ctrlKey:true, shiftKey:true }, stageOf());
  expect(inkGet(scope, image.id, 'render')).toEqual([line]);
  key({ key:'z', metaKey:true }, stageOf());
  expect(inkGet(scope, image.id, 'render')).toEqual([line, rect]);
  key({ key:'y', ctrlKey:true }, stageOf());
  expect(inkGet(scope, image.id, 'render')).toEqual([line]);
  // 戻すものが無くなったら、Ctrl+Z はブラウザーの既定に任せる
  key({ key:'z', ctrlKey:true }, stageOf());
  expect(key({ key:'z', ctrlKey:true }, stageOf())).toBe(true);
});

test('arrow keys nudge the selected markup by 1 screen px (Shift: 10), and a run of nudges undoes in one step', async () => {
  const scope = await open([line, rect]);
  pick(1);
  const scale = z();
  expect(key({ key:'ArrowRight' }, stageOf())).toBe(false);
  key({ key:'ArrowDown', shiftKey:true }, stageOf());
  const moved = inkGet(scope, image.id, 'render')[1] as typeof rect & { t: 'rect' };
  expect(moved.x).toBeCloseTo(400 + 1 / scale);
  expect(moved.y).toBeCloseTo(300 + 10 / scale);
  key({ key:'z', ctrlKey:true }, stageOf());
  expect(inkGet(scope, image.id, 'render')).toEqual([line, rect]);
});

test('Delete on a focused pin removes that comment; typing in the note keeps Delete and Ctrl+Z for the text', async () => {
  const scope = await open([], [comment('c1', .3), comment('c2', .7)]);
  const pin = screen.getByRole('button', { name:'preview.comment.label {"n":2}' });
  pin.focus();
  key({ key:'Delete' }, pin);
  expect(commentsGet(scope).map(c => c.id)).toEqual(['c1']);
  expect(toast()?.querySelector('.file-toast-text')?.textContent).toBe('preview.edit.removedComment {"n":2}');
  fireEvent.click(toast()!.querySelector('.file-toast-action')!);
  expect(commentsGet(scope).map(c => c.id)).toEqual(['c1', 'c2']);
  // 欄を開いて書いている間は、Backspace も Ctrl+Z も欄のもの
  fireEvent.click(screen.getByRole('button', { name:'preview.comment.label {"n":1}' }), { detail:0 });
  const input = screen.getByRole('textbox', { name:'preview.comment.text {"n":1}' });
  key({ key:'Backspace' }, input);
  expect(key({ key:'z', ctrlKey:true }, input)).toBe(true);
  expect(commentsGet(scope).map(c => c.id)).toEqual(['c1', 'c2']);
  // 欄の消すはごみ箱（× ではない）
  const note = input.closest('.pv-cnote')!;
  // 欄に場所の言葉は出さない
  expect(note.querySelector('.pv-where')).toBeNull();
  const trash = within(note as HTMLElement).getByRole('button', { name:'preview.comment.delete' });
  expect(trash.querySelector('path')?.getAttribute('d')).toBe('M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12');
  fireEvent.click(trash);
  expect(commentsGet(scope).map(c => c.id)).toEqual(['c2']);
});

test('the note sends each change and continues typing from the synchronized value', async () => {
  const scope = await open([], [comment('c1')]);
  fireEvent.click(screen.getByRole('button', { name:'preview.comment.label {"n":1}' }), { detail:0 });
  const input = screen.getByRole<HTMLInputElement>('textbox', { name:'preview.comment.text {"n":1}' });
  fireEvent.change(input, { target:{ value:'修' } });
  expect(commentsGet(scope)[0].text).toBe('修');
  act(() => commentUpdate(scope, 'c1', { text:'訂' }));
  expect(input.value).toBe('訂');
  fireEvent.change(input, { target:{ value:input.value + '正' } });
  expect(commentsGet(scope)[0].text).toBe('訂正');
});

test('Tab reaches markup with the select tool and focusing it selects it', async () => {
  await open([line, rect]);
  const marks = [...document.querySelectorAll<SVGGElement>('g[data-mark]')];
  expect(marks.map(mark => mark.getAttribute('tabindex'))).toEqual(['0', '0']);
  expect(marks[1].getAttribute('role')).toBe('button');
  expect(marks[1].getAttribute('aria-label')).toMatch(/^preview\.edit\.inkLabel .*"n":2/);
  expect(marks[1].getAttribute('aria-label')).not.toContain('where');
  fireEvent.focus(marks[1]);
  expect(screen.getByRole('toolbar', { name:'preview.tool.rect' })).toBeTruthy();
  // 描く道具の間は Tab で止まらない
  fireEvent.click(screen.getByRole('button', { name:'preview.tool.pencil' }));
  expect(document.querySelector('g[data-mark][tabindex]')).toBeNull();
});

test('the list shows comments then markup with per-row hide and delete, and delete-all per group', async () => {
  const scope = await open([line, rect], [comment('c1')], { download:'/api/raw?download=1' });
  // 💬 の数は書き込みとコメントの合計
  const count = screen.getByRole('button', { name:/^preview\.comments\.count/ });
  expect(count.getAttribute('aria-label')).toContain('"count":3');
  fireEvent.click(count);
  const list = screen.getByRole('complementary', { name:'preview.comment.list' });
  const groups = [...list.querySelectorAll('.pv-cl-grp')].map(group => group.firstElementChild?.textContent);
  expect(groups).toEqual(['preview.list.group.comment', 'preview.list.group.ink']);
  expect(list.querySelectorAll('.pv-cl-row.ink')).toHaveLength(2);
  expect(list.querySelector('.pv-cl-row.ink .pv-cl-glyph')).not.toBeNull();
  // 一覧に場所の言葉と割合は出さない（種類と番号だけ）
  expect(list.querySelector('.pv-wh')).toBeNull();
  expect(list.textContent).not.toContain('左上');
  expect(list.textContent).not.toContain('中央');
  // 目で隠すと面から消え、画像の保存にも入らない（保存は元のファイルのまま）
  const more = () => fireEvent.click(screen.getByRole('button', { name:'preview.more' }));
  more();
  expect(screen.getByRole('menuitem', { name:'preview.menu.saveWithInk' })).toBeTruthy();
  more();
  for (const hide of within(list).getAllByRole('button', { name:/^preview\.list\.hideItem\.(line|rect|comment)/ })) fireEvent.click(hide);
  expect(document.querySelectorAll('.pv-ink .it.off')).toHaveLength(2);
  expect(document.querySelector('.pv-pin')).toBeNull();
  more();
  expect(screen.getByRole('menuitem', { name:'files.menu.save' })).toBeTruthy();
  more();
  // 隠すのも元に戻せる（コメントは送る文に入ったまま）
  key({ key:'z', ctrlKey:true }, stageOf());
  expect(document.querySelectorAll('.pv-ink .it.off')).toHaveLength(1);
  expect(commentsGet(scope)).toHaveLength(1);
  // 行のごみ箱と、まとまりの「すべて消す」
  fireEvent.click(within(list).getByRole('button', { name:/^preview\.list\.deleteItem\.line/ }));
  expect(inkGet(scope, image.id, 'render')).toEqual([rect]);
  fireEvent.click(within(list).getByRole('button', { name:'preview.list.deleteAll.comment' }));
  expect(commentsGet(scope)).toEqual([]);
  expect(toast()?.querySelector('.file-toast-text')?.textContent).toBe('preview.edit.removedComment {"n":1}');
  fireEvent.click(within(list).getByRole('button', { name:'preview.list.deleteAll.ink' }));
  expect(inkGet(scope, image.id, 'render')).toEqual([]);
  expect(list.querySelector('.pv-cl-empty')?.textContent).toBe('preview.comment.empty');
  // 2 つ以上をまとめて消したときの知らせ
  key({ key:'z', ctrlKey:true }, stageOf());
  key({ key:'z', ctrlKey:true }, stageOf());
  key({ key:'z', ctrlKey:true }, stageOf());
  expect(inkGet(scope, image.id, 'render')).toEqual([line, rect]);
  fireEvent.click(within(list).getByRole('button', { name:'preview.list.deleteAll.ink' }));
  expect(toast()?.querySelector('.file-toast-text')?.textContent).toBe('preview.edit.removedInk {"count":2}');
});

test('a list row goes to its markup and selects it', async () => {
  await open([line, rect], [comment('c1')]);
  fireEvent.click(screen.getByRole('button', { name:/^preview\.comments\.count/ }));
  const list = screen.getByRole('complementary', { name:'preview.comment.list' });
  fireEvent.click(list.querySelectorAll<HTMLButtonElement>('.pv-cl-row.ink .pv-cl-go')[1]);
  expect(screen.getByRole('toolbar', { name:'preview.tool.rect' })).toBeTruthy();
  expect(list.querySelectorAll('.pv-cl-row.ink')[1].classList.contains('act')).toBe(true);
});

test('the more menu starts with undo and redo and ends with the keyboard shortcuts, which ? also opens', async () => {
  await open([line]);
  fireEvent.click(screen.getByRole('button', { name:'preview.more' }));
  const rows = screen.getAllByRole('menuitem');
  expect(rows[0].textContent).toContain('preview.edit.undo');
  expect(rows[0].textContent).toContain('Ctrl+Z');
  expect(rows[0].getAttribute('aria-disabled') === 'true' || (rows[0] as HTMLButtonElement).disabled).toBe(true);
  expect(rows[1].textContent).toContain('preview.edit.redo');
  expect(rows.at(-1)?.textContent).toContain('preview.edit.keys');
  fireEvent.click(rows.at(-1)!);
  await act(async () => {});
  const keys = screen.getByRole('dialog', { name:'preview.edit.keys' });
  expect(within(keys).getAllByText(/preview\.keys\.(tools|view|edit)$/)).toHaveLength(3);
  expect(keys.textContent).toContain('Ctrl+Shift+Z');
  fireEvent.keyDown(keys, { key:'?' });
  expect(screen.queryByRole('dialog', { name:'preview.edit.keys' })).toBeNull();
  // ? で開く（中身にフォーカスがあるとき）
  stageOf().focus();
  key({ key:'?', shiftKey:true }, stageOf());
  await act(async () => {});
  expect(screen.getByRole('dialog', { name:'preview.edit.keys' })).toBeTruthy();
});

test('pressing the undo toast does not count as outside an open dialog (the modal preview stays open)', () => {
  const surface = document.createElement('div');
  const toastBox = document.createElement('div');
  toastBox.className = 'file-toast';
  const action = document.createElement('button');
  toastBox.append(action);
  const other = document.createElement('button');
  document.body.append(surface, toastBox, other);
  const close = vi.fn();
  const dispose = dismissPopup({ isOpen: () => true, surfaces: () => [surface], close });
  try {
    fireEvent.pointerDown(action);
    expect(close).not.toHaveBeenCalled();
    fireEvent.pointerDown(other);
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    dispose();
    surface.remove(); toastBox.remove(); other.remove();
  }
});

test('rebase applies only the change of one step and keeps what other windows added', () => {
  const a = { id:'a', text:'1' }, b = { id:'b', text:'2' }, c = { id:'c', text:'3' };
  const id = (value: { id: string }) => value.id;
  // b を消した段を戻す: 間に c が足されていても残る
  expect(rebase([a, c], [a], [a, b], id)).toEqual([a, b, c]);
  // 動かした段を戻す: ひとことは今のまま
  const moved = { ...a, text:'1' }, now = { ...a, text:'書き直した' };
  expect(rebase([now], [moved], [{ ...a, text:'old' }], id, (current, next) => ({ ...next, text:current.text }))).toEqual([now]);
});
