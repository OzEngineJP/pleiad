// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MERMAID_SOURCE_DELAY_MS, parseDiff } from '../../web/ui/preview/kind-bodies';
import { kindOf } from '../../web/ui/preview/kinds';
import { Preview, type PreviewFile } from '../../web/ui/preview/Preview';

// 知らせに入る「何を」を見るため、what だけ文字に足す
vi.mock('../../web/i18n.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  t: (key: string, options?: { what?: string }) => options?.what ? `${key}:${options.what}` : key,
}));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const text = (name: string, kind: PreviewFile['kind'], body: string): PreviewFile => ({ id:name, name, kind, text:body });

test('the kind comes from the coarse page kind and the extension', () => {
  expect(kindOf('text', 'data.JSON')).toBe('json');
  expect(kindOf('text', 'fix.patch')).toBe('diff');
  expect(kindOf('text', 'change.diff')).toBe('diff');
  expect(kindOf('text', 'flow.mmd')).toBe('mermaid');
  expect(kindOf('text', 'main.ts')).toBe('code');
  expect(kindOf('unsupported', 'clip.mp4')).toBe('video');
  expect(kindOf('unsupported', 'archive.zip')).toBe('none');
  // 文字として読めた .mp4 は動画にしない（読み手が見せられないと返したものだけ）
  expect(kindOf('text', 'clip.mp4')).toBe('code');
});

test('a unified diff keeps both line numbers and the headers', () => {
  const rows = parseDiff('diff --git a/x b/x\r\n--- a/x\n+++ b/x\n@@ -3,2 +3,3 @@ head\n same\n-old\n+new\n+more\n\\ No newline at end of file\n');
  expect(rows.map(row => row.t)).toEqual(['meta', 'meta', 'meta', 'hunk', 'ctx', 'del', 'add', 'add', 'meta']);
  expect(rows[4]).toEqual({ t:'ctx', a:3, b:3, s:'same' });
  expect(rows[5]).toEqual({ t:'del', a:4, s:'old' });
  expect(rows[7]).toEqual({ t:'add', b:5, s:'more' });
  // @@ の数を数えきったら、後ろの行は本文として読まない
  expect(parseDiff('@@ -1 +1 @@\n-a\n+b\n-not a hunk line\n').at(-1)).toEqual({ t:'meta', s:'-not a hunk line' });
});

test('JSON opens as a tree, and a branch folds and reopens', async () => {
  render(<Preview file={text('data.json', 'json', '{"name":"pleiad","list":[1,2,3],"deep":{"a":{"b":true}}}')}
    where="panel" scope="s1" host={{}} />);
  await act(async () => {});
  expect(screen.getByText('"pleiad"')).toBeTruthy();
  const toggles = () => screen.getAllByRole('button', { name:'preview.json.toggle' }).map(button => button.getAttribute('aria-expanded'));
  // 最初は根と 1 段目（list・deep）だけ開く。deep の下の a は件数で畳む
  expect(toggles()).toEqual(['true', 'true', 'true', 'false']);
  expect(screen.getByText('preview.json.keys')).toBeTruthy();
  fireEvent.click(screen.getAllByRole('button', { name:'preview.json.toggle' })[3]);
  expect(toggles()).toEqual(['true', 'true', 'true', 'true']);
  expect(screen.getByText('true')).toBeTruthy();
  fireEvent.click(screen.getAllByRole('button', { name:'preview.json.toggle' })[1]);
  expect(screen.queryByText('1')).toBeNull();
  expect(screen.getByText('preview.json.items')).toBeTruthy();
});

test('broken JSON falls back to the source with a note', async () => {
  const ready = vi.fn();
  render(<Preview file={text('data.json', 'json', '{"name":')} where="panel" scope="s1" host={{ ready }} />);
  await act(async () => {});
  expect(screen.getByText('preview.json.invalid')).toBeTruthy();
  // ソースへ戻しても読み終え（ページが読み込み中のまま残らない）
  expect(ready).toHaveBeenCalledWith(undefined);
  // 木ではなく、コードと同じ行番号つきの原文
  expect(document.querySelector('.jtree')).toBeNull();
  expect(document.querySelector('.doc-code .source')?.textContent).toContain('{"name":');
});

