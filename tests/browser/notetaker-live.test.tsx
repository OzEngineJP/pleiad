// @vitest-environment jsdom
// ノートテイカーの画面（web/ui/workspace-pages/notetaker/Notetaker.tsx）: 録音中にサーバーから届いた途中の文字と確定の行が、
// ページへのまとめ書き（15 秒・20 行ごと）を待たずに、届いたその場で画面に出る。前の作りでは、確定の行が届くと途中の文字が消え、
// 行はまとめ書きの後（最大 15 秒後）まで出なかった（人の手元で「文字起こしが遅い」の原因）。
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { Notetaker } from '../../web/ui/workspace-pages/notetaker/Notetaker';

vi.mock('../../web/i18n.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  t: (key: string) => key,
}));
/** 偽の接続: hello に ready を返し、onJson をテストから叩けるようにする */
const link = vi.hoisted(() => ({ onJson: null as null | ((msg: Record<string, unknown>) => void) }));
vi.mock('../../web/voice/notes-link.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  createNotesLink: ({ onJson }: { onJson: (msg: Record<string, unknown>) => void }) => {
    link.onJson = onJson;
    return {
      connect: async () => {},
      send: (msg: { t: string }) => { if (msg.t === 'hello') queueMicrotask(() => onJson({ t: 'ready', language: 'ja' })); },
      sendAudio: () => {},
      close: () => {},
    };
  },
}));
vi.mock('../../web/ui/workspace-pages/notetaker/recorder.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  createRecorder: () => ({ start: async () => ({ system: 'on' }), stop: async () => {} }),
  systemAudioAvailable: () => true,
  systemAudioReason: () => null,
}));

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function () {};
});
afterEach(cleanup);

/** ページのブロックの代わり: 書いた差分を attrs に載せて描き直す（本物と同じく、書くまで attrs は変わらない） */
function Host({ writes }: { writes: string[] }) {
  const [attrs, setAttrs] = useState<Record<string, unknown>>({ blockId: 'b1', language: 'ja' });
  return <Notetaker attrs={attrs} write={(patch, key) => { writes.push(key ?? ''); setAttrs(prev => ({ ...prev, ...patch })); }} />;
}

const confirmedTexts = (root: HTMLElement) =>
  [...root.querySelectorAll('.nt-tx > .nt-ln:not([data-partial]) .nt-text')].map(node => node.textContent);
const partialTexts = (root: HTMLElement) =>
  [...root.querySelectorAll('.nt-ln[data-partial] .nt-text')].map(node => node.textContent);

test('途中の文字と確定の行は、ページへのまとめ書きを待たずに届いたその場で画面に出る', async () => {
  const writes: string[] = [];
  const { container } = render(<Host writes={writes} />);
  await act(async () => { fireEvent.click(container.querySelector('.nt-start')!); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(container.querySelector('.nt-rec')).not.toBeNull();

  act(() => link.onJson!({ t: 'partial', source: 'mic', utt: 1, startMs: 500, text: 'こんにち' }));
  expect(partialTexts(container)).toEqual(['こんにち']);

  act(() => link.onJson!({ t: 'row', source: 'mic', utt: 1, startMs: 500, endMs: 2000, text: 'こんにちは' }));
  // 確定の行が途中の文字と入れ替わる。ページへの書き込み（notetaker:transcript）はまだ（まとめ書きは変えない）
  expect(partialTexts(container)).toEqual([]);
  expect(confirmedTexts(container)).toEqual(['こんにちは']);
  expect(writes).not.toContain('notetaker:transcript');

  act(() => link.onJson!({ t: 'row', source: 'system', utt: 1, startMs: 2500, endMs: 3000, text: 'はい' }));
  expect(confirmedTexts(container)).toEqual(['こんにちは', 'はい']);
});
