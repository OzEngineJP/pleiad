// @vitest-environment jsdom
import '../lib/source-read-guard.cjs';
// 停止の後の待ちの間に人が欄を使う（打つ・消す・改行・元に戻す・貼る・落とす）。字と添付は 1 つも失われない。
// 入力欄（web/md-editor.mjs）・添付（web/composer/attachments.mjs）・音声入力（web/voice/dictation.mjs）は本物を組み、
// マイク・声の口・アップロードだけを偽物にする。ブラウザーが自分でする字の出し入れは、ここで真似る
import { afterEach, describe, expect, test, vi } from 'vitest';

let actions, receive, painted, sent, link;
vi.mock('../../web/generated/react.mjs', () => ({
  createMarkdownToolbar: () => ({ destroy() {}, show() {}, hide() {}, update() {} }),
  mountMarkdownAttachment: () => ({ render() {}, unmount() {} }),
  mountDictation: (_, a) => { actions = a; return { paint(state) { painted = state; }, destroy() {} }; },
}));
vi.mock('../../web/voice/link.mjs', () => ({ createLink: ({ onJson }) => {
  receive = onJson;
  const made = link = { closed: false };
  return { async connect() {}, send(msg) { sent.push(msg); }, sendAudio() {}, close() { made.closed = true; } };
} }));
vi.mock('../../web/voice/capture.mjs', () => ({ createCapture: () => ({ async start() {}, stop() {} }) }));
vi.mock('../../web/remote-shell.mjs', () => ({ shellPassesVoice: () => true }));

globalThis.CSS ??= {};
const { createMarkdownEditor } = await import('../../web/md-editor.mjs');
const { createComposerAttachments } = await import('../../web/composer/attachments.mjs');
const { createDictation } = await import('../../web/voice/dictation.mjs');

let editor, entry;
afterEach(() => {
  entry?.destroy(); editor?.destroy();
  entry = editor = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.replaceChildren();
});

async function open({ draft = '下書き。', plain = false } = {}) {
  sent = [];
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('AudioContext', class { close() {} });
  document.body.innerHTML = '<form><div id="prompt"></div><button type="button" id="mic"></button><button id="send"></button></form>';
  const form = document.querySelector('form'), prompt = document.getElementById('prompt'), send = document.getElementById('send');
  form.getClientRects = () => [{}];
  const said = [], uploaded = [], sends = [];
  const att = createComposerAttachments({ host: { cmd: async () => ({}) }, owner: () => 's1', say: (text) => said.push(text),
    sendFile: async ({ file }) => { uploaded.push(file.name); return { path: `/up/${file.name}`, kind: 'image' }; } });
  editor = createMarkdownEditor(prompt, { ...att.editorOptions, isPlain: () => plain });
  att.bind(editor, prompt);
  att.bindDropZone(form);
  entry = createDictation({ usable: () => true, calling: () => false })
    .mount({ editor, els: { composer: form, prompt, send }, voiceSlot: () => ({ refit() {} }) }, () => 's1');
  // 送る側はチャットの欄と同じ: 押した時に欄と添付を取って、すぐ空にする
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!prompt.value.trim() && !att.items.length) return;
    sends.push({ text: prompt.value, files: att.items.map((a) => a.name) });
    prompt.value = '';
    att.clear();
  });
  prompt.value = draft;
  prompt.focus();
  prompt.setSelectionRange(draft.length, draft.length);
  return { form, prompt, send, att, said, uploaded, sends, mic: document.getElementById('mic') };
}

/** 録音を始めて、途中の読みが欄に出ている所まで */
async function speak(text = '聞き取り') {
  actions.toggle();
  receive({ t: 'ready' });
  await Promise.resolve();
  receive({ t: 'partial', utt: 1, text });
}

