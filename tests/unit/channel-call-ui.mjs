// チャンネルの通話の組み立て（web/call/index.mjs）のうち、ブラウザー無しで見られるところ: オーロラの付け外し。
// 入る・話す・共有の画面は tests/browser/channel-call.mjs（実ブラウザー。話している間だけオーロラを強め、黙ると戻すことも見る）。
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

export const name = 'channel-call-ui';
export const title = 'チャンネルの通話の組み立て: オーロラは 1 つの面に 1 つだけ足し、dispose で外す';

// 画面の部品（React の入口・オーロラ・文言・知らせ）と声の口（ホストへの socket。tests/unit/call-voice-uplink.mjs で見る）は差し替える
const STUBS = {
  'generated/react.mjs': 'export const callMark = () => null; export const createChannelCallView = () => ({ head: {}, block: {}, render() {} });',
  'voice/view.mjs': 'export const createGlow = () => ({ glow: true, removed: false, remove() { this.removed = true; } });',
  'i18n.mjs': 'export const t = (k) => k;',
  'file-actions.mjs': 'export const notify = () => {};',
  'voice-uplink.mjs': 'export const startCallUplink = () => ({ sync() {}, stop() {}, speaking: false, ready: false });',
};

function fakeRoot() {
  const attrs = new Map();
  // dataset は data-* の属性に写す（vcCs → data-vc-cs）
  const key = (k) => `data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
  const dataset = new Proxy({}, {
    get: (_, k) => attrs.get(key(k)),
    set: (_, k, v) => { attrs.set(key(k), String(v)); return true; },
    deleteProperty: (_, k) => { attrs.delete(key(k)); return true; },
  });
  return {
    attrs, dataset, children: [],
    setAttribute(k, v) { attrs.set(k, String(v)); },
    removeAttribute(k) { attrs.delete(k); },
    toggleAttribute(k, on) { if (on) attrs.set(k, ''); else attrs.delete(k); return on; },
    prepend(el) { this.children.unshift(el); },
  };
}

export default async function (t) {
  const bundled = await build({
    entryPoints: [fileURLToPath(new URL('../../web/call/index.mjs', import.meta.url))],
    bundle: true, platform: 'node', format: 'esm', write: false,
    plugins: [{
      name: 'stub-call-ui',
      setup(b) {
        const filter = new RegExp(`(${Object.keys(STUBS).map((k) => k.replace(/[./]/g, '\\$&')).join('|')})$`);
        b.onResolve({ filter }, (args) => ({ path: Object.keys(STUBS).find((k) => args.path.endsWith(k)), namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: STUBS[args.path], loader: 'js' }));
      },
    }],
  });
  const { createChannelCall } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);

  // 通話のできない環境（RTCPeerConnection が無い）にして、脇の印を読みに行かせない
  const call = createChannelCall({}, { RTCPeerConnection: undefined, getUserMedia: null });
  const root = fakeRoot();
  const log = { before() {} };
  call.attach(root, log);
  call.attach(root, log);
  const glow = root.children[0];
  t.ok('オーロラ: 面に data-vc-glow を付け、オーロラは 1 つだけ足す（2 度 attach しても重ねない）',
    root.attrs.has('data-vc-glow') && root.children.length === 1 && glow?.glow === true);
  t.ok('オーロラ: 入っていない間は data-vc-call を付けず、強さの印（data-vc-cs）も付けない',
    !root.attrs.has('data-vc-call') && !root.attrs.has('data-vc-cs'));
  root.setAttribute('data-vc-call', '');
  root.dataset.vcCs = 'speaking';
  call.dispose();
  t.ok('dispose: 足したオーロラを外し、data-vc-glow・data-vc-call・強めの印（data-vc-cs）も外す',
    glow.removed === true && !root.attrs.has('data-vc-glow') && !root.attrs.has('data-vc-call') && !root.attrs.has('data-vc-cs'));
}
