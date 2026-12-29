// @vitest-environment jsdom
// プレビューのキー操作と倍率: 文書はキーでスクロールし 100% で開く。ブラウザーとぶつかるキーは横取りしない
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Preview, type PreviewFile } from '../../web/ui/preview/Preview';

vi.mock('../../web/i18n.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  t: (key: string, options?: { what?: string }) => options?.what ? `${key}:${options.what}` : key,
}));

/** 面（.pv-stage）と中身（.pv-doc）の大きさ。jsdom には並びが無いので、決めた大きさを返す */
const STAGE = { w: 800, h: 600 };
let docSize = { w: 0, h: 0 };
/** 見出しを畳んだ幅にする（⋮ のメニューに畳んだ項目を出す） */
let headFold = false;
const SIZED = ['clientWidth', 'clientHeight', 'offsetWidth', 'offsetHeight', 'scrollWidth'] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();
let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  // jsdom には PointerEvent が無いので、押す・離すを MouseEvent で代える（preview-kinds.test.tsx と同じ）
  vi.stubGlobal('PointerEvent', MouseEvent);
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  headFold = false;
  const has = (el: Element, name: string) => el.classList?.contains(name);
  for (const name of SIZED) saved.set(name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable:true,
    get() { return has(this, 'pv-stage') ? STAGE.w : has(this, 'pv-head') && headFold ? 500 : 0; } });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable:true,
    get() { return has(this, 'pv-stage') ? STAGE.h : 0; } });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable:true,
    get() { return has(this, 'pv-doc') ? docSize.w : 0; } });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable:true,
    get() { return has(this, 'pv-doc') ? docSize.h : 0; } });
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable:true,
    get() { return has(this, 'pv-head') && headFold ? 600 : 0; } });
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
  Reflect.deleteProperty(navigator, 'clipboard');
  window.getSelection()?.removeAllRanges();
});

/** world の translate(px, py) scale(z) */
function view() {
  const transform = document.querySelector<HTMLElement>('.pv-world')?.style.transform ?? '';
  const match = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\((-?[\d.]+)\)/.exec(transform);
  if (!match) throw new Error(`unexpected transform: ${transform}`);
  return { x: Number(match[1]), y: Number(match[2]), z: Number(match[3]) };
}

