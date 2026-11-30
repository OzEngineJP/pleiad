// bot・Channels・ルーティンの画面の入口（docs/channels.md「画面の口」、ADR 0106〜0114）。
// web/client.mjs が持つのはここの setupChannels(host) の 1 つの口だけ。各パッケージは自分のファイルを書き、
// 下の「部品の一覧」へ 1 か所ずつ足す（client.mjs には触らない）。
//
//   setupChannels(host) → { onEvent(ev, replay), show(view), hide(), sideTabChanged(tab), contextForPanel(anchor), tab, setTab(tab), tabs }
//
//   host（client.mjs が渡す道具の束）:
//     invoke(op, args)              … 操作の一覧（失敗は throw）
//     state                         … client の state（読むだけ。current・sessions・runningIds・waitingIds など）
//     filePreview                   … web/file-preview.mjs の返り。open(ref, element)・openPanel・close・panelOpen
//     permissionCard(ev, into)      … 承認のカードを入れ物へ描く（client.mjs の permissionCard。質問は質問のカード。決着は resolvePermission と同じ）
//     openSession(id)               … Chats の会話を開く（Chats のタブへ戻す。委譲の子なら依頼元をメインに、子はモーダルで開く。ADR 0318）
//     openThread(channelId, threadId, { postId }?) … スレッドを開く（postId があれば着いたその投稿へ送って輪を付ける。通知の一覧の飛び先）。setupChannels が足す（部品の openThread へ配る）。呼ぶのは W2（要約の行・「スレッドで返信」）、受けるのは W3
//     openSidebar()                 … 脇を開く（狭い画面は引き出し）
//     showMenu(x, y, items, title)  … 右クリックのメニュー（web/ui/components/Menu.tsx と同じ見え方）
//     renderAssistantMarkdown(text, refs?)・renderPresent(ev, sessionId)  … host の履歴描画
//     side                          … web/side.mjs の返り（Chats の脇。行の描き方・バックエンドのロゴ）
//     todo(o)                       … ToDo の部品（web/session-todo.mjs の createSessionTodo を client.mjs の道具つきで作る）。o = { host, header, entry, narrow, openTask, moreButton? }。スレッドと DM の頭が使う
//     t                             … 訳（'channels:feed.empty' のように名前空間を付ける）
//
//   部品（part）: { onEvent?(ev, replay): void, show?(view): void, hide?(): void, sideTabChanged?(tab): void, contextForPanel?(anchor): { sessionId, at } | null,
//                  openThread?(channelId, threadId, { postId }?): void }
//     - show(view) … メインに出す面。view = { kind: 'channel' | 'bot' | 'routine', id, threadId?, postId? }（postId = 着いたら送って輪を付ける投稿。通知の一覧の飛び先）
//     - contextForPanel(anchor) … 右パネルの作業場所の基準（そのスレッドの bot の会話）。分からなければ null（Chats と同じ基準へ）
//
//   DOM（web/index.html）: #sideTabs・#tabChats・#tabChannels・#channelsSide・.cs-sec[data-sec]・#channelsView・#channelsBody。
//   スレッドの空間モデル（.deck・#chFeed・#chThread）・投稿・入力欄・bot のページ・ルーティンの編集は、各パッケージが #channelsBody の中に作る。
import { createSideTabs } from './side-tabs.mjs';
import { createFeed } from './feed.mjs';
import { createSidebar } from './sidebar.mjs';
import { createThread } from './thread.mjs';
import { createBotDelete } from './bot-delete.mjs';

/** WS の出来事のうち、この画面が受けるもの（core/protocol.mjs の EVENTS）。ほかの出来事も部品の onEvent には全部届く（permission など） */
export const CHANNEL_EVENTS = new Set([
  'channelsChanged', 'channelPost', 'channelReaction', 'channelThread', 'channelRead', 'botNextActionsChanged', 'botsChanged', 'memoryChanged', 'brainChanged', 'routinesChanged',
]);

import { createBotPage } from './bot-page.mjs';
import { createRoutineSheet } from './routine-sheet.mjs';

