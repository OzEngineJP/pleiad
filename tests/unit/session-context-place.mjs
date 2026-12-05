// 会話の右パネルの一番上の「この場所」の 1 行。
//   - 一言は保存したフォルダーの一覧（contextScopes）から決める: 全体の設定どおり／このフォルダーで n 件変更／<親> の設定から n 件変更／<親> の設定どおり
//   - 「この場所の設定を開く」は、会話の作業場所を openSettings に渡す（設定 › プラグインを、範囲をそのフォルダーにして開く）
//   - 「この場所だけ変える」の編集モードと、末尾の「プラグインの設定を開く →」は無い
import { setupSessionContext, placeLine } from '../../web/session-context.mjs';
import { createSideToolOperations } from '../../web/ui/data/side-tools.mjs';
import { N } from '../lib/dom-stub.mjs';

export const name = 'session-context-place';
export const title = '会話の右パネルの「この場所」の 1 行: 変えた数・上のフォルダーの一言と「この場所の設定を開く」';

const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const nodes = (root) => [root, ...root.children.flatMap(nodes)];
const has = (n, cls) => String(n.className ?? '').split(/\s+/).includes(cls);

const DEV = 'D:\\dev';
const SITE = 'D:\\dev\\website';
const APP = 'D:\\dev\\website\\app';
const scope = (path, total, parent = null) => ({ id: path.toLowerCase(), path, missing: false, changes: { total }, parent: parent ? { id: parent.toLowerCase(), path: parent } : null });

