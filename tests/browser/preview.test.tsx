// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Preview, type PreviewFile } from '../../web/ui/preview/Preview';
import { commentsSet } from '../../web/ui/preview/comments';
import { inkClearSent, inkGet, inkSet, inkSnapshot } from '../../web/ui/preview/ink';
import { ImageLightbox } from '../../web/ui/side-tools/ImageLightbox';

// 絵の書き出し（共有の PNG）は jsdom に描画の口が無いので、blob だけ返す
const { snapBlob } = vi.hoisted(() => ({ snapBlob: vi.fn(async () => new Blob(['png'], { type: 'image/png' })) }));
vi.mock('../../web/ui/preview/snapshot', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../web/ui/preview/snapshot')>();
  return { ...actual, snapshot: snapBlob };
});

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
    // 読むだけのプレビューは Ctrl+S を横取りしないので、題にキーを添えない
    expect(save.getAttribute('title')).toBe('files.menu.save');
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
  // 読むだけのプレビューは Ctrl+S を横取りしないので、⋮ の項目にもキーを添えない
  expect(screen.getByRole('menuitem', { name: /files\.menu\.save/ }).textContent).not.toContain('Ctrl+S');
});

test('Ctrl+S is left to the browser on a read-only preview, and the menu item saves the original', async () => {
  const file: PreviewFile = { id:'main.ts', name:'main.ts', kind:'code', text:'const a = 1;\n', path:'/work/main.ts' };
  render(<Preview file={file} where="panel" scope="s1" host={{ download:'/api/raw?download=1' }} />);
  await act(async () => {});
  // 読むだけの表示なので、ブラウザーの既定（保存の窓）に任せる。勝手にダウンロードしない
  expect(fireEvent.keyDown(document.body, { key:'s', ctrlKey:true })).toBe(true);
  expect(clicks).toEqual([]);
  expect(create).not.toHaveBeenCalled();
  more();
  fireEvent.click(screen.getByRole('menuitem', { name:'files.menu.save' }));
  expect(clicks).toEqual([{ href:'/api/raw?download=1', download:'main.ts' }]);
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

test('an oversized HTML source shows the guidance instead of falling back to the rendered view', async () => {
  const file: PreviewFile = { id:'large.html', name:'large.html', kind:'html', sourceLimited:true };
  render(<Preview file={file} where="panel" scope="s1" view="source" host={{}} />);
  await act(async () => {});
  expect(screen.getByRole('alert').textContent).toBe('sessionContext.diff.tooLarge');
  expect(document.querySelector('.pv-copy')).toBeNull();
});

test('a PDF without bytes loads through the file URL instead of the JSON body', async () => {
  const { readPdf } = fakePdf();
  const file: PreviewFile = { id:'large.pdf', name:'large.pdf', kind:'pdf', src:'/api/file?path=large.pdf' };
  render(<Preview file={file} where="panel" scope="s1" host={{ readPdf }} />);
  await act(async () => {});
  await act(async () => {});
  expect(readPdf).toHaveBeenCalledWith('/api/file?path=large.pdf', expect.anything());
  expect(await screen.findByText('Quarterly report page 1')).toBeTruthy();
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
  // 非活性の理由を道具の title（ツールチップ）に出す
  expect(button.title).toBe('preview.comment.mainOpen');
  const tool = screen.getByRole('button', { name:'preview.tool.comment' }) as HTMLButtonElement;
  expect(tool.disabled).toBe(true);
  expect(tool.title).toBe('preview.comment.mainOpen');
  fireEvent.click(button);
  expect(screen.queryByRole('complementary', { name:'preview.comment.list' })).toBeNull();
  fireEvent.keyDown(document.body, { key:'c' });
  expect(screen.getByRole('region').getAttribute('data-tool')).toBe('select');
  cleanup();
  // 束のあるメインの会話のプレビューでは、これまでどおり使える
  render(<Preview file={file} where="panel" scope="s1" host={{}} />);
  await act(async () => {});
  expect((screen.getByRole('button', { name:'preview.comments.none' }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole('button', { name:'preview.tool.comment' }) as HTMLButtonElement).title).not.toBe('preview.comment.mainOpen');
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

// ---- スマホ（390px・タッチ）のモーダル: 全画面で開き、下の帯から道具を切り替える

const phoneMedia = () => vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
  matches: query.includes('max-width:700px'), media: query, addEventListener() {}, removeEventListener() {},
})));
const barNames = (strip: HTMLElement) => within(strip).getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent);