/** 面（.pv-stage）。中の .source も role=region なので class で取る */
const stageOf = () => document.querySelector<HTMLElement>('.pv-stage')!;
/** 面の中身を押して、面にフォーカスを移す（押した後のキーはプレビューに届く） */
const pressStage = () => {
  const stage = stageOf();
  fireEvent.pointerDown(document.querySelector('.pv-doc') ?? stage, { button:0, pointerId:1 });
  return stage;
};
const codeFile: PreviewFile = { id:'main.ts', name:'main.ts', kind:'code',
  text:Array.from({ length:200 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n') };
const imageFile: PreviewFile = { id:'figure.png', name:'figure.png', kind:'image', src:'data:image/png;base64,' };

/** 2 ページの PDF の代わり（preview.test.tsx と同じ） */
function fakePdf() {
  const page = (number: number) => ({
    getViewport: ({ scale }: { scale: number }) => ({ width:612 * scale, height:792 * scale, scale, transform:[scale, 0, 0, -scale, 0, 792 * scale] }),
    render: () => ({ promise:Promise.resolve(), cancel() {} }),
    getTextContent: async () => ({ items:[{ str:`Quarterly report page ${number}`, fontName:'f1', transform:[12, 0, 0, 12, 72, 700], width:180, height:12 }],
      styles:{ f1:{ fontFamily:'sans-serif', ascent:0.8, descent:-0.2, vertical:false } } }),
  });
  const doc = { numPages:2, getPage: async (number: number) => page(number) };
  return { readPdf: vi.fn(async () => doc as never) };
}
const pdfFile: PreviewFile = { id:'report.pdf', name:'report.pdf', kind:'pdf', bytes:new Uint8Array(8) };

// ---- 2. 横に長い文書も 100% で開く（縮めるのは絵と PDF だけ）

test('a tall document opens at 100%, not shrunk to fit, and the header says 100%', async () => {
  docSize = { w:400, h:5000 };
  render(<Preview file={codeFile} where="panel" scope="s1" host={{}} />);
  await act(async () => {});
  expect(view()).toEqual({ x:200, y:24, z:1 });
  expect(document.querySelector('.pv-pct')?.textContent).toBe('100%');
});

test('a wide single-line document opens at 100% and scrolls sideways with the arrow keys', async () => {
  docSize = { w:5000, h:40 };
  const file: PreviewFile = { id:'data.json', name:'data.json', kind:'json', text:`{"key":"${'x'.repeat(5000)}"}` };
  render(<Preview file={file} where="panel" scope="s1" host={{}} view="source" />);
  await act(async () => {});
  // 横に長くても縮めない。左端から始まり、右へは矢印で動かす
  expect(view()).toEqual({ x:24, y:24, z:1 });
  const stage = pressStage();
  expect(fireEvent.keyDown(stage, { key:'ArrowRight' })).toBe(false);
  expect(view()).toEqual({ x:-16, y:24, z:1 });
  fireEvent.keyDown(stage, { key:'ArrowLeft' });
  expect(view()).toEqual({ x:24, y:24, z:1 });
});

test('every text kind opens at 100%, while a picture is fitted into the stage', async () => {
  docSize = { w:4000, h:3000 };
  for (const [name, kind, text] of [
    ['main.ts', 'code', 'const a = 1;'],
    ['notes.md', 'md', '# 見出し'],
    ['data.json', 'json', '{"a":1}'],
    ['fix.diff', 'diff', '@@ -1 +1 @@\n-a\n+b\n'],
    ['table.csv', 'csv', 'a,b\n1,2\n'],
  ] as const) {
    render(<Preview file={{ id:name, name, kind, text }} where="panel" scope="s1" host={{}} />);
    await act(async () => {});
    expect(view().z, name).toBe(1);
    cleanup();
  }
  render(<Preview file={imageFile} where="panel" scope="s1" host={{}} />);
  await act(async () => {});
  // 画像は面に収める（(800-48)/4000 と (600-48)/3000 の小さい方）
  expect(view().z).toBeCloseTo((STAGE.h - 48) / 3000, 5);
});

// ---- 1. キーボードで長い文書をスクロールする

test('the arrow, page, home and end keys scroll a document; Space pages down and Shift+Space pages up', async () => {
  docSize = { w:400, h:5000 };
  render(<Preview file={codeFile} where="panel" scope="s1" host={{}} />);
  await act(async () => {});
  const page = STAGE.h - 24 - 24;
  expect(view()).toEqual({ x:200, y:24, z:1 });
  const stage = pressStage();
  expect(fireEvent.keyDown(stage, { key:'ArrowDown' })).toBe(false);
  expect(view()).toEqual({ x:200, y:24 - 40, z:1 });
  expect(fireEvent.keyDown(stage, { key:'ArrowUp' })).toBe(false);
  expect(view().y).toBe(24);
  expect(fireEvent.keyDown(stage, { key:'PageDown' })).toBe(false);
  expect(view().y).toBe(24 - page);
  expect(fireEvent.keyDown(stage, { key:' ' })).toBe(false);
  expect(view().y).toBe(24 - page * 2);
  expect(fireEvent.keyDown(stage, { key:' ', shiftKey:true })).toBe(false);
  expect(view().y).toBe(24 - page);
  expect(fireEvent.keyDown(stage, { key:'PageUp' })).toBe(false);
  expect(view().y).toBe(24);
  expect(fireEvent.keyDown(stage, { key:'End' })).toBe(false);
  expect(view().y).toBe(24 + page - 5000);
  expect(fireEvent.keyDown(stage, { key:'Home' })).toBe(false);
  expect(view().y).toBe(24);
  // 文書の Space は手の道具にしない
  expect(stageOf().getAttribute('data-tool')).toBe('select');
});

test('Space is the temporary hand tool on a picture, and the arrows are left alone there', async () => {
  docSize = { w:2000, h:1000 };
  render(<Preview file={imageFile} where="panel" scope="s1" host={{}} />);
  await act(async () => {});
  const stage = pressStage();
  expect(stage.getAttribute('data-tool')).toBe('select');
  fireEvent.keyDown(stage, { key:' ' });
  expect(stage.getAttribute('data-tool')).toBe('hand');
  expect(screen.getByRole('button', { name:'preview.tool.hand' }).className).toContain('tmp');
  const before = view();
  expect(fireEvent.keyDown(stage, { key:'ArrowDown' })).toBe(true);
  expect(view()).toEqual(before);
  fireEvent.keyUp(stage, { key:' ' });
  expect(stage.getAttribute('data-tool')).toBe('select');
});

test('keys are not taken from an input in the preview footer', async () => {
  docSize = { w:400, h:5000 };
  render(<Preview file={codeFile} where="panel" scope="s1" host={{}} footer={<input aria-label="note" />} />);
  await act(async () => {});
  const input = screen.getByRole('textbox', { name:'note' });
  input.focus();
  const start = view();
  for (const key of ['ArrowDown', 'PageDown', ' ', 'Home', 'End']) {
    expect(fireEvent.keyDown(input, { key }), key).toBe(true);
  }
  expect(view()).toEqual(start);
  expect(stageOf().getAttribute('data-tool')).toBe('select');
});

// ---- 3. ブラウザーとぶつかるキーは横取りしない

test('Ctrl+C does nothing without a selection, leaves a selection to the browser, and the menu copies the source', async () => {
  docSize = { w:400, h:5000 };
  headFold = true;
  render(<Preview file={codeFile} where="panel" scope="s1" host={{}} />);
  await act(async () => {});
  // 選択が無いとき: 何もしない（原文全体をコピーしない）
  expect(fireEvent.keyDown(document.body, { key:'c', ctrlKey:true })).toBe(true);
  expect(writeText).not.toHaveBeenCalled();
  expect(screen.getByRole('status').textContent).toBe('');
  // 選択があるとき: ブラウザーの既定に任せる（横取りも clipboard への書き込みもしない）
  const source = document.querySelector('.doc-code .source');
  expect(source).not.toBeNull();
  const range = document.createRange();
  range.selectNodeContents(source!);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  expect(selection.toString().length).toBeGreaterThan(0);
  expect(fireEvent.keyDown(document.body, { key:'c', ctrlKey:true })).toBe(true);
  expect(writeText).not.toHaveBeenCalled();
  selection.removeAllRanges();
  // 原文のコピーは ⋮ のメニューから
  fireEvent.click(screen.getByRole('button', { name:'preview.more' }));
  fireEvent.click(screen.getByRole('menuitem', { name:'preview.copy.source' }));
  await act(async () => {});
  expect(writeText).toHaveBeenCalledWith(codeFile.text);
  expect(screen.getByRole('status').textContent).toBe('preview.toast.sourceCopied');
});

test('Ctrl with +, - and 0 is left to the browser on text, and zooms pictures in the preview', async () => {
  docSize = { w:400, h:5000 };
  render(<Preview file={codeFile} where="panel" scope="s1" host={{}} />);
  await act(async () => {});
  for (const key of ['=', '+', '-', '0']) {
    expect(fireEvent.keyDown(document.body, { key, ctrlKey:true }), key).toBe(true);
    expect(view(), key).toEqual({ x:200, y:24, z:1 });
  }
  cleanup();
  docSize = { w:2000, h:1000 };
  render(<Preview file={imageFile} where="panel" scope="s1" host={{}} />);
  await act(async () => {});
  expect(view().z).toBeCloseTo((STAGE.w - 48) / 2000, 5);
  expect(fireEvent.keyDown(document.body, { key:'=', ctrlKey:true })).toBe(false);
  expect(view().z).toBe(0.5);
  expect(fireEvent.keyDown(document.body, { key:'-', ctrlKey:true })).toBe(false);
  expect(view().z).toBe(0.33);
  expect(fireEvent.keyDown(document.body, { key:'0', ctrlKey:true })).toBe(false);
  expect(view().z).toBe(1);
});

test('a PDF fits the width up to 100%, zooms with Ctrl, pages with PageDown/PageUp and scrolls with the arrows', async () => {
  const { readPdf } = fakePdf();
  docSize = { w:816, h:2130 };
  render(<Preview file={pdfFile} where="panel" scope="s1" host={{ readPdf }} />);
  await act(async () => {});
  await act(async () => {});
  await screen.findByText('Quarterly report page 1');
  // 幅に合わせる（100% は超えない）
  expect(view().z).toBeCloseTo((STAGE.w - 48) / 816, 4);
  expect(view().x).toBeCloseTo(24, 4);
  expect(view().y).toBeCloseTo(24, 4);
  const pageNo = () => document.querySelector('.pv-page .pn')?.textContent;
  expect(pageNo()).toBe('1 / 2');
  // Ctrl+0 は 100%
  const stage = pressStage();
  expect(fireEvent.keyDown(stage, { key:'0', ctrlKey:true })).toBe(false);
  expect(view().z).toBe(1);
  // 矢印はページの中を動かす（倍率を変えた位置から、そのまま上下に）
  const top = view().y;
  expect(fireEvent.keyDown(stage, { key:'ArrowDown' })).toBe(false);
  expect(view().y).toBeCloseTo(top - 40, 4);
  expect(fireEvent.keyDown(stage, { key:'ArrowUp' })).toBe(false);
  expect(view().y).toBeCloseTo(top, 4);
  // PageDown / PageUp はページを送る
  expect(fireEvent.keyDown(stage, { key:'PageDown' })).toBe(false);
  expect(pageNo()).toBe('2 / 2');
  expect(view().y).toBeCloseTo(24 - (1056 + 18), 3);
  expect(fireEvent.keyDown(stage, { key:'PageUp' })).toBe(false);
  expect(pageNo()).toBe('1 / 2');
  expect(view().y).toBeCloseTo(24, 3);
});

test('in the panel, scroll keys do nothing while focus is outside the preview, and work after the stage is pressed', async () => {
  docSize = { w:400, h:5000 };
  render(<>
    <div data-testid="chat" />
    <Preview file={codeFile} where="panel" scope="s1" host={{}} />
  </>);
  await act(async () => {});
  const chat = screen.getByTestId('chat');
  // 会話の側（プレビューの外）を押した後: フォーカスはプレビューの外にある
  fireEvent.pointerDown(chat);
  expect(stageOf().contains(document.activeElement)).toBe(false);
  const start = view();
  for (const key of ['ArrowDown', 'PageDown', ' ', 'Home', 'End']) {
    // ブラウザーの既定に任せる（preventDefault しない）。プレビューも動かさない
    expect(fireEvent.keyDown(document.body, { key }), key).toBe(true);
    expect(fireEvent.keyDown(chat, { key }), key).toBe(true);
  }
  expect(view()).toEqual(start);
  expect(stageOf().getAttribute('data-tool')).toBe('select');
  // プレビューの面を押すと面にフォーカスが移り、押した後のキーで動く
  const stage = pressStage();
  expect(document.activeElement).toBe(stage);
  expect(fireEvent.keyDown(stage, { key:'ArrowDown' })).toBe(false);
  expect(view()).toEqual({ ...start, y:start.y - 40 });
  expect(fireEvent.keyDown(stage, { key:'PageDown' })).toBe(false);
  expect(view().y).toBe(start.y - 40 - 552);
  expect(fireEvent.keyDown(stage, { key:' ' })).toBe(false);
  expect(view().y).toBe(start.y - 40 - 552 * 2);
  expect(fireEvent.keyDown(stage, { key:'End' })).toBe(false);
  expect(fireEvent.keyDown(stage, { key:'Home' })).toBe(false);
  expect(view().y).toBe(start.y);
  // プレビューの外へフォーカスが戻れば（会話の欄など）、また横取りしない
  (document.activeElement as HTMLElement).blur();
  expect(stageOf().contains(document.activeElement)).toBe(false);
  expect(fireEvent.keyDown(document.body, { key:'PageDown' })).toBe(true);
  expect(view().y).toBe(start.y);
});

test('the modal scrolls with the same keys, and only while the preview has focus', async () => {
  docSize = { w:400, h:5000 };
  render(<Preview file={codeFile} where="modal" scope="s1" host={{}} />);
  await act(async () => {});
  const stage = stageOf();
  // フォーカスが外にあるときは横取りしない
  expect(fireEvent.keyDown(document.body, { key:'PageDown' })).toBe(true);
  expect(view().y).toBe(24);
  stage.focus();
  expect(fireEvent.keyDown(stage, { key:'PageDown' })).toBe(false);
  expect(view().y).toBe(24 - 552);
  expect(fireEvent.keyDown(stage, { key:' ' })).toBe(false);
  expect(view().y).toBe(24 - 552 * 2);
  // モーダルでも Ctrl+± はテキストでは横取りしない
  expect(fireEvent.keyDown(stage, { key:'=', ctrlKey:true })).toBe(true);
  expect(view().z).toBe(1);
});

test('a standalone modal page accepts tool keys on body focus without handling Escape itself, while an overlay modal ignores body focus', async () => {
  const { unmount } = render(<Preview file={codeFile} where="modal" scope="s1" host={{}} />);
  await act(async () => {});
  expect(document.activeElement).toBe(document.body);
  // 本体の画面に重ねる modal（ImageLightbox など）は body フォーカスのキーを奪わない
  expect(fireEvent.keyDown(document.body, { key:'c' })).toBe(true);
  expect(stageOf().getAttribute('data-tool')).toBe('select');
  unmount();

  // 別窓の FilePage（where="modal" + page）は body フォーカスでもツールのキーを受け、Esc は呼び手（FilePage）に任せる
  render(<Preview file={codeFile} where="modal" page scope="s1" host={{}} />);
  await act(async () => {});
  expect(document.activeElement).toBe(document.body);
  expect(fireEvent.keyDown(document.body, { key:'c' })).toBe(false);
  expect(stageOf().getAttribute('data-tool')).toBe('comment');
  expect(fireEvent.keyDown(document.body, { key:'Escape' })).toBe(true);
  expect(stageOf().getAttribute('data-tool')).toBe('comment');
});
