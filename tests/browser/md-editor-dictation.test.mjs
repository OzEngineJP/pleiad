// @vitest-environment jsdom
import '../lib/source-read-guard.cjs';
// 音声入力の書き込み（web/md-editor.mjs の beginDictation）と添付。書くのは話した文だけで、添付はそのときの文書のものを残す。
// 止め方・貼る順の組み合わせはここで見る（マイク・貼り付け・送信を通す場面は tests/browser/voice-dictation-attachments.mjs）
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('../../web/generated/react.mjs', () => ({
  createMarkdownToolbar: () => ({ destroy() {}, show() {}, hide() {}, update() {} }),
  mountMarkdownAttachment: () => ({ render() {}, unmount() {} }),
}));

globalThis.CSS ??= {};
const { createMarkdownEditor } = await import('../../web/md-editor.mjs');
const { installHostMedia } = await import('../../web/host-media.mjs');

let editor = null;
afterEach(() => { editor?.destroy(); editor = null; document.body.replaceChildren(); installHostMedia(null); });

/** 焦点を当てた入力欄。下書きを入れ、キャレットは末尾 */
function field(draft = '下書き。', options = {}) {
  const root = document.createElement('div');
  root.tabIndex = 0;
  document.body.append(root);
  editor = createMarkdownEditor(root, {
    pending: (pid) => ({ name: String(pid), state: 'sending', percent: 0 }),
    resolve: (path) => ({ path, name: path, kind: path.endsWith('.png') ? 'image' : 'file' }),
    ...options,
  });
  root.value = draft;
  root.focus();
  root.setSelectionRange(root.value.length, root.value.length);
  return {
    root,
    value: () => root.value,
    paste: (pid) => editor.insertAttachment({ pid }),
    arrive: (pid) => editor.resolvePending(pid, `up/${pid}`),
    sending: () => [...root.querySelectorAll('.md-att[data-pid]')].map((n) => n.dataset.pid),
    cards: () => root.querySelectorAll('.md-att').length,
    listen() { const write = editor.beginDictation(); write.place(); return write; },
  };
}

test.each(['paste', 'beforeinput'])('HTML の画像だけは添付、字もあれば入力として伝える（%s）', (type) => {
  const f = field('', { importImages: () => ['im'] });
  const edit = vi.fn();
  editor.beginDictation(edit).place();
  const paste = (html) => {
    const data = { getData: (mime) => mime === 'text/html' ? html : '' };
    f.root.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), {
      clipboardData: data, dataTransfer: data, inputType: 'insertFromPaste',
    }));
  };
  const image = '<img src="https://example.org/image.png">';
  paste(image);
  expect(f.sending()).toEqual(['im']);
  paste(image + '<p>本文</p>');
  expect(edit.mock.calls).toEqual([['attach'], ['add']]);
});

/** 画面（web/voice/dictation.mjs）の止め方ごとの書き方 */
const endings = {
  停止: (write) => { write.end(); write('元の文字', '', true); write('整えた文。', '', true); return '整えた文。'; },
  打つ: (write) => { write.end(); write('元の文字', '', true); write('整えた文。', '', true); write('整えた文。x', '', true); return '整えた文。x'; },
  変換: (write) => { write.remember(['元の文字', '整えた文。']); write.end(); return '話す途中'; },
  取り消し: (write) => { write.end(); write('', '', true); return ''; },
};

const line = (pid) => `\\[添付\\] up/${pid}`;
const whole = (...parts) => new RegExp(`^${parts.filter(Boolean).join('\\n+')}$`);
const esc = (text) => text.replace(/[.]/g, '\\.');

describe.each(Object.entries(endings))('止め方: %s', (name, end) => {
  test('送り終えた添付の後ろで話すと、次の行に入って添付が残る', () => {
    const f = field();
    f.paste('a'); f.arrive('a');
    const write = f.listen();
    expect(write('話す途中', '')).toBe(true);
    const said = end(write);
    expect(f.value()).toMatch(whole('下書き。', line('a'), esc(said)));
    expect(f.cards()).toBe(1);
  });

  test('送っている途中の添付は、録音中に届いても録音が続き、添付になる', () => {
    const f = field();
    f.paste('a');
    const write = f.listen();
    expect(write('話す', '')).toBe(true);
    expect(f.sending()).toEqual(['a']);
    f.arrive('a');
    expect(write('話す途中', '')).toBe(true);
    const said = end(write);
    expect(f.value()).toMatch(whole('下書き。', line('a'), esc(said)));
    expect(f.sending()).toEqual([]);
  });

  test('録音中に貼った添付は話した文の後ろに入り、録音は続く', () => {
    const f = field();
    const write = f.listen();
    write('話す', '');
    f.paste('b');
    expect(write('話す途中', '')).toBe(true);
    f.arrive('b');
    expect(write('話す途中', '')).toBe(true);
    const said = end(write);
    expect(f.value()).toMatch(whole(esc(`下書き。${said}`), line('b')));
    expect(f.cards()).toBe(1);
  });
});

