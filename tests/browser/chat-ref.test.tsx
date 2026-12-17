// @vitest-environment jsdom
// 会話の中のパスの無いものの指し方（web/chat-ref.mjs）: どの発言の何番目か、コメントの束から元の要素を探せるか
import { afterEach, expect, test } from 'vitest';
import { chatRefOf, findChatItem, inReplyOf } from '../../web/chat-ref.mjs';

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

test('a code present card is counted in the same row as the code blocks, and its 💬 gives a stable id', () => {
  document.body.innerHTML = `<div id="log">
    <div class="m" data-at="${at}">
      <div class="code-block" id="k1"><pre><code>a</code></pre></div>
      <div class="present" data-chat-what="code" id="c1"><div class="present-hover-tools"><button id="b1"></button></div><div class="code-block" id="inner"></div></div>
      <div class="present" data-chat-what="code" id="c2"><div class="present-hover-tools"><button id="b2"></button></div></div>
    </div>
  </div>`;
  const $ = (id: string) => document.getElementById(id)!;
  // 💬（道具の中）からも、同じ分の別のカードと混ざらず、時刻ではなく発言の時刻で決まる
  expect(chatRefOf($('b1'), 'code').id).toBe(`chat:${at}:code:2`);
  expect(chatRefOf($('b2'), 'code').id).toBe(`chat:${at}:code:3`);
  expect(chatRefOf($('k1'), 'code').id).toBe(`chat:${at}:code:1`);
  // 提示カードの中の .code-block は二重に数えない
  expect(chatRefOf($('inner'), 'code').id).toBe(`chat:${at}:code:2`);
  expect(findChatItem(`chat:${at}:code:2`)).toBe($('c1'));
  expect(findChatItem(`chat:${at}:code:3`)).toBe($('c2'));
  expect(findChatItem(`chat:${at}:code:1`)).toBe($('k1'));
});

test('an element of a reply that has no time yet is not given to the message before it', () => {
  document.body.innerHTML = `<div id="log">
    <div class="m" data-at="${at}"><p>前の発言</p></div>
    <div class="m" id="live"><img class="md-img" id="x" src="data:image/png;base64,AA"></div>
  </div>`;
  const x = document.getElementById('x')!;
  expect(chatRefOf(x, 'image').id).not.toContain(at);
  expect(inReplyOf(x)).toBe(false);
});

test('only an element in a reply of the conversation may be commented without a path', () => {
  document.body.innerHTML = `<form id="composer"><img id="att"></form>
  <div id="log">
    <div class="m" data-at="${at}"><img id="rep"><div class="present" id="card"></div></div>
    <div class="m user" data-at="${at}"><img id="mine"></div>
    <div class="present" id="outer"></div>
  </div>`;
  const $ = (id: string) => document.getElementById(id)!;
  expect(inReplyOf($('rep'))).toBe(true);
  expect(inReplyOf($('card'))).toBe(true);
  expect(inReplyOf($('outer'))).toBe(true);
  expect(inReplyOf($('att'))).toBe(false);
  expect(inReplyOf($('mine'))).toBe(false);
  expect(inReplyOf(null)).toBe(false);
});

test('a reply in the child conversation modal gets a stable reference and is found again', () => {
  document.body.innerHTML = `<div id="workDialog" open><div id="workBody" data-session-id="child-1">
    <div class="m" data-at="${at}">
      <img class="md-img" id="ci1" src="data:image/png;base64,AA">
      <div class="code-block" id="ck1"><pre><code>a</code></pre></div>
    </div>
  </div></div>`;
  const $ = (id: string) => document.getElementById(id)!;
  expect(inReplyOf($('ci1'))).toBe(true);
  expect(chatRefOf($('ci1'), 'image').id).toBe(`chat:${at}:image:1`);
  expect(chatRefOf($('ck1'), 'code').id).toBe(`chat:${at}:code:1`);
  expect(findChatItem(`chat:${at}:image:1`)).toBe($('ci1'));
  expect(findChatItem(`chat:${at}:code:1`)).toBe($('ck1'));
});

test('a post in a channel thread is referenced by its post id and time, and the feed is not a reply', () => {
  const datetime = '2026-12-17T05:05:00.000Z';
  document.body.innerHTML = `<div id="chThread"><div class="th-log">
    <div class="post" data-post-id="p1" data-author="bot">
      <div class="post-head"><span><time class="post-when" datetime="${datetime}">14:05</time></span></div>
      <img class="md-img" id="ti1" src="data:image/png;base64,AA">
    </div>
    <div class="post" data-post-id="p2" data-author="user"><img class="md-img" id="tu1" src="data:image/png;base64,BB"></div>
  </div></div>
  <div id="chFeed"><div class="post" data-post-id="f1" data-author="bot"><img class="md-img" id="fi1" src="data:image/png;base64,CC"></div></div>`;
  const $ = (id: string) => document.getElementById(id)!;
  expect(inReplyOf($('ti1'))).toBe(true);
  expect(inReplyOf($('tu1'))).toBe(false);
  expect(inReplyOf($('fi1'))).toBe(false);
  const ref = chatRefOf($('ti1'), 'image');
  expect(ref.id).toBe('chat:post:p1:image:1');
  expect(ref.ref).toMatchObject({ what: 'image', n: 1 });
  expect(ref.ref.time).toMatch(/^\d{2}:\d{2}$/);
  expect(findChatItem('chat:post:p1:image:1')).toBe($('ti1'));
  // フィードの投稿は同じ id でも見つけない
  expect(findChatItem('chat:post:f1:image:1')).toBeNull();
});