test('truncated JSON keeps the source truncation note instead of saying it is not JSON', async () => {
  const ready = vi.fn();
  const body = `{"items":[\n${Array.from({ length:5001 }, (_, i) => `${i},`).join('\n')}\n`;
  render(<Preview file={text('big.json', 'json', body)} where="panel" scope="s1" host={{ ready }} />);
  await act(async () => {});
  // 原文の切り出しの注意（Source）が残り、「JSON として読めない」で上書きされない
  const note = document.querySelector('.pv-note')?.textContent ?? '';
  expect(note).toBe('filePreview.source.truncated');
  expect(note).not.toBe('preview.json.invalid');
  expect(document.querySelector('.jtree')).toBeNull();
  expect(document.querySelector('.doc-code .source')?.textContent).toContain('{"items":[');
  expect(ready).toHaveBeenCalledWith(undefined);
});

test('a diff shows unified and split views', async () => {
  const diff = text('fix.diff', 'diff', '@@ -1,2 +1,2 @@\n keep\n-old\n+new\n');
  const { rerender } = render(<Preview file={diff} where="panel" scope="s1" host={{}} view="render" />);
  await act(async () => {});
  expect([...document.querySelectorAll('.dr')].map(row => row.className)).toEqual(['dr hunk', 'dr ctx', 'dr del', 'dr add']);
  rerender(<Preview file={diff} where="panel" scope="s1" host={{}} view="split" />);
  await act(async () => {});
  expect(document.querySelector('.doc-diff.split')).toBeTruthy();
  // 消した行と足した行が同じ段の左右に並ぶ
  expect([...document.querySelectorAll('.dr')].map(row => row.className)).toEqual(['dr hunk', 'dr ctx', 'dr ctx', 'dr del', 'dr add']);
});

test('Mermaid is drawn by the host, and falls back to the source when the host cannot draw', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>';
  const mermaid = vi.fn(async () => ({ svg, width:10, height:10 }));
  const file = text('flow.mmd', 'mermaid', 'graph TD; A-->B');
  render(<Preview file={file} where="panel" scope="s1" host={{ mermaid }} />);
  await act(async () => {});
  expect(mermaid).toHaveBeenCalledWith('graph TD; A-->B');
  expect(screen.getByRole('img', { name:'flow.mmd' })).toBeTruthy();
  cleanup();
  const ready = vi.fn();
  render(<Preview file={file} where="panel" scope="s1" host={{ mermaid:async () => ({ reason:'unavailable' }), ready }} />);
  await act(async () => {});
  expect(ready).toHaveBeenCalledWith(undefined);
  expect(screen.queryByRole('img', { name:'flow.mmd' })).toBeNull();
  expect(screen.getByText('timeline.md.mermaid.unavailable')).toBeTruthy();
  expect(screen.getByText('graph TD; A-->B')).toBeTruthy();
});

test('Mermaid draws quickly without ever showing the source first', async () => {
  let finish!: (value: { svg: string; width: number; height: number }) => void;
  const mermaid = vi.fn(() => new Promise<{ svg: string; width: number; height: number }>(resolve => { finish = resolve; }));
  const file = text('flow.mmd', 'mermaid', 'graph TD; A-->B');
  render(<Preview file={file} where="panel" scope="s1" host={{ mermaid }} />);
  expect(mermaid).toHaveBeenCalledWith('graph TD; A-->B');
  // すぐ描ける図では、待ちの間に原文を出さない（一瞬のちらつきを作らない）
  expect(document.querySelector('.doc-code')).toBeNull();
  expect(screen.queryByRole('img', { name:'flow.mmd' })).toBeNull();
  await act(async () => { finish({ svg:'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>', width:10, height:10 }); });
  expect(screen.getByRole('img', { name:'flow.mmd' })).toBeTruthy();
  expect(document.querySelector('.doc-code')).toBeNull();
});