// ---- ブラウザーの真似（焦点のある要素へ届き、止められなければ字を出し入れする）
const key = (name, more = {}) => {
  const e = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more });
  document.activeElement.dispatchEvent(e);
  return !e.defaultPrevented;
};
/** 欄が焦点を持ち書けるときの beforeinput。止められなければ true */
function before(inputType, data = null) {
  const el = document.activeElement;
  if (el.getAttribute('contenteditable') !== 'true') return false;
  const e = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true });
  el.dispatchEvent(e);
  return !e.defaultPrevented;
}
const changed = (inputType, data = null) => document.activeElement.dispatchEvent(new InputEvent('input', { inputType, data, bubbles: true }));
function type(text) {
  for (const ch of text) {
    if (!key(ch) || !before('insertText', ch)) continue;
    const range = getSelection().getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(ch);
    range.insertNode(node);
    getSelection().setBaseAndExtent(node, 1, node, 1);
    changed('insertText', ch);
  }
}
function backspace() {
  if (!key('Backspace') || !before('deleteContentBackward')) return;
  const sel = getSelection();
  let node = sel.anchorNode, at = sel.anchorOffset;
  if (node.nodeType !== 3) { node = node.childNodes[at - 1]; while (node && node.nodeType !== 3) node = node.lastChild; at = node?.length ?? 0; }
  if (!node || !at) return;
  node.deleteData(at - 1, 1);
  sel.setBaseAndExtent(node, at - 1, node, at - 1);
  changed('deleteContentBackward');
}
const newline = () => { if (key('Enter')) before('insertParagraph'); };
const image = () => new File(['x'], 'img.png', { type: 'image/png' });
function paste() {
  const e = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'clipboardData', { value: { files: [image()], getData: () => '' } });
  document.activeElement.dispatchEvent(e);
}
function drop(form) {
  const e = new Event('drop', { bubbles: true, cancelable: true });
  const files = [image()];
  Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files, items: [{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false }) }] } });
  form.dispatchEvent(e);
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const stops = {
  停止ボタン: (f) => { f.mic.focus(); actions.toggle(); },
  ショートカット: () => { key(' ', { code: 'Space', ctrlKey: true, shiftKey: true }); },
  打つ: () => { type('x'); },
  送信: (f) => { f.send.focus(); f.form.requestSubmit(); },
};
const IMG = '[添付] /up/img.png';

describe.each(Object.entries(stops))('止め方: %s', (name, stop) => {
  /** 送信は、出ている文ですぐ送り、後の操作は空になった次の下書きに効く */
  const sending = name === '送信';
  const x = name === '打つ' ? 'x' : '';
  const said = `下書き。聞き取り${x}`;

  async function stopped(polished = false) {
    const f = await open();
    await speak();
    if (polished) { receive({ t: 'final', utt: 1, text: '聞き取り' }); receive({ t: 'polished', text: '整えた。', chars: 4 }); }
    stop(f);
    return f;
  }
  /** 整えた文と終わりが届く（待ちを打ち切った後なら、何も起きない） */
  const finish = async () => {
    receive({ t: 'final', utt: 1, text: '聞き取り' });
    receive({ t: 'polished', text: '整えた。', chars: 4 });
    receive({ t: 'stopped' });
    await settle();
  };

  test('待ちの間も欄は書ける形のままで、焦点は欄にある', async () => {
    const f = await stopped();
    expect(f.prompt.getAttribute('contenteditable')).toBe('true');
    expect(f.prompt.readOnly).toBe(false);
    expect(document.activeElement).toBe(f.prompt);
  });

  test('続けて打った 8 字が 1 つも失われない', async () => {
    const f = await stopped();
    type('abcdefgh');
    await finish();
    if (sending) { expect(f.sends).toEqual([{ text: '下書き。聞き取り', files: [] }]); expect(f.prompt.value).toBe('abcdefgh'); }
    else expect(f.prompt.value).toBe(`${said}abcdefgh`);
  });

  test('Backspace は出ている文の後ろを消す', async () => {
    const f = await stopped();
    backspace();
    await finish();
    if (sending) { expect(f.sends).toEqual([{ text: '下書き。聞き取り', files: [] }]); expect(f.prompt.value).toBe(''); }
    else expect(f.prompt.value).toBe(said.slice(0, -1));
  });

  test('改行は出ている文の後ろに入る', async () => {
    const f = await stopped();
    newline();
    type('a');
    await finish();
    if (sending) { expect(f.sends).toEqual([{ text: '下書き。聞き取り', files: [] }]); expect(f.prompt.value).toMatch(/^\n*a$/); }
    else expect(f.prompt.value).toMatch(new RegExp(`^${said}\\n+a$`));
  });

  test('Ctrl+Z は 書いた字 → 整えた文 → 元の文字 の順に戻す', async () => {
    const f = await stopped(true);
    key('z', { ctrlKey: true });
    receive({ t: 'stopped' });
    await settle();
    if (sending) { expect(f.sends).toEqual([{ text: '下書き。整えた。', files: [] }]); expect(f.prompt.value).toBe(''); return; }
    // 打って止めたときは、打った字が先に戻る
    expect(f.prompt.value).toBe(x ? '下書き。整えた。' : '下書き。聞き取り');
  });

  test.each([['貼る', paste], ['落とす', (f) => drop(f.form)]])('画像を%sと、札がすぐ出て失われない', async (_, attach) => {
    const f = await stopped();
    attach(f);
    expect(f.prompt.querySelectorAll('.md-att').length).toBe(1);
    await finish();
    expect(f.att.items.map((a) => a.name)).toEqual(['img.png']);
    if (sending) { expect(f.sends).toEqual([{ text: '下書き。聞き取り', files: [] }]); expect(f.prompt.value).toBe(IMG); }
    // 添付だけでは待ちを打ち切らないので、文は後で整う（打って止めたときは、打った時点で確定している）
    else expect(f.prompt.value).toBe(`${x ? said : '下書き。整えた。'}\n${IMG}`);
  });

  test('変換を始めると、出ている文で確定する', async () => {
    const f = await stopped();
    document.activeElement.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    document.activeElement.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    await settle();
    await finish();
    if (sending) { expect(f.sends).toEqual([{ text: '下書き。聞き取り', files: [] }]); expect(f.prompt.value).toBe(''); }
    else expect(f.prompt.value).toBe(said);
  });
});

