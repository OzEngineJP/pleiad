// 別ホストのページと主の画面の間の、コメント類の写し合い（web/host-page-frame.mjs）。
// 主の画面が許した束だけが行き来し、ほかのホスト・手元の下書きは渡らない。形の違う知らせは受けない。同じ知らせが回り続けない。
import assert from 'node:assert/strict';
import { createHostPageChannels, connectHostWindows } from '../../web/host-page-frame.mjs';

export const name = 'host-page-channels';
export const title = '別ホストのページと主の画面のコメント類の写し合い: 許した束だけ・形の検査・輪にならない';
const hostOf = id => ({ a1: 'A', b1: 'B' })[id] ?? null;

/** 同じ名前どうしだけに、その場で届く BroadcastChannel（自分には届かない） */
function bus() {
  const all = [];
  return { all, Channel: class {
    constructor(name) { this.name = name; this.listeners = []; this.got = []; all.push(this); }
    addEventListener(_type, fn) { this.listeners.push(fn); }
    postMessage(data) { for (const other of all) if (other !== this && other.name === this.name) { other.got.push(data); for (const fn of other.listeners) fn({ data }); } }
    close() { all.splice(all.indexOf(this), 1); }
  } };
}
const version = { n: 1, sender: 'p', deleted: false };
const note = { id: 'n1', file: 'x.html', path: '/x.html', name: 'x.html', view: '', fileKind: 'html', kind: 'point', x: 1, y: 2, w: 0, h: 0, text: 'ここ' };
const set = (scope, value = note) => ({ type: 'set', scope, delta: { rows: [{ id: value.id, index: 0, version, value }], removed: [] }, images: { rows: [], removed: [] } });
const COMMENTS = 'pleiad-preview-comments', INK = 'pleiad-preview-ink', SHOT = 'pleiad-preview-shot';

function setup() {
  const { Channel } = bus(), channels = createHostPageChannels({ hostOf, Channel });
  const sent = { A: [], B: [], W: [] };
  channels.connect('A', 'panel', (name, data) => sent.A.push([name, data]));
  channels.connect('A', 'window', (name, data) => sent.W.push([name, data]));
  channels.connect('B', 'panel', (name, data) => sent.B.push([name, data]));
  const main = Object.fromEntries([COMMENTS, INK, SHOT, 'pleiad.preview'].map(name => [name, new Channel(name)]));
  return { channels, sent, main };
}


