import { el } from './dom.mjs';
import { bindPaneResize } from './pane-resize.mjs';
import { setShownOnChange } from './ui/shown-state.mjs';
import { t, fmt } from './i18n.mjs';
import { isComposingKey } from './keyboard.mjs';
import { fileReference, fileDownloadUrl } from './file-reference.mjs';
import { hostDownloadUrl, hostMediaTarget, resolveHostMediaSrc } from './host-media.mjs';
import { markdownContent, parseTable } from './file-preview-content.mjs';
import { configureVisualizationTabs, downloadVisualization } from './visualize-frame.mjs';
import { createFilePageRouter, pageWindowAllowed } from './page-frame.mjs';
import { savedVizOf } from './page-tabs.mjs';
import { folderIcon, fileIcon, moreIcon, historyIcon, openInBrowserIcon, downloadIcon, copyIcon } from './icons.mjs';
import { fileMenuItems, copyPathText, relativeTo, samePath, notify, download } from './file-actions.mjs';
import { defaultAppAllowed as defaultAppAllowedName } from './default-app.mjs';
import { applySlots, setPanelBody, fileSlots, customSlots, gitSlots, chromeSlots, subtitleFor } from './side-panel.mjs';
import { copyText } from './code-copy.mjs';
import { createTree } from './tree.mjs';
import { createSpring, reducedMotion } from './motion.mjs';
import { announceSettled } from './panel-moving.mjs';
import { modalPaneWidth } from './work-side.mjs';
import { previewWindowAvailable } from './panel-windows.mjs';
import { browserEmbedded, unavailablePreview } from './remote/browser-view.mjs';

const KIND = { markdown:'Markdown', html:'HTML', image:t('filePreview.kind.image'), table:t('filePreview.kind.table'), text:t('filePreview.kind.text'), pdf:'PDF',
  unsupported:t('filePreview.kind.unsupported'), directory:t('filePreview.kind.directory') };
function formatSize(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
/** ツリーの 1 フォルダーに一度に出す件数（core/file-preview.mjs の TREE_PAGE と同じ）。「さらに N 件」の N の上限 */
const TREE_PAGE = 200;
/** PDF を範囲で読むときの 1 回の大きさ（PDF.js の rangeChunkSize） */
const PDF_CHUNK = 512 * 1024;
// ほかのホストから取って保存した blob を放すまでの時間（保存が始まるまで持っておく）
const DOWNLOAD_RELEASE_MS = 60_000;
const button = (label, action, className = 'btn') => { const b = el('button', className, label); b.type = 'button'; b.onclick = action; return b; };
/** 枠の操作はアイコンにして、名前は title と aria-label に持たせる */
const setIcon = (b, icon, label) => { b.innerHTML = icon; b.title = label; b.setAttribute('aria-label', label); };
const iconButton = (icon, label, action, className = 'btn btn-icon') => {
  const b = button('', action, className);
  setIcon(b, icon, label);
  return b;
};

// i18n-dynamic: tabs:address.reasons.
const RAW_ERROR_CODE = /^[A-Za-z0-9_-]+$/;
const MISSING_REASON = '__PLY_MISSING_REASON__';
/** ファイル・可視化操作の失敗をトースト用の文に直す。生の検査コード（INVALID 等）はそのまま出さず辞書へ引く */
export function fileActionErrorMessage(error) {
  const code = typeof error?.code === 'string' && error.code ? error.code : null;
  const raw = typeof error === 'string' ? error : (typeof error?.message === 'string' ? error.message : '');
  const key = code || (RAW_ERROR_CODE.test(raw) ? raw : null);
  if (key) {
    const translated = t(`tabs:address.reasons.${key}`, { defaultValue: MISSING_REASON });
    if (translated && translated !== MISSING_REASON) return translated;
  }
  if (raw && (!code || raw !== code) && !RAW_ERROR_CODE.test(raw)) return raw;
  return t('files.actionFailed');
}

/**
 * Restore focus when the right panel closes inside the work dialog.
 */
export function focusWorkPanelOpener(dialog, opener) {
  if (!dialog.open) return;
  const path = opener?.closest('[data-file-path]')?.dataset.filePath;
  const replacement = path && [...dialog.querySelectorAll('[data-file-path]')].find(node => node.dataset.filePath === path);
  const body = dialog.querySelector('#workBody');
  if (body) body.tabIndex = -1;
  (opener?.isConnected ? opener : replacement || body)?.focus({ preventScroll: true });
}

export function bindGitPanelShortcut(toggle, canOpen, signal) {
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || !event.shiftKey || event.altKey || event.code !== 'KeyG') return;
    if (!(/Mac/.test(navigator.platform) ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
    if (document.body.classList.contains('settings') || document.querySelector('dialog[open]') || !canOpen()) return;
    event.preventDefault();
    toggle();
  }, { signal });
}

/**
 * showMenu は web/client.mjs の右クリックメニュー（1 つを共有する）。
 * osActions(会話) は、その会話のホストの PC の画面から見ているか（OS の操作を出してよいか。判定はサーバー。ほかのホストの会話では断られるので偽）。
 * ファイル・可視化のクリックは Pleiad のページ（画面内のタブ。configureBrowserUnify）で開く。
 * ページの口がまだ無い間（サーバーの hostCapabilities が届く前）は右パネルで開く（HTML は原文）
 */