test('on a phone a chat item opens full screen with the bottom bar and switches the same tools as the header', async () => {
  const restore = await modalShell();
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText }, share: undefined });
  phoneMedia();
  try {
    render(<ImageLightbox caption="資料" scope="s1" comments id="chat:T:md:1" chatRef={{ time:'14:05', what:'doc', n:1 }}
      item={{ kind:'md', text:'# 見出し\n\n本文' }} onClose={() => {}} openPreview={() => {}} defaultAppAllowed={async () => false} />);
    await act(async () => {});
    expect(document.querySelector('.pv-modal')?.classList.contains('is-max')).toBe(true);
    const strip = screen.getByRole('toolbar', { name:'preview.tools' });
    expect(barNames(strip)).toEqual(['preview.view.render', 'preview.view.source', 'preview.tool.pencil', 'preview.tool.comment',
      'preview.copy.source', 'preview.share']);
    const stage = screen.getByRole('region');
    const headerTool = (tool: string) => document.querySelector(`.pv-tools [aria-label="preview.tool.${tool}"]`);
    // えんぴつ → 書き込み、コメント → コメント（見出しの道具と同じ状態を切り替える）
    fireEvent.click(within(strip).getByRole('button', { name:'preview.tool.pencil' }));
    expect(stage.getAttribute('data-tool')).toBe('pencil');
    expect(within(strip).getByRole('button', { name:'preview.tool.pencil' }).getAttribute('aria-pressed')).toBe('true');
    expect(headerTool('pencil')?.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(strip).getByRole('button', { name:'preview.tool.comment' }));
    expect(stage.getAttribute('data-tool')).toBe('comment');
    expect(within(strip).getByRole('button', { name:'preview.tool.comment' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(strip).getByRole('button', { name:'preview.tool.pencil' }).getAttribute('aria-pressed')).toBe('false');
    expect(headerTool('comment')?.getAttribute('aria-pressed')).toBe('true');
    // 表示/ソースの切り替え
    fireEvent.click(within(strip).getByRole('button', { name:'preview.view.source' }));
    expect(within(strip).getByRole('button', { name:'preview.view.source' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(strip).getByRole('button', { name:'preview.view.render' }).getAttribute('aria-pressed')).toBe('false');
    // コピーは原文をコピーする。共有の口が無い読み手では共有もコピーと同じ
    fireEvent.click(within(strip).getByRole('button', { name:'preview.copy.source' }));
    await act(async () => {});
    expect(writeText).toHaveBeenLastCalledWith('# 見出し\n\n本文');
    writeText.mockClear();
    fireEvent.click(within(strip).getByRole('button', { name:'preview.share' }));
    await act(async () => {});
    expect(writeText).toHaveBeenCalledWith('# 見出し\n\n本文');
  } finally {
    cleanup();
    restore();
  }
});

test('without the comment bundle the phone bar keeps views, copy and share but hides pencil and comment', async () => {
  const restore = await modalShell();
  phoneMedia();
  try {
    render(<ImageLightbox caption="資料" scope="s1" comments={false} id="chat:T:md:1" chatRef={{ time:'14:05', what:'doc', n:1 }}
      item={{ kind:'md', text:'# 見出し' }} onClose={() => {}} openPreview={() => {}} defaultAppAllowed={async () => false} />);
    await act(async () => {});
    const strip = screen.getByRole('toolbar', { name:'preview.tools' });
    expect(barNames(strip)).toEqual(['preview.view.render', 'preview.view.source', 'preview.copy.source', 'preview.share']);
  } finally {
    cleanup();
    restore();
  }
});

test('on a PC width the modal has no bottom bar and is not forced full screen', async () => {
  const restore = await modalShell();
  try {
    render(<ImageLightbox caption="資料" scope="s1" comments id="chat:T:md:1" chatRef={{ time:'14:05', what:'doc', n:1 }}
      item={{ kind:'md', text:'# 見出し' }} onClose={() => {}} openPreview={() => {}} defaultAppAllowed={async () => false} />);
    await act(async () => {});
    expect(screen.queryByRole('toolbar', { name:'preview.tools' })).toBeNull();
    expect(document.querySelector('.pv-modal')?.classList.contains('is-max')).toBe(false);
  } finally {
    cleanup();
    restore();
  }
});

test('the phone share sends the content itself, not the URL or the local path', async () => {
  const restore = await modalShell();
  phoneMedia();
  const writeText = vi.fn(async () => {});
  const write = vi.fn(async () => {});
  const share = vi.fn(async () => {});
  const canShare = vi.fn(() => true);
  vi.stubGlobal('ClipboardItem', class { data: Record<string, Promise<Blob>>; constructor(data: Record<string, Promise<Blob>>) { this.data = data; } });
  try {
    // 文字の種類は原文だけを渡す（URL・手元のパスは渡さない）
    vi.stubGlobal('navigator', { clipboard: { writeText, write }, share, canShare: undefined });
    render(<ImageLightbox caption="資料" path="/work/資料.md" scope="s1" comments id="chat:T:md:1" chatRef={{ time:'14:05', what:'doc', n:1 }}
      item={{ kind:'md', text:'# 見出し\n\n本文' }} onClose={() => {}} openPreview={() => {}} defaultAppAllowed={async () => false} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name:'preview.share' }));
    await act(async () => {});
    expect(share).toHaveBeenCalledWith({ title:'資料.md', text:'# 見出し\n\n本文' });
    expect(Object.keys(share.mock.calls[0][0] as object).sort()).toEqual(['text', 'title']);
    cleanup();

    // 絵の種類は、コピーと同じ PNG をファイルとして渡す
    vi.stubGlobal('navigator', { clipboard: { writeText, write }, share, canShare });
    render(<ImageLightbox src="data:image/png;base64," caption="図" path="/work/図.png" scope="s1" comments id="chat:T:image:1" chatRef={chatRef}
      onClose={() => {}} openPreview={() => {}} defaultAppAllowed={async () => false} />);
    await act(async () => {});
    const img = document.querySelector('img.pv-img') as HTMLImageElement;
    Object.defineProperty(img, 'naturalWidth', { value: 800, configurable: true });
    Object.defineProperty(img, 'naturalHeight', { value: 600, configurable: true });
    fireEvent.load(img);
    await act(async () => {});
    share.mockClear();
    fireEvent.click(screen.getByRole('button', { name:'preview.share' }));
    await act(async () => {});
    expect(canShare).toHaveBeenCalledWith({ files: [expect.any(File)] });
    expect(share).toHaveBeenCalledTimes(1);
    const sent = share.mock.calls[0][0] as { files: File[]; title: string };
    expect(Object.keys(sent).sort()).toEqual(['files', 'title']);
    expect(sent.title).toBe('図.png');
    expect(sent.files).toHaveLength(1);
    expect(sent.files[0].name).toBe('図.png');
    expect(sent.files[0].type).toBe('image/png');

    // ファイルを渡せない読み手（canShare が false）では、コピーに戻る
    canShare.mockReturnValue(false);
    share.mockClear();
    fireEvent.click(screen.getByRole('button', { name:'preview.share' }));
    await act(async () => {});
    expect(share).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
    restore();
  }
});

