// @vitest-environment jsdom
import '../lib/source-read-guard.cjs';
import { afterEach, expect, test, vi } from 'vitest';
import { createDictation } from '../../web/voice/dictation.mjs';
import { setupSendMenu } from '../../web/send-menu.mjs';

let actions, receive, entry, sent, painted, writes;
vi.mock('../../web/generated/react.mjs', () => ({ mountDictation: (_, a) => {
  actions = a;
  return { paint(state) { painted = state; }, destroy() {} };
} }));
vi.mock('../../web/voice/link.mjs', () => ({ createLink: ({ onJson }) => {
  receive = onJson;
  return { async connect() {}, send(msg) { sent.push(msg); }, close() {} };
} }));
vi.mock('../../web/voice/capture.mjs', () => ({ createCapture: () => ({ async start() {}, stop() {} }) }));
vi.mock('../../web/remote-shell.mjs', () => ({ shellPassesVoice: () => true }));
vi.mock('../../web/i18n.mjs', () => ({ t: key => key }));
vi.mock('../../web/composer-controls.mjs', () => ({ panel: (_, pop, options) => ({ show: options.render, hide() {} }) }));
vi.mock('../../web/schedule-times.mjs', () => ({ presets: () => [{ label: 'Later', at: 12345 }] }));

afterEach(() => {
  entry?.destroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function record({ css = {}, coarse = false, undo = () => {}, place } = {}) {
  sent = [];
  writes = [];
  vi.stubGlobal('CSS', css);
  vi.stubGlobal('matchMedia', query => ({ matches: coarse && query === '(pointer:coarse)' }));
  vi.stubGlobal('AudioContext', class { close() {} });
  document.body.innerHTML = '<form><textarea>Draft</textarea><button></button></form>';
  const composer = document.querySelector('form');
  composer.getClientRects = () => [{}];
  const prompt = composer.querySelector('textarea'), send = composer.querySelector('button');
  const submit = vi.fn(e => e.preventDefault());
  composer.addEventListener('submit', submit);
  const editor = { whenIdle: () => false, undo, beginDictation: () => {
    const write = (text, partial, done) => {
      prompt.value = 'Draft' + text + partial;
      if (done) writes.push(prompt.value);
      return true;
    };
    write.ranges = spans => spans;
    write.place = () => prompt.setSelectionRange(prompt.value.length, prompt.value.length);
    return write;
  } };
  entry = createDictation({ usable: () => true, calling: () => false }).mount({
    editor, els: { composer, prompt, send }, voiceSlot: () => ({ refit() {} }),
  }, () => 'chat', undefined, place);
  // 入力欄（contenteditable）は、焦点が無い所へ focus() するとキャレットを先頭に置く
  const focus = prompt.focus.bind(prompt);
  prompt.focus = options => {
    if (document.activeElement === prompt) return;
    focus(options);
    prompt.setSelectionRange(0, 0);
  };
  actions.toggle();
  receive({ t: 'ready' });
  await Promise.resolve();
  return { prompt, send, submit, composer };
}

/** 発話 1 つが確定して、整えた文が届く */
function polishedStop(said = 'えー明日', polished = '明日。') {
  receive({ t: 'final', utt: 1, text: said });
  actions.toggle();
  receive({ t: 'polished', text: polished });
  receive({ t: 'stopped' });
}

test('場所の id と整えられることを伝え、元の文字・整えた文の順に書く（Ctrl+Z の 2 段）', async () => {
  const { prompt } = await record({ place: () => ({ place: { sessionId: 's1' } }) });
  expect(sent[0]).toEqual({ t: 'hello', polish: true, place: { sessionId: 's1' } });
  polishedStop();
  expect(sent.at(-1)).toEqual({ t: 'stop' });
  expect(writes).toEqual(['Draftえー明日', 'Draft明日。']);
  expect(prompt.value).toBe('Draft明日。');
  expect(painted.undo).toBe(false);
});

test('polished が無ければ（古いホスト・間に合わない）元の文字のまま', async () => {
  await record();
  receive({ t: 'final', utt: 1, text: 'えー明日' });
  actions.toggle();
  receive({ t: 'stopped' });
  expect(writes).toEqual(['Draftえー明日']);
});

test('打って止めたときは raw を伝え、届いても整えた文を使わない', async () => {
  const { prompt } = await record();
  receive({ t: 'final', utt: 1, text: 'えー明日' });
  prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }));
  expect(sent.at(-1)).toEqual({ t: 'stop', raw: true });
  receive({ t: 'polished', text: '明日。' });
  receive({ t: 'stopped' });
  expect(writes).toEqual(['Draftえー明日x']);
});