export default async function (t) {
  const { lang: originalLanguage, setLanguage } = await import('../../web/i18n.mjs');
  const saved = { document: globalThis.document, window: globalThis.window, raf: globalThis.requestAnimationFrame };
  globalThis.document = {
    createElement: tag => new N(tag), createElementNS: (_ns, tag) => new N(tag),
    createTextNode: text => { const node = new N('span'); node.textContent = text; return node; }, querySelector: () => null,
  };
  const events = new Map();
  globalThis.window = { addEventListener: (name, listener) => events.set(name, listener) };
  globalThis.requestAnimationFrame = fn => fn();
  try {
    await setLanguage('ja');

    // ---------------- 一言（contextScopes の places から）
    const none = placeLine(SITE, []);
    t.ok('保存したフォルダーが無ければ「全体の設定どおり」', none.text === '全体の設定どおり' && !none.changed && placeLine(SITE, undefined).text === '全体の設定どおり', none);
    const own = placeLine(SITE, [scope(SITE, 3)]);
    t.ok('この場所を保存して上のフォルダーが無ければ「このフォルダーで n 件変更」（青い字）', own.text === 'このフォルダーで 3 件変更' && own.changed && own.count === 3, own);
    const from = placeLine(APP, [scope(SITE, 1), scope(APP, 2, SITE)]);
    t.ok('上のフォルダーがあれば「<親> の設定から n 件変更」（親はフォルダー名）', from.text === 'website の設定から 2 件変更' && from.changed && from.parent === SITE, from);
    const inherit = placeLine(APP, [scope(DEV, 1), scope(SITE, 4, DEV)]);
    t.ok('この場所を保存していなければ、保存した一番近い上のフォルダーの「<親> の設定どおり」', inherit.text === 'website の設定どおり' && !inherit.changed && inherit.parent === SITE, inherit);
    const zero = placeLine(APP, [scope(SITE, 1), scope(APP, 0, SITE)]);
    t.ok('保存していても変えた数が 0 なら「<親> の設定どおり」', zero.text === 'website の設定どおり' && !zero.changed, zero);
    t.ok('保存していて変えた数が 0、上のフォルダーも無ければ「全体の設定どおり」', placeLine(SITE, [scope(SITE, 0)]).text === '全体の設定どおり');
    t.ok('パスは区切り・大文字小文字・末尾の区切りの違いを同じ場所とみる',
      placeLine('d:/DEV/website/', [scope(SITE, 2)]).text === 'このフォルダーで 2 件変更'
      && placeLine('d:/dev/website/app', [scope(SITE, 2)]).text === 'website の設定どおり');
    t.ok('名前が前方一致するだけの隣のフォルダーは上のフォルダーとみない',
      placeLine('D:\\dev\\website2', [scope(SITE, 2)]).text === '全体の設定どおり');

    // ---------------- 右パネルの 1 行
    const opened = [];
    let body, changes, placeView, contextView, open = false, scopesCalls = 0, failScopes = false, activeId = 'session';
    const context = { changed: { differs: true, files: [] }, report: { status: 'native', cwd: SITE, entries: [] }, owners: { instruction: 'native', skill: 'native', mcp: 'native' } };
    let authUrl = 'https://login.example.invalid/';
    const diffSessions = [];
    const pendingDiffs = [];
    let places = [scope(SITE, 2)];
    const kinds = Object.fromEntries(['instruction', 'skill', 'mcp'].map(kind => [kind, { value: { owner: 'native', user: null, directory: null } }]));
    const view = { defaults: { kinds }, places: [{ current: true, saved: true, overrides: 2, kinds, roots: {} }] };
    const cmd = async (command, args) => {
      if (command === 'contextSettings') return view;
      if (command === 'contextScopes') { scopesCalls++; if (failScopes) throw new Error('offline'); return { places }; }
      if (command === 'backends') return [{ id: 'claude', capabilities: { plyContext: 'turn' } }];
      if (command === 'nativeInstructions' || command === 'scanContext') return { entries: [] };
      if (command === 'mcpAuthStart') return { url: authUrl };
      if (command === 'contextDiff') {
        diffSessions.push(args.sessionId);
        if (args.sessionId === 'other') return { files: [{ path: 'other.txt', before: '', after: 'other' }] };
        return new Promise(resolve => { pendingDiffs.push(resolve); });
      }
      return {};
    };
    const panel = setupSessionContext({ operations: createSideToolOperations({ request: cmd }).context, preview: {
      panelOpen: () => open, openPanel: opts => { open = true; body = opts.body; }, updatePanel: (_key, opts) => { body = opts.body; },
    }, session: () => ({ id: activeId, backend: 'claude', cwd: SITE }), labelOf: () => 'Claude',
    mountChanges: (_host, props) => {
      changes = props;
      return { update: next => { changes = next; }, dispose: () => { changes = null; } };
    },
    mountAmount: () => ({ update() {}, dispose() {} }),
    mountInstructions: (_host, props) => {
      if (!props.sections.some(section => section.title === 'MCP')) return { update() {}, dispose() {} };
      contextView = props;
      return { update: next => { contextView = next; }, dispose: () => { contextView = null; } };
    },
    mountPlace: (_host, props) => {
      placeView = props;
      return { update: next => { placeView = next; }, dispose: () => { placeView = null; } };
    },
    info: () => context,
    refreshInfo() {}, openSettings: (place) => opened.push(place ?? null) });

    panel.open();
    await settle();
    t.ok('1 行に作業場所のパスと一言を渡す', nodes(body).some(n => has(n, 'scx-place')) && placeView.cwd === SITE
      && placeView.summary?.text === 'このフォルダーで 2 件変更' && placeView.summary.changed, placeView.summary?.text);
    placeView.openSettings(placeView.cwd);
    t.ok('ボタンは作業場所を openSettings に渡す', opened.length === 1 && opened[0] === SITE, opened);
    t.ok('「この場所だけ変える」と末尾の「プラグインの設定を開く →」は無い',
      !nodes(body).some(n => n.dataset?.act === 'placeStart' || has(n, 'scx-foot'))
      && !body.textContent.includes('この場所だけ変える') && !body.textContent.includes('プラグインの設定を開く'));

    // 開き直すと読み直す（設定の画面で変わっていることがある）
    places = [scope(DEV, 1)];
    panel.open();
    await settle();
    t.ok('開き直すと contextScopes を読み直し、上のフォルダーに従う一言になる（青くしない）',
      scopesCalls === 2 && placeView.summary?.text === 'dev の設定どおり' && !placeView.summary.changed, placeView.summary?.text);

    // 読めないときは理由と再試行。ボタンは押せる
    failScopes = true;
    panel.open();
    await settle();
    t.ok('読めなければ「設定を読み取れませんでした」と再試行を出し、開くボタンは残す',
      placeView.status?.text === '設定を読み取れませんでした' && placeView.status.retry && placeView.openSettings);
    failScopes = false;
    placeView.status.retry();
    await settle();
    t.ok('再試行で読み直すと一言に戻る', scopesCalls === 4 && placeView.summary?.text === 'dev の設定どおり' && !placeView.status);

    const previousDiff = changes.onToggle();
    activeId = 'other'; panel.refresh();
    await changes.onToggle();
    t.ok('別の会話に移った後は、その会話の差分を読む', diffSessions.join(',') === 'session,other'
      && changes.difference?.files?.map(file => file.path).join(',') === 'other.txt');
    activeId = 'session'; panel.refresh();
    const currentDiff = changes.onToggle();
    pendingDiffs[1]({ files: [{ path: 'new.txt', before: '', after: 'new' }] });
    await currentDiff;
    pendingDiffs[0]({ files: [{ path: 'old.txt', before: '', after: 'old' }] });
    await previousDiff;
    t.ok('元の会話に戻っても、前に発行した差分は新しい結果を上書きしない', changes.difference?.files?.[0]?.path === 'new.txt');

    context.report = { ...context.report, status: 'ready', entries: [
      { kind: 'mcp', status: 'needs-auth', name: 'example', auth: 'oauth', origins: [{ source: 'ply' }] },
    ] };
    context.owners.mcp = 'ply';
    panel.refresh();
    const mcpRow = () => contextView.sections.find(section => section.title === 'MCP').groups[0].rows[0];
    t.ok('認証が必要な外部 MCP にログインと切り替えの操作を渡す', mcpRow().name === 'example' && mcpRow().action?.run && mcpRow().toggle?.checked);
    await mcpRow().action.run();
    t.ok('外部 MCP のログインを始めると HTTPS のリンクを渡す', mcpRow().detail?.url === authUrl);
    authUrl = 'javascript:void(0)';
    await mcpRow().action.run();
    t.ok('HTTP と HTTPS 以外は認証リンクとして渡さない', !mcpRow().detail?.url);
    events.get('pleiad:mcp-auth')({ detail: { name: 'example', phase: 'done' } });
    t.ok('認証完了を受け取ると完了を示し、ログインを開始するボタンを外す', mcpRow().detail?.done && !mcpRow().action);

    await setLanguage('en');
    t.ok('英語は数で単数・複数を分ける',
      placeLine(SITE, [scope(SITE, 1)]).text === '1 change in this folder'
      && placeLine(APP, [scope(SITE, 1), scope(APP, 3, SITE)]).text === '3 changes from website settings'
      && placeLine(APP, [scope(SITE, 1)]).text === 'Same as website settings'
      && placeLine(SITE, []).text === 'Same as the global settings');
  } finally {
    await setLanguage(originalLanguage);
    globalThis.document = saved.document; globalThis.window = saved.window; globalThis.requestAnimationFrame = saved.raf;
  }
}