test('a share the reader turns down falls back to copy, but the user closing it does nothing', async () => {
  const restore = await modalShell();
  phoneMedia();
  const writeText = vi.fn(async () => {});
  const write = vi.fn(async () => {});
  const denied = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
  const closed = () => Promise.reject(Object.assign(new Error('closed'), { name: 'AbortError' }));
  vi.stubGlobal('ClipboardItem', class { data: Record<string, Promise<Blob>>; constructor(data: Record<string, Promise<Blob>>) { this.data = data; } });
  try {
    // 文字の種類: 断られたら（押した操作の有効期限が切れるなど）コピーに戻る
    vi.stubGlobal('navigator', { clipboard: { writeText, write }, share: vi.fn(denied) });
    render(<ImageLightbox caption="資料" scope="s1" comments id="chat:T:md:1" chatRef={{ time:'14:05', what:'doc', n:1 }}
      item={{ kind:'md', text:'# 見出し' }} onClose={() => {}} openPreview={() => {}} defaultAppAllowed={async () => false} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name:'preview.share' }));
    await act(async () => {});
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith('# 見出し');
    cleanup();

    // 絵の種類も同じ。断られたらコピーに戻り、利用者が自分で閉じた（AbortError）ときは何もしない
    const share = vi.fn(denied);
    vi.stubGlobal('navigator', { clipboard: { writeText, write }, share, canShare: () => true });
    render(<ImageLightbox src="data:image/png;base64," caption="図" path="/work/図.png" scope="s1" comments id="chat:T:image:1" chatRef={chatRef}
      onClose={() => {}} openPreview={() => {}} defaultAppAllowed={async () => false} />);
    await act(async () => {});
    const img = document.querySelector('img.pv-img') as HTMLImageElement;
    Object.defineProperty(img, 'naturalWidth', { value: 800, configurable: true });
    Object.defineProperty(img, 'naturalHeight', { value: 600, configurable: true });
    fireEvent.load(img);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name:'preview.share' }));
    await act(async () => {});
    expect(share).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    share.mockImplementation(closed);
    write.mockClear();
    fireEvent.click(screen.getByRole('button', { name:'preview.share' }));
    await act(async () => {});
    expect(share).toHaveBeenCalledTimes(2);
    expect(write).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
    restore();
  }
});