test('話していない行は、添付で区切られた後ろでも元の字のまま送る', () => {
  const draft = '- 項目\n\n[添付] up/a.png\n\n    b\n\n本文';
  const f = field(draft);
  const write = f.listen();
  write('話す', '');
  write('話す途中', '');
  write.end(); write('話した。', '', true);
  expect(f.value()).toBe(`${draft}話した。`);
});

test('変わった字の色付けの位置は、添付の後ろに書いた文の中を指す', () => {
  const f = field();
  f.paste('a'); f.arrive('a');
  const write = f.listen();
  write('話した文です', '');
  expect(write.ranges([[0, 2], [3, 6]]).map(String)).toEqual(['話し', '文です']);
});

test('途中の読みが届いても、話していない行と添付の画像の要素は作り直さない', () => {
  const f = field('前の行\n\n[添付] up/a.png\n\n下の行');
  const write = f.listen();
  const att = f.root.querySelector('.md-att'), img = att.querySelector('img');
  const others = [...f.root.children].slice(0, -1);   // 末尾の行に話す
  expect(img).not.toBeNull();
  for (const text of ['話', '話した', '話した文']) expect(write(text, '')).toBe(true);
  expect([...f.root.children].slice(0, -1).map((n, i) => n === others[i])).toEqual(others.map(() => true));
  expect(f.root.querySelector('.md-att img')).toBe(img);
  expect(f.value()).toBe('前の行\n\n[添付] up/a.png\n\n下の行話した文');
});

test('同じ下書きを入れ直すと、添付の画像はいまのホストから読む', () => {
  installHostMedia({ knownHostOfSession: () => null, fetchForHost: () => new Promise(() => {}), currentHostId: null, currentSessionId: null });
  let hostId = 'host-a';
  const draft = '前の行\n\n[添付] C:/pictures/a.png';   // ホストから読むのは絶対パスの画像
  const f = field(draft, { mediaScope: () => ({ hostId }) });
  const host = () => f.root.querySelector('.md-att img').dataset.mediaHost;
  expect(host()).toBe('host-a');
  hostId = 'host-b';
  f.root.value = draft;
  expect(host()).toBe('host-b');
});

test('最初の読みより前に貼っても、添付は話した文の後ろに入る', () => {
  const f = field();
  f.paste('a'); f.arrive('a');
  const write = f.listen();
  f.paste('b'); f.arrive('b');
  endings.停止(write);
  expect(f.value()).toMatch(whole('下書き。', line('a'), '整えた文。', line('b')));
});

test('添付の前にキャレットを置いて話すと、前の行に入る', () => {
  const f = field('');
  f.paste('a'); f.arrive('a');
  const pad = f.root.children[0];
  getSelection().setBaseAndExtent(pad, 0, pad, 0);
  endings.停止(f.listen());
  expect(f.value()).toMatch(whole('整えた文。', line('a')));
});

test('何も話さず取り消すと、下書きは元のまま', () => {
  const f = field();
  f.paste('a'); f.arrive('a');
  const before = f.value(), rows = f.root.children.length;
  endings.取り消し(f.listen());
  expect(f.value()).toBe(before);
  expect(f.root.children.length).toBe(rows);
});

test('Ctrl+Z は元の文字 → 話す前（録音中に貼った添付は残る） → 貼った操作の順で、やり直すと戻る', () => {
  const f = field();
  const write = f.listen();
  write('話す', '');
  f.paste('b');   // 送っている途中のまま止める
  endings.停止(write);
  const at = (text, ids) => { expect(f.value()).toBe(text); expect(f.sending()).toEqual(ids); };
  at('下書き。整えた文。', ['b']);
  editor.undo(); at('下書き。元の文字', ['b']);
  editor.undo(); at('下書き。', ['b']);
  editor.undo(); at('下書き。', []);
  editor.redo(); at('下書き。', ['b']);
  editor.redo(); at('下書き。元の文字', ['b']);
});

test('欄の字がほかの操作で変わったら、そこへは書かない', () => {
  const f = field();
  const write = f.listen();
  write('話す', '');
  editor.replaceRange('別の字', 0, 2);
  expect(write('話す途中', '')).toBe(false);
  expect(f.value()).toContain('別の字');
});
