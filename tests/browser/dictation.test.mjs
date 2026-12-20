// @vitest-environment jsdom
import '../lib/source-read-guard.cjs';
import { afterEach, expect, test, vi } from 'vitest';
import { createDictation } from '../../web/voice/dictation.mjs';
import { setupSendMenu } from '../../web/send-menu.mjs';

let actions, receive, entry;
vi.mock('../../web/generated/react.mjs', () => ({ mountDictation: (_, a) => {
  actions = a;
  return { paint() {}, destroy() {} };
} }));
vi.mock('../../web/voice/link.mjs', () => ({ createLink: ({ onJson }) => {
  receive = onJson;
  return { async connect() {}, send() {}, close() {} };
} }));
vi.mock('../../web/voice/capture.mjs', () => ({ createCapture: () => ({ async start() {}, stop() {} }) }));
vi.mock('../../web/remote-shell.mjs', () => ({ shellPassesVoice: () => true }));
vi.mock('../../web/i18n.mjs', () => ({ t: key => key }));
vi.mock('../../web/composer-controls.mjs', () => ({ panel: (_, pop, options) => ({ show: options.render, hide() {} }) }));
vi.mock('../../web/schedule-times.mjs', () => ({ presets: () => [{ label: 'Later', at: 12345 }] }));

afterEach(() => {
  entry?.destroy();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function record() {
  vi.stubGlobal('CSS', {});
  vi.stubGlobal('AudioContext', class { close() {} });
  document.body.innerHTML = '<form><textarea>Draft</textarea><button></button></form>';
  const composer = document.querySelector('form');
  composer.getClientRects = () => [{}];
  const prompt = composer.querySelector('textarea'), send = composer.querySelector('button');
  const submit = vi.fn(e => e.preventDefault());
  composer.addEventListener('submit', submit);
  const editor = { whenIdle: () => false, beginDictation: () => (text, partial) => {
    prompt.value = 'Draft' + text + partial;
    return true;
  } };
  entry = createDictation({ usable: () => true, calling: () => false }).mount({
    editor, els: { composer, prompt, send }, voiceSlot: () => ({ refit() {} }),
  }, () => 'chat');
  actions.toggle();
  receive({ t: 'ready' });
  await Promise.resolve();
  return { prompt, send, submit, composer };
}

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
