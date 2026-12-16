import { el } from '../dom.mjs';
import { savedEvent } from '../saved-text.mjs';
import { withPresentSession } from '../present-lazy.mjs';
import { paintHistoryBoundaries } from '../history-boundaries.mjs';
import { createClosedQuestions } from '../history-closed-questions.mjs';
import { t } from '../i18n.mjs';
import { hhmm } from '../client-format.mjs';
import { relTime } from '../dom.mjs';
import { paintOriginHead } from '../origin-head.mjs';

export function createHistoryBoundaries(dependencies) {
  const {
    $, canCompactHere, fitPrompt, historyBodies, paintContextStrip, paintedFloor, requestCompaction, state,
    submit, thread,
  } = dependencies;
  /** 区切り・頭の行の入れ物（発言の外の、この画面が置く行はここで作る） */
  const block = className => el('div', className);
  function compactionBoundary(entry, open) {
    const m = block('m compaction-boundary');
    historyBodies.compaction(m, { entry, open, sessionId: state.current, retry: entry.phase === 'failed' && canCompactHere() ? requestCompaction : undefined });
    return m;
  }

  /**
   * 「記録から組み立て直しました」の区切り。畳んだときは 1 行、開くと渡した内訳（発言・索引・直近のやりとりの数と
   * ファイル・コマンドの先頭のいくつか）と、「渡した全文を開く」（handoff-<sha>.json。Pleiad の記録の写し）を出す。
   * エージェントが前の会話を受け付けず、記録を新しい会話へ引き継いで送り直した区切り（kind: recover。docs/specs/host.md）は、その旨の 1 行にする
   */
  function rebuildBoundary(entry) {
    const m = block(`m compaction-boundary rebuild-boundary${entry.phase === 'start' ? ' rebuild-running' : ''}`);
    historyBodies.rebuild(m, { entry, open: anchor => dependencies.filePreview.open({ path: entry.ref, line: null }, anchor) });
    return m;
  }

  /** 外で作った会話を Pleiad で続けた所の 1 行（docs/specs/web.md）。面を持たない弱い字 */
  function handoffBoundary() {
    const m = block('m handoff-line');
    m.textContent = t('session.origin.continued');
    return m;
  }

  /** 画面に描く提示。本文が印のままの提示・原本の情報を持つ提示には、本文・原本を取る URL が使う会話の id を足す */
  function paintable(p) {
    return withPresentSession(savedEvent(p), state.current);
  }

  function paintCompactions() {
    paintHistoryBoundaries({
      thread, floor: paintedFloor(), compactions: state.compactions, rebuilds: state.rebuilds, handoff: state.handoff,
      append: dependencies.append, compactionBoundary, rebuildBoundary, handoffBoundary,
    });
    // 外で作った会話の頭（今の会話の一覧の行から。一覧に無い会話では出さない）
    const row = state.sessions?.find(item => item.id === state.current);
    if (row && dependencies.agentLogo) {
      paintOriginHead({
        thread, floor: paintedFloor(), row, label: dependencies.labelOf?.(row.backend) ?? row.backend, logo: dependencies.agentLogo,
        append: dependencies.append, relative: relTime, block,
        paintFacts: (target, facts) => historyBodies.originFacts(target, { facts }),
      });
    }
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

  /** 記録からの組み立て直しの区切り（contextRebuild イベント）。ほかの会話の分は捨てる */
  function acceptRebuild(event) {
    if (event.sessionId !== state.current) return;
    if (event.phase === 'start') {
      state.rebuildPhase = event;
      const index = state.rebuilds.findIndex(item => item.id === event.id);
      if (index >= 0) state.rebuilds[index] = event; else state.rebuilds.push(event);
      paintCompactions();
    } else if (event.phase === 'complete' || event.phase === 'failed') {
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