test('録音中の送信は整えてから送る', async () => {
  const { composer, submit, prompt } = await record({ coarse: true });
  receive({ t: 'final', utt: 1, text: 'えー明日' });
  composer.requestSubmit();
  expect(submit).not.toHaveBeenCalled();
  submit.mockImplementation(e => { e.preventDefault(); writes.push('send:' + prompt.value); });
  receive({ t: 'polished', text: '明日。' });
  receive({ t: 'stopped' });
  expect(writes.at(-1)).toBe('send:Draft明日。');
  expect(painted.undo).toBe(false);
});

test('タッチだけに戻すボタンを出し、押すと 1 段戻して消える。打つと消える', async () => {
  const undo = vi.fn();
  const { prompt } = await record({ coarse: true, undo });
  polishedStop();
  expect(painted.undo).toBe(true);
  actions.undo();
  expect(undo).toHaveBeenCalledTimes(1);
  expect(painted.undo).toBe(false);
  actions.toggle();
  receive({ t: 'ready' });
  await Promise.resolve();
  polishedStop();
  expect(painted.undo).toBe(true);
  prompt.dispatchEvent(new InputEvent('input', { bubbles: true }));
  expect(painted.undo).toBe(false);
});

test('次の録音で戻すボタンを消す', async () => {
  await record({ coarse: true });
  polishedStop();
  expect(painted.undo).toBe(true);
  actions.toggle();
  expect(painted.undo).toBe(false);
});

test('変わった字を 1.2 秒だけ色で見せて戻す', async () => {
  const highlights = new Map();
  vi.stubGlobal('Highlight', class { constructor(...ranges) { this.ranges = ranges; } });
  const { prompt } = await record({ css: { highlights } });
  vi.useFakeTimers();
  polishedStop();
  expect(highlights.get('dictation-fix').ranges).toEqual([[2, 3]]);
  expect(prompt.classList.contains('dic-fix')).toBe(true);
  vi.advanceTimersByTime(1200);
  expect(prompt.classList.contains('dic-settle')).toBe(true);
  expect(prompt.classList.contains('dic-fix')).toBe(false);
  vi.advanceTimersByTime(300);
  expect(highlights.has('dictation-fix')).toBe(false);
  expect(prompt.className).toBe('');
});

const caret = prompt => [prompt.selectionStart, prompt.selectionEnd];

test('停止ボタンに焦点が移っていても、カーソルは書いた文の直後', async () => {
  const { prompt, send } = await record();
  send.focus(); // 停止ボタンの代わり（入力欄の中のボタン）
  polishedStop();
  expect(document.activeElement).toBe(prompt);
  expect(caret(prompt)).toEqual([prompt.value.length, prompt.value.length]);
});

test('取り消しボタンでも、カーソルは先頭に飛ばない', async () => {
  const { prompt, send } = await record();
  receive({ t: 'final', utt: 1, text: 'えー明日' });
  send.focus();
  actions.cancel();
  expect(caret(prompt)).toEqual(['Draft'.length, 'Draft'.length]);
});

test('無音で自動で止まったときも、カーソルは書いた文の直後', async () => {
  vi.useFakeTimers();
  const now = vi.spyOn(performance, 'now').mockReturnValue(0);
  const { prompt, send } = await record();
  receive({ t: 'final', utt: 1, text: '明日' });
  send.focus();
  now.mockReturnValue(60_000);
  vi.advanceTimersByTime(100);
  expect(sent.at(-1)).toEqual({ t: 'stop' });
  receive({ t: 'stopped' });
  expect(caret(prompt)).toEqual([prompt.value.length, prompt.value.length]);
  now.mockRestore();
});

test('ほかの欄に居るときは焦点を奪わない', async () => {
  await record();
  const other = document.body.appendChild(document.createElement('input'));
  receive({ t: 'final', utt: 1, text: '明日' });
  actions.toggle();
  other.focus();
  receive({ t: 'stopped' });
  expect(document.activeElement).toBe(other);
});

test('聞き取りが空のとき既存の下書きだけを送らない', async () => {
  const { composer, submit, prompt } = await record();
  composer.requestSubmit();
  receive({ t: 'stopped' });
  expect(submit).not.toHaveBeenCalled();
  expect(prompt.value).toBe('Draft');
});

test('予約の日時を保って音声の確定後に本文を読む', async () => {
  const { prompt, send } = await record();
  const pop = document.createElement('div'), scheduled = [];
  const menu = setupSendMenu({ send, pop, more: document.createElement('button'), veil: document.createElement('div'),
    narrow: { matches: false }, context: () => ({ available: true }),
    onSchedule: async at => scheduled.push([at, prompt.value]) });
  receive({ t: 'partial', utt: 1, text: 'Part' });
  menu.open();
  pop.querySelector('button').click();
  expect(scheduled).toEqual([]);
  receive({ t: 'final', utt: 1, text: 'Final' });
  receive({ t: 'stopped' });
  expect(scheduled).toEqual([[12345, 'DraftFinal']]);
});
