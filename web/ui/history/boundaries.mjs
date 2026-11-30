import { el } from '../../dom.mjs';
import { savedEvent } from '../../saved-text.mjs';
import { paintHistoryBoundaries } from '../../history-boundaries.mjs';
import { createClosedQuestions } from '../../history-closed-questions.mjs';
import { t } from '../../i18n.mjs';
import { hhmm } from '../../client-format.mjs';

export function createHistoryBoundaries(dependencies) {
  const {
    $, canCompactHere, fitPrompt, historyBodies, paintContextStrip, paintedFloor, requestCompaction, state,
    submit, thread,
  } = dependencies;
  function compactionBoundary(entry, open) {
    const m = el('div', 'm compaction-boundary');
    historyBodies.compaction(m, { entry, open, retry: entry.phase === 'failed' && canCompactHere() ? requestCompaction : undefined });
    return m;
  }

  /**
   * 「記録から組み立て直しました」の区切り（ADR 0287）。畳んだときは 1 行、開くと渡した内訳（発言・索引・直近のやりとりの数と
   * ファイル・コマンドの先頭のいくつか）と、「渡した全文を開く」（handoff-<sha>.json。Pleiad の記録の写し）を出す。
   * エージェントが前の会話を受け付けず、記録を新しい会話へ引き継いで送り直した区切り（kind: recover。docs/multi-backend.md §2.8）は、その旨の 1 行にする
   */
  function rebuildBoundary(entry) {
    const m = el('div', 'm compaction-boundary rebuild-boundary');
    historyBodies.rebuild(m, { entry, open: anchor => dependencies.filePreview.open({ path: entry.ref, line: null }, anchor) });
    return m;
  }

  /** 画面に描く提示。本文が印のままの提示（ADR 0182）には、本文を取る URL が使う会話の id を足す */
  function paintable(p) {
    const e = savedEvent(p);
    return p?.lazy ? { ...e, lazy: { ...p.lazy, sessionId: state.current } } : e;
  }

  function paintCompactions() {
    paintHistoryBoundaries({
      thread, floor: paintedFloor(), compactions: state.compactions, rebuilds: state.rebuilds,
      append: dependencies.append, compactionBoundary, rebuildBoundary,
    });
    closedQuestions.paint();
  }

  const closedQuestions = createClosedQuestions({
    thread, getSession: () => state.current, paintedFloor, append: (...args) => dependencies.append(...args),
    projectQuestion: node => historyBodies.question(node),
    t, hhmm: at => hhmm(at), getPrompt: () => $('prompt'), fitPrompt, submit,
  });

  function acceptCompaction(event) {
    if (event.phase === 'start') state.compactionPhase = event;
    else if (event.phase === 'complete' || event.phase === 'failed') {
      state.compactionPhase = event.phase === 'failed' ? event : null;
      const index = state.compactions.findIndex(item => item.id === event.id);
      if (index >= 0) state.compactions[index] = event; else state.compactions.push(event);
      paintCompactions();
    }
    paintContextStrip();
  }

  /** 記録からの組み立て直しの区切り（contextRebuild イベント。ADR 0287）。ほかの会話の分は捨てる */
  function acceptRebuild(event) {
    if (event.sessionId !== state.current) return;
    if (event.phase === 'start') state.rebuildPhase = event;
    else if (event.phase === 'complete' || event.phase === 'failed') {
      state.rebuildPhase = null;
      const index = state.rebuilds.findIndex(item => item.id === event.id);
      if (index >= 0) state.rebuilds[index] = event; else state.rebuilds.push(event);
      paintCompactions();
    }
    paintContextStrip();
  }

  return {
    paintable, paintCompactions, closedQuestions, acceptCompaction, acceptRebuild,
  };
}
