// @vitest-environment jsdom
import '../lib/source-read-guard.cjs';
import { afterEach, expect, test, vi } from 'vitest';
import { createDictation } from '../../web/voice/dictation.mjs';
import { setupSendMenu } from '../../web/send-menu.mjs';

let actions, receive, entry, sent, painted, writes, remembered, writable, top;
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
  remembered = [];
  writable = true;
  top = 'spoken';
  vi.stubGlobal('CSS', css);
  vi.stubGlobal('matchMedia', query => ({ matches: coarse && query === '(pointer:coarse)' }));
  vi.stubGlobal('AudioContext', class { close() {} });
  document.body.innerHTML = '<form><textarea>Draft</textarea><button></button></form>';
  const composer = document.querySelector('form');
  composer.getClientRects = () => [{}];
  const prompt = composer.querySelector('textarea'), send = composer.querySelector('button');
  const submit = vi.fn(e => e.preventDefault());
  composer.addEventListener('submit', submit);
  const replaceRange = (text, from, to) => { prompt.value = prompt.value.slice(0, from) + text + prompt.value.slice(to); };
  const editor = { whenIdle: () => false, undo, replaceRange, historyTop: () => top, beginDictation: () => {
    let spoken = 0;
    const write = (text, partial, done) => {
      if (!writable) return false;
      prompt.value = 'Draft' + text + partial;
      spoken = text.length + partial.length;
      if (done) writes.push(prompt.value);
      return true;
    };
    write.ranges = spans => spans;
    write.span = () => ['Draft'.length, 'Draft'.length + spoken];
    write.remember = values => { remembered.push(values); return true; };
    write.place = () => prompt.setSelectionRange(prompt.value.length, prompt.value.length);
    write.end = () => {};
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

/** 人が欄を書き換えた */
function type(prompt, value) {
  prompt.value = value;
  prompt.dispatchEvent(new InputEvent('input', { bubbles: true }));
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
  expect(sent[0]).toEqual({ t: 'hello', polish: true, live: true, place: { sessionId: 's1' } });
  polishedStop();
  expect(sent.at(-2)).toEqual({ t: 'stop' });
  expect(sent.at(-1)).toEqual({ t: 'kept', how: 'stop', chars: 4, polished: 4 });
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
  // Ctrl+Z は 打った字 → 元の文字 → 話す前
  expect(writes).toEqual(['Draftえー明日', 'Draftえー明日x']);
  expect(sent.at(-1)).toEqual({ t: 'kept', how: 'type', chars: 4, polished: 0 });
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

test('タッチだけに戻すボタンを出し、押すと 1 段戻して消える。話した所を直すと消える', async () => {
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
  type(prompt, prompt.value.replace('明日', '明後日'));
  expect(painted.undo).toBe(false);
});

test('書き足した後の戻すボタンは、話した所だけを元の文字にして、書いた字を残す', async () => {
  const undo = vi.fn();
  const { prompt } = await record({ coarse: true, undo });
  polishedStop();
  type(prompt, prompt.value + 'よろしく');
  expect(painted.undo).toBe(true);
  actions.undo();
  expect(prompt.value).toBe('Draftえー明日よろしく');
  expect(undo).not.toHaveBeenCalled();
  expect(painted.undo).toBe(false);
});

test('止めた後に送信中の添付を足したら、戻すボタンは 1 段戻さず、話した所だけを元の文字にする', async () => {
  const undo = vi.fn();
  const { prompt } = await record({ coarse: true, undo });
  polishedStop();
  top = 'attached';   // 添付は字を変えず、戻す記録にだけ 1 手増える
  actions.undo();
  expect(undo).not.toHaveBeenCalled();
  expect(prompt.value).toBe('Draftえー明日');
});

test('欄に書けなかった整文は、残った字数に数えない', async () => {
  await record();
  halfPolished();
  writable = false;
  receive({ t: 'polished', text: '明日の三時。', chars: 8 });
  expect(sent.at(-1)).toEqual({ t: 'kept', how: 'edit', chars: 8, polished: 4 });
});

test('送ると戻すボタンが消える', async () => {
  const { composer } = await record({ coarse: true });
  polishedStop();
  expect(painted.undo).toBe(true);
  composer.requestSubmit();
  expect(painted.undo).toBe(false);
});

test('録音中に整った所から置き換え、後ろはまだの元の文字と途中の読み', async () => {
  const { prompt } = await record();
  receive({ t: 'final', utt: 1, text: 'えー明日' });
  receive({ t: 'polished', text: '明日。', chars: 4 });
  expect(prompt.value).toBe('Draft明日。');
  receive({ t: 'partial', utt: 2, text: 'あの' });
  expect(prompt.value).toBe('Draft明日。あの');
  receive({ t: 'final', utt: 2, text: 'あのー三時' });
  receive({ t: 'partial', utt: 3, text: 'で' });
  expect(prompt.value).toBe('Draft明日。あのー三時で');
  // 一度整えた所が変わるときは、最新の整えに合わせる
  receive({ t: 'polished', text: '明日の三時。', chars: 9 });
  expect(prompt.value).toBe('Draft明日の三時。で');
  // 録音中の置き換えは履歴に積まない
  expect(writes).toEqual([]);
  // 元の文字より長い所を指す結果は使わない
  receive({ t: 'polished', text: 'ずれた文', chars: 99 });
  expect(prompt.value).toBe('Draft明日の三時。で');
});

/** 1 区切り目は整い、2 区切り目はまだ、の状態にする */
function halfPolished() {
  receive({ t: 'final', utt: 1, text: 'えー明日' });
  receive({ t: 'polished', text: '明日。', chars: 4 });
  receive({ t: 'final', utt: 2, text: 'えー三時' });
}

test('停止で間に合わなければ、整え終わった所を残し、残りだけ元の文字（色は停止のときだけ）', async () => {
  const highlights = new Map();
  vi.stubGlobal('Highlight', class { constructor(...ranges) { this.ranges = ranges; } });
  const { prompt } = await record({ css: { highlights } });
  halfPolished();
  actions.toggle();
  receive({ t: 'stopped' });
  expect(prompt.value).toBe('Draft明日。えー三時');
  expect(writes).toEqual(['Draftえー明日えー三時', 'Draft明日。えー三時']);
  expect(highlights.has('dictation-fix')).toBe(true);
  expect(sent.at(-1)).toEqual({ t: 'kept', how: 'stop', chars: 8, polished: 4 });
});

test('打って止めたときは、画面の整えた文を残して打った字を足し、色は付けない。戻すボタンは書いた字を残す', async () => {
  const highlights = new Map();
  vi.stubGlobal('Highlight', class { constructor(...ranges) { this.ranges = ranges; } });
  const { prompt } = await record({ css: { highlights }, coarse: true });
  halfPolished();
  prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }));
  receive({ t: 'polished', text: '明日の三時。', chars: 8 });
  expect(prompt.value).toBe('Draft明日。えー三時');
  receive({ t: 'stopped' });
  expect(writes).toEqual(['Draftえー明日えー三時', 'Draft明日。えー三時', 'Draft明日。えー三時x']);
  expect(highlights.has('dictation-fix')).toBe(false);
  expect(sent.at(-1)).toEqual({ t: 'kept', how: 'type', chars: 8, polished: 4 });
  actions.undo();
  expect(prompt.value).toBe('Draftえー明日えー三時x');
});

