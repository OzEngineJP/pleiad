// ほかのホストの会話の画像・本文（/local-file・/present-body）を、その会話のホストの口から読む（web/host-media.mjs）。
//   - 読むホストの決め方（描く面の明示 → 会話のホスト → 今開いている会話のホスト。手元は null）
//   - 提示の本文（fetchPresentBody）・自分の発言の吹き出し（paintUserBody）・添付の一覧の縮小・提示の画像（PresentImage）・
//     道具の結果の画像（ToolResultImage）が、ほかのホストの分はその口から取り、手元の /local-file を読まない
//   - 手元（ホスト 1 つ・手元の会話）は URL も HTML もこれまでと同じ
import { toolNodes } from '../../web/channels/thread-tools.mjs';
import { applyToolResult } from '../../web/render.mjs';
import { withReactHistory, historyBodies, renderToolCall } from '../lib/history-react.mjs';
import { paintUserBody } from '../../web/user-message.mjs';
import { fetchPresentBody } from '../../web/present-lazy.mjs';
import { openAttachmentList } from '../../web/attachment-list.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';

export const name = 'host-media';
export const title = 'ほかのホストの会話の画像・本文を、その会話のホストの口から読む（手元は変えない）';

// 自分のホストの実 ID（手元を表す別名は持たない）
const OWN = 'ownhostownhostownhoqgp5zic';
// ほかのホスト（中継の ID と同じ形 /^[a-z2-7]{26}$/）
const HOST_B = 'hostbzzzzzzzzzzzzzzq4kuqxt';
const HOST_C = 'hostczzzzzzzzzzzzzzbt5w52p';

const settle = () => new Promise(resolve => setTimeout(resolve, 20));
// 直す前のコードには web/host-media.mjs が無い。そのときも振る舞いの確かめは流し、どこが手元へ読みに行くかを出す
const media = await import('../../web/host-media.mjs').catch(() => ({}));
const install = media.installHostMedia ?? (() => {});

function fakeRouter() {
  const calls = [];
  const router = {
    calls,
    currentHostId: OWN,
    currentSessionId: null,
    knownHostOfSession: id => ({ 's-remote': HOST_B, 's-local': OWN })[id] ?? null,
    async fetchForHost(hostId, path, _init, options) {
      calls.push({ hostId, path, wake: options?.wake === true });
      return { ok: true, status: 200, blob: async () => new Blob(['png']), text: async () => `body from ${hostId}` };
    },
  };
  return router;
}

const img = (path) => `/local-file?path=${encodeURIComponent(path)}`;
const image = (path, extra = {}) => ({ by: 'human', kind: 'image', path, dataUri: img(path), captionParams: { name: path.split('/').at(-1) }, ...extra });

