// @vitest-environment jsdom
// 会話の中のパスの無いものの指し方（web/chat-ref.mjs）: どの発言の何番目か、コメントの束から元の要素を探せるか
import { afterEach, expect, test } from 'vitest';
import { chatRefOf, findChatItem } from '../../web/chat-ref.mjs';

afterEach(() => { document.body.innerHTML = ''; });

const at = '2026-12-17T05:05:00.000Z';
const log = () => {
  document.body.innerHTML = `<div id="log">
    <div class="m" data-at="${at}">
      <p><img class="md-img" src="data:image/png;base64,AA" id="i1"><img class="md-img" src="data:image/png;base64,BB" id="i2"><img class="md-img" data-file-path="/w/a.png" src="x" id="ip"></p>
      <div class="code-block" id="k1"><pre><code>a</code></pre></div>
      <md-mermaid id="m1"><div class="code-block"><pre><code>graph TD</code></pre></div></md-mermaid>
    </div>
    <figure id="card" data-chat-what="doc"></figure>
  </div>`;
  return (id: string) => document.getElementById(id)!;
};

test('the n-th item of the same kind in the message gives the reference and a stable id', () => {
  const $ = log();
  expect(chatRefOf($('i2'), 'image').ref).toMatchObject({ what: 'image', n: 2 });
  // パスのある画像は数えない（パスで指す）
  expect(chatRefOf($('i1'), 'image').ref.n).toBe(1);
  expect(chatRefOf($('k1'), 'code').ref.n).toBe(1);
  // 図の中のコードの塊は「コード」に数えない
  expect(chatRefOf($('m1'), 'mermaid').ref.n).toBe(1);
  const first = chatRefOf($('i1'), 'image');
  expect(first.id).toBe(`chat:${at}:image:1`);
  expect(first.ref.time).toMatch(/^\d{2}:\d{2}$/);
});

test('a card that sits outside the message belongs to the message before it', () => {
  const $ = log();
  expect(chatRefOf($('card'), 'doc').id).toBe(`chat:${at}:doc:1`);
});

test('the comment id finds the original element again', () => {
  const $ = log();
  expect(findChatItem(`chat:${at}:image:2`)).toBe($('i2'));
  expect(findChatItem(`chat:${at}:mermaid:1`)).toBe($('m1'));
  expect(findChatItem(`chat:${at}:doc:1`)).toBe($('card'));
  expect(findChatItem(`chat:${at}:image:9`)).toBeNull();
  expect(findChatItem('D:/work/a.png')).toBeNull();
});
