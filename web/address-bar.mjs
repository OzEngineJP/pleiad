import { t } from './i18n.mjs';
import { setShownOnChange } from './ui/shown-state.mjs';

// i18n-dynamic: tabs:address.reasons.
// i18n-dynamic: tabs:address.locations.

/** Absolute breadcrumbs retain the root (including drive letters). */
export function addressCrumbs(file) {
  const separator = file.includes('\\') ? '\\' : '/';
  const names = file.split(/[\\/]/).filter(Boolean);
  const root = /^[a-z]:/i.test(file) ? names.shift() + separator : separator;
  const crumbs = [{ name: root, path: root }];
  for (const name of names) crumbs.push({ name, path: crumbs.at(-1).path.replace(/[\\/]$/, '') + separator + name });
  return crumbs;
}

// HTML のファイルはプレビューの帯の［表示・ソース］で切り替える（アドレスの［プレビュー・原文］は出さない）。元の HTML の鍵の URL のタブ（kind:'html'）は帯が無いのでここで切り替える
export const hasFileViews = tab => (tab?.page?.kind === 'file' && /\.(?:md|markdown|csv|tsv|svg)$/i.test(tab.page.path ?? '')) || tab?.page?.kind === 'html';

export function createAddressBar({ mountToolbar, mountSuggestions, mountLocation, navigate = async () => {}, suggest = async () => ({}), cwd = () => '', onMenu = () => {}, onTabs = () => {}, onClose = () => {}, onDisplay = null, externalFor = null, extra = [], mobile = () => matchMedia('(max-width: 600px)').matches } = {}) {
  const root = document.createElement('div'); root.className = 'bu-toolbar';
  const { back, forward, reload, conversation, omni, tree, crumbs, views, preview, source,
    input, list, error, count, countValue, menu, display, external, dispose } = mountToolbar(root);
  back.onclick = () => run('back');
  forward.onclick = () => run('forward');
  reload.onclick = () => run('reload');
  conversation.onclick = onClose;
  tree.onclick = () => run('tree');
  preview.onclick = () => setView('preview');
  source.onclick = () => setView('source');
  count.onclick = onTabs;
  menu.onclick = () => onMenu(menu, { viewHidden: views.hidden, view, tab });
  display.onclick = () => onDisplay?.(display, tab);
  // 元の HTML のタブの右端の「外で開く」（既定のブラウザー）。出せるときだけ externalFor が動作を返す
  external.onclick = () => externalFor?.(tab)?.();
  if (extra.length) menu.before(...extra);
  let tab = null, view = 'preview', ticket = 0, timer = 0, active = -1, suggestions = [], blockedInput = null, lastTotal = 0;
  let suggestionPrefix = '', suggestionView, locationView, disposed = false;
  // 編集中か・候補の一覧を出しているか。出し隠しは薄くなる間 hidden がまだ外れているので、hidden ではなくここで持つ
  let editing = false, listOn = false;
  // 出し隠しは口（setShownOnChange）を通す。変わるときだけ動かし、描き直しのたびに呼んでも繰り返さない
  const shownOf = (el, on) => setShownOnChange(el, on, { kind: 'fast' });
  const showList = on => { listOn = Boolean(on); return shownOf(list, listOn); };
  // 横幅を取る部品は、薄くなって外れた後に、残った幅で並べ直す
  const shownOfLayout = (el, on) => shownOf(el, on).then(done => { if (done && !editing && !disposed) fit(); });
  function renderSuggestions() {
    const props = { suggestions, prefix: suggestionPrefix, active, onPick: value => { void submit(value); } };
    if (suggestionView) suggestionView.update(props);
    else suggestionView = mountSuggestions(list, props);
  }
  const savedViews = new Map();
  const lastPathPart = path => path.split(/[\\/]/).filter(Boolean).at(-1);
  const reason = code => t(`tabs:address.reasons.${code}`, { defaultValue: t('tabs:address.failed') });
  function failed(e) { error.textContent = reason(e?.code ?? e?.message); shownOf(error, true); }
  async function run(action, extra = {}) { shownOf(error, false); try { await navigate(action, extra); return true; } catch (e) { failed(e); return false; } }
  async function setView(next) {
    const targetId = tab?.targetId;
    if (await run('view', { view:next })) {
      savedViews.set(targetId, { url:tab?.url, view:next });
      if (targetId === tab?.targetId) { view = next; show(tab); }
    }
  }
  function edit() {
    if (editing) return;
    editing = true;
    ticket++; clearTimeout(timer); suggestions = []; blockedInput = null; active = -1; showList(false); shownOf(error, false); crumbs.hidden = true; shownOf(tree, false); views.hidden = true;
    shownOf(input, true); input.value = tab?.page?.path ?? (tab?.page?.kind === 'viz' ? tab.title : tab?.page?.kind === 'new' ? '' : tab?.url ?? ''); input.focus(); input.select();
    shownOf(external, false); root.classList.add('bu-editing');
  }
  function cancel() { editing = false; ticket++; clearTimeout(timer); shownOf(input, false); showList(false); shownOf(error, false); root.classList.remove('bu-editing'); show(tab); }
  async function submit(value = input.value) {
    if (blockedInput === value) return;
    clearTimeout(timer); const currentTicket = ++ticket; shownOf(error, false); showList(false);
    try { await navigate('navigate', { input: value }); if (ticket === currentTicket) cancel(); }
    catch (e) { if (ticket === currentTicket) { blockedInput = value; failed(e); } }
  }
  async function complete() {
    const request = ++ticket, value = input.value;
    try {
      const result = await suggest(value);
      if (request !== ticket || !editing || input.value !== value) return;
      suggestions = result.suggestions ?? []; active = -1; suggestionPrefix = value;
      renderSuggestions();
      showList(suggestions.length > 0); shownOf(error, Boolean(result.reason)); if (result.reason) error.textContent = reason(result.reason);
      blockedInput = result.reason ? value : null;
      const first = suggestions[0]?.path;
      if (!result.reason && first?.toLowerCase().startsWith(value.toLowerCase()) && first.length > value.length && document.activeElement === input) {
        input.value = first; input.setSelectionRange(value.length, first.length);
      }
    } catch (e) { if (request === ticket) failed(e); }
  }
  input.oninput = () => { ++ticket; blockedInput = null; shownOf(error, false); active = -1; suggestions = []; showList(false); clearTimeout(timer); timer = setTimeout(complete, 120); };
  input.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); cancel(); crumbs.focus(); }
    if (event.key === 'Enter') { event.preventDefault(); submit(active >= 0 && listOn ? suggestions[active].path : input.value); }
    if (['ArrowDown', 'ArrowUp'].includes(event.key) && suggestions.length && listOn) {
      event.preventDefault(); active = (active + (event.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length;
      renderSuggestions();
    }
  };
  root.addEventListener('focusout', () => setTimeout(() => { if (!disposed && editing && !root.contains(document.activeElement)) cancel(); }, 0));
  omni.onclick = event => { if (event.target === omni || event.target === crumbs || event.target.closest('.bu-separator,.bu-ellipsis') || (mobile() && !tree.contains(event.target))) edit(); };
  crumbs.onkeydown = event => { if (event.target === crumbs && ['Enter', ' '].includes(event.key)) { event.preventDefault(); edit(); } };
  function fit() {
    if (editing) return;
    root.classList.toggle('bu-mobile', mobile()); root.classList.toggle('bu-tight', root.clientWidth < 360);
    // Without a tab there is nothing to switch, so the view buttons stay out.
    if (!tab) { views.hidden = true; return; }
    const file = Boolean(tab.page?.path), isFile = hasFileViews(tab);
    views.classList.remove('bu-icons'); views.hidden = !isFile || mobile();
    const items = [...crumbs.children]; for (const item of items) item.hidden = false;
    crumbs.classList.add('bu-measure');
    const ellipsis = crumbs.querySelector('.bu-ellipsis'); if (ellipsis) ellipsis.hidden = true;
    const folders = items.filter(item => item.classList.contains('bu-crumb'));
    const hide = folder => { folder.hidden = true; if (folder.nextSibling?.classList.contains('bu-separator')) folder.nextSibling.hidden = true; if (ellipsis) ellipsis.hidden = false; };
    if (file && tab.page.kind !== 'attachment' && !mobile()) {
      // Keep the filename longest: ancestors, view labels, parent, view controls, then status text.
      for (const folder of folders.slice(0, -2)) { if (crumbs.scrollWidth <= crumbs.clientWidth) break; hide(folder); }
      if (crumbs.scrollWidth > crumbs.clientWidth) views.classList.add('bu-icons');
      if (crumbs.scrollWidth > crumbs.clientWidth && folders.length > 2) hide(folders.at(-2));
      if (crumbs.scrollWidth > crumbs.clientWidth) views.hidden = true;
    }
    crumbs.classList.remove('bu-measure');
  }
  function show(next, total = lastTotal) {
    const changed = tab?.targetId !== next?.targetId;
    tab = next; if (changed && editing) { cancel(); return; }
    const saved = savedViews.get(tab?.targetId);
    if (saved && saved.url === tab?.url) view = saved.view;
    else { try { view = new URL(tab?.url).searchParams.get('view') === 'source' ? 'source' : 'preview'; } catch { view = 'preview'; } }
    shownOfLayout(display, Boolean(onDisplay && tab)); display.textContent = t(tab?.local && tab.mode !== 'chrome' ? 'tabs:display.page' : 'tabs:display.chrome') + ' ⌄';
    lastTotal = total;
    // 頭の行の [N]（.entry-tabn）と同じ規則: 100 以上は ∞（読み上げの名には実数）、2 桁は字を詰める（承認済み 2026-11-08）
    countValue.textContent = total > 99 ? '∞' : String(total);
    count.classList.toggle('two', total >= 10 && total <= 99); count.classList.toggle('sym', total > 99);
    count.setAttribute('aria-label', t('tabs:address.openTabs', { count: total }));
    if (editing) return;
    back.disabled = !tab?.canGoBack; forward.disabled = !tab?.canGoForward; reload.disabled = !tab;
    const file = Boolean(tab?.page?.path); omni.classList.toggle('bu-file', file); shownOfLayout(tree, ['file', 'dir', 'html'].includes(tab?.page?.kind));
    shownOfLayout(external, Boolean(externalFor?.(tab) && !mobile()));
    crumbs.hidden = false;
    let location = { kind: 'text', label: '' }, title = '', parts = [], folder = null, hasParent = false;
    const kind = tab?.page?.kind;
    if (kind === 'viz') {
      title = tab.page.title || tab.title || '';
      location = { kind: 'saved', label: title };
    } else if (file && kind !== 'attachment' && !mobile()) {
      location = { kind: 'path', label: '' };
      parts = addressCrumbs(tab.page.path);
      title = tab.page.path;
    } else if (['git', 'plugins', 'new', 'attachment', 'html'].includes(kind)) {
      const path = kind === 'git' && cwd();
      if (path) folder = { path, name: lastPathPart(path) };
      title = t(`tabs:address.locations.${kind}`);
      const named = kind === 'attachment' && file ? tab.page.path.split(/[\\/]/).at(-1)
        : kind === 'html' ? tab.page.title : '';
      location = { kind: 'app', label: title + (named ? ` › ${named}` : '') };
    } else {
      title = tab?.page?.path ?? tab?.url ?? '';
      if (mobile() && !file) { try { title = new URL(title).host; } catch {} }
      const name = mobile() && file ? lastPathPart(title) ?? title : title;
      location = { kind: mobile() && file ? 'phone-file' : 'text', label: name };
      hasParent = title !== name;
    }
    crumbs.title = title;
    const props = { location, parts, folder, hasParent, onEdit: edit,
      onOpen: (path, newTab) => folder && mobile() ? edit() : run(newTab ? 'new' : 'navigate', { input: path }) };
    if (locationView) locationView.update(props);
    else locationView = mountLocation(crumbs, props);
    preview.classList.toggle('on', view === 'preview'); source.classList.toggle('on', view === 'source');
    preview.setAttribute('aria-pressed', String(view === 'preview')); source.setAttribute('aria-pressed', String(view === 'source')); fit();
  }
  const observer = new ResizeObserver(() => { if (!editing) show(tab); }); observer.observe(root);
  return { root, show, edit, setView, destroy() { disposed = true; observer.disconnect(); clearTimeout(timer); ++ticket; suggestionView?.dispose(); locationView?.dispose(); dispose(); } };
}