export default withReactHistory(async function (t) {
  // 同じプロセスで先に走る suite が自分のホストを空にすることがあるので、走らせるたびに入れる
  setOwnHostSource(() => OWN);
  const localFetches = [];
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    localFetches.push(String(url));
    return { ok: true, status: 200, text: async () => 'body from local', blob: async () => new Blob(['png']) };
  };
  const router = fakeRouter();
  try {
    install(router);

    // ---- 読むホストの決め方
    const target = media.hostMediaTarget ?? (() => undefined);
    const capture = '/computer-shot/' + 'b'.repeat(32) + '.jpg';
    t.ok('操作画像は会話のホストから読み、不正なパスは通さない',
      target(capture, { hostId: OWN }) === null && target(capture, { hostId: HOST_B }) === HOST_B
      && target(capture + '/extra', { hostId: HOST_B }) === null);
    t.ok('URL の sessionId の会話がほかのホストなら、そのホストから読む',
      target('/present-body?sessionId=s-remote&i=0&field=dataUri') === HOST_B);
    t.ok('描く面が明示したホストが先（チャンネルの投稿など）',
      target(img('D:/up/a.png'), { hostId: HOST_C, sessionId: 's-remote' }) === HOST_C);
    t.ok('会話が分からなければ、今開いている会話のホスト（手元なら null）',
      target(img('D:/up/a.png')) === null && target(img('D:/up/a.png'), { sessionId: 's-local' }) === null);
    t.ok('/local-file・/present-body でない URL は、ほかのホストの会話でも手元のまま',
      target('data:image/png;base64,AAAA', { hostId: HOST_B }) === null && target('https://example.com/a.png', { hostId: HOST_B }) === null);
    t.ok('手元を明示したら手元', target(img('D:/up/a.png'), { hostId: OWN }) === null);

    const call = { name: 'mcp__pleiad_computer__screenshot', input: { title: 'test' },
      result: { text: 'ok', computer: { tool: 'screenshot', state: 'ok', title: 'test', shot: 'b'.repeat(32) },
        images: [{ url: capture, shot: 'b'.repeat(32), width: 1, height: 1 }] } };
    for (const [chat, owner] of [[HOST_B, OWN], [OWN, HOST_B]]) {
      router.currentHostId = chat;
      const { cards } = toolNodes([call], { hostId: owner, projectTool: historyBodies() });
      const work = renderToolCall(call.name, call.input, { sessionId: owner === OWN ? 's-local' : 's-remote' });
      applyToolResult(work, call.result);
      await settle();
      for (const [where, card] of [['チャンネル', cards[0]], ['作業の会話', work]]) {
        const button = card.querySelector('.tc-shot');
        t.ok(where + 'の操作画像は Chats と別の持ち主から読む ' + owner,
          owner === OWN ? button?.querySelector('img')?.getAttribute('src') === capture
            : button?.querySelector('img')?.getAttribute('src')?.startsWith('blob:'));
      }
    }
    router.calls.length = 0;
    // ---- 描く前の HTML（添付の仮の枠は、会話の sessionId を付けてそのホストを書く。手元の HTML は 1 字も変えない）
    const shape = media.hostMediaHtml ?? ((html) => html);
    const frameUrl = '/local-file?path=D%3A%2Fup%2Fb.png';
    const frameHtml = `<div class="att-frame" data-src="${frameUrl}"></div><img src="data:image/png;base64,AAAA" alt="">`;
    const shaped = shape(frameHtml, { sessionId: 's-remote' });
    t.ok('ほかのホストの会話の添付の仮の枠は、そのホストと sessionId 付きの URL を持つ',
      shaped.includes('data-media-host="hostbzzzzzzzzzzzzzzq4kuqxt"') && shaped.includes(`data-src="${frameUrl}&amp;sessionId=s-remote"`) && shaped.includes('src="data:image/png;base64,AAAA"'), shaped);
    t.ok('手元の会話の HTML は変えない', shape(frameHtml, { sessionId: 's-local' }) === frameHtml);

    // ---- 提示の本文
    const remoteBody = await fetchPresentBody('/present-body?sessionId=s-remote&i=1&field=content');
    t.ok('ほかのホストの会話の提示の本文は、その口から取る（手元へ fetch しない）',
      remoteBody === `body from ${HOST_B}` && localFetches.length === 0
      && router.calls.at(-1)?.path === '/present-body?sessionId=s-remote&i=1&field=content', JSON.stringify({ remoteBody, localFetches }));
    const localBody = await fetchPresentBody('/present-body?sessionId=s-local&i=1&field=content');
    t.ok('手元の会話の提示の本文は、これまでどおり手元へ fetch する',
      localBody === 'body from local' && localFetches.at(-1) === '/present-body?sessionId=s-local&i=1&field=content');

    // ---- 自分の発言の吹き出し
    const a = image('D:/up/a.png');
    const localBubble = document.createElement('div');
    const plain = document.createElement('div');
    const painted = paintUserBody(localBubble, '見て\n[添付] D:/up/a.png', [a]);
    plain.innerHTML = painted.html;
    t.ok('手元の会話の吹き出しは HTML をそのまま入れる（画像は手元の /local-file）',
      localBubble.innerHTML === plain.innerHTML && localBubble.innerHTML.includes('/local-file?path='));
    router.calls.length = 0;
    const remoteBubble = document.createElement('div');
    paintUserBody(remoteBubble, '見て\n[添付] D:/up/a.png', [a], { media: { sessionId: 's-remote' } });
    const srcs = () => [...remoteBubble.querySelectorAll('img')].map(node => node.getAttribute('src') ?? '');
    t.ok('ほかのホストの会話の吹き出しは、画像を手元の /local-file へ読みに行かない',
      remoteBubble.querySelector('img') !== null && srcs().every(src => !src.includes('/local-file')), remoteBubble.innerHTML.slice(0, 400));
    await settle();
    t.ok('吹き出しの画像は、会話のホストの口から sessionId を付けて取った blob の URL になる',
      srcs().every(src => src.startsWith('blob:'))
      && router.calls.some(call => call.hostId === HOST_B && call.path.startsWith('/local-file?') && call.path.includes('sessionId=s-remote')),
      JSON.stringify({ srcs: srcs(), calls: router.calls }));

    // ---- 添付の一覧の縮小（吹き出しで覚えた blob を捨ててから）
    media.resetHostMedia?.();
    router.calls.length = 0;
    const list = openAttachmentList({ title: '添付', items: [{ id: '0', name: 'a.png', path: 'D:/up/a.png', thumb: img('D:/up/a.png') }], media: { sessionId: 's-remote' } });
    const thumb = () => list.dialog.querySelector('.att-list-thumb');
    t.ok('ほかのホストの会話の添付の一覧は、縮小を手元へ読みに行かない', thumb() && !(thumb().getAttribute('src') ?? '').includes('/local-file'));
    await settle();
    t.ok('縮小はそのホストの口から取る', thumb()?.getAttribute('src')?.startsWith('blob:') && router.calls.some(call => call.hostId === HOST_B));
    list.close();
    const localList = openAttachmentList({ title: '添付', items: [{ id: '0', name: 'a.png', path: 'D:/up/a.png', thumb: img('D:/up/a.png') }] });
    t.ok('手元の会話の添付の一覧の縮小は、これまでどおり /local-file', localList.dialog.querySelector('.att-list-thumb')?.getAttribute('src') === img('D:/up/a.png'));
    localList.close();

    // ---- 提示の画像・道具の結果の画像（React）
    router.calls.length = 0;
    const remotePresent = historyBodies().present({ kind: 'image', caption: 'a', lazy: { i: 2, dataUri: 10, sessionId: 's-remote' } }, false);
    const localPresent = historyBodies().present({ kind: 'image', caption: 'a', lazy: { i: 2, dataUri: 10, sessionId: 's-local' } }, false);
    const toolTarget = document.createElement('div');
    historyBodies().toolImage(toolTarget, { src: img('D:/out/shot.png'), mediaHost: HOST_B }, false);
    const localTool = document.createElement('div');
    historyBodies().toolImage(localTool, { src: img('D:/out/shot.png') }, false);
    const srcOf = (node) => node.querySelector('img')?.getAttribute('src') ?? '';
    t.ok('ほかのホストの会話の提示の画像・道具の結果の画像は、手元の /present-body・/local-file を読まない',
      !srcOf(remotePresent).includes('/present-body') && !srcOf(toolTarget).includes('/local-file'),
      JSON.stringify({ present: srcOf(remotePresent), tool: srcOf(toolTarget) }));
    await settle();
    t.ok('提示の画像・道具の結果の画像は、そのホストの口から取った blob の URL',
      srcOf(remotePresent).startsWith('blob:') && srcOf(toolTarget).startsWith('blob:')
      && router.calls.some(call => call.path === '/present-body?sessionId=s-remote&i=2&field=dataUri')
      && router.calls.some(call => call.hostId === HOST_B && call.path.startsWith('/local-file?')),
      JSON.stringify({ present: srcOf(remotePresent), tool: srcOf(toolTarget), calls: router.calls }));
    t.ok('手元の会話の提示の画像・道具の結果の画像は、これまでどおり手元の URL',
      srcOf(localPresent) === '/present-body?sessionId=s-local&i=2&field=dataUri' && srcOf(localTool) === img('D:/out/shot.png'),
      JSON.stringify({ present: srcOf(localPresent), tool: srcOf(localTool) }));

    // ---- stream で直接読める口（デスクトップの端末内プロキシ）がある経路: 500,000,000 バイトの原本を blob にせず URL のまま渡す
    media.resetHostMedia?.();
    const direct = fakeRouter();
    direct.mediaUrlForHost = (hostId, path) => hostId === HOST_B && /^\/(?:local-file|present-body)\?/.test(path) ? `http://127.0.0.1:52001${path}&token=t` : null;
    install(direct);
    const bigUrl = '/present-body?sessionId=s-remote&id=big';
    const shown = await media.resolveHostMediaSrc?.(bigUrl);
    t.ok('直接読める口があれば、表示（<img src>）はその URL をそのまま渡し、blob にして全量を持たない',
      shown === `http://127.0.0.1:52001${bigUrl}&token=t` && direct.calls.length === 0,
      JSON.stringify({ shown, calls: direct.calls }));
    // 保存は <a download> に渡る。別 origin の直読みの URL を渡すと download 属性が無視され、保存にならず主の窓が移る・名前が失われる
    const saved = await media.hostDownloadUrl?.(bigUrl);
    t.ok('保存は直読みの URL（別 origin）を返さず、その口から取った同じ origin の blob の URL にする（人が押した操作なので wake）',
      typeof saved?.url === 'string' && saved.url.startsWith('blob:') && !saved.url.includes('127.0.0.1')
      && direct.calls.length === 1 && direct.calls[0].hostId === HOST_B && direct.calls[0].wake === true,
      JSON.stringify({ saved, calls: direct.calls }));
    saved?.release?.();
    // 保存の入口（提示の保存）が <a download> へ渡す href と名前。href は blob で、主の窓を別 origin へ移さない
    const clicked = [];
    const anchorProto = Object.getPrototypeOf(document.createElement('a'));
    const savedClick = anchorProto.click;
    anchorProto.click = function () { clicked.push({ href: this.href, download: this.download }); };
    try {
      direct.calls.length = 0;
      const { savePresentFile } = await import('../../web/present-lazy.mjs');
      const ok = await savePresentFile({ kind: 'file', id: 'big', sessionId: 's-remote', file: { store: 'present', size: 500_000_000, name: 'big.bin', type: 'application' } });
      t.ok('ほかのホストの原本の保存は、<a download> に blob の URL と元のファイル名を渡す（直読みの URL を渡さない）',
        ok === true && clicked.length === 1 && clicked[0].href.startsWith('blob:') && clicked[0].download === 'big.bin' && direct.calls.length === 1,
        JSON.stringify({ ok, clicked, calls: direct.calls }));
    } finally {
      anchorProto.click = savedClick;
    }
    install(router);
  } finally {
    install(null);
    globalThis.fetch = savedFetch;
  }
});
