// @vitest-environment jsdom
// HTML の紙（web/ui/preview/html-paper.ts）: 橋の知らせから枠の高さを決める・窓に合わせて伸びる作りは面の大きさの紙に落とす・
// ホイールを面へ流し直す・書き込みのある HTML は書いたときの紙の大きさで組む
import { act, cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PAPER_START, paperGet, paperKeep, paperStep, useHtmlPaper } from '../../web/ui/preview/html-paper';
import { inkSet } from '../../web/ui/preview/ink';
import { Preview, type PreviewFile } from '../../web/ui/preview/Preview';

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test('the frame takes the height its document reports, and stays when the report matches', () => {
  const grown = paperStep(PAPER_START, { height:2400, view:700 }, 700);
  expect(grown.height).toBe(2400);
  const settled = paperStep(grown.state, { height:2400, view:2400 }, 2400);
  expect(settled.height).toBeUndefined();
  expect(settled.state.screen).toBe(false);
  // 中身が後から伸びた（画像が読み込まれた）ときは、また伸ばす
  expect(paperStep(settled.state, { height:2600, view:2400 }, 2400).height).toBe(2600);
  // 短い中身は縮める
  expect(paperStep(PAPER_START, { height:300, view:700 }, 700).height).toBe(300);
});

test('a page that grows with its window (100vh) falls back to a sheet the size of the stage', () => {
  let state = PAPER_START, current = 700, last: number | undefined;
  for (let round = 0; round < 6 && !state.screen; round++) {
    const next = paperStep(state, { height:current + 500, view:current }, current);
    state = next.state;
    if (next.height !== undefined) { last = next.height; current = next.height; }
  }
  expect(state.screen).toBe(true);
  expect(last).toBeLessThan(700 + 500 * 4);
  // 落とした後は、知らせが来ても伸ばさない
  expect(paperStep(state, { height:99999, view:700 }, 700).height).toBeUndefined();
});

function Frame({ source = 'a' }: { source?: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useHtmlPaper(frame, source);
  return <div className="stage-like"><iframe ref={frame} title="t" /></div>;
}

const post = (frame: HTMLIFrameElement, data: object) => act(() => {
  window.dispatchEvent(new MessageEvent('message', { data, source:frame.contentWindow }));
});

test('only the frame’s own document sets its height; a report from elsewhere does nothing', async () => {
  render(<Frame />);
  const frame = document.querySelector('iframe')!;
  await post(frame, { type:'pleiad-preview-size', height:1800, view:150 });
  expect(frame.style.height).toBe('1800px');
  expect(frame.dataset.paper).toBe('content');
  await act(() => { window.dispatchEvent(new MessageEvent('message', { data:{ type:'pleiad-preview-size', height:5, view:5 }, source:window })); });
  expect(frame.style.height).toBe('1800px');
  await post(frame, { type:'pleiad-preview-size', height:'9999', view:1800 });
  expect(frame.style.height).toBe('1800px');
});

test('a wheel the page cannot use goes to the stage as a wheel on the frame, with bounded numbers', async () => {
  render(<Frame />);
  const frame = document.querySelector('iframe')!;
  const seen: WheelEvent[] = [];
  document.querySelector('.stage-like')!.addEventListener('wheel', event => seen.push(event as WheelEvent));
  await post(frame, { type:'pleiad-preview-wheel', dx:0, dy:120, mode:0, x:10, y:20, ctrl:false, shift:false });
  await post(frame, { type:'pleiad-preview-wheel', dx:'x', dy:1e9, mode:7, x:NaN, y:0, ctrl:true, shift:'yes' });
  await post(frame, { type:'pleiad-preview-wheel', dx:0, dy:120, mode:0, x:10, y:20_000, ctrl:true, shift:false });
  expect(seen.map(event => [event.deltaY, event.deltaMode, event.ctrlKey, event.shiftKey])).toEqual([[120, 0, false, false], [10_000, 0, true, false], [120, 0, true, false]]);
  // 座標はホイールの量の上限（10,000）で切らない。高い紙の下の方でも拡大の中心に使う
  expect(seen[2].clientY).toBe(20_000);
});

test('a touch the page cannot use goes to the stage as a touch pointer on the frame', async () => {
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    pointerId: number; pointerType: string; isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? '';
      this.isPrimary = init.isPrimary ?? false;
    }
  });
  render(<Frame />);
  const frame = document.querySelector('iframe')!;
  const seen: PointerEvent[] = [];
  document.querySelector('.stage-like')!.addEventListener('pointerdown', event => seen.push(event as PointerEvent));
  document.querySelector('.stage-like')!.addEventListener('pointermove', event => seen.push(event as PointerEvent));
  await post(frame, { type:'pleiad-preview-touch', kind:'down', id:100001, x:10, y:20, primary:true });
  await post(frame, { type:'pleiad-preview-touch', kind:'move', id:100001, x:12, y:20_000, primary:true });
  await post(frame, { type:'pleiad-preview-touch', kind:'strange', id:100001, x:0, y:0 });
  expect(seen.map(event => [event.type, event.pointerId, event.pointerType, event.clientX, event.clientY, event.buttons]))
    .toEqual([['pointerdown', 100001, 'touch', 10, 20, 1], ['pointermove', 100001, 'touch', 12, 20_000, 1]]);
  expect(seen[0].isPrimary).toBe(true);
});

test('with marks, an HTML preview lays out at the paper size it was drawn on', async () => {
  const file: PreviewFile = { id:'D:/work/report.html', name:'report.html', kind:'html', path:'D:/work/report.html', text:'<p>x</p>' };
  const host = { html:() => <iframe title="report" /> };
  render(<Preview file={file} where="panel" scope="paper-s1" host={host} />);
  await act(async () => {});
  const doc = () => document.querySelector<HTMLElement>('.pv-doc.doc-html')!;
  expect(doc().style.getPropertyValue('--pv-paper-w')).toBe('');
  await act(async () => {
    paperKeep('paper-s1', 'D:/work/report.html', 900, 3200);
    inkSet('paper-s1', 'D:/work/report.html', 'render', [{ t:'rect', c:'red', x:10, y:2000, w:80, h:40 }]);
  });
  expect(doc().style.getPropertyValue('--pv-paper-w')).toBe('900px');
  expect(doc().style.getPropertyValue('--pv-paper-h')).toBe('3200px');
  // 先に覚えた大きさを残す（後から開いた文書が自分の大きさで覚え直さない）
  paperKeep('paper-s1', 'D:/work/report.html', 400, 800);
  expect(paperGet('paper-s1', 'D:/work/report.html')?.w).toBe(900);
  // 書き込みが無くなれば、面の幅で組む
  await act(async () => { inkSet('paper-s1', 'D:/work/report.html', 'render', []); });
  expect(doc().style.getPropertyValue('--pv-paper-w')).toBe('');
});
