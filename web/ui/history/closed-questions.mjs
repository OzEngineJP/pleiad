import { el } from '../../dom.mjs';

/** 質問への答えを選択肢のラベルで読める形に戻す。 */
export function shownQuestionAnswer(q, raw) {
  const byKey = new Map((q.options ?? []).map(o => [String(o.value ?? o.label ?? ""), o.label ?? ""]));
  return (Array.isArray(raw) ? raw : String(raw ?? "").split(", ")).map(v => byKey.get(v) ?? v).join(", ");
}

// ---------------------------------------------------------------- 答えられずに閉じた質問（Issue #231）
// 中断・再起動・失敗などで、人が答える前に閉じた質問。閉じた理由と時刻を添えて、閉じた時刻の位置に同じ選択肢で出し直す。
// 「答えを送る」は選んだ答えを発言として送り（入力欄に書きかけがあれば足すだけ）、「もう一度聞く」は同じ質問を出し直すよう頼む。
// 後に人の発言がある（もう続けた）なら、ボタンは出さない
const CLOSED_QUESTION_REASONS = new Set(['user', 'update', 'quit', 'hostAway', 'restart', 'limit', 'auth', 'settings', 'timeout', 'error', 'turnEnded', 'stopped']);
export function createClosedQuestions({ thread, getSession, paintedFloor, append, projectQuestion, t, hhmm, getPrompt, fitPrompt, submit }) {
  let closedQuestions = [];
  const closedQuestionControls = new WeakMap();
  function closedQuestionReason(reason) {
    // i18n-dynamic: chat.closedQuestion.reason
    return t(`chat.closedQuestion.reason.${CLOSED_QUESTION_REASONS.has(reason) ? reason : 'stopped'}`);
  }
  function replace(items = []) {
    closedQuestions = items ?? [];
  }
  function accept(event) {
    if (event.sessionId !== getSession() || !Array.isArray(event.items)) return;
    const ids = new Set(event.items.map(item => item.id));
    replace([...closedQuestions.filter(item => !ids.has(item.id)), ...event.items]);
    paint();
  }
  function paint() {
    const items = closedQuestions;
    const keep = new Set(items.map(item => item.id));
    for (const row of thread.querySelectorAll('.mw[data-closed-question]')) if (!keep.has(row.dataset.closedQuestion)) row.remove();
    const floor = paintedFloor();
    const userAts = [...thread.querySelectorAll('.m.user[data-at]')].map(node => Date.parse(node.dataset.at)).filter(Number.isFinite);
    for (const item of items) {
      const at = Number(item.at);
      let row = thread.querySelector(`.mw[data-closed-question="${CSS.escape(String(item.id))}"]`);
      if (!row) {
        // 手前の発言をまだ描いていない範囲の質問は描かない（区切りと同じ）
        if (floor && Number.isFinite(floor.at) && !(at > floor.at)) continue;
        const m = closedQuestionCard(item);
        if (!m) continue;
        // 中断で「別の場所で処理された」に畳まれた元のカードは、閉じた質問のカードに置き換える
        thread.querySelector(`.mw[data-key="perm:${CSS.escape(String(item.id))}"]`)?.remove();
        row = append(m, `closed-question:${item.id}`);
        row.dataset.closedQuestion = item.id;
        const after = [...thread.querySelectorAll('.mw:not([data-compaction-id]):not([data-closed-question])')].find(message => {
          const when = Date.parse(message.querySelector('.m[data-at]')?.dataset.at ?? '');
          return Number.isFinite(when) && when > at;
        });
        after?.before(row);
      }
      if (userAts.some(when => when > at)) closedQuestionControls.get(row.querySelector('.m.card'))?.finish('');
    }
  }
  /** 閉じた質問のカードのボタンを下げる（答えを送った・後に発言がある）。note があれば代わりに出す */
  function closedQuestionCard(item) {
    const questions = item.questions;
    if (!Array.isArray(questions) || !questions.length) return null;
    const m = el('div', 'm card closed-question');
    const project = projectQuestion(m);
    const closed = [closedQuestionReason(item.reason), hhmm(Number(item.at))].filter(Boolean).join(' · ');
    let settled;
    let result;
    const paint = () => project({ questions, closed, settled, result, answer, askAgain });
    function finish(note) {
      if (settled !== undefined) return;
      settled = note;
      m.classList.add('done');
      m.closest('.mw')?.classList.add('done');
      paint();
    }
    function reply(text) {
      return replyToClosedQuestion(text, finish, (note) => { result = note; paint(); });
    }
    function answer(answers) {
      return reply(t('chat.closedQuestion.answerText', {
        answers: questions.map(q => `- ${q.question}: ${shownQuestionAnswer(q, answers[q.question])}`).join('\n'),
      }));
    }
    function askAgain() {
      return reply(t('chat.closedQuestion.askAgainText', { questions: questions.map(q => `- ${q.question}`).join('\n') }));
    }
    closedQuestionControls.set(m, { finish });
    paint();
    return m;
  }
  /** 閉じた質問への答え・聞き直しの頼みを送る。入力欄に書きかけがあれば、消さずに後ろへ足して欄へ戻す */
  async function replyToClosedQuestion(text, finish, showResult) {
    const prompt = getPrompt();
    if (String(prompt.value ?? '').trim()) {
      prompt.value = `${String(prompt.value).replace(/\s+$/, '')}\n\n${text}`;
      fitPrompt();
      prompt.focus();
      showResult(t('chat.closedQuestion.filled'));
      return;
    }
    prompt.value = text;
    fitPrompt();
    finish(t('chat.closedQuestion.sent'));
    await submit();
  }

  return { replace, accept, paint };
}
