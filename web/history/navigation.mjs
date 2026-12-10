import { createConversationNav } from '../conversation-nav-view.mjs';
import { createConversationRail } from '../conversation-rail.mjs';
import { el } from '../dom.mjs';
import { createConversationToc } from '../conversation-toc.mjs';
import { watchComposerOverlay } from '../composer/overlay.mjs';
import { openTocSheet, createTocRowsPresentation, createRailTipPresentation } from '../generated/react.mjs';

export function createHistoryNavigation(dependencies) {
  const {
    $, isRunningHere, log, mainView, thread,
  } = dependencies;
  /** 発言の入れ物（本体は web/conversation-view.mjs） */
  function wrap(node, key) { return mainView.wrap(node, key); }

  const atBottom = () => mainView.atBottom();

  /** 末尾へ送り、高さが落ち着くまで末尾に合わせ直す（本体は web/conversation-view.mjs） */
  function scrollToEnd() { mainView.scrollToEnd(); }

  const navNarrow = matchMedia("(max-width:700px)");

  const nav = createConversationNav({ frame: $("logFrame"), log, thread, scrollToEnd, isRunning: () => isRunningHere(), narrow: navNarrow });

  createConversationRail({ frame: $("logFrame"), log, thread, nav, narrow: navNarrow, createTip: createRailTipPresentation });

  // 入力欄は履歴の下端に重ねる。その高さを --composer-h に入れて、#log の末尾の余白・最新へ・末尾の判定を上げる
  watchComposerOverlay({
    frame: $("logFrame"), composer: $("composer"), pill: $("cbox"), log, atBottom,
    onHeight: (px) => nav.setBottomInset(px),
  });

  /** 筋の末尾に置く（本体は web/conversation-view.mjs） */
  function place(w) { mainView.place(w); }

  function append(node, key) { return mainView.append(node, key); }

  /** 出来事の一行。筋の節は持たない。html はこちらで組み立てた文字列だけ（中身は escText 済み） */
  function sys(html, { mount = true, action = null } = {}) {
    const m = el("div", "m sys");
    m.innerHTML = html;
    // 一言に付ける操作（ボタン）は UI の層で描く（data の層は DOM の部品を作らない）
    if (action) mainView.historyBodies?.cloudStopped(m, action);
    if (mount) append(m);
    return m;
  }

  return {
    wrap, atBottom, scrollToEnd, navNarrow, nav, place, append, sys,
  };
}

export function createHistoryToc(dependencies) {
  const {
    $, filePreview, loadAllOlder, log, nav, navNarrow, thread, updateHeaderEntry,
  } = dependencies;
  // 会話の右パネル「この会話のコンテキスト」。「…」のメニュー（700px 以下・タッチの画面）から開く
  // 会話の目次と検索（右パネル。狭い画面は下からのシート）。見出しの虫眼鏡と、会話の画面にいるときの Ctrl+F（macOS は ⌘F）で開く
  const toc = createConversationToc({ thread, log, nav, preview: filePreview, narrow: navNarrow, button: $('tocEntry'),
    onOpen: loadAllOlder, presentEntry: patch => updateHeaderEntry('toc', patch), openSheet: openTocSheet, createRows: createTocRowsPresentation });

  return {
    toc,
  };
}
