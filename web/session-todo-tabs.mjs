import { el } from './dom.mjs';
import { t } from './i18n.mjs';
import { panelIcon } from './icons.mjs';

const storageKey = 'pleiad.todoTabs';
const conversation = { type: 'conversation', key: 'conversation' };
const label = key => t(`todoTabs.${key}`); // i18n-dynamic: todoTabs.
const listRef = ({ id, name }) => ({ type: 'list', key: `list:${id}`, id, name });
function boardRef({ tenantId, workspaceId, databaseId, viewId }) {
  return { type: 'board', key: `board:${tenantId}:${workspaceId}:${databaseId}:${viewId}`,
    tenantId, workspaceId, databaseId, viewId };
}
const boardArgs = ({ tenantId, workspaceId, databaseId, viewId }) => ({ tenantId, workspaceId, databaseId, viewId });

function saved() {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey));
    return { conversations: value?.conversations ?? {}, recent: value?.recent ?? [] };
  } catch { return { conversations: {}, recent: [] }; }
}
function save(value) {
  try { localStorage.setItem(storageKey, JSON.stringify(value)); } catch { /* Storage is optional. */ }
}
function button(className, content, fn) {
  const b = el('button', className, content);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
const boardInfo = board => [board.workspaceName, board.viewName].filter(Boolean).join(' · ');
let nextPanel = 0;

export function createTodoTabs({ invoke, showNative, stage, addWrap, openLink, login, mountTabs, botRef }) {
  const panelId = `todo-tab-panel-${++nextPanel}`;
  const bar = el('div', 'td-tabs');
  const rail = el('div', 'td-tabrail-host');
  rail.style.display = 'contents';
  const panel = el('div', 'td-tab-panel');
  panel.id = panelId;
  panel.setAttribute('role', 'tabpanel');
  const alternate = el('div', 'td-tab-content');
  const chooser = el('section', 'td-tab-chooser');
  chooser.id = `${panelId}-chooser`;
  chooser.setAttribute('aria-labelledby', `${panelId}-chooser-title`);
  chooser.hidden = true;
  const add = button('td-tab-tool', '＋', () => toggleChooser('add', add));
  const all = button('td-tab-tool', '', () => toggleChooser('all', all));
  all.innerHTML = panelIcon;
  for (const [control, name] of [[add, 'addTab'], [all, 'allTabs']]) {
    control.title = label(name);
    control.setAttribute('aria-label', control.title);
    control.setAttribute('aria-controls', chooser.id);
    control.setAttribute('aria-expanded', 'false');
  }
  bar.append(rail, all, add);
  panel.append(stage, addWrap, alternate);

  let sessionId, tabRefs = [], active = conversation, mode = '', opener = null, directBotMode = false;
  let bot = null;
  let chooserEpoch = 0, boardEpoch = 0, boardData, plusIdentity = null;
  let plusAccount = null;
  let rememberBoard = false;
  let titles = new Map();
  let requestFocus = false;
  function nameOf(ref) {
    if (ref.type === 'conversation') return label('conversation');
    if (ref.type === 'bot') return ref.name;
    if (ref.type === 'list') return ref.name;
    const info = titles.get(ref.key);
    if (!info) return label('board');
    const samePage = tabRefs.some(tab => tab.key !== ref.key && tab.tenantId === ref.tenantId && tab.databaseId === ref.databaseId);
    return samePage && info.viewName ? `${info.title} · ${info.viewName}` : info.title;
  }
  const tabs = () => directBotMode ? [bot] : [conversation, ...(bot ? [bot] : []), ...tabRefs];
  const activeButton = () => rail.querySelector('[aria-selected="true"]');
  const { drawTabRail, presentBoard, picker } = mountTabs(rail, alternate, chooser, panel, label('lists'),
    id => { const ref = tabs().find(tab => tab.key === id); if (ref) activate(ref, { focus: true }); },
    id => { const ref = tabRefs.find(tab => tab.key === id); if (ref) remove(ref); });
  function drawTabs() {
    drawTabRail(tabs().map(ref => {
      const name = nameOf(ref), info = titles.get(ref.key);
      return { id: ref.key, label: name, title: info ? [info.title, boardInfo(info)].filter(Boolean).join(' · ') : name,
        closeLabel: ref === conversation || ref.type === 'bot' ? undefined : t('todoTabs.closeNamed', { name }) };
    }), active.key, requestFocus);
    all.hidden = directBotMode || tabRefs.length === 0;
    add.hidden = directBotMode;
    requestFocus = false;
  }

  function persistTabs() {
    if (!sessionId) return;
    const value = saved();
    if (tabRefs.length) value.conversations[sessionId] = tabRefs;
    else delete value.conversations[sessionId];
    save(value);
  }
  function remember(ref) {
    if (ref === conversation) return;
    const value = saved();
    value.recent = [ref, ...value.recent.filter(previous => previous.key !== ref.key)].slice(0, 30);
    save(value);
  }
  function activate(ref, { focus = false, record = true } = {}) {
    closeChooser(false);
    active = ref;
    if (ref !== conversation && ref.type !== 'bot' && !tabRefs.some(tab => tab.key === ref.key)) {
      tabRefs.push(ref);
      persistTabs();
    }
    requestFocus = focus;
    drawTabs();
    panel.tabIndex = ref.type === 'board' ? 0 : -1;
    alternate.hidden = ref.type !== 'board';
    if (ref.type === 'board') {
      rememberBoard = record;
      showNative(null, true);
      void readBoard();
    } else {
      boardEpoch++;
      boardData = null;
      presentBoard(null);
      const opened = showNative(ref === conversation ? null : ref.key, false);
      if (ref.type === 'list' && record) {
        void opened.then(ok => { if (ok && active.key === ref.key) remember(ref); });
      }
    }
  }
  function remove(ref) {
    const index = tabRefs.findIndex(tab => tab.key === ref.key);
    if (index < 0) return;
    tabRefs.splice(index, 1);
    persistTabs();
    if (active.key === ref.key) activate(tabRefs[index - 1] ?? conversation, { focus: true });
    else { requestFocus = true; drawTabs(); }
  }
  function load(id, visible) {
    if (sessionId === id && !directBotMode) return;
    directBotMode = false;
    sessionId = id;
    const owner = id ? botRef?.() : null;
    bot = owner?.id ? { type: 'bot', key: `bot:${owner.id}`, id: owner.id, name: owner.name ?? owner.id } : null;
    tabRefs = id ? (saved().conversations[id] ?? []) : [];
    activate(conversation, { record: false });
    if (visible) refresh();
  }
  /** bot の設定からは、その bot のタブだけを開く */
  function loadBot(owner) {
    if (!owner?.id) return;
    directBotMode = true;
    sessionId = null;
    bot = { type: 'bot', key: `bot:${owner.id}`, id: owner.id, name: owner.name ?? owner.id };
    tabRefs = [];
    activate(bot, { record: false });
  }

  /**
   * 通知から ToDo の項目へ飛ぶとき、その項目のあるタブへ切り替える。botId があれば bot のタブ、無ければ会話のタブ。
   * そのタブが無い・もう出ているときは false（切り替えて読み直すときだけ true）
   */
  function showOwnTab(botId) {
    const ref = botId ? (bot?.id === botId ? bot : null) : (directBotMode ? null : conversation);
    if (!ref || active === ref) return false;
    activate(ref, { record: false });
    return true;
  }

  function closeChooser(focus = true) {
    if (!mode) return false;
    mode = ''; chooserEpoch++;
    picker.show(null);
    chooser.hidden = true;
    panel.hidden = false;
    add.setAttribute('aria-expanded', 'false');
    all.setAttribute('aria-expanded', 'false');
    if (focus) (opener?.hidden ? activeButton() : opener)?.focus({ preventScroll: true });
    opener = null;
    return true;
  }
  function toggleChooser(next, from) {
    if (opener === from && mode) { closeChooser(); return; }
    closeChooser(false);
    opener = from;
    from.setAttribute('aria-expanded', 'true');
    showChooser(next);
  }
  function choose(ref) { activate(ref, { focus: true }); }
  function boardNotice(error, retry) {
    if (error?.code === 'TODO_BOARDS_SIGN_IN') {
      return { text: label('signInRequired'), actionLabel: label('signIn'), onAction: () => {
        void Promise.resolve(login?.()).catch(retry);
      } };
    }
    if (error?.code === 'TODO_BOARDS_FORBIDDEN') return { text: label('noAccess') };
    return { text: label('unavailable'), actionLabel: label('retry'), onAction: retry };
  }
  function createForm(stillHere, targets) {
    const isBoard = targets !== undefined;
    return {
      kind: 'form',
      form: {
        nameLabel: label(isBoard ? 'boardName' : 'listName'),
        submitLabel: label('create'), maxLength: isBoard ? 100 : 80,
        targets: targets?.map(({ workspaceName }) => ({ name: workspaceName })),
        targetLabel: label('boardTarget'), chooseLabel: label('selectWorkspace'),
        cancelLabel: label('cancel'), cancel: isBoard ? () => showChooser('add') : undefined,
        async submit(name, target) {
          const account = plusAccount;
          const place = targets?.[target];
          if (isBoard && (!account || !place)) return;
          try {
            if (isBoard) {
              const { tenantId, workspaceId } = place;
              const info = await invoke('todoBoards.create', { tenantId, workspaceId, title: name });
              if (account !== plusAccount) return;
              const ref = boardRef(info);
              remember(ref);
              if (stillHere()) {
                titles.set(ref.key, info);
                activate(ref, { focus: true, record: false });
              }
            } else {
              const ref = listRef(await invoke('todoLists.create', { name }));
              if (stillHere()) choose(ref);
            }
          } catch (failure) {
            if (stillHere()) return label(!isBoard ? 'createFailed'
              : failure?.code === 'TODO_BOARDS_FORBIDDEN' ? 'boardCreateForbidden' : 'boardCreateFailed');
          }
        },
      },
    };
  }
  function showChooser(next) {
    mode = next;
    const epoch = ++chooserEpoch;
    panel.hidden = true;
    chooser.hidden = false;
    chooser.scrollTop = 0;
    const stillHere = () => epoch === chooserEpoch;
    const back = () => showChooser('add');
    const retry = () => showChooser(next);
    const render = content => picker.show({
      panelId, epoch, title: label(next === 'all' ? 'allTabs' : next === 'add' ? 'addTab' : next),
      backLabel: ['add', 'all'].includes(next) ? undefined : label('back'),
      back, closeLabel: label('closePicker'), close: () => closeChooser(), content,
    });
    const notice = text => render({ kind: 'notice', notice: { text: label(text) } });
    if (next === 'all') {
      const renderTabs = () => render({ kind: 'choices', rows: true, choices: tabs().map(ref => {
        const name = nameOf(ref);
        const detail = ref.type === 'board' ? boardInfo(titles.get(ref.key) ?? {})
          : ref.type === 'list' ? label('standalone') : '';
        return {
          key: ref.key, name, detail, current: active.key === ref.key, pick: () => choose(ref),
          removeLabel: t('todoTabs.closeNamed', { name }),
          remove: ref !== conversation ? () => {
            const previous = tabs();
            const index = previous.indexOf(ref);
            remove(ref);
            if (mode !== 'all') return;
            renderTabs();
            picker.focusChoice(previous[index + 1]?.key, previous[index - 1]?.key);
          } : undefined,
        };
      }) });
      renderTabs();
    } else if (next === 'add') {
      const kinds = ['newList', 'existing', 'board'];
      if (plusAccount) kinds.push('newBoard');
      const choices = kinds.map(key => ({ key, name: label(key), arrow: true, pick: () => showChooser(key) }));
      const refs = saved().recent;
      const available = new Map();
      const drawRecent = () => {
        if (!stillHere()) return;
        const recent = refs.flatMap(ref => {
          const info = available.get(ref.key);
          if (!info) return [];
          return [{ key: ref.key, name: info.title ?? info.name,
            detail: ref.type === 'board' ? boardInfo(info) : label('standalone'),
            pick: () => { if (ref.type === 'board') titles.set(ref.key, info); choose(ref); } }];
        }).slice(0, 3);
        const focus = chooser.ownerDocument.activeElement?.dataset.recentKey;
        render({ kind: 'choices', choices, recent, recentLabel: label('recent') });
        if (focus && !recent.some(item => item.key === focus)) picker.focusChoice(focus, recent[0]?.key);
      };
      drawRecent();
      if (refs.some(ref => ref.type === 'list')) {
        void invoke('todoLists.catalog').then(({ lists }) => {
          for (const entry of lists.map(listRef)) available.set(entry.key, entry);
          drawRecent();
        }).catch(() => {});
      }
      if (refs.some(ref => ref.type === 'board')) {
        void invoke('todoBoards.catalog').then(({ boards }) => {
          for (const entry of boards) available.set(boardRef(entry).key, entry);
          drawRecent();
        }).catch(() => {});
      }
    } else if (next === 'newList') {
      render(createForm(stillHere));
      picker.focusField();
      return;
    } else if (next === 'newBoard') {
      notice('loading');
      void invoke('todoBoards.targets').then(({ targets }) => {
        if (!stillHere()) return;
        if (!targets.length) { notice('noBoardTargets'); return; }
        const hadFocus = chooser.ownerDocument.activeElement === picker.heading();
        render(createForm(stillHere, targets));
        if (hadFocus) picker.focusField();
      }).catch(error => {
        if (!stillHere()) return;
        if (error?.code === 'TODO_BOARDS_FORBIDDEN') notice('noBoardTargets');
        else render({ kind: 'notice', notice: boardNotice(error, retry) });
      });
    } else {
      const isBoard = next === 'board';
      notice('loading');
      void invoke(isBoard ? 'todoBoards.catalog' : 'todoLists.catalog').then(result => {
        if (!stillHere()) return;
        const candidates = isBoard ? result.boards : result.lists;
        if (!candidates.length) { notice(isBoard ? 'noBoards' : 'noLists'); return; }
        render({
          kind: 'search', searchLabel: label(isBoard ? 'searchBoards' : 'searchLists'), noMatches: label('noMatches'),
          choices: candidates.map(info => {
            const ref = isBoard ? boardRef(info) : listRef(info);
            return {
              key: ref.key, name: isBoard ? info.title : info.name, detail: isBoard ? boardInfo(info) : '',
              pick: () => { if (isBoard) titles.set(ref.key, info); choose(ref); },
            };
          }),
        });
      }).catch(error => {
        if (!stillHere()) return;
        render({ kind: 'notice', notice: isBoard ? boardNotice(error, retry)
          : { text: label('listFailed'), actionLabel: label('retry'), onAction: retry } });
      });
    }
    picker.focusHeading();
  }

  function drawBoard(busy = false) {
    const { title, viewName, url, columns, rows, conversation: showConversation, nextOffset } = boardData;
    const metadata = titles.get(active.key);
    const groups = new Map(columns.map(column => [column.id, { id: column.id, name: column.label, rows: [] }]));
    const unset = { id: null, name: label('unset'), rows: [] };
    for (const row of rows) {
      const conversation = showConversation ? row.conversationStates.length
        ? row.conversationStates.map(label).join(label('statusSeparator')) : label('noConversation') : undefined;
      (groups.get(row.columnId) ?? unset).rows.push({ ...row, conversation });
    }
    if (unset.rows.length || !groups.size) groups.set(null, unset);
    presentBoard({
      detail: boardInfo({ ...metadata, viewName }), groups: [...groups.values()], emptyLabel: label('noTasks'),
      openLabel: label('openPlus'), onOpen: () => openLink?.({ kind: 'url', url }),
      moreLabel: label('more'), busy,
      onMore: nextOffset === null ? undefined : () => {
        drawBoard(true);
        void readBoard({ offset: nextOffset, focus: true });
      },
    });
    if (busy) return;
    titles.set(active.key, { ...metadata, title, viewName });
    drawTabs();
  }
  async function readBoard({ offset = 0, focus = false } = {}) {
    if (active.type !== 'board') return;
    const ref = active;
    const epoch = ++boardEpoch;
    if (!offset) {
      boardData = null;
      presentBoard({ text: label('loading') });
    }
    try {
      const value = await invoke('todoBoards.read', { ...boardArgs(ref), offset });
      if (epoch !== boardEpoch || active !== ref) return;
      const sameColumns = JSON.stringify(boardData?.columns) === JSON.stringify(value.columns);
      if (offset && !sameColumns) { void readBoard({ focus }); return; }
      boardData = offset ? { ...value, rows: [...boardData.rows, ...value.rows] } : value;
      if (rememberBoard) { remember(ref); rememberBoard = false; }
      drawBoard();
      if (focus && !mode) panel.focus({ preventScroll: true });
    } catch (error) {
      if (epoch !== boardEpoch || active !== ref) return;
      boardData = null;
      titles.delete(ref.key);
      drawTabs();
      presentBoard(boardNotice(error, () => void readBoard()));
    }
  }
  function refresh() {
    if (active.type === 'board') void readBoard();
    if (!tabRefs.some(ref => ref.type === 'board' && !titles.has(ref.key))) return;
    const identity = titles;
    void invoke('todoBoards.catalog').then(({ boards }) => {
      if (identity !== titles) return;
      for (const board of boards) {
        const ref = boardRef(board);
        if (tabRefs.some(tab => tab.key === ref.key)) titles.set(ref.key, board);
      }
      drawTabs();
      if (mode === 'all') showChooser('all');
    }).catch(() => {});
  }
  function plusStatus(state, visible) {
    const key = JSON.stringify([state?.signedIn, state?.uid, state?.available, state?.reachable]);
    if (key === plusIdentity) return;
    plusIdentity = key;
    const accountChanged = plusAccount?.uid !== (state?.signedIn ? state.uid : undefined);
    if (accountChanged) {
      plusAccount = state?.signedIn ? { uid: state.uid } : null;
      if (mode === 'newBoard') closeChooser();
    }
    titles = new Map();
    boardData = null;
    presentBoard(null);
    boardEpoch++;
    drawTabs();
    if (!visible) return;
    refresh();
    if (mode === 'board' || mode === 'add') showChooser(mode);
  }

  return { bar, panel, chooser, load, loadBot, showOwnTab, closeChooser, refresh, plusStatus };
}