export default async function(t) {
  {
    const { channels, sent, main } = setup();
    main[COMMENTS].postMessage(set('sa'));
    assert.deepEqual([sent.A, sent.B, sent.W], [[], [], []], '許す前は渡さない');
    assert.equal(channels.receive('A', 'panel', COMMENTS, set('sa')), false, '許す前は受けない');
    channels.grant('A', 'sa');
    sent.W.length = 0;
    main[COMMENTS].postMessage(set('sa'));
    main[COMMENTS].postMessage(set('手元の束'));
    main[INK].postMessage({ type: 'clear', scope: 'sa' });
    main[INK].postMessage({ type: 'clear', scope: 'sab' });
    assert.deepEqual(sent.A.map(([name, data]) => [name, data.scope]), [[COMMENTS, 'sa'], [INK, 'sa']]);
    assert.deepEqual(sent.W, sent.A, '窓にも同じものが届く');
    assert.deepEqual(sent.B, [], 'ほかのホストには届かない');
    assert.equal(channels.receive('B', 'panel', COMMENTS, set('sa')), false, 'ほかのホストからは、その束に書けない');
    t.ok('許した束だけが、そのホストのページにだけ届く', true);
  }
  {
    const { channels, sent, main } = setup();
    channels.grant('A', 'sa');
    sent.W.length = 0;
    assert.equal(channels.receive('A', 'panel', COMMENTS, set('sa')), true);
    assert.equal(main[COMMENTS].got.length, 1);
    assert.equal(sent.A.length, 0, '送ってきた枠には返さない');
    assert.equal(sent.W.length, 1, '同じホストのもう片方の枠へは渡す');
    t.ok('ページの知らせは主の画面ともう片方の枠へ 1 回ずつ届き、回り続けない', true);
  }
  {
    const { channels, main } = setup();
    channels.grant('A', 'sa');
    const bad = [
      set('sa', { ...note, text: { toString: 1 } }), set('sa', { ...note, x: '1' }), set('sa', { ...note, fileKind: 'exe' }), set('sa', { ...note, thumb: 'https://example.com/a.png' }),
      { ...set('sa'), images: { rows: [{ id: 'n1', index: 0, version, value: { id: 'n1', thumb: 'https://example.com/a.png' } }], removed: [] } },
      { ...set('sa'), delta: null }, { type: 'その他', scope: 'sa' }, null, 'x', [],
    ];
    for (const data of bad) assert.equal(channels.receive('A', 'panel', COMMENTS, data), false);
    assert.equal(channels.receive('A', 'panel', 'pleiad.preview', { type: 'session', sessionId: 'm1', scopes: {} }), false, 'ページは今の会話を名乗れない');
    assert.equal(channels.receive('A', 'panel', 'pleiad-lifecycle', { type: 'hello' }), false, '決めた名前のほかは通さない');
    assert.equal(main[COMMENTS].got.length, 0);
    t.ok('形の違う知らせ・知らない名前は受けない', true);
  }
  {
    const { channels, sent, main } = setup();
    channels.grant('A', 'sa');
    const png = new Blob([new Uint8Array(8)], { type: 'image/png' }), answer = { type: 'ans', reqId: 'r1', ok: true, blob: png, width: 1, height: 1 };
    assert.equal(channels.receive('A', 'panel', SHOT, answer), false, '頼んでいない画像は受けない');
    main[SHOT].postMessage({ type: 'ask', reqId: 'r1', scope: 'sa', key: 'sa|x' });
    assert.equal(sent.A.at(-1)[1].reqId, 'r1');
    assert.equal(channels.receive('B', 'panel', SHOT, answer), false, 'ほかのホストは答えられない');
    assert.equal(channels.receive('A', 'panel', SHOT, { ...answer, blob: new Blob(['<svg/>'], { type: 'image/svg+xml' }) }), false);
    assert.equal(channels.receive('A', 'panel', SHOT, answer), true);
    assert.equal(channels.receive('A', 'panel', SHOT, answer), false, '答えは 1 回だけ');
    t.ok('添える画像は、こちらが頼んだ 1 回だけを PNG で受ける', true);
  }
  {
    const { Channel } = bus(), channels = createHostPageChannels({ hostOf, Channel }), out = [];
    let deliver;
    const main = new Channel('pleiad.preview'), comments = new Channel(COMMENTS);
    main.addEventListener('message', event => { if (event.data.type === 'session-wanted') main.postMessage({ type: 'session', sessionId: 'm1', scopes: { m1: '手元の束', a1: 'sa', b1: 'sb' } }); });
    const off = connectHostWindows({ onHostChannel: fn => { deliver = fn; return () => { deliver = null; }; }, hostChannel: message => out.push(message) }, channels);
    assert.deepEqual(out, [{}], '開いたままの窓があるか main に聞く');
    deliver({ hostId: 'A', channel: 'pleiad.preview', data: { type: 'session-wanted' } });
    assert.deepEqual(out.find(message => message.data?.type === 'session'), { hostId: 'A', channel: 'pleiad.preview', data: { type: 'session', sessionId: null, scopes: { a1: 'sa' } } }, 'そのホストの会話だけを知らせる');
    assert.equal(out.some(message => message.channel === COMMENTS && message.data.type === 'hello'), true, '窓が持っている下書きをもらう');
    deliver({ hostId: 'A', channel: COMMENTS, data: set('sa') });
    assert.equal(comments.got.some(data => data.type === 'set' && data.scope === 'sa'), true);
    deliver({ hostId: 'A', channel: COMMENTS, data: set('手元の束') });
    assert.equal(comments.got.filter(data => data.type === 'set').length, 1);
    off();
    assert.equal(deliver, null);
    t.ok('窓のページには、そのホストの会話の束だけを知らせて写し合う', true);
  }
}