export function setupFilePreview({ getContext, useFile, canUse = null, onLayout, onMotion = null, showMenu, fileOperations, mountPane, mountPreviewState, mountVisualization, createFileTreePresentation, osActions = () => false, createPane = null, ensureBrowser, canMountChild, loadContentViews, fetchForSession = (_sid, path, init) => fetch(path, init), localOnly = false, onPanelState = null }) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const listeners = [];
  const listen = (type, handler, capture = false) => {
    if (localOnly && type !== 'keydown') return;
    listeners.push({ type, handler, capture });
    document.addEventListener(type, handler, { signal, capture });
  };
  let unified = null, openPage = null;
  let sessionGeneration = 0;
  // 人が別の会話へ移った回数（sessionChanged だけが上げる）。configureBrowserUnify の再設定（sessionGeneration）とは別に数える
  let conversationMoves = 0;
  const resolvedFiles = new Map();
  const rememberFile = where => {
    if (resolvedFiles.size >= 100) resolvedFiles.delete(resolvedFiles.keys().next().value);
    resolvedFiles.set(where.path, where);
  };
  const rememberedFile = path => {
    if (!path) return null;
    const direct = resolvedFiles.get(path);
    if (direct) return direct;
    for (const [key, value] of resolvedFiles) if (samePath(key, path)) return value;
    return null;
  };
  // 字だけの手がかり: 末尾の区切りはフォルダー。拡張子があればファイル、無ければフォルダーとみなす
  const kindFromPath = path => {
    const text = String(path ?? '');
    if (/[\\/]$/.test(text)) return 'directory';
    const name = text.split(/[\\/]/).pop() ?? '';
    return /\.[^./\\]+$/.test(name) ? 'file' : 'directory';
  };
  const kindOf = kind => kind === 'directory' || kind === 'dir' ? 'directory' : kind === 'file' ? 'file' : null;
  const resolvedOrigins = new Map();
  const resolvingFiles = new Map();
  // 直前の 1 回の押下で先読みした相手。次の押下・キー操作まで有効（持ち越すと聞き直さなくなる）
  let pressed = null;
  const preparedTokens = new Map();
  const originKey = origin => JSON.stringify(origin);
  const rememberOrigin = (key, answer) => {
    const previous = resolvedOrigins.get(key);
    if (previous?.where) for (const [path, value] of resolvedFiles) if (value === previous.where) resolvedFiles.delete(path);
    if (previous) resolvedOrigins.delete(key);
    else if (resolvedOrigins.size >= 100) resolvedOrigins.delete(resolvedOrigins.keys().next().value);
    resolvedOrigins.set(key, answer);
  };
  const resolvedOrigin = origin => resolvedOrigins.get(originKey(origin)) ?? null;
  /** メニューを開く瞬間に画面が分かっている種類。サーバーの答え → 呼び出し元の種類 → パスの字の順 */
  const menuFactsOf = (target, origin = whereFrom(target)) => {
    const answer = target.path ? resolvedOrigin(origin) : null;
    const known = answer?.where ?? (target.path ? rememberedFile(target.path) : null);
    const kind = kindOf(known?.kind) ?? kindOf(target.kind) ?? kindFromPath(target.path);
    const defaultAppAllowed = typeof known?.defaultAppAllowed === 'boolean' ? known.defaultAppAllowed
      : typeof target.defaultAppAllowed === 'boolean' ? target.defaultAppAllowed
      : kind === 'file' && defaultAppAllowedName(known?.path ?? target.path);
    return { kind, defaultAppAllowed, answer };
  };
  /** 同じ場所の実体解決は、先読み・メニューの裏の照会・押した操作で重ねて送らない。答えは頼みの中身ごとに入れ替える */
  function resolveRemote(origin) {
    const key = originKey(origin);
    let pending = resolvingFiles.get(key);
    if (!pending) {
      pending = Promise.resolve().then(() => fileOperations.resolve(origin));
      resolvingFiles.set(key, pending);
      pending.then(where => {
        if (resolvingFiles.get(key) === pending) resolvingFiles.delete(key);
        rememberOrigin(key, { where });
        if (where?.path) rememberFile(where);
      }, error => {
        if (resolvingFiles.get(key) === pending) resolvingFiles.delete(key);
        rememberOrigin(key, { error });
      });
    }
    return pending;
  }
  /** 右ボタン・⋯・タッチの pointerdown から、contextmenu/click より先に実体の解決を始める */
  function prepareMenu(target) {
    if (!fileOperations || !target?.path) return null;
    const origin = whereFrom(target);
    if (typeof target.prepare === 'string') {
      if (preparedTokens.size >= 100) preparedTokens.delete(preparedTokens.keys().next().value);
      preparedTokens.set(target.prepare, originKey(origin));
    }
    return resolveRemote(origin);
  }
  const unifiedEnabled = sessionId => !!unified?.caps?.(sessionId)?.pages;
  /** プレビューの窓で開けるか。右パネルに埋め込めないホストの会話でも、窓なら開ける */
  const windowEnabled = sessionId => pageWindowAllowed(unified?.caps?.(sessionId)) && typeof unified.openWindow === 'function' && previewWindowAvailable();
  /** 対象の会話（無ければ要素の会話・今出ているファイルの会話）で、OS の操作を出してよいか */
  const osAllowed = target => osActions(target?.sessionId ?? (target?.element ? contextAt(target.element) : context)?.sessionId ?? null);
  // 可視化カードはページの準備より先に描くので、端末の操作の判定は先に渡す。
  if (!localOnly) configureVisualizationTabs({ osActions });
  /** Connect file links to the screen-owned page tabs. */
  function configureBrowserUnify(options) {
    sessionGeneration++;
    unified = options;
    configureVisualizationTabs(options ? { connected: options.connected, openTab: options.openTab, open:openVisualization,
      osActions, sessionId:element => getContext(element)?.sessionId, onError:failed } : null);
    if (!options) { openPage = null; return; }
    openPage = createFilePageRouter({ ...options, resolved: rememberFile,
      getGeneration:() => sessionGeneration });
  }
  const actionsForPane = {
    toggleTree: () => setTreeOpen(treePane.classList.contains('collapsed')),
    more: () => {
      if (!file) return;
      const r = more.getBoundingClientRect();
      menu(r.left, r.bottom + 4, { path:file.path, kind:file.kind === 'directory' ? 'directory' : 'file', cwd:file.cwd, current:true, element:panel });
    },
    widen: () => { hostNode().classList.toggle('file-preview-wide'); layout(); },
    close: () => close(),
    view: original => { source = original; paint(); },
    location: () => {
      locationOn = !locationOn;
      setShownOnChange(location, locationOn, { kind: 'fast' });
      locationButton.setAttribute('aria-expanded', String(locationOn));
      if (locationOn) { fullPath.focus(); fullPath.select(); }
    },
    reload: () => load(),
    reloadGit: () => custom?.reloadGit?.(),
    copyPath: () => copyText(copyPath, fullPath.value, t('filePreview.copyPath')),
    locate: () => revealCurrent({ force:true }),
    collapse: () => tree.collapseAll(),
    reveal: () => file && osAction('revealPath', { path:file.path }),
    use: () => {
      if (!file || !canUseHere(panel, context)) return;
      const selectedFile = file;
      hostNode().classList.remove('file-preview-wide');
      if (narrow()) close(false); else layout();
      useFile(selectedFile, panel, context);
    },
  };
  let mountedPane = createPane?.(actionsForPane, t);
  const panel = mountedPane?.element ?? el('aside', 'file-preview');
  if (!mountedPane) {
    panel.id = 'filePreview'; panel.hidden = true;
    panel.setAttribute('aria-label', t('filePreview.panel')); panel.tabIndex = -1;
    mountedPane = mountPane(panel, actionsForPane, t);
  }
  const part = name => panel.querySelector(`.file-preview-${name}`);
  const control = name => panel.querySelector(`[data-file-control="${name}"]`);
  const actions = part('actions');
  const tools = part('tools');
  const location = part('location'), fullPath = location.querySelector('input');
  let locationOn = false;   // 隠す動きの間は hidden がまだ外れているので、出ているかは自分で持つ
  const treePane = part('tree-pane'), treeRoot = part('tree');
  const content = part('content'), browserContent = part('browser-content');
  const footActions = part('foot-actions');
  const handle = part('resize');
  const treeToggle = control('tree'), more = control('more'), wide = control('wide'), closeButton = control('close');
  const rendered = control('rendered'), original = control('original'), locationButton = control('path');
  const reload = control('reload'), copyPath = control('copy'), reveal = control('reveal'), save = control('save'), use = control('use');
  // 保存のリンクは手元のサーバーを指す。ほかのホストの会話のファイルは、そのホストの口から取って保存する（手元はこれまでどおりリンクのまま）
  save.addEventListener('click', (event) => {
    const href = save.getAttribute('href');
    if (!href || !hostMediaTarget(href, { sessionId:context.sessionId })) return;
    event.preventDefault();
    saveFile(href, save.download || file?.name || '', context.sessionId).catch((error) => notify(error?.message || t('filePreview.error.load')));
  }, { signal });
  /** ファイルを保存する。手元はこれまでどおり URL のまま、ほかのホストの会話のものはその口から取った blob で保存する */
  async function saveFile(url, name, sessionId) {
    if (!hostMediaTarget(url, { sessionId })) return download(url, name);
    const { url: blobUrl, release } = await hostDownloadUrl(url, { sessionId });
    download(blobUrl, name);
    setTimeout(release, DOWNLOAD_RELEASE_MS);
  }
  // ツリーは畳んで始める（本文を広く読む）。開いたら今のファイルまで祖先を開いて、その行を見える位置へ送る。
  // 開閉は同じパネルの中では保ち、閉じたら畳みに戻す
  const setTreeOpen = (on) => {
    treePane.classList.toggle('collapsed', !on);
    treeToggle.setAttribute('aria-expanded', String(on));
    if (on) revealCurrent();
  };
  const renderTreeRows = createFileTreePresentation();
  const tree = createTree(treeRoot, {
    nodes: [],
    renderRows(rows) {
      renderTreeRows(Array.from(rows).filter(([node]) => !node.action).map(([node, row]) => {
        row.title = relativeTo(node.id, file?.cwd) ?? relativeTo(node.id, file?.tree?.[0]?.id) ?? node.id;
        return { row, key:node.id, props:{ name:node.name, directory:node.kind === 'directory',
          menuLabel:t('files.actionsFor', { name:node.name }), onMenu:(x, y) => treeMenu(node, x, y) } };
      }));
    },
    onSelect(node) {
      activate({ path: node.id }, panel);
    },
    onContext(node, x, y) { treeMenu(node, x, y); },
    onLoad: node => listFolder(node),
    onMore: node => moreOf(node),
    failed: t('filePreview.treeLoadFailed'),
    moreLabel: node => t('filePreview.treeShowMore', { count: Math.min(node.more, TREE_PAGE) }),
    scrollX: true,
  });
  /**
   * 今のファイルまで祖先を開いて選び、上下に余白を残して見える位置へ送る。横は名前の終わりが見える位置へ。ツリーに無ければ選択を外す。
   * force（見出しのボタン）は余白の内にあっても上の余白の位置へ送り、横も合わせ直す
   */
  function revealCurrent({ force = false } = {}) {
    const found = file?.path ? tree.reveal(file.path) : null;
    tree.select(found, false, { scroll:false });
    if (found) tree.scrollToRow(found, { force });
  }
  /** ツリーの 1 フォルダーを読む（開いたとき・続き）。読める範囲はプレビューと同じ口（/file-preview の list=1）が決める */
  async function listFolder(node, offset = 0) {
    const params = new URLSearchParams({ path:node.id, list:'1', ...(offset ? { offset:String(offset) } : {}), ...(context.sessionId ? { sessionId:context.sessionId } : {}) });
    const response = await fetchForSession(context.sessionId, `/file-preview?${params}`, { credentials:'same-origin' }, { wake:true });
    if (response.status === 401) throw new Error(t('filePreview.error.auth'));
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error?.message || t('filePreview.treeLoadFailed'));
    return { children:data.children ?? [], more:data.more ?? 0, next:data.next ?? null };
  }
  /**
   * 「さらに表示」。枠の外から足していた行（pinned: 開いたファイルへの経路）は、続きの中に来たら並びの位置へ移す。
   * その行は開いた中身を持っているので、同じ id の新しい行ではなく元の行を使う
   */
  async function moreOf(node) {
    const page = await listFolder(node, node.next);
    const pins = new Map(node.children.filter(child => child.pinned).map(child => [child.id, child]));
    const kept = node.children.filter(child => !child.pinned), seen = new Set(kept.map(child => child.id));
    const added = page.children.filter(child => !seen.has(child.id)).map(child => {
      const pin = pins.get(child.id);
      if (!pin) return child;
      pins.delete(child.id); delete pin.pinned;
      return pin;
    });
    return { children:[...kept, ...added, ...pins.values()], more:Math.max(0, page.more - pins.size), next:page.next };
  }
  /**
   * 新しいツリーに、同じ会話で前に読んだフォルダーの中身を引き継ぐ（サーバーは経路の段しか読まないため）
   */
  function keepLoaded(nodes) {
    for (const n of nodes) {
      const old = tree.node(n.id);
      if (n.lazy && old && !old.lazy && Array.isArray(old.children)) {
        Object.assign(n, { children:old.children, more:old.more, next:old.next, lazy:false });
      } else if (Array.isArray(n.children)) keepLoaded(n.children);
    }
  }
  function treeMenu(node, x, y) {
    menu(x, y, { path:node.id, kind:node.kind === 'directory' ? 'directory' : 'file', cwd:file?.cwd, current:samePath(node.id, file?.path), element:panel });
  }
  // 枠の部品。どれを出すかはモードの設定（web/side-panel.mjs）が決め、show() だけが当てる
  const parts = { panel, actions, tools, location, footActions, content,
    buttons: { tree:treeToggle, more, wide, close:closeButton, path:locationButton, reload, reloadGit:control('reloadGit'), reveal, save, use } };
  document.body.append(panel);
  const main = document.querySelector('body > main'), sidebar = document.getElementById('sidebar');
  const mobile = matchMedia('(max-width:760px)');
  // 右の欄を置いている場所。会話の本体（body）が既定で、作業のダイアログを開いている間はそのダイアログ（mountIn）。
  // 開閉の印（file-preview-open など）と幅の変数は、置いている場所に付ける
  let host = null;
  const detached = () => Boolean(panel.ownerDocument && panel.ownerDocument !== document);
  const hostNode = () => host ?? panel.ownerDocument?.body ?? document.body;
  function moveTo(doc) {
    const old = panel.ownerDocument;
    place(panel.hidden ? 0 : 1);
    clearMotion();
    old.body.classList.remove('file-preview-open', 'file-preview-moving', 'file-preview-wide');
    if (old === document) main.inert = sidebar.inert = false;
    for (const { type, handler, capture } of listeners) {
      if (old !== document) old.removeEventListener(type, handler, capture);
      if (doc !== document) doc.addEventListener(type, handler, { capture, signal });
    }
    doc.body.append(panel);
    doc.body.classList.toggle('file-preview-open', !panel.hidden);
    layout();
  }
  // 760px 以下は、メインもダイアログの中も全面に重ねる（ダイアログの一覧・会話の 3 段は 700px 以下で、CSS が持つ）
  const narrow = () => !detached() && mobile.matches;
  // 幅の割合の分母は、脇を除いた窓の幅。1150px 以下では脇が畳まれ、閉じた脇（web/client.mjs）も列を取らない
  const besideSidebar = () => innerWidth - (innerWidth > 1150 && !document.documentElement.classList.contains('side-closed') ? sidebar.offsetWidth : 0);
  let opener, context = {}, reference, file, source = false, abort, generation = 0, paintId = 0, percentage = 48;
  let treeKey = null;   // 今のツリーの会話と根。変わったら前に読んだフォルダーの中身を引き継がない
  let custom = null;   // ファイル以外の中身（この会話のコンテキストなど）を出しているときの { key, label }
  let pdfTask, pdfDoc, pdfPage = 1, pdfZoom = 1, renderTask;
  let previewContent, previewKind;
  // パネルの中から次へ進むとき（ツリー・フォルダーの行・文書内のリンク・⋯）は、パネルを開いた時の会話・ホスト・コメントの束を引き継ぐ。
  // パネルの中の要素は面を持たないので、getContext へ渡すと今の Chats の会話に替わる。
  // Chrome の映像の欄は、開いた後に別の会話のタブへ替わるので引き継がない
  const insidePanel = element => !!element && custom?.key !== 'chrome-window' && panel.contains(element);
  // 引用した発言の本文（web/quote-body.mjs）は、浮く面へ移っても元の会話・ホスト・発言時刻を持つ。
  // 会話の中では構造から分かる値を使い、浮く面ではこの印で今開いている会話へ倒さない
  const explicitFileContext = element => {
    const holder = element?.closest?.('[data-file-context]');
    if (!holder?.dataset.fileSession) return null;
    return {
      sessionId: holder.dataset.fileSession,
      hostId: holder.dataset.fileHost || undefined,
      at: holder.dataset.fileAt || undefined,
    };
  };
  const contextAt = element => {
    if (insidePanel(element)) return context;
    const base = getContext(element) ?? {};
    const quoted = explicitFileContext(element);
    // 引用元の印があるときは、会話・ホスト・時刻を 1 組で使う。無い値を今の画面のもので埋めると別のホストへ倒れる
    return quoted ? { ...base, ...quoted } : base;
  };
  const layout = () => {
    const open = !panel.hidden, expanded = hostNode().classList.contains('file-preview-wide');
    // ダイアログの中では、幅を決める前に開閉を知らせる。一覧の畳み方（web/work-side.mjs）がここで決まり、その列の幅で欄の幅を測る
    host?.dispatchEvent(new CustomEvent('file-preview:layout', { detail:{ open } }));
    if (!host && !detached()) { main.inert = open && (narrow() || expanded); sidebar.inert = open && narrow(); }
    panel.setAttribute('role', narrow() ? 'dialog' : 'complementary');
    if (narrow()) panel.setAttribute('aria-modal', 'true'); else panel.removeAttribute('aria-modal');
    mountedPane.updateSize({ expanded, narrow: narrow() });
    // 作業のダイアログの中では、窓の 96%（ダイアログの最大幅）から左の一覧の列（開いて 320px・畳んで 52px）を除いた分を割合の分母にする。
    // 会話の幅は 360px を残し、欄は 520px まで。一覧を開き直したときは欄が縮む（web/work-side.mjs の modalPaneWidth）
    const available = host ? 0 : besideSidebar();
    // 幅を決めた自前の中身（目次と検索。web/conversation-toc.mjs）は、その幅に固定して境界のつまみを出さない
    const pixels = host ? modalPaneWidth(innerWidth, host.classList.contains('list-folded'), { percentage, fixed:custom?.width ?? 0 })
      : custom?.width ? Math.min(available - 360, custom.width) : Math.min(available - 360, Math.max(300, available * percentage / 100));
    setShownOnChange(handle, !detached() && !(Boolean(custom?.width) || Boolean(host)), { kind: 'fast' });   // ダイアログの中は幅が変わるとダイアログの縁も動くので、つまみは出さない
    hostNode().style.setProperty('--file-preview-width', `${host ? Math.round(pixels) : Math.max(300, pixels)}px`);
    handle.setAttribute('aria-valuenow', String(Math.round(percentage)));
    onLayout?.();
  };
  // ---- 開閉の動き（内蔵ブラウザーの中身だけ。smooth）。
  // 0 = 閉じた・1 = 開いた。横に並ぶときは列の幅（--file-preview-shown）を、全面のときは横の位置を動かす。
  // 中身は動く間も全幅のまま描き（押しつぶさない）、閉じる間は中身を残して、止まってから片付ける
  let leaving = null;   // 閉じる動きの間だけ、閉じた中身（custom）を持つ。論理の上ではもう閉じている（panel.hidden）
  let quiet = false;
  let wasMoving = false;   // 動いていたか。止まった瞬間を見つけて、列の幅に反応して止めていた処理へ知らせる（web/panel-moving.mjs）
  const shown = createSpring(0, { preset:'smooth', epsilon:0.002, onUpdate:() => paintMotion(), onFail:() => failMotion() });
  const motionOn = () => !detached() && !reducedMotion() && typeof requestAnimationFrame === 'function' && !hostNode().classList.contains('file-preview-wide');
  const place = value => { quiet = true; shown.set(value); quiet = false; };
  function clearMotion() {
    hostNode().style.removeProperty('--file-preview-shown');
    panel.style.removeProperty('width'); panel.style.removeProperty('transform');
  }
  /** 今のばねの値を画面へ当てる。onMotion(p, phase, px) は頭の行の受け渡し（web/panel-handoff.mjs）が使う（px は今の列の幅。全面のときは無い） */
  function paintMotion() {
    if (quiet) return;
    const p = Math.min(1, Math.max(0, shown.value)), moving = shown.moving;
    let px;
    // 動く間は中身が列より広くはみ出す。中へフォーカスを移すと body（overflow:hidden）が横へ送られるので、間だけ clip にする
    hostNode().classList.toggle('file-preview-moving', moving);
    if (document.body.scrollLeft) document.body.scrollLeft = 0;
    if (!moving) clearMotion();
    else if (narrow()) { hostNode().style.removeProperty('--file-preview-shown'); panel.style.removeProperty('width'); panel.style.transform = `translateX(${((1 - p) * 100).toFixed(3)}%)`; }
    else {
      const full = parseFloat(hostNode().style.getPropertyValue('--file-preview-width')) || panel.offsetWidth || 0;
      px = p * full;
      hostNode().style.setProperty('--file-preview-shown', `${px.toFixed(2)}px`);
      panel.style.width = `${full}px`; panel.style.removeProperty('transform');
    }
    const phase = moving ? (shown.target > 0.5 ? 'opening' : 'closing') : (!panel.hidden && custom?.key === 'chrome-window' ? 'open' : 'closed');
    if (wasMoving && !moving) announceSettled();
    wasMoving = moving;
    onMotion?.(moving ? p : (phase === 'open' ? 1 : 0), phase, px);
  }
  /**
   * ばねが例外で外れたとき（web/motion.mjs の _fail）。動いている印を残すと、止めた処理（枝の線・目次）が次の開け閉めまで止まったままになる。
   * 止まった姿へ当て直し、それも投げるなら印を直に外して、止まった合図を出す
   */
  function failMotion() {
    try { paintMotion(); } catch (error) { console.error('右の欄の動きの片付けで例外が出ました', error); }
    if (!wasMoving) return;
    wasMoving = false;
    hostNode().classList.remove('file-preview-moving');
    clearMotion();
    announceSettled();
  }
  /**
   * 右の欄を作業のダイアログ（作業の一覧と詳細の右）へ載せる。載せる間は、開閉の印・幅の変数・動きをそのダイアログへ付け、
   * 会話の本体の列は動かさない。載せ替える前に欄を閉じる（開いたまま DOM を移すとページの iframe が読み直されるため。閉じる動きは待たない）。
   * 戻すときも同じ（unmount）。欄の部品は 1 つで、モーダルの専用の見た目は持たない
   */
  function mount(dialog, slot) {
    if (host === dialog) return;
    if (host) unmount();
    if (!panel.hidden || leaving) { close(false); finishLeave(); }
    host = dialog;
    slot.append(panel);
    layout(); paintMotion();
  }
  function unmount() {
    if (!host) return;
    if (!panel.hidden || leaving) { close(false); finishLeave(); }
    const was = host; host = null;
    for (const name of ['file-preview-open', 'file-preview-wide', 'file-preview-moving', 'file-preview-leaving']) was.classList.remove(name);
    was.style.removeProperty('--file-preview-width'); was.style.removeProperty('--file-preview-shown');
    panel.style.removeProperty('width'); panel.style.removeProperty('transform');
    document.body.append(panel);
    layout(); paintMotion();
  }
  /** 閉じる動きが終わった（または別の中身で開き直す）ときの片付け。閉じたときの後始末の残り */
  function finishLeave() {
    if (!leaving) return;
    leaving = null;
    if (shown.moving) { shown.stop(); place(0); }
    panel.classList.remove('fp-leaving'); panel.inert = false; hostNode().classList.remove('file-preview-leaving');
    if (panel.hidden) { leaveCustom(); disposePreviewContent(); content.replaceChildren(); file = null; setTreeOpen(false); }
    layout(); paintMotion();
  }
  function disposePdf() { renderTask?.cancel(); renderTask = null; pdfTask?.destroy().catch(() => {}); pdfTask = null; pdfDoc = null; }
  function disposePreviewContent() { previewContent?.dispose(); previewContent = null; previewKind = null; }
  function renderPreview(kind, mount, props) {
    if (previewKind !== kind) disposePreviewContent();
    if (previewContent) previewContent.update(props);
    else { previewContent = mount(content, props); previewKind = kind; }
  }
  /** 今のモードの設定。状態（custom・file）から毎回作り直す */
  function slots() {
    if (custom?.key === 'chrome-window') return chromeSlots({ label:custom.label, toolbar:custom.toolbar ?? [] });
    if (custom) return custom.footer || custom.head || custom.wide ? gitSlots({ label:custom.label, footer:custom.footer, head:custom.head, toolbar:custom.toolbar, wide:custom.wide }) : customSlots({ label:custom.label });
    return fileSlots({ file, osActions:osAllowed(null) });
  }
  /**
   * 枠に今のモードを当てる。extra は見出し・下の行・状態などの文言（渡さなければ今のまま）。
   * 部品の出し入れは必ずここを通す。モードを変える関数の中で hidden を書き足さない
   */
  function show({ body, ...text } = {}) {
    const browser = custom?.key === 'chrome-window';
    const slotsForView = slots();
    // 「会話で使う」は、開いた時の会話の入力欄があるときだけ出す
    if (slotsForView.footer?.includes('use') && !canUseHere(panel, context)) slotsForView.footer = slotsForView.footer.filter(id => id !== 'use');
    mountedPane.updateLayout(applySlots({ ...parts, content:browser ? browserContent : content }, { ...slotsForView, body }), { ...slotsForView, ...text });
    if (file) reveal.textContent = file.kind === 'directory' ? t('files.menu.revealFolder') : t('files.menu.revealFile');
  }
  const clearCurrent = () => document.querySelectorAll('.file-link[aria-current]').forEach(node => node.removeAttribute('aria-current'));
  function close(restore = true) {
    if (leaving) finishLeave();
    const animate = !panel.hidden && custom?.key === 'chrome-window' && motionOn();
    abort?.abort(); generation++; paintId++; disposePdf(); panel.hidden = true;
    hostNode().classList.remove('file-preview-open','file-preview-wide');
    clearCurrent();
    const was = custom;
    if (animate) {
      // 中身を残したまま閉じる向きへ動かし、止まってから片付ける（finishLeave）。開く途中なら、今の位置と速さから戻る
      leaving = was;
      if (!shown.moving) place(1);
      panel.classList.add('fp-leaving'); panel.inert = true; hostNode().classList.add('file-preview-leaving');
      layout();
      shown.to(0, { onEnd:finishLeave }); paintMotion();
    } else {
      leaveCustom();
      disposePreviewContent(); content.replaceChildren(); file = null; setTreeOpen(false); layout();
    }
    was?.onClose?.();
    if (restore && opener?.isConnected) opener.focus({ preventScroll:true });
    onPanelState?.(panel.hidden ? null : custom ? { kind: 'custom', key: custom.key, sessionId: context.sessionId ?? null } : reference ? { kind: 'file', ref: { ...reference }, base: context.base, sessionId: context.sessionId ?? null } : null);
  }
  function stateMessage(title, description) {
    renderPreview('state', mountPreviewState, { title, description });
  }
  async function request(raw, base, signal = abort?.signal, resource = false) {
    const params = new URLSearchParams({ path:raw, ...(context.sessionId ? { sessionId:context.sessionId } : {}), ...(context.at ? { at:context.at } : {}), ...(base ? { base } : {}), ...(resource ? { resource:'1' } : {}) });
    const response = await fetchForSession(context.sessionId, `/file-preview?${params}`, { signal, credentials:'same-origin' }, { wake:true });
    if (response.status === 401) throw new Error(t('filePreview.error.auth'));
    const data = await response.json();
    if (!response.ok) { const error = new Error(data.error?.message || t('filePreview.error.load')); error.path = data.path; throw error; }
    return data;
  }
  async function load() {
    abort?.abort(); abort = new AbortController(); const current = ++generation; paintId++; disposePdf();
    file = null; source = false; pdfPage = 1; pdfZoom = 1;
    use.disabled = true;
    show({ note:'', status:t('filePreview.loading'), statusTitle:'' }); stateMessage(t('filePreview.loading'));
    try {
      const data = await request(reference.path + (reference.line ? `:${reference.line}` : ''), context.base);
      if (current !== generation || panel.hidden) return;
      file = data; fullPath.value = data.path;
      use.disabled = false; save.href = fileDownloadUrl(data.path, context.sessionId);
      const directory = data.kind === 'directory';
      show({ title:data.name, subtitle:subtitleFor(data.path, data.cwd),
        status: directory ? t('filePreview.status.directory', { count: (data.items || []).length })
          : t('filePreview.status.fetched', { kind: KIND[data.kind] || data.kind, time: fmt.time(data.fetchedAt) }),
        statusTitle: directory ? t('filePreview.status.folderTitle', { date: fmt.dateTime(data.modifiedAt) })
          : t('filePreview.status.fileTitle', { date: fmt.dateTime(data.modifiedAt) }) });
      source = (!!reference.line || reference.source === true) && typeof data.text === 'string';
      if (data.tree) {
        // 開閉（tree の opened）は差し替えても保つ。読んだ中身は同じ会話・同じ根の間だけ引き継ぐ
        const key = `${context.sessionId ?? ''}\n${data.tree[0]?.id ?? ''}`;
        if (key === treeKey) keepLoaded(data.tree);
        treeKey = key;
        tree.setNodes(data.tree);
        revealCurrent();
      }
      await paint();
    } catch (error) {
      if (current !== generation || error.name === 'AbortError' || panel.hidden) return;
      if (error.path) fullPath.value = error.path;
      tree.select(null, false);   // 開けなかったファイルの代わりに前のファイルが選ばれたまま残らない
      show({ status:t('filePreview.status.failed') }); stateMessage(t('filePreview.error.open'), error.message);
    }
  }
  /**
   * PDF の読み方。/file-preview は PDF の中身を返さない（情報だけ）。ホストの /local-file から範囲（Range）で、要るページの分だけ読む
   * （ほかのホストの会話はその口から。fetchForSession）。版の印（ETag）を If-Range に付け、途中でファイルが変わったら（206 でない）読むのをやめる。
   * 範囲で返さないホスト（全体の 200）は、返った全体をそのまま渡す
   */
  async function pdfSource(pdf, snapshot) {
    const url = `/local-file?${new URLSearchParams({ path:snapshot.path, ...(context.sessionId ? { sessionId:context.sessionId } : {}) })}`;
    const signal = abort.signal;
    let etag = null;
    const read = async (begin, end) => {
      const headers = { range:`bytes=${begin}-${end - 1}`, ...(etag ? { 'if-range':etag } : {}) };
      return fetchForSession(context.sessionId, url, { headers, signal, credentials:'same-origin' }, { wake:true });
    };
    const first = await read(0, Math.min(snapshot.size, PDF_CHUNK));
    if (!first.ok) throw new Error(t('filePreview.error.load'));
    const initial = new Uint8Array(await first.arrayBuffer());
    if (first.status !== 206 || initial.length >= snapshot.size) return { data:initial };
    etag = first.headers.get('etag');
    const range = new pdf.PDFDataRangeTransport(snapshot.size, initial);
    let fail;
    range.failed = new Promise(resolve => { fail = resolve; });
    range.requestDataRange = (begin, end) => {
      read(begin, end).then(async response => {
        if (response.status !== 206) throw new Error('range');
        range.onDataRange(begin, new Uint8Array(await response.arrayBuffer()));
      }).catch(fail);
    };
    return { range, rangeChunkSize:PDF_CHUNK, disableAutoFetch:true, disableStream:true };
  }
  /** 「原文」の中身 */
  async function paintPdf(ticket, mount) {
    const current = generation;
    if (!pdfDoc) {
      const assetRoot = import.meta.url.includes('/generated/assets/') ? '../../' : './';
      const assets = new URL(`${assetRoot}vendor/pdfjs/`, import.meta.url);
      const pdfModule = new URL('build/pdf.mjs', assets).href;
      const pdf = await import(/* @vite-ignore */ pdfModule);
      if (ticket !== paintId || current !== generation) return;
      pdf.GlobalWorkerOptions.workerSrc = new URL('build/pdf.worker.mjs', assets).href;
      const source = await pdfSource(pdf, file);
      if (ticket !== paintId || current !== generation) return;
      const task = pdf.getDocument({ ...source, isEvalSupported:false,
        cMapUrl:new URL('cmaps/', assets).href, cMapPacked:true,
        standardFontDataUrl:new URL('standard_fonts/', assets).href, wasmUrl:new URL('wasm/', assets).href });
      pdfTask = task;
      source.range?.failed.then(() => { if (pdfTask === task) void task.destroy(); });
      const doc = await task.promise;
      if (ticket !== paintId || current !== generation) { await task.destroy(); return; }
      pdfDoc = doc;
    }
    if (ticket !== paintId || current !== generation) return;
    let canvas;
    const props = {
      page: pdfPage, pages: pdfDoc.numPages, name: file.name, translate: t,
      canvasRef: node => { canvas = node; },
      onPage: offset => { pdfPage += offset; paint(); },
      onZoom: offset => { pdfZoom = Math.min(3, Math.max(0.5, pdfZoom + offset)); paint(); },
    };
    renderPreview('pdf', mount, props);
    const page = await pdfDoc.getPage(pdfPage);
    if (ticket !== paintId || current !== generation) return;
    const fit = Math.max(200, content.clientWidth - 40) / page.getViewport({scale:1}).width;
    const viewport = page.getViewport({scale:fit * pdfZoom});
    const pixelRatio = Math.min(devicePixelRatio || 1, 2, 4096 / Math.max(viewport.width, viewport.height));
    canvas.width = Math.floor(viewport.width * pixelRatio); canvas.height = Math.floor(viewport.height * pixelRatio);
    canvas.style.width = `${viewport.width}px`; canvas.style.height = `${viewport.height}px`;
    renderTask = page.render({canvasContext:canvas.getContext('2d'), viewport, transform:[pixelRatio,0,0,pixelRatio,0,0]});
    await renderTask.promise;
    if (ticket !== paintId || current !== generation) return;
    const text = await page.getTextContent();
    if (ticket !== paintId || current !== generation) return;
    renderPreview('pdf', mount, { ...props, text: text.items.map(item => item.str).join(' ') });
  }
  const setPressed = () => {
    rendered.setAttribute('aria-pressed', String(!source));
    original.setAttribute('aria-pressed', String(source));
  };
  async function paint() {
    if (!file) return;
    renderTask?.cancel(); const ticket = ++paintId;
    setPressed();
    mountedPane.updateText({ note:'' }); content.scrollTop = 0;
    const snapshot = file, signal = abort.signal;
    let resources = 0, resourceBytes = 0;
    const loadAsset = async (raw, base) => {
      if (++resources > 24 || !fileReference(raw)) throw new Error('resource');
      const asset = await request(raw, base || snapshot.path, signal, true); resourceBytes += asset.size;
      if (resourceBytes > 8 * 1024 * 1024) throw new Error('resource');
      return asset;
    };
    try {
      const legacyEntry = './generated/react.mjs';
      const { mountFilePreviewContent, mountPdfPreview } = await (loadContentViews?.() ?? import(/* @vite-ignore */ legacyEntry));
      if (ticket !== paintId || signal.aborted) return;
      if (!source && snapshot.kind === 'pdf') { await paintPdf(ticket, mountPdfPreview); return; }
      // 画像（SVG 以外）は /file-preview が中身を返さない。<img> がホストの /local-file から直に読む（ほかのホストの会話はその口から取った blob の URL）
      if (snapshot.kind === 'image' && snapshot.data === undefined && snapshot.url === undefined) {
        const url = `/local-file?${new URLSearchParams({ path:snapshot.path, ...(context.sessionId ? { sessionId:context.sessionId } : {}) })}`;
        const scope = { sessionId:context.sessionId ?? null };
        snapshot.url = hostMediaTarget(url, scope) ? await resolveHostMediaSrc(url, scope) : url;
        if (ticket !== paintId || signal.aborted) return;
      }
      const previewNote = browserEmbedded && snapshot.kind === 'html' ? unavailablePreview() : '';
      const props = {
        file: snapshot, source, line: reference?.line ?? null, translate: t,
        renderMarkdown: markdownContent, parseTable, formatSize, loadAsset,
        onOpen: (item, element) => activate({ path: item.path }, element, snapshot.path),
        onMenu: (item, x, y, element) => menu(x, y, { path: item.path, kind: item.kind === 'directory' ? 'directory' : 'file',
          cwd: snapshot.cwd, sessionId: context.sessionId, base: snapshot.path, element }),
        onNote: text => queueMicrotask(() => {
          if (ticket === paintId && !signal.aborted) mountedPane.updateText({ note:[text, previewNote].filter(Boolean).join(' ') });
        }),
      };
      renderPreview('file', mountFilePreviewContent, props);
    } catch (error) {
      if (ticket !== paintId || error.name === 'AbortError' || error.name === 'RenderingCancelledException') return;
      stateMessage(t('filePreview.error.preview'), file.kind === 'pdf' ? t('filePreview.error.pdfHint') : t('filePreview.error.previewHint'));
    }
  }
  /** ファイルへ切り替えるとき、ファイル以外の中身の印を外す（部品の出し入れは show() が決める） */
  function leaveCustom() {
    if (!custom) return;
    const was = custom; custom = null;
    delete panel.dataset.panel; content.tabIndex = 0;
    if (was.opener?.isConnected) was.opener.setAttribute('aria-expanded', 'false');
  }
  /**
   * ファイル以外の中身を同じパネルに出す（会話の右パネル「この会話のコンテキスト」）。
   * 幅・Esc・狭い画面の全面表示はファイルと共有する。出す部品は customSlots（見出しと本文と閉じるだけ）
   */
  function openPanel({ key, title, subtitle = '', body, label, element, onClose, width = 0, footer = null, head = null, toolbar = null, wide = false, status: statusText, reloadGit }) {
    // 閉じる動きの途中に同じ中身を開き直したら、今の位置から開く向きへ戻す。別の中身なら先に片付ける
    const resume = !!leaving && leaving.key === key;
    if (leaving && !resume) finishLeave();
    if (resume) { leaving = null; panel.classList.remove('fp-leaving'); panel.inert = false; hostNode().classList.remove('file-preview-leaving'); }
    const wasShown = !panel.hidden;
    const previous = custom;
    abort?.abort(); generation++; paintId++; disposePdf(); disposePreviewContent();
    if (previous && previous.key !== key && !resume) { leaveCustom(); previous.onClose?.(); }
    opener = element ?? null; file = null; reference = null;
    // 下の行のボタン（git の「再読み込み」「会話で使う」など）。枠の部品の表（parts.buttons）へ名前を付けて足し、モードの設定が並べる
    const footerIds = (footer ?? []).map((f, i) => { parts.buttons[`custom${i}`] = button(f.label, f.onClick); return `custom${i}`; });
    // 頭の右のアイコンの列（head: [{ icon, label, onClick }]）と、道具の列に置く要素（toolbar: [Node]）。git パネルが使う
    const headIds = (head ?? []).map((h, i) => { parts.buttons[`customHead${i}`] = h.node ?? iconButton(h.icon, h.label, h.onClick); return `customHead${i}`; });
    if (reloadGit) headIds.unshift('reloadGit');
    const toolIds = (toolbar ?? []).map((node, i) => { parts.buttons[`customTool${i}`] = node; return `customTool${i}`; });
    custom = { key, label, onClose, opener: element ?? null, width, footer: footerIds.length ? footerIds : null, head: headIds.length ? headIds : null, toolbar: toolIds.length ? toolIds : null, wide, reloadGit };
    context = getContext(element);
    panel.hidden = false; panel.dataset.panel = key; hostNode().classList.add('file-preview-open');
    hostNode().classList.remove('file-preview-wide');
    content.setAttribute('aria-label', label); content.tabIndex = -1; content.scrollTop = 0;
    show({ title, subtitle, note:'', reloadTitle:'', body, ...(statusText !== undefined ? { status:statusText, statusTitle:'' } : {}) });
    clearCurrent();
    if (element) element.setAttribute('aria-expanded', 'true');
    // パネルの中（ブラウザーのタブの列）から切り替えたときは、押したタブのフォーカスを奪わない
    layout(); if (!panel.contains(panel.ownerDocument?.activeElement ?? document.activeElement)) panel.focus({ preventScroll:true });
    if (key === 'chrome-window' && !wasShown) {
      if (motionOn()) { if (!resume) place(0); shown.to(1); paintMotion(); }
      else { place(1); paintMotion(); }
    }
    onPanelState?.({ kind: 'custom', key, sessionId: context.sessionId ?? null });
  }
  /** 開いている自前の中身を差し替える（スクロール位置は保つ）。別の中身・閉じているときは何もしない */
  function updatePanel(key, { title, subtitle, body, status: statusText, reloadTitle } = {}) {
    if (panel.hidden || custom?.key !== key) return false;
    const target = key === 'chrome-window' ? browserContent : content;
    const top = target.scrollTop;
    mountedPane.updateText({ title, subtitle, status:statusText, reloadTitle });
    setPanelBody(target, body);
    target.scrollTop = top;
    return true;
  }
  function open(ref, element, base, sessionId = null) {
    finishLeave();
    const previous = custom;
    leaveCustom();
    previous?.onClose?.();
    if (!base) opener = element;
    reference = ref; file = null; context = { ...contextAt(element), ...(sessionId ? { sessionId } : {}), base:base || undefined };
    panel.hidden = false; hostNode().classList.add('file-preview-open');
    save.download = '';
    content.setAttribute('aria-label', t('filePreview.contents'));
    fullPath.value = ref.path;
    locationOn = false; setShownOnChange(location, false, { kind: 'fast' }); locationButton.setAttribute('aria-expanded','false');
    show({ title:ref.path.split(/[\\/]/).at(-1), subtitle:ref.path, note:'' });
    clearCurrent();
    // 印を付けるのはリンクだけ（画像や ⋯ から開いたときは、その横のリンクに付けない）
    if (element?.tagName === 'A') { element.classList.add('file-link'); element.setAttribute('aria-current','true'); }
    layout(); panel.focus({preventScroll:true}); load();
    onPanelState?.({ kind: 'file', ref: { ...reference }, base: context.base, sessionId: context.sessionId ?? null });
  }
  // ---- ファイルの操作。メニューの中身は web/file-actions.mjs
  /** サーバーへ渡す場所の手がかり。相対パスは発言の時刻（at）かプレビュー中の文書（base）で解く */
  /** 「会話で使う」を出すか。作業のダイアログの中（子の会話・その右の欄）は、受ける入力欄（子の会話の入力欄）が出ているときだけ（canUse が答える）。
   *  ほかのダイアログの中には入力欄が無いので出さない */
  const canUseHere = (element, origin) => {
    if (!useFile) return false;
    const at = insidePanel(element) ? undefined : element;   // パネルの中の要素は、要素を持たない操作と同じに判定する
    return canUse?.(at, origin) ?? (!at?.closest?.('#workBody') && !(host && host === at?.closest?.('dialog')));
  };
  const whereFrom = target => {
    const ctx = (target.element ? contextAt(target.element) : unifiedEnabled() ? getContext(null) : context) ?? {};
    const sessionId = target.sessionId ?? ctx.sessionId;
    const hostId = target.hostId ?? ctx.hostId;
    const commentScope = target.commentScope ?? ctx.commentScope;
    return { path:target.path, ...(sessionId ? { sessionId } : {}), ...(hostId ? { hostId } : {}), ...(commentScope ? { commentScope } : {}), ...(ctx.at ? { at:ctx.at } : {}), ...(target.base ? { base:target.base } : {}) };
  };
  const failed = error => notify(fileActionErrorMessage(error));
  /**
   * ファイルを開く入口（リンク・パスのチップ・ツリー・ファイルのカード・添付・コンテキストの「開く」）。
   * PC 版で窓を開けるときはプレビューの窓（ピンの無い窓）で開く。開けない（ブラウザー版・電話の幅・窓が断った）ときは
   * 今までどおり Pleiad のページ（右パネル）で開く（ページの口がまだ無ければ右パネル）。
   * options.panel: 右パネルで開くと決まっている入口（「右パネルで開く」）は窓を使わない。
   * options.windowOnly: 窓で開けなければ false を返すだけにする（呼び手がモーダルへ戻す。画像のライトボックス）。
   * 返り値は窓で開いたら true、そうでなければ false か undefined（既存の呼び手は見ない）。
   */
  async function activate(ref, element, base, sessionId, options = {}) {
    sessionId ??= insidePanel(element) ? context.sessionId : undefined;
    const moves = conversationMoves;
    if (!unified) {
      const loading = ensureBrowser?.(element);
      if (loading) {
        const ready = await loading.catch(failed);
        if (!ready || signal.aborted || moves !== conversationMoves) return false;
        return activate(ref, element, base, sessionId, options);
      }
    }
    // 会話を渡されない呼び出し（リンクの押下）は、要素の会話で決める（作業のダイアログの子は、親とホストが違うことがある）
    const owner = sessionId ?? contextAt(element)?.sessionId;
    // 簡易表示（右パネル）。窓でしか開けない会話から戻るときは、作業のダイアログの中ならそのダイアログの右の欄に出す
    const openSimple = () => {
      if (pageWindowAllowed(unified?.caps?.(owner)) && !unifiedEnabled(owner)) unified.mountPane?.(owner, element);
      return open(ref, element, base, sessionId);
    };
    if (unifiedEnabled(owner) || (!options.panel && windowEnabled(owner))) {
      const where = whereFrom({ path:ref.path, element, base, sessionId, commentScope:options.commentScope });
      // ページの口が答えずに false へ落ちたとき（会話の口がまだ無い・窓が断った）は、何も起きない押下にせず右パネルへ戻す。
      // 失敗（ファイルが無いなど）は openPage の拒否で分かるので、お知らせを出して二重には開かない
      const openPageOrPanel = async input => {
        const opened = await openPage(ref, input, element).catch(error => { failed(error); return null; });
        // 開く途中に人が別の会話へ移ったときの false は、開くのをやめた印。前の会話のファイルを今の会話の右パネルへ開かない
        if (opened === false && moves === conversationMoves) return open(ref, element, base, sessionId);
        return false;
      };
      if (!options.panel && windowEnabled(owner)) {
        const opened = await openPage(ref, where, element, { window:{ pinned:false } }).catch(() => false);
        if (opened) return true;
        if (options.windowOnly || moves !== conversationMoves) return false;
        if (!unifiedEnabled(owner)) return openSimple();
        // 窓が断った: 今までの開き方（右パネルのタブ。それも開けなければ右パネル）へ戻す
        return openPageOrPanel(whereFrom({ path:ref.path, element, base, sessionId, commentScope:options.commentScope }));
      }
      if (options.windowOnly) return false;
      return openPageOrPanel(where);
    }
    if (options.windowOnly) return false;
    return openSimple();
  }
  /**
   * 右の欄の ⋮ とタブの右クリックに足すファイルの操作（Pleiad のファイル・フォルダーのページ。web/browser-unify.mjs）。
   * 保存した版（kind:'viz'）は可視化のメニュー。可視化から開いた元の HTML のタブには「会話に保存した版を開く」を足す
   */
  function tabMenu(tab) {
    if (tab?.page?.kind === 'viz') return vizMenuItems(vizTargetOf(tab), { variant:'saved' });
    if (!tab?.page?.path) return [];
    const where = rememberedFile(tab.page.path) ?? tab.page;
    const target = { ...where, sessionId:tab.sessionId ?? where.sessionId, element:tab.element };
    const facts = menuFactsOf(where);
    const items = fileMenuItems({ ...where, kind:facts.kind }, { osActions:osAllowed(target), defaultAppAllowed:facts.defaultAppAllowed,
      canUse:canUseHere(tab.element, whereFrom(target)), run:action => run(action, target) });
    const viz = savedVizOf(tab);
    if (viz) {
      const target = { path:viz.path, sessionId:tab.sessionId, element:tab.element,
        viz:{ hash:viz.hash, entry:viz.entry, title:viz.title || tab.page.title || tab.title } };
      const saved = vizItem(t('tabs:display.openSaved'), 'vizSaved', historyIcon, target);
      const sepAt = items.findIndex(item => item.sep);
      if (sepAt >= 0) items.splice(sepAt + 1, 0, saved, { sep:true });
      else items.push({ sep:true }, saved);
    }
    return items;
  }
  const menuFailed = (target, error) => (target.menuError ?? notify)(fileActionErrorMessage(error));
  async function osAction(command, target) {
    if (!fileOperations) return;
    if (!osAllowed(target) && pageWindowAllowed(unified?.caps?.(whereFrom(target).sessionId))) return target.menuError?.(t('server:files.remoteOnly'));
    try { await fileOperations.open(command, whereFrom(target)); }
    catch (error) { menuFailed(target, error); }
  }
  /** 完全なパスと作業ディレクトリ。分かっていればそのまま、相対なら発言の時点の作業ディレクトリでサーバーが解く */
  async function resolve(target) {
    if (/^(?:[a-z]:[\\/]|\/)/i.test(target.path) && target.cwd) return { path:target.path, cwd:target.cwd };
    if (target.resolvePromise) return target.resolvePromise;
    return resolveRemote(whereFrom(target));
  }
  const copy = copyPathText;
  // サーバーの実体パスを待てたかで写す字が変わらないよう、ドライブ文字のパスは Windows の区切りへ揃える
  const copyPathValue = path => /^[a-z]:[\\/]/i.test(path) ? String(path).replaceAll('/', '\\') : path;
  /** OS を開く操作は、人がクリックしたうちのものだけ通す。返事を待つと期限が切れるので、待つ前に確かめる。
   * 別窓の選択は PreviewWindow がクリックを確認し、createWindowPage が窓と項目を照合済み */
  const clicked = (action, target) => typeof target.windowMenu === 'function' || !unifiedEnabled(target?.sessionId) ||
    !['reveal', 'external', 'default'].includes(action) || globalThis.navigator?.userActivation?.isActive === true;
  async function run(action, target, { checked = false } = {}) {
    try {
      if (!checked && !clicked(action, target)) return;
      if (action === 'external') return osAction('openPath', target);
      if (action === 'default') return osAction('openDefault', target);
      if (action === 'panel') return open({ path:target.path, line:target.line ?? null }, target.element, target.base, target.sessionId);
      if (action === 'reveal') return osAction('revealPath', target);
      if (action === 'copy') return copy(copyPathValue(/^(?:[a-z]:[\\/]|\/)/i.test(target.path) ? target.path : (await resolve(target)).path));
      if (action === 'copyRelative') {
        // 書かれたとおりの相対パスは、そのまま発言の時点の作業ディレクトリからの相対
        if (!/^(?:[a-z]:[\\/]|\/)/i.test(target.path) && !target.base) return copy(target.path.replace(/^\.[\\/]/, ''), true);
        const where = await resolve(target);
        const rel = relativeTo(where.path, where.cwd);
        return rel ? copy(rel, true) : notify(t('files.noRelative'));
      }
      const where = /^(?:[a-z]:[\\/]|\/)/i.test(target.path) ? { path:target.path } : await resolve(target);
      const name = where.path.split(/[\\/]/).at(-1);
      if (action === 'save') return saveFile(fileDownloadUrl(where.path, whereFrom(target).sessionId), name, whereFrom(target).sessionId);
      if (action === 'use') {
        const origin = whereFrom(target);
        if (!canUseHere(target.element, origin)) return;
        useFile({ path:where.path, name, mime:'' }, target.element, origin);
      }
    } catch (error) { failed(error); }
  }
  // ---- 可視化（会話に保存した版と元の HTML） ----
  const VIZ_NOT_FOUND = new Set(['not-found', 'ENOENT', 'ENOTDIR', 'NOT_FOUND']);
  /** 束の印（64 hex）だけが保存した版を開ける。無ければ保存版の入口・開く操作は出さない */
  const VIZ_HASH = /^[0-9a-f]{64}$/;
  /** 可視化を開く。既定（auto）は元の HTML。消えた（missing）と分かっているものは保存した版へ進んで切り替えの知らせを出す。元の記録が無いもの・明示の保存版は知らせずそのまま開く（正常） */
  function openVisualization(detail, mode = 'auto') {
    const hash = detail.hash ?? detail.vizHash ?? detail.bundle?.hash;
    // 束の印も元のパスも無いものは、呼び手が中身から srcdoc のパネルを開く（従来の出し方）
    if (!VIZ_HASH.test(hash ?? '') && !detail.path) return false;
    const sessionId = detail.sessionId ?? getContext(detail.element)?.sessionId;
    if (!sessionId || !unified?.connected?.(sessionId) || (!unified.openTab && typeof unified.openWindow !== 'function')) return false;
    // 埋め込めないホストの会話で窓も使えない（ブラウザー版・電話の幅）: 呼び手が会話に残っている中身から出す
    if (!unifiedEnabled(sessionId) && !windowEnabled(sessionId)) return false;
    void openVizTab(detail, mode, sessionId).catch(failed);
    return true;
  }
  async function openVizTab(detail, mode, sessionId) {
    const hash = detail.hash ?? detail.vizHash ?? detail.bundle?.hash, entry = detail.entry ?? detail.bundle?.entry, title = detail.title ?? '';
    const tabs = unified.tabs?.(sessionId) ?? unified.tabsOf?.(sessionId) ?? [];
    // PC 版で窓を開けるときは、可視化もプレビューの窓で開く。開けなかったら今までの右パネルのタブへ戻す（埋め込めないホストの会話では、理由を出す）
    const embed = unifiedEnabled(sessionId);
    const openWindowTab = request => windowEnabled(sessionId)
      ? unified.openWindow(request, { pinned:false }).catch(() => false) : Promise.resolve(false);
    const openSaved = async () => {
      if (!VIZ_HASH.test(hash ?? '')) return;
      if (await openWindowTab({ sessionId, kind:'viz', vizHash:hash, entry, title, path:detail.path ?? '' })) return;
      if (!embed) { notify(t('tabs:strip.remotePagesUnavailable')); return; }
      const existing = tabs.find(tab => tab.local && tab.page?.kind === 'viz' && tab.page?.vizHash === hash && tab.page?.entry === entry);
      if (existing) { await unified.focusTab?.(existing, sessionId); unified.flashTab?.(existing, sessionId); return; }
      await unified.openTab({ sessionId, kind:'viz', vizHash:hash, entry, title, path:detail.path ?? '' });
    };
    if (mode === 'saved' || !detail.path) { await openSaved(); return; }
    // 消えていると分かっているものは保存版へ進んで、モックと同じ切り替えの知らせを出す（元パス不明・明示の保存版は静かに開く）
    if (detail.missing === true) { notify(t('files.vizFallback')); await openSaved(); return; }
    const openTab = async () => {
      if (!embed) { unified.mountPane?.(sessionId, detail.element); open({ path:detail.path, line:null }, detail.element, undefined, sessionId); return; }
      const existing = tabs.find(tab => tab.local && tab.page?.kind !== 'viz' && tab.page?.path && samePath(tab.page.path, detail.path));
      // 使い回すタブにも今回の可視化の記録を付ける（普通に開いたタブ・同じパスの別の束から開いたタブ。別ファイルへ移ったタブは同じパスではないのでここに来ない）
      if (existing) { unified.markViz?.(existing, { hash, entry, title, path:detail.path }); await unified.focusTab?.(existing, sessionId); unified.flashTab?.(existing, sessionId); return; }
      // 元の HTML のタブの題はファイル名（可視化の題は固定の記録 request.viz.title へ別に持つ。文書の <title> の更新は従来どおり）
      await unified.openTab({ sessionId, kind:'file', path:detail.path, viz:{ hash, entry, title, path:detail.path }, title:String(detail.path).split(/[\\/]/).at(-1) || title });
    };
    const titleOf = String(detail.path).split(/[\\/]/).at(-1) || title;
    if (windowEnabled(sessionId)) {
      try {
        if (await unified.openWindow({ sessionId, kind:'file', path:detail.path, viz:{ hash, entry, title, path:detail.path }, title:titleOf }, { pinned:false })) return;
      } catch (error) {
        const code = error?.code ?? error?.message;
        if (mode === 'original') { VIZ_NOT_FOUND.has(code) ? notify(t('files.vizNotFound')) : failed(error); return; }
        // 消失（not-found/ENOENT）以外の失敗は「元のファイルが無い」とは言わず、従来の開けない表現で出す
        if (!VIZ_NOT_FOUND.has(code)) { failed(error); return; }
        notify(t('files.vizFallback'));
        await openSaved();
        return;
      }
    }
    try { await openTab(); }
    catch (error) {
      const code = error?.code ?? error?.message;
      if (mode === 'original') { VIZ_NOT_FOUND.has(code) ? notify(t('files.vizNotFound')) : failed(error); return; }
      if (!VIZ_NOT_FOUND.has(code)) { failed(error); return; }
      notify(t('files.vizFallback'));
      await openSaved();
    }
  }
  const vizItem = (label, action, icon, target) => ({ label, icon, onClick:() => runViz(action, target) });
  /** 可視化のメニュー。row: 新しいタブの行の ⋯ / card: 会話のカードの ⋯ / saved: 保存版のタブの ⋮。OS の操作は元のパスの記録があるものに出す（消えたものは押すと「元のファイルが見つかりません」。記録自体が無いもの・remote には出さない） */
  function vizMenuItems(target, { osActions: allowed = osAllowed(target), variant = 'row' } = {}) {
    const hasPath = typeof target.path === 'string' && target.path.length > 0;
    const hasHash = VIZ_HASH.test(target.viz?.hash ?? '');
    // HTML の保存は中身（withContent）を優先し、中身の無い経路は束（api/viz）から
    const canSave = hasHash || typeof target.withContent === 'function';
    // 元パスの記録があれば OS の操作は残す（押すと「元のファイルが見つかりません」）。無いものだけ出さない。remote（allowed=false）は出さない
    const osOk = allowed && hasPath;
    const groups = [];
    if (variant === 'saved') {
      if (hasPath) groups.push([vizItem(t('tabs:display.openOriginal'), 'vizOriginal', fileIcon, target)]);
      groups.push([canSave && vizItem(t('timeline.present.download'), 'vizSave', downloadIcon, target),
        vizItem(t('tabs:display.copyTitle'), 'copyTitle', copyIcon, target)].filter(Boolean));
    } else if (variant === 'card') {
      const local = [osOk && vizItem(t('files.menu.revealFile'), 'reveal', folderIcon, target),
        osOk && vizItem(t('browser.openExternal'), 'external', openInBrowserIcon, target),
        hasHash && vizItem(t('tabs:display.openSaved'), 'vizSaved', historyIcon, target)].filter(Boolean);
      const tail = [hasPath && vizItem(t('files.menu.copyPath'), 'copy', copyIcon, target),
        canSave && vizItem(t('timeline.present.download'), 'vizSave', downloadIcon, target)].filter(Boolean);
      groups.push(...(local.length ? [local] : []), ...(tail.length ? [tail] : []));
    } else {
      const local = osOk ? [vizItem(t('files.menu.revealFile'), 'reveal', folderIcon, target),
        vizItem(t('browser.openExternal'), 'external', openInBrowserIcon, target)] : [];
      const tail = [hasPath && vizItem(t('files.menu.copyPath'), 'copy', copyIcon, target),
        ((target.missing === true || !hasPath) && canSave) && vizItem(t('timeline.present.download'), 'vizSave', downloadIcon, target)].filter(Boolean);
      groups.push(...(local.length ? [local] : []),
        ...(hasHash ? [[vizItem(t('tabs:display.openSaved'), 'vizSaved', historyIcon, target)]] : []), ...(tail.length ? [tail] : []));
    }
    return groups.flatMap((group, i) => i ? [{ sep:true }, ...group] : group);
  }
  /** 可視化の OS 操作を選んだ時点の消失。メニューの表示は待たせず、ここでは進行中の解決の終わりを見る */
  async function vizMissing(target) {
    if (target.missing === true || !target.path) return target.missing === true;
    const origin = whereFrom(target);
    const key = originKey(origin);
    const missingError = error => VIZ_NOT_FOUND.has(error?.code ?? error?.message);
    const useWhere = where => {
      if (!where?.path) return false;
      delete target.missing;
      Object.assign(target, where);
      return false;
    };
    // 聞き直しが進んでいるときは、古い答えではなくその終わりを見る
    const pending = resolvingFiles.get(key);
    if (pending) {
      try { return useWhere(await pending); }
      catch (error) {
        if (!missingError(error)) return false;
        target.missing = true;
        return true;
      }
    }
    const cached = resolvedOrigin(origin);
    if (cached?.where?.path) return useWhere(cached.where);
    if (cached?.error && missingError(cached.error)) {
      target.missing = true;
      return true;
    }
    try {
      return useWhere(await resolveRemote(origin));
    } catch (error) {
      if (!missingError(error)) return false;
      target.missing = true;
      return true;
    }
  }
  async function runViz(action, target) {
    const viz = target.viz ?? {};
    const sessionId = target.sessionId ?? getContext(target.element)?.sessionId;
    if (action === 'vizSaved') return openVisualization({ sessionId, path:target.path, hash:viz.hash, entry:viz.entry, title:viz.title ?? target.title, element:target.element }, 'saved');
    if (action === 'vizOriginal') return openVisualization({ sessionId, path:target.path, hash:viz.hash, entry:viz.entry, title:viz.title ?? target.title, element:target.element }, 'original');
    if (action === 'vizSave') {
      try {
        // カードの保存は中身（content）からの従来の道を優先する（束の印があっても。記録の上限・束の欠損・無駄な通信を避ける）。
        // api/viz は中身を手元に持たない経路（新しいタブの行・保存版のタブ）だけが使う
        if (typeof target.withContent === 'function') {
          target.withContent(content => downloadVisualization({ path:target.path, title:viz.title ?? target.title, content }));
          return;
        }
        if (!VIZ_HASH.test(viz.hash ?? '')) return;
        const query = new URLSearchParams({ hash:viz.hash ?? '', entry:viz.entry ?? '' });
        const res = await fetchForSession(sessionId, `/_pleiad/s/${encodeURIComponent(sessionId)}/api/viz?${query}`, { credentials:'same-origin', cache:'no-store' });
        if (!res.ok) throw Object.assign(new Error('read-failed'), { code:'read-failed' });
        const content = await res.text();
        downloadVisualization({ path:target.path, title:viz.title ?? target.title, content });
      } catch (error) { failed(error); }
      return;
    }
    if (action === 'copyTitle') {
      try { await panel.ownerDocument.defaultView.navigator.clipboard.writeText(viz.title ?? target.title ?? ''); notify(t('timeline.code.copied')); }
      catch { notify(t('timeline.code.copyFailed')); }
      return;
    }
    // 元のファイルが消えているものの OS の操作・読み出しは「元のファイルが見つかりません」にする（パスのコピーは残す）
    if (!clicked(action, target)) return;
    if (['reveal', 'external', 'default', 'save', 'use'].includes(action) && await vizMissing(target)) { notify(t('files.vizNotFound')); return; }
    return run(action, target, { checked:true });
  }
  /** 開いているタブ（kind:'viz' は保存した版）からメニューの対象へ */
  const vizTargetOf = tab => ({ path:tab.page?.path, sessionId:tab.sessionId, element:tab.element,
    viz:{ hash:tab.page?.vizHash, entry:tab.page?.entry, title:tab.page?.title ?? tab.title } });
  /**
   * ファイルの操作メニューを開く。target は { path, kind?, line?, element?, base?, cwd?, current?, viz?, missing?, variant? }。
   * current（右パネルに出ているファイル）は「右パネルで開く」を出さない。
   * viz のある対象は可視化のメニュー（元のパスが無くても開ける。パスが消えていても保存版の操作は出す。消失以外の失敗は通常の知らせ）
   */
  async function menu(x, y, target) {
    const present = target?.windowMenu ?? showMenu;
    if (!present || !fileOperations || (!target?.path && !target?.viz)) return;
    try {
      const title = target.path ?? target.viz?.title;
      const origin = target.path ? whereFrom(target) : null;
      const facts = origin ? menuFactsOf(target, origin) : { answer:null };
      const actionTarget = { ...target };
      if (facts.answer?.where?.path) {
        delete actionTarget.missing;
        Object.assign(actionTarget, facts.answer.where);
      }
      if (target.missing === true || (facts.answer?.error && VIZ_NOT_FOUND.has(facts.answer.error?.code ?? facts.answer.error?.message))) actionTarget.missing = true;
      if (target.viz) present(x, y, vizMenuItems(actionTarget, { variant:target.variant ?? 'row' }), title);
      else present(x, y, fileMenuItems({ ...actionTarget, kind:facts.kind }, { osActions:osAllowed(target),
        defaultAppAllowed:facts.defaultAppAllowed, canUse:canUseHere(target.element, origin), run:action => run(action, actionTarget) }), title);
      if (!origin) return;
      const key = originKey(origin);
      let prepared = !!target.element && pressed?.element === target.element && pressed.key === key;
      pressed = null;
      if (!prepared && typeof target.prepare === 'string') {
        prepared = preparedTokens.get(target.prepare) === key;
        preparedTokens.delete(target.prepare);
      }
      const pending = prepared ? resolvingFiles.get(key) : resolveRemote(origin);
      if (!pending) return;
      actionTarget.resolvePromise = pending;
      // 表示は待たない。実体の解決は写す・開く操作のために裏で進め、終わったらそのメニューの操作へも反映する（項目・題・位置は変えない）
      pending.then(where => {
        if (!where?.path) return;
        delete actionTarget.missing;
        Object.assign(actionTarget, where);
      }, error => {
        if (actionTarget.resolvePromise === pending) delete actionTarget.resolvePromise;
        if (target.viz && VIZ_NOT_FOUND.has(error?.code ?? error?.message)) actionTarget.missing = true;
      });
    } catch (error) { menuFailed(target, error); }
  }
  /** マウスなら押した位置、キーボード（ContextMenu キー・Shift+F10）なら要素の左下 */
  function pointAt(event, element) {
    if (event.clientX || event.clientY) return { x:event.clientX, y:event.clientY };
    const r = element.getBoundingClientRect();
    return { x:r.left + 8, y:r.bottom + 4 };
  }
  /** 会話・Markdown プレビュー・発言の引用を出す面の中のファイル（リンク・画像・⋯）から操作の対象を作る */
  const inFileSurface = node => Boolean(node.closest('#log') || node.closest('#channelsView') || node.closest('.file-preview-document')
    || (node.closest('#workBody') && getContext(node)?.sessionId) || explicitFileContext(node));
  function targetOf(node) {
    const holder = node.closest('[data-file-path],[data-file-menu]');
    if (!holder || !inFileSurface(holder)) return null;
    const path = holder.dataset.filePath ?? holder.dataset.fileMenu;
    if (!path) return null;
    return { path, line:Number(holder.dataset.fileLine) || null, element:holder, base:holder.closest('.file-preview-document') ? file?.path : undefined };
  }
  /** ⋯ だけでなく可視化メニュー（data-file-prepare）も、先読みの対象としてパスを拾う */
  function prepareTargetOf(node) {
    if (!(node instanceof Element)) return null;
    const holder = node.closest('[data-file-path],[data-file-menu],[data-file-prepare]');
    if (!holder || !inFileSurface(holder)) return null;
    const path = holder.dataset.filePrepare ?? holder.dataset.filePath ?? holder.dataset.fileMenu;
    if (!path) return null;
    return { path, line:Number(holder.dataset.fileLine) || null, element:holder,
      base:holder.closest('.file-preview-document') ? file?.path : undefined };
  }
  listen('keydown', () => { pressed = null; }, true);
  listen('pointerdown', event => {
    pressed = null;
    if (!(event.target instanceof Element)) return;
    const menuButton = event.target.closest('[data-file-menu],[data-file-prepare]');
    if (event.button !== 2 && event.pointerType !== 'touch' && !menuButton) return;
    const target = prepareTargetOf(event.target);
    if (!target?.path) return;
    pressed = { element:target.element, key:originKey(whereFrom(target)) };
    void prepareMenu(target);
  }, true);

  listen('contextmenu', event => {
    if (event.defaultPrevented) return;
    const target = targetOf(event.target);
    if (!target) return;
    event.preventDefault();
    const at = pointAt(event, target.element);
    menu(at.x, at.y, target);
  });
  listen('click', event => {
    const more = event.target.closest('[data-file-menu]');
    if (!more) return;
    const target = targetOf(more);
    if (!target) return;
    event.preventDefault();
    const r = more.getBoundingClientRect();
    menu(r.left, r.bottom + 4, target);
  });
  /** 作業のダイアログの中のリンクで、そのダイアログの右の欄に開けるか（web/client.mjs の getContext が決める） */
  const inModalPane = anchor => Boolean(anchor.closest('#workBody') &&
    (unifiedEnabled() || canMountChild?.(anchor)) && getContext(anchor)?.modal === true);
  listen('click', event => {
    // 会話の行の中のファイル名のボタン（.cc-file。ダウンロードした行）もリンクと同じに開く
    const anchor = event.target.closest('a,button.cc-file');
    if (!anchor || !inFileSurface(anchor)) return;
    const ref = anchor.dataset.filePath ? { path:anchor.dataset.filePath, line:Number(anchor.dataset.fileLine) || null } : fileReference(anchor.getAttribute('href'));
    if (!ref) return;
    event.preventDefault();
    // 作業のダイアログの会話のリンクは、ダイアログの右の欄で開く（その子のタブ）。欄を出せない中身（ホストの子・Channels の一覧）は、
    // ダイアログを閉じて会話の右パネルで開く。横取りしないとページごとファイルへ移り、アプリの殻では戻る手段が無くなる
    if (!inModalPane(anchor)) anchor.closest('dialog[open]')?.close();
    const base = anchor.closest('.file-preview-document') ? file?.path : null;
    // 「右パネルで開く」（提示カードの隠したリンク）は、窓ではなく右パネルで開く
    void activate(ref, anchor, base, undefined, { panel:anchor.dataset.panelOpen === '1' }).catch(failed);
  });
  // 中クリックも同じ Pleiad のページへ（click は左ボタンだけなので auxclick で受ける。ブラウザーが相対パスをそのまま新しいタブで開かないように）
  listen('auxclick', event => {
    if (event.button !== 1) return;
    const anchor = event.target.closest('a');
    if (!anchor || !inFileSurface(anchor)) return;
    const ref = anchor.dataset.filePath ? { path:anchor.dataset.filePath } : fileReference(anchor.getAttribute('href'));
    if (!ref || !fileOperations) return;
    event.preventDefault();
    if (!inModalPane(anchor)) anchor.closest('dialog[open]')?.close();
    const base = anchor.closest('.file-preview-document') ? file?.path : undefined;
    void activate(ref, anchor, base, undefined, { panel:anchor.dataset.panelOpen === '1' }).catch(failed);
  });
  // 可視化のカードの「ページで開く」: 元の HTML をページタブで開く。無い・消えたものは保存した版（隔離オリジンの写し）。
  // Chrome が無ければ右の欄へ（その場で広げるのは別の「広げる」ボタン。web/render.mjs）
  listen('pleiad-visualize-browser', async event => {
    const d = event.detail;
    if (!d || !event.target?.isConnected) return;
    const sessionId = getContext(event.target)?.sessionId;
    const loading = ensureBrowser?.(event.target);
    if (loading && !await loading.catch(failed)) return;
    if (openVisualization({ sessionId, path:d.path ?? '', hash:d.bundle?.hash, entry:d.bundle?.entry, title:d.title, element:event.target }))
      return;
    openPanel({ key:'visualization', title:d.title, element:event.target });
    renderPreview('visualization', mountVisualization, { content:d.content, title:d.title, fill:true, bundle:d.bundle });
  });
  // タイムラインの提示のカード（縮み絵）の「開く」: 右パネルを開かず、ピンの無いプレビューの窓（PC 版）で開く。
  // 窓を開けない（ブラウザー版・パスが無い・窓が断った）ときは何もせず、呼び手が従来のモーダルへ戻す。
  // 結果は同期に detail.handled（Promise<boolean>）へ載せる（載らなければ受け手が無い）
  listen('pleiad-present-window', event => {
    const d = event.detail;
    const target = event.target;
    if (!d?.path || !target?.isConnected) return;
    // 窓を開けない環境（ブラウザー版・電話の幅）は、何も載せずに同期に抜ける。
    // 呼び手はすぐ従来のモーダルを出す（ページの口の読み込みも待たない）。
    if (!previewWindowAvailable()) return;
    const ref = fileReference(d.path);
    if (!ref) return;
    const sessionId = getContext(target)?.sessionId;
    const openInWindow = () => windowEnabled(sessionId) && !signal.aborted
      ? openPage(ref, whereFrom({ path:ref.path, element:target, sessionId }), target, { window:{ pinned:false } }) : false;
    if (unified) d.handled = Promise.resolve(openInWindow()).catch(() => false);
    else {
      // ページの口がまだ無い最初の 1 回は、読み込みを待ってから窓を試す
      const loading = ensureBrowser?.(target);
      if (loading) d.handled = loading.then(ready => ready && openInWindow()).catch(() => false);
    }
  });
  // カードの「外で開く」: 元の HTML を既定のブラウザーへ（元のパスがあって、サーバーのある PC の画面のときだけボタンが出る）
  listen('pleiad-visualize-external', event => {
    const d = event.detail;
    if (d?.path && event.target?.isConnected) run('external', { path:d.path, element:event.target });
  });
  // カードの「⋯」: 可視化のメニュー（元のファイルをエクスプローラー・保存した版・パスをコピー・HTML を保存）
  listen('pleiad-visualize-menu', event => {
    const d = event.detail;
    if (!d || !event.target?.isConnected) return;
    menu(d.x ?? 0, d.y ?? 0, { path:d.path ?? '', element:event.target, variant:'card',
      viz:{ hash:d.hash, entry:d.entry, title:d.title }, withContent:d.withContent });
  });
  // ダイアログの Esc（cancel）は、欄を閉じた同じ押下では受けない。欄が開いているなら cancel でも欄を先に閉じる（スマホの戻る・requestClose）
  let closedByEscape = false;
  listen('cancel', event => {
    if (!host || event.target !== host) return;
    if (closedByEscape) { event.preventDefault(); return; }
    if (!panel.hidden) { event.preventDefault(); close(); }
  }, true);
  listen('keydown', event => {
    if (panel.hidden || isComposingKey(event) || event.defaultPrevented) return;
    // 開いているダイアログが、この欄を載せているダイアログだけなら受ける（Esc は 1 段ずつ。欄 → ダイアログ）
    if (event.currentTarget !== panel.ownerDocument || [...document.querySelectorAll('dialog[open]')].some(dialog => dialog !== host)) return;
    if (event.key === 'Escape') { event.preventDefault(); closedByEscape = true; setTimeout(() => { closedByEscape = false; }, 0); close(); }
    if (event.key === 'Tab' && narrow()) {
      const nodes = [...panel.querySelectorAll('button,a,input,[tabindex="0"]')].filter(e => e.getClientRects().length && !e.disabled), first = nodes[0], last = nodes.at(-1);
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panel)) { event.preventDefault(); first?.focus(); }
    }
  });
  bindPaneResize(handle, () => ({
    move(e) { const available = besideSidebar(); percentage = Math.max(30, Math.min(65, (innerWidth - e.clientX) / available * 100)); layout(); },
  }));
  handle.onkeydown = event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); percentage = Math.max(30,Math.min(65,percentage + (event.key === 'ArrowLeft' ? 2 : -2))); layout(); } };
  addEventListener('resize', layout, { signal });
  // 入力欄が替わった（スレッドを開いた・閉じた・返信できなくなった・Chats と Channels の切り替え）: 「会話で使う」の出し入れを合わせる
  listen('pleiad-thread-input', () => { if (!panel.hidden && file) show(); });
  const observer = new MutationObserver(() => { if (!detached() && !panel.hidden && document.body.classList.contains('settings')) close(false); });
  observer.observe(document.body,{attributes:true,attributeFilter:['class']});
  return { element: panel,
    prepareBrowser(body) { setPanelBody(browserContent, body); },
    moveTo, detached, close, layout, mount, unmount, mounted: () => host, openPanel, updatePanel, panelOpen: key => !panel.hidden && custom?.key === key,
    coversMain: () => !host && !detached() && !panel.hidden && (narrow() || hostNode().classList.contains('file-preview-wide')),
    /** 会話ごとのパネルの記憶へ渡す、今出ている中身の印（中身そのものではない） */
    panelState: () => panel.hidden ? null : custom
      ? { kind: 'custom', key: custom.key, sessionId: context.sessionId ?? null }
      : reference ? { kind: 'file', ref: { ...reference }, base: context.base, sessionId: context.sessionId ?? null } : null,
    dispose() {
      if (signal.aborted) return;
      lifetime.abort();
      observer.disconnect();
      if (!localOnly) configureBrowserUnify(null);
      if (!panel.hidden) close(false);
      if (host) unmount();
      finishLeave();
      renderTreeRows([]);
      mountedPane?.dispose();
      panel.remove();
    },
    configureBrowserUnify, tabMenu,
    /** ファイルを開く（PC 版はプレビューの窓、開けなければ右パネル）。拡大表示の「右パネルで開く」は options.panel。
     *  リンクの要素が無い呼び出し（ToDo の成果物）は、開く会話を options.sessionId で渡す（無ければ今の画面の会話） */
    open: (ref, element, options) => activate(ref, element, undefined, options?.sessionId, options),
    /** ファイルの操作メニュー（拡大表示・会話の画像・ページの行の ⋯） */
    menu, prepareMenu, reveal: (target) => osAction('revealPath', target),
    /** 元の HTML を既定のブラウザーで開く（可視化のページ・タブの外で開く印） */
    openExternal: (target) => run('external', target),
    /** 可視化を開く（新しいタブの行・カード。元の HTML・保存した版・消失の切り替えはここ） */
    openVisualization,
    /** 拡大表示の「既定のアプリで開く」を出してよいか（ホストの画面で、サーバーが許した種類の実体だけ） */
    defaultAppAllowed: async (target) => {
      if (!fileOperations || !unifiedEnabled(whereFrom(target ?? {}).sessionId) || !osAllowed(target) || !target?.path) return false;
      try { return (await fileOperations.resolve(whereFrom(target)))?.defaultAppAllowed === true; } catch { return false; }
    },
    openDefault: (target) => run('default', target),
    /** 見ている場所（OS の操作の可否）が分かった・変わった */
    osChanged: () => { if (!panel.hidden) show(); },
    // 別の会話へ移ったら、前の会話のファイルは閉じる
    sessionChanged(id) {
      sessionGeneration++;
      conversationMoves++;
      if (!panel.hidden && context.sessionId !== id) close(false);
    } };
}
