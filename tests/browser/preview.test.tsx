// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Preview, type PreviewFile } from '../../web/ui/preview/Preview';
import { commentsSet } from '../../web/ui/preview/comments';
import { ImageLightbox } from '../../web/ui/side-tools/ImageLightbox';

const clicks: { href: string; download: string }[] = [];
const create = vi.fn(() => 'blob:snapshot');

beforeEach(() => {
  clicks.length = 0;
  create.mockClear();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicks.push({ href: this.getAttribute('href') ?? '', download: this.download });
  });
  URL.createObjectURL = create;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const image: PreviewFile = { id:'figure.png', name:'figure.png', kind:'image', src:'data:image/png;base64,' };
const more = () => fireEvent.click(screen.getByRole('button', { name: 'preview.more' }));

test('saving an image without marks downloads the original file, not a re-rendered PNG', async () => {
  const { showModal, close } = HTMLDialogElement.prototype;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  try {
    render(<ImageLightbox src="blob:shown" caption="figure.png" path="/work/figure.png" scope="s1"
      download="/local-file?path=%2Fwork%2Ffigure.png&download=1" defaultAppAllowed={async () => true}
      onClose={() => {}} openPreview={() => {}} />);
    await act(async () => {});
    // 元のファイルのまま保存するので、名前は「保存」（「画像として保存」ではない）
    fireEvent.click(screen.getByRole('button', { name: 'files.menu.save' }));
    await act(async () => {});
    expect(clicks).toEqual([{ href:'/local-file?path=%2Fwork%2Ffigure.png&download=1', download:'figure.png' }]);
    expect(create).not.toHaveBeenCalled();
  } finally {
    cleanup();
    HTMLDialogElement.prototype.showModal = showModal;
    HTMLDialogElement.prototype.close = close;
  }
});

test('the image modal shows open-in-panel and save in its head, and keeps the other file actions in ⋮', async () => {
  const { showModal, close } = HTMLDialogElement.prototype;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  try {
    render(<ImageLightbox src="blob:shown" caption="figure.png" path="/work/figure.png" scope="s1"
      download="/local-file?path=%2Fwork%2Ffigure.png&download=1" defaultAppAllowed={async () => true}
      reveal={() => {}} openDefault={() => {}} onClose={() => {}} openPreview={() => {}} />);
    await act(async () => {});
    const dialog = screen.getByRole('dialog', { name: 'figure.png' });
    const head = dialog.querySelector('.pv-head')!;
    expect(within(head as HTMLElement).getByRole('button', { name: 'preview.win.panel' })).toBeTruthy();
    const save = within(head as HTMLElement).getByRole('button', { name: 'files.menu.save' });
    expect(save.classList.contains('pv-save')).toBe(true);
    more();
    const items = screen.getAllByRole('menuitem').map(item => item.textContent ?? '');
    for (const key of ['preview.menu.copyFile', 'files.menu.copyPath', 'files.menu.revealFile', 'files.menu.openDefault']) {
      expect(items.some(text => text.includes(key))).toBe(true);
    }
    // 頭に出した保存は ⋮ に重ねない
    expect(items.some(text => /files\.menu\.save|preview\.menu\.save/.test(text))).toBe(false);
  } finally {
    cleanup();
    HTMLDialogElement.prototype.showModal = showModal;
    HTMLDialogElement.prototype.close = close;
  }
});