export function setupChannels(services, { legacyEvents = true } = {}) {
  const host = { ...services };
  const controller = new AbortController();
  const { signal } = controller;
  const parts = [];
  parts.push(createBotDelete(host));
  // 見ている場所（web/view-address.mjs）。部品が host.noteView で知らせ、Channels の側へ戻ったときに知らせ直せるよう最後の 1 つを持つ
  let lastView = null;
  const noteOuter = host.noteView;
  host.noteView = (view) => { lastView = view; noteOuter?.(view); };
  // スレッドを開く口。投稿の要約の行・「スレッドで返信」が呼ぶ（部品の openThread(channelId, threadId)。W3 が受ける。受ける部品が無ければ何も起きない）
  host.openThread ??= (channelId, threadId, { postId } = {}) => host.navigate({ channelId, threadId, postId });

  // ---- 部品の一覧。1 行 = 1 パッケージ。足すのは自分の行だけ（行の間を空けてあるのは、並列の変更が競合しないため）

  // W1 脇（タブはこの一覧の後で作るので、関数で渡す）
  const sidebar = createSidebar(host, () => tabs);
  parts.push(sidebar);

  // W2 チャンネルの流れ
  const feed = createFeed(host);
  parts.push(feed);

  // W3 スレッドと空間モデル（流れの板を #chDeck へ移すので、流れの後に置く）
  const thread = createThread(host);
  parts.push(thread);

  // W4 bot のページ（show({ kind: 'bot', id })。id が 'new' なら作る画面）
  parts.push(createBotPage(host));

  // ルーティンの編集。旧一覧が送るイベントもこの入口につなぐ。
  let beforeRoutine = null;
  const routines = createRoutineSheet(host, {
    onClose: () => beforeRoutine
      ? (legacyEvents ? host.noteView(beforeRoutine) : host.navigate(beforeRoutine))
      : sidebar.openDefault(),
  });
  host.openRoutine = (detail) => detail?.routineId
    ? host.navigate({ kind: 'routine', id: detail.routineId })
    : routines.open(detail);
  parts.push(routines);

  const each = (name, ...args) => { for (const part of parts) part[name]?.(...args); };
  // 面を切り替えたら、メインはその面で最後に開いたものへ戻る（ADR 0362）。bot の面で何も開いていなければ最初の bot の DM か初めての bot の段
  let showing = false;   // show() の中の切り替え（開く先はその show が決める）
  const body = document.getElementById('channelsBody');
  const list = document.getElementById('groups');
  let access;
  let requestedView;
  let displayRevision = 0;
  let quietTabChange = false;
  function cancelRequestedView() {
    requestedView?.resolve(false);
    requestedView = null;
  }
  function hold(on) {
    body.inert = on;
    if (list) list.inert = on;
    if (on) body.setAttribute('aria-busy', 'true');
    else body.removeAttribute('aria-busy');
  }
  async function checkAccess(button) {
    if (!host.botEnablement || access?.checking) return;
    const attempt = access = { checking: true };
    const current = () => access === attempt && tabs.tab === 'channels';
    hold(true);
    try {
      const answer = await host.botEnablement.check(button, current);
      if (!current()) return;
      if (answer === 'cancelled') { tabs.set('chats'); return; }
      if (!answer) return;
      let view = requestedView;
      if (!view && answer === 'enabled') {
        const remembered = host.lastBotView?.() ?? lastView;
        if (await sidebar.validView(remembered)) view = { target: remembered };
        if (!current()) return;
        view = requestedView ?? view;
        if (!view) lastView = null;
      }
      requestedView = null;
      hold(false);
      if (view) {
        try {
          const result = await api.show(view.target, view.postId, { refreshDefault: answer === 'enabled' });
          view.resolve?.(result);
        }
        catch (error) { view.reject?.(error); }
      }
      else if (lastView) host.noteView(lastView);
      else await sidebar.openDefault({ refresh: answer === 'enabled', current });
    } catch {
      // Keep bot actions unavailable until a later selection can read the setting.
    } finally { attempt.checking = false; }
  }
  const tabs = createSideTabs({ signal, initialTab: host.initialTab, onSelect: (tab, button) => {
    if (tab === 'channels') void checkAccess(button);
  }, onChange: (tab) => {
    each('sideTabChanged', tab);
    if (tab === 'chats') {
      displayRevision++;
      routines.dismiss();
      access = null;
      cancelRequestedView();
      hold(false);
      if (!quietTabChange) host.noteChats?.();
    } else if (legacyEvents && !host.botEnablement && !showing) {
      if (lastView) host.noteView(lastView);
      else sidebar.openDefault();
    }
  } });
  // 狭い画面で脇を閉じている間の入口（#openSidebar と同じ働き。メインの頭が Channels の見出しに替わっている間だけ見える）
  document.getElementById('chOpenSidebar')?.addEventListener('click', () => host.openSidebar(), { signal });

  const api = {
    completionScope: () => thread.completionScope?.() ?? feed.completionScope?.() ?? null,
    foregroundChanged: () => each('foregroundChanged'),
    /** 出来事を部品へ渡す。この画面の出来事なら true（client.mjs の onEvent はそこで終わる） */
    onEvent(ev, replay = false) {
      if (signal.aborted) return false;
      each('onEvent', ev, replay);
      return CHANNEL_EVENTS.has(ev?.type);
    },
    async show(target, postId = null, { refreshDefault = false } = {}) {
      if (signal.aborted) return false;
      const { postId: ignored, ...view } = target ?? {};
      // 一時チャットの流れは無い（ADR 0362）。前の回のアドレス・古いリンクの 'home' はチャットの面へ
      if (view?.kind === 'channel' && view.id === 'home' && !view.threadId) { tabs.set('chats'); return true; }
      if (!view.id && legacyEvents) {
        tabs.set('channels');
        return true;
      }
      if (access && body.inert) {
        cancelRequestedView();
        const { promise, resolve, reject } = Promise.withResolvers();
        requestedView = { target: view, postId, resolve, reject };
        return promise;
      }
      if (!view.id) {
        const revision = ++displayRevision;
        tabs.set('channels');
        const destination = await sidebar.defaultView({ refresh: refreshDefault });
        if (revision !== displayRevision || signal.aborted) return false;
        return destination ? api.show(destination) : true;
      }
      host.onOpenView?.();
      const revision = ++displayRevision;
      showing = true;
      try { tabs.set('channels'); } finally { showing = false; }
      if (view.kind === 'routine') {
        if (lastView?.kind !== 'routine') beforeRoutine = lastView;
        host.noteView(view);
        await routines.open({ routineId: view.id });
        return revision === displayRevision && !signal.aborted ? view : false;
      }
      routines.dismiss();
      const pending = parts.map(part => part.show?.(view));
      if (!postId || view.threadId) host.noteView(view);
      await Promise.all(pending);
      const current = () => revision === displayRevision && !signal.aborted;
      if (!current()) return false;
      if (view.threadId) {
        const loading = thread.openThread(view.id, view.threadId);
        const detail = { channelId: view.id, threadId: view.threadId };
        if (legacyEvents) document.dispatchEvent(new CustomEvent('channels:openthread', { detail }));
        await loading;
        if (current() && postId) await thread.revealPost(postId, current);
        if (current()) host.onThreadDisplayed?.(detail);
      } else if (postId && feed.isArchivedThread(postId)) {
        return api.show({ ...view, threadId: postId }, postId);
      } else if (postId) {
        host.noteView(view);
        await feed.revealPost(postId, current);
      }
      return current() ? view : false;
    },
    hide() { each('hide'); tabs.set('chats'); },
    sideTabChanged(tab) { each('sideTabChanged', tab); },
    /** 接続先の登録が変わった（アカウント・互換の接続先。web/client.mjs が一覧を取り直せる状態にしてから呼ぶ。bot のページの行。web/channels/bot-page.mjs） */
    connChanged() { each('connChanged'); },
    /** 予定（schedule.json）が動いた（スレッドへの返信の予定の行。web/channels/thread.mjs） */
    schedulesChanged() { each('schedulesChanged'); },
    /** WS が戻った（スレッド・DM の ToDo を読み直す。web/channels/thread.mjs・feed.mjs） */
    reconnected() { each('reconnected'); },
    /** 脇のルーティンの見出しを開く（閉じたレールの時計から。web/channels/sidebar.mjs） */
    openRoutines() { each('openRoutines'); },
    openRoutine: detail => host.openRoutine(detail),
    /** 右パネルの作業場所の基準。Channels の中の要素でなければ null */
    contextForPanel(anchor) {
      if (!anchor?.closest?.('#channelsView')) return null;
      for (const part of parts) { const ctx = part.contextForPanel?.(anchor); if (ctx) return ctx; }
      return { sessionId: null, at: undefined };
    },
    get tab() { return tabs.tab; },
    setTab(tab, { quiet = false, button } = {}) {
      quietTabChange = quiet;
      try { tabs.set(tab); } finally { quietTabChange = false; }
      if (button && tab === 'channels') void checkAccess(button);
    },
    tabs,
    dispose() {
      controller.abort();
      displayRevision++;
      access = null;
      cancelRequestedView();
      hold(false);
      each('hide');
      each('dispose');
    },
  };
  if (legacyEvents) {
    document.addEventListener('channels:show', event => host.navigate(event.detail), { signal });
    document.addEventListener('channels:routine', event => host.openRoutine(event.detail), { signal });
  }
  return api;
}