test('after sending, all ink included in the message is cleared, and ink drawn while sending stays', () => {
  const scope = 'ink-clear-sent';
  const file = 'D:/work/figure.png';
  const chat = 'chat:2026-12-17T05:05:00.000Z:image:1';
  const line = { t:'line' as const, c:'red' as const, pts:[[1, 2], [3, 4]] };
  const rect = { t:'rect' as const, c:'red' as const, x:1, y:2, w:30, h:40 };
  inkSet(scope, file, 'render', [rect]);
  inkSet(scope, chat, 'render', [line]);
  // 送る文にはどのファイルの書き込みも入るので、写しの分は全部消す
  inkClearSent(scope, inkSnapshot(scope));
  expect(inkGet(scope, chat, 'render')).toEqual([]);
  expect(inkGet(scope, file, 'render')).toEqual([]);
  // 送っている間に描いた・動かした物は残す
  const later = { ...rect, x:100 };
  inkSet(scope, file, 'render', [rect]);
  inkSet(scope, chat, 'render', [line]);
  const taken = inkSnapshot(scope);
  inkSet(scope, file, 'render', [rect, later]);
  inkClearSent(scope, taken);
  expect(inkGet(scope, file, 'render')).toEqual([later]);
  expect(inkGet(scope, chat, 'render')).toEqual([]);
  // 別の文書（プレビューの窓・右パネル）から写し合った写しでも、中身が同じ物は消える
  inkSet(scope, file, 'render', [rect]);
  const copied = new Map([...inkSnapshot(scope)].map(([key, items]) => [key, JSON.parse(JSON.stringify(items))]));
  inkClearSent(scope, copied);
  expect(inkGet(scope, file, 'render')).toEqual([]);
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

test('at fold 3 the head shows the eye only when there is ink to hide, and the more menu drops the dead ink row', async () => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const name of ['clientWidth', 'scrollWidth'] as const) saved.set(name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
  try {
    const has = (el: Element, name: string) => el.classList?.contains(name);
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable:true, get() { return has(this, 'pv-head') ? 360 : 0; } });
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable:true, get() { return has(this, 'pv-head') ? 600 : 0; } });
    render(<Preview file={image} where="panel" scope="fold-3" host={{}} />);
    await act(async () => {});
    const head = document.querySelector('.pv-head')!;
    expect(head.getAttribute('data-fold')).toBe('3');
    // 書き込みが無い: 目は頭に残さない（CSS が data-marks で隠す）。⋮ にも押せない行を出さない
    expect(head.hasAttribute('data-marks')).toBe(false);
    more();
    expect(screen.queryByRole('menuitem', { name: /preview\.ink\./ })).toBeNull();
    more();
    // えんぴつで 1 本描くと、頭に目を残す目印が付き、⋮ の切り替えも押せる
    fireEvent.click(screen.getByRole('button', { name: 'preview.tool.pencil' }));
    const stage = screen.getByRole('region');
    fireEvent.pointerDown(stage, { button:0, pointerId:1, clientX:10, clientY:10 });
    fireEvent.pointerMove(stage, { button:0, pointerId:1, clientX:40, clientY:30 });
    fireEvent.pointerUp(stage, { button:0, pointerId:1, clientX:40, clientY:30 });
    await act(async () => {});
    expect(head.getAttribute('data-marks')).toBe('1');
    more();
    const row = screen.getByRole('menuitem', { name: 'preview.ink.hide' });
    expect((row as HTMLButtonElement).disabled).toBe(false);
  } finally {
    cleanup();
    for (const name of ['clientWidth', 'scrollWidth'] as const) {
      const descriptor = saved.get(name);
      if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
    }
  }
});