// 停止を送ってから stopped が届くまでに接続を閉じると、直しの無い版のホストは固まって落ちる
describe('停止の後、確定の前に手放した接続は、stopped が届くまで閉じない', () => {
  test.each([
    ['打つ', () => type('a')],
    ['取り消し', () => actions.cancel()],
    ['30 秒の期限', () => vi.advanceTimersByTime(30_000)],
    ['会話を離れる', () => entry.reset()],
    ['聞き取りの失敗', () => receive({ t: 'error', code: 'stt' })],
  ])('%s', async (_, release) => {
    const f = await open();
    await speak();
    vi.useFakeTimers();
    actions.toggle();
    release();
    expect(painted.phase).toBe('idle');
    expect(link.closed).toBe(false);
    const left = f.prompt.value;
    receive({ t: 'final', utt: 1, text: '遅れて届いた字' });
    receive({ t: 'stopped' });
    expect(link.closed).toBe(true);
    expect(f.prompt.value).toBe(left);
  });

  test('stopped が来ないままなら、上限で閉じる', async () => {
    await open();
    await speak();
    vi.useFakeTimers();
    actions.toggle();
    type('a');
    vi.advanceTimersByTime(10 * 60_000 - 1);
    expect(link.closed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(link.closed).toBe(true);
  });

  test('停止を送る前に終わった録音は、すぐ閉じる', async () => {
    await open();
    await speak();
    type('a');
    expect(link.closed).toBe(true);
  });
});

test('話している途中に速く打っても、最初の字から全部入り、打った所で録音が終わる', async () => {
  const f = await open();
  await speak();
  type('abcdefgh');
  expect(f.prompt.value).toBe('下書き。聞き取りabcdefgh');
  expect(painted.phase).toBe('idle');
});

test('送るものが無ければ、送信を押して打っても送らず、打った字は下書きに入る', async () => {
  const f = await open();
  actions.toggle();
  receive({ t: 'ready' });
  await Promise.resolve();
  f.form.requestSubmit();
  type('a');
  expect(f.sends).toEqual([]);
  expect(f.prompt.value).toBe('下書き。a');
});

test('シェルの形の欄に貼った画像は、見えない添付にせず、渡せなかったと知らせる', async () => {
  const f = await open({ draft: '!ls', plain: true });
  paste();
  drop(f.form);
  await settle();
  expect(f.att.items).toEqual([]);
  expect(f.att.here()).toEqual([]);
  expect(f.uploaded).toEqual([]);
  expect(f.said.length).toBe(2);
  expect(f.said[0]).toBe('chat.attach.failed');
});

test('モデルの取り込み中に停止すると、すぐ終わって何も書かない', async () => {
  const f = await open();
  actions.toggle();
  receive({ t: 'ready' });
  receive({ t: 'stt-status', status: 'downloading', percent: 3 });
  await Promise.resolve();
  actions.toggle();
  expect(painted.phase).toBe('idle');
  expect(painted.note).toBe('voice.note.sttDownloading');
  expect(f.prompt.value).toBe('下書き。');
});

test('取り込みが終わった後の停止は、ふつうに確定を待つ', async () => {
  await open();
  actions.toggle();
  receive({ t: 'ready' });
  receive({ t: 'stt-status', status: 'downloading', percent: 99 });
  receive({ t: 'stt-status', status: 'ready' });
  await Promise.resolve();
  actions.toggle();
  expect(painted.phase).toBe('finishing');
});