test('the save label follows what is saved: the original, the image with markup, or a drawn image', async () => {
  // jsdom には PointerEvent が無いので、ボタンの欄を持つ MouseEvent で代える
  vi.stubGlobal('PointerEvent', MouseEvent);
  const view = render(<Preview file={image} where="modal" scope="save-label" host={{ download:'/api/raw?download=1' }} />);
  await act(async () => {});
  expect(screen.getByRole('button', { name: 'files.menu.save' })).toBeTruthy();
  // えんぴつで 1 本描くと、保存は書き込みごとの画像になる
  fireEvent.click(screen.getByRole('button', { name: 'preview.tool.pencil' }));
  const stage = screen.getByRole('region');
  expect(stage.getAttribute('data-tool')).toBe('pencil');
  fireEvent.pointerDown(stage, { button:0, pointerId:1, clientX:10, clientY:10 });
  fireEvent.pointerMove(stage, { button:0, pointerId:1, clientX:40, clientY:30 });
  fireEvent.pointerUp(stage, { button:0, pointerId:1, clientX:40, clientY:30 });
  await act(async () => {});
  expect(screen.queryByRole('button', { name: 'files.menu.save' })).toBeNull();
  expect(screen.getByRole('button', { name: 'preview.menu.saveWithInk' }).classList.contains('pv-save')).toBe(true);
  view.unmount();
  // 元のファイルが無い画像（描いた画像だけを保存する）は「画像として保存」
  render(<Preview file={image} where="modal" scope="save-label-none" host={{}} />);
  await act(async () => {});
  expect(screen.getByRole('button', { name: 'preview.menu.saveImage' })).toBeTruthy();
});

test('the panel keeps save in ⋮ (only the modal head shows it)', async () => {
  render(<Preview file={image} where="panel" scope="s1" host={{ download:'/api/raw?download=1' }} />);
  await act(async () => {});
  expect(document.querySelector('.pv-save')).toBeNull();
  more();
  expect(screen.getByRole('menuitem', { name: /files\.menu\.save/ })).toBeTruthy();
});

test('Ctrl+S saves the original when the panel gives a download address', async () => {
  render(<Preview file={image} where="panel" scope="s1" host={{ download:'/api/raw?download=1' }} />);
  await act(async () => {});
  fireEvent.keyDown(document.body, { key:'s', ctrlKey:true });
  expect(clicks).toEqual([{ href:'/api/raw?download=1', download:'figure.png' }]);
  expect(create).not.toHaveBeenCalled();
});

test('panel keys act on the page, but never while an input in the page has focus', async () => {
  render(<Preview file={image} where="panel" scope="s1" host={{}} footer={<input aria-label="note" />} />);
  await act(async () => {});
  const stage = screen.getByRole('region');
  const tool = () => stage.getAttribute('data-tool');
  const input = screen.getByRole('textbox', { name: 'note' });
  input.focus();
  for (const key of ['p', 'r', 'h', ' ', 'Delete', 'Backspace', '+', '-']) fireEvent.keyDown(input, { key });
  expect(tool()).toBe('select');
  expect(within(stage).queryByRole('status')?.textContent ?? '').toBe('');
  input.blur();
  fireEvent.keyDown(document.body, { key:'p' });
  expect(tool()).toBe('pencil');
});

/** 2 ページの PDF の代わり。絵は描かず、文字と大きさだけを返す。文字を取ったページを数える */
function fakePdf() {
  const asked: number[] = [];
  const page = (number: number) => ({
    getViewport: ({ scale }: { scale: number }) => ({ width:612 * scale, height:792 * scale, scale, transform:[scale, 0, 0, -scale, 0, 792 * scale] }),
    render: () => ({ promise:Promise.resolve(), cancel() {} }),
    getTextContent: async () => {
      asked.push(number);
      return { items:[{ str:`Quarterly report page ${number}`, fontName:'f1', transform:[12, 0, 0, 12, 72, 700], width:180, height:12 }],
        styles:{ f1:{ fontFamily:'sans-serif', ascent:0.8, descent:-0.2, vertical:false } } };
    },
  });
  const doc = { numPages:2, getPage: async (number: number) => page(number) };
  return { asked, readPdf: vi.fn(async () => doc as never) };
}
const pdf: PreviewFile = { id:'report.pdf', name:'report.pdf', kind:'pdf', bytes:new Uint8Array(8) };

test('a PDF page puts its text in the page so it can be selected, copied and found', async () => {
  const { asked, readPdf } = fakePdf();
  render(<Preview file={pdf} where="panel" scope="s1" host={{ readPdf }} />);
  await act(async () => {});
  await act(async () => {});
  const stage = screen.getByRole('region');
  expect(stage.getAttribute('data-tool')).toBe('select');
  const line = await screen.findByText('Quarterly report page 1');
  expect(line.closest('.pv-text')).not.toBeNull();
  expect(line.closest('[aria-hidden="true"]')).toBeNull();
  const selection = window.getSelection();
  selection?.selectAllChildren(line);
  expect(selection?.toString()).toBe('Quarterly report page 1');
  // 見えていないページの文字は取らない
  expect(asked).toEqual([1]);
  expect(screen.queryByText('Quarterly report page 2')).toBeNull();
});