test('変換を始めて止めたときは欄に触らず、元の文字 → 出ている文の記録だけを積む', async () => {
  const { prompt } = await record({ coarse: true });
  halfPolished();
  receive({ t: 'partial', utt: 3, text: 'で' });
  prompt.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  expect(prompt.value).toBe('Draft明日。えー三時で');
  expect(remembered).toEqual([['えー明日えー三時で', '明日。えー三時で']]);
  expect(sent.at(-1)).toEqual({ t: 'kept', how: 'compose', chars: 8, polished: 4 });
  receive({ t: 'polished', text: '遅れた文', chars: 8 });
  receive({ t: 'stopped' });
  expect(prompt.value).toBe('Draft明日。えー三時で');
  expect(writes).toEqual([]);
  expect(painted.undo).toBe(true);
  actions.undo();
  expect(prompt.value).toBe('Draftえー明日えー三時で');
});

test('取り消しは整えた文も捨てて話す前に戻し、前の録音の遅れた結果は次の録音に書かない', async () => {
  const { prompt } = await record();
  halfPolished();
  const late = receive;
  actions.cancel();
  expect(prompt.value).toBe('Draft');
  expect(sent.at(-1)).toEqual({ t: 'kept', how: 'cancel', chars: 8, polished: 0 });
  actions.toggle();
  receive({ t: 'ready' });
  await Promise.resolve();
  receive({ t: 'final', utt: 1, text: '次' });
  late({ t: 'polished', text: '前の録音の文', chars: 1 });
  expect(prompt.value).toBe('Draft次');
});

test('会話を離れた後に届いた結果は書かない', async () => {
  const { prompt } = await record();
  halfPolished();
  entry.reset();
  expect(sent.at(-1)).toEqual({ t: 'kept', how: 'leave', chars: 8, polished: 4 });
  const value = prompt.value;
  receive({ t: 'polished', text: '遅れた文', chars: 8 });
  expect(prompt.value).toBe(value);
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
