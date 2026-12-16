// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Preview, type PreviewFile } from '../../web/ui/preview/Preview';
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
    more();
    fireEvent.click(screen.getByRole('menuitem', { name: /preview\.menu\.saveImage/ }));
    await act(async () => {});
    expect(clicks).toEqual([{ href:'/local-file?path=%2Fwork%2Ffigure.png&download=1', download:'figure.png' }]);
    expect(create).not.toHaveBeenCalled();
  } finally {
    cleanup();
    HTMLDialogElement.prototype.showModal = showModal;
    HTMLDialogElement.prototype.close = close;
  }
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