test('?view=source on a file without its text falls back to the normal view', async () => {
  const { readPdf } = fakePdf();
  render(<Preview file={pdf} where="panel" scope="s1" view="source" host={{ readPdf }} />);
  await act(async () => {});
  await act(async () => {});
  expect(readPdf).toHaveBeenCalled();
  expect(await screen.findByText('Quarterly report page 1')).toBeTruthy();
});

test('previews without the comment tray (child conversation or channel thread) do not offer the comment tool', async () => {
  const file: PreviewFile = { ...image, path:'/work/figure.png' };
  render(<Preview file={file} where="panel" scope="s1" comments={false} host={{}} />);
  await act(async () => {});
  const button = screen.getByRole('button', { name:'preview.comments.none' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(screen.queryByRole('complementary', { name:'preview.comment.list' })).toBeNull();
  fireEvent.keyDown(document.body, { key:'c' });
  expect(screen.getByRole('region').getAttribute('data-tool')).toBe('select');
  cleanup();
  // 束のあるメインの会話のプレビューでは、これまでどおり使える
  render(<Preview file={file} where="panel" scope="s1" host={{}} />);
  await act(async () => {});
  expect((screen.getByRole('button', { name:'preview.comments.none' }) as HTMLButtonElement).disabled).toBe(false);
});

test('narrow width opens the comment list as a sheet over the preview, and Esc closes it', async () => {
  const file: PreviewFile = { ...image, path:'/work/figure.png' };
  const list = () => screen.queryByRole('complementary', { name:'preview.comment.list' });
  const openList = () => fireEvent.click(screen.getByRole('button', { name:/preview\.comments\.(none|count)/ }));
  render(<Preview file={file} where="panel" scope="s1" host={{}} />);
  await act(async () => {});
  openList();
  expect(list()?.className).not.toContain('pv-sheet');
  cleanup();
  // 見出しがあふれる幅（畳み 3）にする
  const saved = {
    scroll: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth'),
    client: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth'),
  };
  const restore = (name: 'scrollWidth' | 'clientWidth', key: 'scroll' | 'client') => {
    if (saved[key]) Object.defineProperty(HTMLElement.prototype, name, saved[key]);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
  };
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable:true,
    get() { return this.classList?.contains('pv-head') ? 600 : 0; } });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable:true,
    get() { return this.classList?.contains('pv-head') ? 390 : 0; } });
  try {
    commentsSet('s1', [{ id:'c1', file:file.id, path:file.path, name:file.name, fileKind:'image', view:'render',
      kind:'point', x:.5, y:.5, w:0, h:0, text:'直す' }]);
    render(<Preview file={file} where="panel" scope="s1" host={{}} />);
    await act(async () => {});
    openList();
    const sheet = list();
    expect(sheet?.className).toContain('pv-sheet');
    expect(sheet?.closest('.pv-row')).not.toBeNull();
    // 一覧のひとことを書いている最中でも Esc で閉じる
    const input = sheet?.querySelector('input');
    expect(input).not.toBeNull();
    input?.focus();
    fireEvent.keyDown(input!, { key:'Escape' });
    expect(list()).toBeNull();
    openList();
    fireEvent.keyDown(document.body, { key:'Escape' });
    expect(list()).toBeNull();
  } finally {
    commentsSet('s1', []);
    restore('scrollWidth', 'scroll');
    restore('clientWidth', 'client');
  }
});

// ---- 会話の中のもの（パスの無い画像・文書・図）をモーダルで開く

const modalShell = async () => {
  const { showModal, close } = HTMLDialogElement.prototype;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  return () => { HTMLDialogElement.prototype.showModal = showModal; HTMLDialogElement.prototype.close = close; };
};
const chatRef = { time:'14:05', what:'image', n:1 } as const;
const countButton = () => screen.getByRole('button', { name:/preview\.comments\.(none|count)/ }) as HTMLButtonElement;

