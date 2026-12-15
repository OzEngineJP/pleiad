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
const link = vi.hoisted(() => ({ audio: vi.fn(), onJson: null as null | ((msg: Record<string, unknown>) => void) }));
vi.mock('../../web/voice/notes-link.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  createNotesLink: ({ onJson }: { onJson: (msg: Record<string, unknown>) => void }) => {
    link.onJson = onJson;
    return {
      connect: async () => {},
      send: (msg: { t: string }) => {
        if (msg.t === 'hello') queueMicrotask(() => onJson({ t: 'ready', language: 'ja' }));
        if (msg.t === 'stop') queueMicrotask(() => onJson({ t: 'stopped' }));
      },
      sendAudio: link.audio,
      close: () => {},
    };
  },
}));
beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function () {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  link.audio.mockClear();
});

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
  const { writes, container } = await record();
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

// 録音処理は本物を使い、機器と音声処理の停止だけを再現する。
async function record() {
  const track = () => ({ readyState: 'live', stop: vi.fn(), onended: null as null | (() => void) });
  const stream = (audio = track()) => ({ getAudioTracks: () => [audio], getVideoTracks: () => [], getTracks: () => [audio] });
  const mics: ReturnType<typeof track>[] = [];
  const getUserMedia = vi.fn(async () => {
    const mic = track();
    mics.push(mic);
    return stream(mic);
  });
  const getDisplayMedia = vi.fn(async () => stream());
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia, getDisplayMedia } });
  vi.stubGlobal('plyDesktop', { systemAudio: { supported: true, arm: () => true } });
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:audio'; }
    static revokeObjectURL() {}
  });
  class Node {
    connect() {}
    disconnect() {}
    gain = { value: 1 };
  }
  const contexts: Context[] = [];
  class Context {
    constructor() { contexts.push(this); }
    state = 'running';
    async resume() {}
    sampleRate = 48000;
    onstatechange: null | (() => void) = null;
    audioWorklet = { addModule: async () => {} };
    createGain() { return new Node(); }
    createMediaStreamSource() { return new Node(); }
    async close() { this.state = 'closed'; }
  }
  const port = { onmessage: null as null | ((event: { data: Float32Array[] }) => void) };
  vi.stubGlobal('AudioContext', Context);
  vi.stubGlobal('AudioWorkletNode', class extends Node { port = port; });
  const writes: string[] = [];
  const { container } = render(<Host writes={writes} />);
  await act(async () => { fireEvent.click(container.querySelector('.nt-start')!); });
  expect(container.querySelector('.nt-rec')).not.toBeNull();
  return { Context, mics, contexts, getUserMedia, getDisplayMedia, port, writes, container };
}

test('PC 全体の音を取り、マイクが切れたら同じ接続で音声を送り直す', async () => {
  const { getDisplayMedia, mics, contexts, port, writes, container } = await record();
  expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: true });
  const connection = link.onJson;
  act(() => connection!({ t: 'row', source: 'mic', utt: 1, startMs: 0, endMs: 500, text: '確認' }));
  await act(async () => { mics[0].onended!(); });
  expect(contexts[0].state).toBe('closed');
  expect(mics).toHaveLength(2);
  expect(getDisplayMedia).toHaveBeenCalledTimes(2);
  expect(link.onJson).toBe(connection);
  expect(confirmedTexts(container)).toEqual(['確認']);
  expect(writes).not.toContain('notetaker:stop');
  act(() => port.onmessage!({ data: [new Float32Array(4096), new Float32Array(4096)] }));
  expect(link.audio).toHaveBeenCalledTimes(2);
});

test('音声処理の再開後に PC の音だけ取れない場合はマイクで続ける。短時間に3回止まると終了する', async () => {
  const { contexts, mics, container, getDisplayMedia } = await record();
  getDisplayMedia.mockRejectedValueOnce(new Error('unavailable'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  for (const state of ['suspended', 'interrupted', 'closed']) {
    const context = contexts.at(-1)!;
    context.state = state;
    await act(async () => { context.onstatechange!(); });
    if (state === 'suspended') {
      expect(warn).toHaveBeenCalled();
      expect(container.textContent).toContain('systemLostDetail');
    } else expect(container.textContent).not.toContain('systemLostDetail');
  }
  expect(mics).toHaveLength(3);
  expect(container.textContent).toContain('error.capture-stopped.title');
});

test('マイクを開き直せないと録音を終了し、停止を伝える', async () => {
  const { mics, getUserMedia, writes, container } = await record();
  getUserMedia.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
  await act(async () => { mics[0].onended!(); });
  expect(writes).toContain('notetaker:stop');
  expect(container.querySelector('.nt-rec')).toBeNull();
  expect(container.textContent).toContain('error.capture-stopped.title');
  expect(container.textContent).not.toContain('systemLostDetail');
});

test('音声処理を作り直しても動き出さなければ録音を終了する', async () => {
  const { Context, mics, contexts, container } = await record();
  vi.stubGlobal('AudioContext', class extends Context {
    state = 'suspended' as const;
  });
  await act(async () => { mics[0].onended!(); });
  expect(contexts[1].state).toBe('closed');
  expect(mics[1].stop).toHaveBeenCalled();
  expect(container.textContent).toContain('error.capture-stopped.title');
});