test('Mermaid shows the source after the delay when drawing is slow, then replaces it with the diagram', async () => {
  vi.useFakeTimers();
  try {
    let finish!: (value: { svg: string; width: number; height: number }) => void;
    const mermaid = vi.fn(() => new Promise<{ svg: string; width: number; height: number }>(resolve => { finish = resolve; }));
    const file = text('flow.mmd', 'mermaid', 'graph TD; A-->B');
    render(<Preview file={file} where="panel" scope="s1" host={{ mermaid }} />);
    expect(document.querySelector('.doc-code')).toBeNull();
    // 決めた時間の手前までは何も出さない
    await act(async () => { vi.advanceTimersByTime(MERMAID_SOURCE_DELAY_MS - 1); });
    expect(document.querySelector('.doc-code')).toBeNull();
    // 決めた時間を過ぎたら原文を出し、描けたら図に替える
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(document.querySelector('.doc-code .source')?.textContent).toContain('graph TD; A-->B');
    expect(screen.queryByRole('img', { name:'flow.mmd' })).toBeNull();
    await act(async () => { finish({ svg:'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>', width:10, height:10 }); });
    expect(screen.getByRole('img', { name:'flow.mmd' })).toBeTruthy();
    expect(document.querySelector('.doc-code')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test('Mermaid falls back to the source at once where no host can draw', async () => {
  const file = text('flow.mmd', 'mermaid', 'graph TD; A-->B');
  render(<Preview file={file} where="panel" scope="s1" host={{}} />);
  // 最初の描画から原文（描けないと分かる前の空欄を作らない）
  expect(document.querySelector('.doc-code .source')?.textContent).toContain('graph TD; A-->B');
  await act(async () => {});
  expect(screen.queryByRole('img', { name:'flow.mmd' })).toBeNull();
  expect(screen.getByText('timeline.md.mermaid.unavailable')).toBeTruthy();
  cleanup();
  // 単独のタブのホスト（親が無い）はすぐ unavailable を返す。待ちの時間を待たずに原文を出す
  render(<Preview file={file} where="panel" scope="s1" host={{ mermaid: () => Promise.resolve({ reason:'unavailable' }) }} />);
  await act(async () => {});
  expect(document.querySelector('.doc-code .source')?.textContent).toContain('graph TD; A-->B');
  expect(screen.queryByRole('img', { name:'flow.mmd' })).toBeNull();
  expect(screen.getByText('timeline.md.mermaid.unavailable')).toBeTruthy();
});

test('a video plays and pauses from the bar and with K, and drawing pauses it', async () => {
  let paused = true;
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    paused = false; this.dispatchEvent(new Event('play'));
  });
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    paused = true; this.dispatchEvent(new Event('pause'));
  });
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(() => paused);
  render(<Preview file={{ id:'clip.mp4', name:'clip.mp4', kind:'video', src:'/api/raw?path=clip.mp4' }}
    where="panel" scope="s1" host={{ download:'/api/raw?download=1' }} />);
  await act(async () => {});
  const video = document.querySelector('video')!;
  expect(video.getAttribute('src')).toBe('/api/raw?path=clip.mp4');
  fireEvent.click(screen.getByRole('button', { name:'preview.video.play' }));
  await act(async () => {});
  expect(play).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name:'preview.video.pause' })).toBeTruthy();
  fireEvent.keyDown(document.body, { key:'k' });
  await act(async () => {});
  expect(pause).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(document.body, { key:'k' });
  await act(async () => {});
  expect(play).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('slider', { name:'preview.video.position' })).toBeTruthy();
  // 書き込みを始めたら止める（動いている絵に描かない）
  // jsdom には PointerEvent が無いので、ボタンの欄を持つ MouseEvent で代える
  vi.stubGlobal('PointerEvent', MouseEvent);
  fireEvent.keyDown(document.body, { key:'p' });
  fireEvent.pointerDown(screen.getByRole('region'), { button:0, pointerId:1, clientX:10, clientY:10 });
  expect(pause).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('button', { name:'preview.video.play' })).toBeTruthy();
});

test('saving a video from the menu downloads the original file and the notice names the file, not a frame', async () => {
  const clicks: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicks.push(`${this.getAttribute('href')} ${this.download}`);
  });
  render(<Preview file={{ id:'clip.mp4', name:'clip.mp4', kind:'video', src:'/api/raw?path=clip.mp4' }}
    where="panel" scope="s1" host={{ download:'/api/raw?download=1' }} />);
  await act(async () => {});
  // Ctrl+S はブラウザーの既定に任せる（ダウンロードは始めない）。保存はメニューから
  expect(fireEvent.keyDown(document.body, { key:'s', ctrlKey:true })).toBe(true);
  expect(clicks).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name:'preview.more' }));
  fireEvent.click(screen.getByRole('menuitem', { name:'files.menu.save' }));
  expect(clicks).toEqual(['/api/raw?download=1 clip.mp4']);
  expect(screen.getByRole('status').textContent).toBe('preview.toast.saved:clip.mp4');
});