test('a data: image in the chat opens in the modal with the comment tool, without a path', async () => {
  const restore = await modalShell();
  try {
    render(<ImageLightbox src="data:image/png;base64," caption="図" scope="s1" comments id="chat:2026-12-17T05:05:00.000Z:image:1"
      chatRef={chatRef} initialTool="comment" onClose={() => {}} openPreview={() => {}} defaultAppAllowed={async () => false} />);
    await act(async () => {});
    expect(countButton().disabled).toBe(false);
    expect(screen.getByRole('region').getAttribute('data-tool')).toBe('comment');
    // パスが無いので「右パネルに入れる」は出さない
    expect(screen.queryByRole('button', { name:'preview.win.panel' })).toBeNull();
  } finally {
    cleanup();
    restore();
  }
});

test('in-chat markdown, Mermaid and HTML open in the modal with the same tools and their comments', async () => {
  const restore = await modalShell();
  try {
    for (const item of [
      { kind:'md', text:'# 見出し\n\n本文' },
      { kind:'mermaid', text:'graph TD\n  A --> B' },
      { kind:'html', text:'<p>hi</p>' },
      { kind:'code', text:'const a = 1;\nconst b = 2;' },
    ] as const) {
      render(<ImageLightbox caption="資料" scope="s1" comments id={`chat:T:${item.kind}:1`} chatRef={{ time:'14:05', what:item.kind === 'md' ? 'doc' : item.kind, n:1 }}
        item={item} initialTool="comment" onClose={() => {}} openPreview={() => {}} defaultAppAllowed={async () => false} />);
      await act(async () => {});
      expect(countButton().disabled, item.kind).toBe(false);
      expect(document.querySelector('.pv-modal [data-tool]')?.getAttribute('data-tool'), item.kind).toBe('comment');
      cleanup();
    }
  } finally {
    cleanup();
    restore();
  }
});

test('comments on a chat item keep their count when the modal reopens, and in a child conversation the tool stays off', async () => {
  const restore = await modalShell();
  const id = 'chat:2026-12-17T05:05:00.000Z:image:1';
  try {
    commentsSet('s1', [{ id:'c1', file:id, path:'', name:'図', fileKind:'image', view:'render', kind:'point', x:.5, y:.5, w:0, h:0, text:'直す', ref:chatRef }]);
    const props = { src:'data:image/png;base64,', caption:'図', scope:'s1', id, chatRef, onClose:() => {}, openPreview:() => {}, defaultAppAllowed:async () => false };
    render(<ImageLightbox {...props} comments />);
    await act(async () => {});
    expect(countButton().getAttribute('aria-label') ?? countButton().title).toMatch(/preview\.comments\.count/);
    cleanup();
    render(<ImageLightbox {...props} comments={false} />);
    await act(async () => {});
    expect(countButton().disabled).toBe(true);
  } finally {
    commentsSet('s1', []);
    cleanup();
    restore();
  }
});

test('the same file with / or \\ separators shares its comments between the modal and the right panel', async () => {
  const slash: PreviewFile = { ...image, id:'D:/work/figure.png', path:'D:/work/figure.png' };
  const back: PreviewFile = { ...image, id:'D:\\work\\figure.png', path:'D:\\work\\figure.png' };
  try {
    commentsSet('s1', [{ id:'c1', file:'D:/work/figure.png', path:'D:/work/figure.png', name:'figure.png', fileKind:'image', view:'render', kind:'point', x:.5, y:.5, w:0, h:0, text:'直す' }]);
    for (const [file, where] of [[slash, 'panel'], [back, 'panel'], [back, 'modal'], [slash, 'modal']] as const) {
      render(<Preview file={file} where={where} scope="s1" host={{}} />);
      await act(async () => {});
      const label = countButton().getAttribute('aria-label') ?? countButton().title;
      expect(label, `${file.id} ${where}`).toMatch(/preview\.comments\.count/);
      cleanup();
    }
  } finally {
    commentsSet('s1', []);
  }
});
