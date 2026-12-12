// 組織のリンクを PC 版へ渡す（web/pc-app-handoff.mjs）: 渡す住所・渡さない場合・「PC 版で開いています」の画面の出し引き
import { handoffUrl, mountPcAppHandoff } from '../../web/pc-app-handoff.mjs';

export const name = 'pc-app-handoff';
export const title = '組織のリンクを PC 版へ渡す: pleiad://open の住所・渡さない場合・「PC 版で開いています」の出し引き';

const HASH = '#pleiad/chats/cloud-1/s-1?msg=u-1';

/** 要る分だけの偽の document（前面を離れたかを見るイベントだけ）と、画面の出し引きを数える show */
function fakeDom() {
  const listeners = [];
  const document = {
    hidden: false,
    addEventListener: (type, fn) => listeners.push({ type, fn }),
    removeEventListener: (type, fn) => { const i = listeners.findIndex((l) => l.type === type && l.fn === fn); if (i >= 0) listeners.splice(i, 1); },
  };
  const view = { shown: 0, hidden: 0, browser: null };
  const show = (browser) => { view.shown++; view.browser = browser; return () => { view.hidden++; }; };
  return { document, listeners, view, show, fire: (type) => listeners.filter((l) => l.type === type).forEach((l) => l.fn()) };
}

const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), size: () => m.size }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default async function (t) {
  const url = handoffUrl({ search: '?workspace=tenant-a', hash: HASH });
  t.ok('ワークスペースと行き先を pleiad://open に載せる',
    url === `pleiad://open?workspace=tenant-a&hash=${encodeURIComponent(HASH)}`, url);
  t.ok('ワークスペースが無い住所は渡さない（組織のリンクではない）', handoffUrl({ search: '', hash: HASH }) === null);
  t.ok('Pleiad の行き先でないハッシュは渡さない', handoffUrl({ search: '?workspace=w', hash: '#other' }) === null && handoffUrl({ search: '?workspace=w', hash: '' }) === null);

  const base = (over = {}) => {
    const dom = fakeDom();
    const calls = [];
    const location = { search: '?workspace=tenant-a', hash: HASH, href: `https://app.pleiad.dev/?workspace=tenant-a${HASH}`, assign: (u) => calls.push(u) };
    return { dom, calls, args: { location, document: dom.document, show: dom.show, storage: store(), userAgent: 'Mozilla/5.0 (Windows NT 10.0)', desktop: false, wait: 30, ...over } };
  };

  // 渡す: pleiad://open へ 1 度だけ移し、「PC 版で開いています」を出す
  const a = base();
  const handle = mountPcAppHandoff(a.args);
  t.ok('組織のリンクをブラウザーで開くと pleiad://open へ 1 度だけ投げる', a.calls.length === 1 && a.calls[0] === url, JSON.stringify(a.calls));
  t.ok('「PC 版で開いています」の画面を 1 度だけ出す', a.dom.view.shown === 1 && a.dom.view.hidden === 0);
  handle.dispose();
  t.ok('片付けると画面が消え、見張りも外れる', a.dom.view.hidden === 1 && a.dom.listeners.length === 0);

  // PC 版が無い（画面が動かなかった）: 時間が過ぎたらブラウザーで続け、もう投げない
  const b = base();
  mountPcAppHandoff(b.args);
  await sleep(80);
  t.ok('PC 版へ移らなかったら、画面を閉じてブラウザーで続ける', b.dom.view.hidden === 1);
  t.ok('続けたタブは、読み直しても投げ直さない', mountPcAppHandoff({ ...b.args, document: fakeDom().document }) === null);

  // PC 版へ移った（タブが前面でなくなった）: 画面を残す
  const c = base();
  mountPcAppHandoff(c.args);
  c.dom.fire('visibilitychange');
  await sleep(80);
  t.ok('PC 版へ移ったら、「PC 版で開いています」を残す', c.dom.view.shown === 1 && c.dom.view.hidden === 0);

  // 「ブラウザーで開く」を押す
  const d = base();
  mountPcAppHandoff(d.args);
  d.dom.view.browser();
  t.ok('「ブラウザーで開く」で画面を閉じ、このタブでは覚える',
    d.dom.view.hidden === 1 && d.args.storage.size() === 1
      && mountPcAppHandoff({ ...d.args, document: fakeDom().document }) === null);

  // 渡さない場合
  for (const [label, over] of [
    ['PC 版の中', { desktop: true }],
    ['スマホ（Android）', { userAgent: 'Mozilla/5.0 (Linux; Android 14)' }],
    ['スマホ（iPhone）', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17)' }],
    ['組織でない住所', { location: { search: '', hash: HASH, href: 'https://app.pleiad.dev/', assign: () => { throw new Error('assign'); } } }],
  ]) {
    const x = base(over);
    const r = mountPcAppHandoff(x.args);
    t.ok(`${label}では渡さず、画面も出さない`, r === null && x.calls.length === 0 && x.dom.view.shown === 0);
  }
}
