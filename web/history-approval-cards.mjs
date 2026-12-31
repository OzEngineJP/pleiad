import { desktopBridge, remoteBridge } from './shell-bridge.mjs';
import { isOtherHost, isOwnHost } from './host-ref.mjs';
import { t } from './i18n.mjs';
import { writeClipboard } from './clipboard.mjs';
import { el } from './dom.mjs';
import { show } from './motion.mjs';
import { approvalTarget } from './approval-summary.mjs';
import { approvalApps, approvalHeading, approvalSaid, lockWaitBox, relayLabel } from './computer-use.mjs';
import { approvalChange, changeHeading, changeWord, settingApprovalPresentation } from './setting-change.mjs';
import { settledLine as handoffSettledLine } from './browser-handoff-card.mjs';
import { chromeSettledLine } from './chrome-wait-card.mjs';
import { shownQuestionAnswer } from './history-closed-questions.mjs';
import { mountSecretRequest } from './history-approvals.mjs';
import { bundleOf, fadeIn, markRunning, markWaiting, swapHeight } from './tool-bundle.mjs';

/** Mount approval cards against a single conversation surface and its shared host snapshot. */
export function createHistoryApprovalCards({
  approvals, historyBodies, historyActions, handoffActions, historyBrowser, activity, closeTurnEl,
  thread, wrap, append, hhmm, fetchToolInput, chromeAgentName, reportPanelError,
  currentSession, findToolCard, lastComputerCard, allowPersistentApproval, isRunningHere,
  openConversation, openTask, openBrowserScreen, takeOverOnDevice, connectionGeneration, recordWaiting,
}) {
  const computerStates = new Map();

  // ---------------------------------------------------------------- コンピューターの操作
  // 止める・別の会話を待つ・承認カード（docs/specs/desktop.md）。行と塊は web/render.mjs・web/tool-bundle.mjs、中身は web/computer-use.mjs

  /** 塊の「止める」。その会話の走っているターンに止めた印を付ける（Esc と同じ。ターンは続き、エージェントには止められたと返る）。リモートの端末からも押せる */
  async function stopComputer(bundle) {
    if (!currentSession()) return;
    bundle.setStopping(true);
    // 応答が来ないまま押せなくならないよう、一定時間で戻す（サーバーが知らないコマンドは黙って捨てられる）
    const silent = new Promise((_, reject) => setTimeout(() => reject(new Error(t("timeline.computer.bundle.stopFailed"))), 8000));
    try {
      const r = await Promise.race([historyActions.stopComputer(currentSession()), silent]);
      if (r?.stopped === false) bundle.setStopping(false);
    } catch (e) {
      bundle.setStopping(false, e.message);
    }
  }

  /** 別の会話が操作中で待っている行を外し、行を戻す */
  function clearLockWait(box) {
    const row = box.closest?.(".tc");
    box.remove();
    const shell = row?.querySelector(".tc-details");
    if (shell && !row.querySelector(".tc-appr")) show(shell);
  }

  /** この会話の computer.state に合わせて、走っているコンピューターの行を「別の会話（{題}）が操作中です。終わったら続けます」にする / 戻す */
  function paintComputerWait() {
    const ev = computerStates.get(currentSession());
    // 開き直した会話でロックを持っている（操作中）なら、最後の塊に「止める」を出す。履歴から作った塊は走っている行を持たない
    const bundles = [...thread.querySelectorAll(".bundle.cu")].map((n) => n.bundle).filter(Boolean);
    for (const b of bundles) b.setOperating(Boolean(ev) && b === bundles.at(-1), stopComputer);
    const rows = [...thread.querySelectorAll(".tc.tc-computer.tc-running")];
    const row = ev?.state === "waiting" ? rows.at(-1) : null;
    for (const box of thread.querySelectorAll(".tc-lockwait")) if (box.closest?.(".tc") !== row) clearLockWait(box);
    if (!row || row.querySelector(".tc-lockwait, .tc-appr")) return;
    const details = row.querySelector(".tc-details"), host = row.closest(".in") ?? row;
    const box = lockWaitBox(ev.holder, ev.since, openConversation, historyBodies.computerWait);
    swapHeight(host, () => { if (details) details.hidden = true; row.append(box); });
    fadeIn(box);
    bundleOf(row)?.reveal(row);
  }

  function onComputerState(ev) {
    if (!ev.sessionId) return;
    if (ev.state === "running" || ev.state === "waiting") computerStates.set(ev.sessionId, ev);
    else computerStates.delete(ev.sessionId);
    if (ev.sessionId === currentSession()) paintComputerWait();
  }

  /** アプリの承認を出す行。ツールの行が分かればその行、無ければ今の塊の最新の行（待っているのは今の呼び出しなので）。見つからなければ null（単独のカード） */
  function computerApprovalRow(ev) {
    const live = (row) => (row?.isConnected && row.classList.contains("tc-computer") && (row.classList.contains("tc-at-end") || bundleOf(row)?.live) ? row : null);
    // 中継された承認（委譲の子の分）は、こちらの塊の行ではない
    if (relayLabel(ev.title)) return null;
    if (ev.toolUseID) return live(findToolCard(ev.toolUseID));
    return live(lastComputerCard());
  }

  /**
   * アプリの承認（permission の computerApp）。見出しは「{エージェント} に「{アプリ}」の操作を許可しますか？」、答えは
   * 「常に許可」（文字だけ）・「拒否」（薄い面）・「この会話で許可」（塗り）。置き場はツールの承認と同じ（塊の最新の行の場所 / 単独のカード）
   */
  function computerApproval(ev, approval, row, into = null, { suppressDetails = false } = {}) {
    const heading = approvalHeading(approval);
    const m = el('div', row ? 'tc-appr' : 'm card');
    const project = historyBodies.actionApproval(m);
    const details = row?.querySelector('.tc-details');
    const host = row?.closest('.in') ?? row;
    const computer = { approval, heading, extra: relayLabel(ev.title) };
    const allowLabel = t('chat.computerApproval.allowSession');
    const alwaysLabel = ev.canAlways === false ? undefined : t('chat.approval.always');
    let status, offline, settled;
    const paint = () => project({ computer, heading, allowLabel, alwaysLabel, status, offline, settled,
      inlineId: row ? ev.id : undefined, decide: settle,
      openDetail: ev.remote && !suppressDetails ? () => openTask(ev.remote.taskId) : undefined });
    const collapse = (text, at) => {
      m.classList.add('done');
      m.closest('.mw')?.classList.add('done');
      settled = { text, at };
      paint();
    };
    async function settle(choice) {
      if (status?.sending) return;
      const ok = choice !== 'deny';
      const scope = choice === 'always' ? 'always' : 'session';
      const action = ok ? (choice === 'always' ? alwaysLabel : allowLabel) : t('chat.approval.deny');
      status = { sending: t('chat.approval.sending', { action }), startedAt: Date.now() };
      if (row) {
        m.classList.add('sending');
        if (!ok) row.dataset.denied = '1';
      }
      paint();
      try {
        await historyActions.decide(ev.id, ok ? { allow: true, always: scope === 'always', scope } : { allow: false });
      } catch (error) {
        if (row) {
          m.classList.remove('sending');
          if (!ok) delete row.dataset.denied;
        }
        if (alreadyResolved(error, ev.id)) { status = undefined; foldElsewhere(ev.id); return; }
        status = { error: `✕ ${t('chat.approval.sendFailedInline', { action, error: error.message })}` };
        if (m.isConnected) paint();
        return;
      }
      if (!m.isConnected || settled) return;
      if (row) {
        swapHeight(host, () => {
          m.remove();
          if (details) show(details);
          row.classList.remove('tc-waiting');
          if (ok) {
            const text = approvalSaid(scope, true, approval);
            row.updateToolHeading(parts => [...parts, { tag: 'span', className: 'tc-note tc-said', text }]);
          }
          const finished = row.classList.contains('tc-done') || row.classList.contains('tc-error');
          if (!finished && ok) markRunning(row);
          else if (!finished) row.paintStatus({ text: t('chat.approval.denied') });
        });
        bundleOf(row)?.paint();
        activity.afterPermission(undefined, { suspend: ok });
      } else {
        collapse(approvalSaid(scope, ok, approval), hhmm(new Date()));
        activity.afterPermission(ok ? t('activity.runningTool', { tool: 'pleiad_computer' }) : t('activity.continuing'));
      }
    }
    if (row) {
      m.setAttribute('role', 'group');
      m.dataset.permId = ev.id;
      m.setAttribute('aria-label', `${t('chat.approval.headingMark')}: ${heading}`);
      markWaiting(row);
      swapHeight(host, () => { if (details) details.hidden = true; row.append(m); paint(); });
      fadeIn(m);
      bundleOf(row)?.reveal(row);
      openCards.add(ev.id, { el: m, sending: () => Boolean(status?.sending),
        fold: () => foldApprovalRow(ev.id, { box: m, row, details, host }) });
    } else {
      placeCard(m, ev, into);
      paint();
      registerRelayCard(ev, { m, isDone: () => Boolean(settled), isSending: () => Boolean(status?.sending),
        drawFold: text => collapse(text), setOnline: online => {
          if (settled || status?.sending) return;
          offline = online ? undefined : t('chat.approval.relay.offline', { host: ev.remote.hostName });
          paint();
        },
      });
    }
    return m;
  }

  // 設定の操作結果を、すでに畳んだカードの文言へ反映する。カードの開閉は待ち一覧で決まる。
  const settingCardsOpen = new Map();

  /** 承認カードの決着（settingApproval イベント）を、カードの 1 行の言葉にする。許可した・できなかったは操作の言葉（「送信を許可した」など） */
  function settingOutcomeText(change, outcome) {
    if (outcome === "allowed") return changeWord(change, "allowed");
    if (outcome === "denied") return t("chat.approval.denied");
    if (outcome === "failed") return changeWord(change, "failed");
    return t("chat.settingApproval.withdrawn");
  }

  function settleSettingCards(ev) {
    for (const entry of settingCardsOpen.get(ev.requestId) ?? []) entry.setOutcome(ev.outcome);
    settingCardsOpen.delete(ev.requestId);
  }

  function trackSettingCard(ev, m, sending, collapse, outcomeText) {
    const requestId = ev.settingChange?.requestId ?? ev.secretRequest?.requestId;
    let outcome;
    if (requestId) {
      if (!settingCardsOpen.has(requestId)) settingCardsOpen.set(requestId, new Set());
      settingCardsOpen.get(requestId).add({ m, setOutcome(value) {
        outcome = value;
        if (m.classList.contains('done')) collapse(outcomeText(outcome));
      } });
    }
    openCards.add(ev.id, {
      el: m,
      sending,
      fold: ({ by }) => {
        const threadCard = m.closest('.th-perms .mw');
        if (threadCard) { threadCard.remove(); return; }
        if (!by) { (m.closest('.mw') ?? m).remove(); return; }
        collapse(outcome ? outcomeText(outcome) : t('chat.approval.elsewhere'));
      },
    });
    return fallback => outcome ? outcomeText(outcome) : fallback ? outcomeText(fallback) : t('chat.approval.elsewhere');
  }

  /**
   * 設定の変更などの guarded の操作の承認（permission の settingChange）。会話の単独のカード: 呼び出しは承認を待たずに返り、カードはターンが終わっても残るので、
   * ツールの行の下には置かない（閉じた塊の中に隠れる）。ボタンは「拒否」と塗りの許可（操作の言葉。設定なら「変更を許可」、送信なら「送信を許可」）だけ（「常に許可」は出さない）。
   * 答えには出したカードの受領証を添える（サーバーが照合する）。押したら「◯◯を送っています…」でボタンを止め、受け取られてから 1 行に畳む
   * （失敗したら押す前の形に戻って押し直せる）。別の端末での回答・取り下げは待ち一覧への反映で畳む。
   */
  function settingChangeApproval(ev, change, into = null) {
    const m = el('div', 'm card');
    const project = historyBodies.actionApproval(m);
    const heading = changeHeading(change);
    const setting = { setting: settingApprovalPresentation(change), heading, extra: relayLabel(ev.title) };
    const allowLabel = changeWord(change, 'allow');
    let status, settled;
    const paint = () => project({ heading, setting, allowLabel, status, settled, decide: settle });
    const collapse = (text) => {
      m.classList.add('done');
      m.closest('.mw')?.classList.add('done');
      settled = { text, at: settled?.at ?? hhmm(new Date()) };
      paint();
    };
    async function settle(choice) {
      if (status?.sending) return;
      const ok = choice === 'allow';
      const action = ok ? allowLabel : t('chat.approval.deny');
      status = { sending: t('chat.approval.sending', { action }), startedAt: Date.now() };
      paint();
      try {
        await historyActions.decide(ev.id, { receipt: change.receipt, allow: ok });
      } catch (error) {
        if (!m.isConnected) return;
        if (alreadyResolved(error, ev.id)) return collapse(resultText());
        status = { error: `✕ ${t('chat.approval.sendFailedInline', { action, error: error.message })}` };
        paint();
        return;
      }
      if (m.isConnected) collapse(resultText(ok ? 'allowed' : 'denied'));
    }
    placeCard(m, ev, into);
    paint();
    const resultText = trackSettingCard(ev, m, () => Boolean(status?.sending), collapse, outcome => settingOutcomeText(change, outcome));
    return m;
  }

  /**
   * 秘密情報の入力のカード（permission の secretRequest）。
   * AI が secrets.request で人に値を頼んだ。値は画面から保存先へ直に送り（secrets.answerRequest）、AI には保存した名前だけが後で届く。
   * カードは承認カードと同じ並びで、ターンが終わっても残る。保存・やめると 1 行に畳む。
   */
  function secretRequestCard(ev, into = null) {
    return mountSecretRequest(ev, {
      project: historyBodies.secretRequest,
      actions: historyActions,
      place: (row, event) => placeCard(row, event, into),
      track: trackSettingCard,
      formatTime: hhmm,
      alreadyResolved,
    });
  }

  // ---------------------------------------------------------------- 質問カード
  // 質問は「危ないから承認する」ツールではなく、**こちらに聞いている**ツール。
  // 承認チャネルはそのまま使い（core は保留・猶予をこの経路で面倒を見ている）、
  // UI だけ専用のものにする。core が permission.kind === "question" として正規化して送ってくる。

  /** 承認・質問のカードを置く。into を渡すとその筋（バックグラウンドのダイアログの子の会話）へ、無ければ会話へ */
  function placeCard(m, ev, into) {
    if (into) { into.append(wrap(m, `perm:${ev.id}`)); return; }
    append(m, `perm:${ev.id}`);
    m.scrollIntoView({ block: "nearest" });   // あなたを待っている。見えていないと止まったまま
  }

  function questionCard(ev, into = null, { suppressDetails = false } = {}) {
    if (ev.answerable === false) return othersCard(ev, into);
    const questions = Array.isArray(ev.questions) ? ev.questions : [];
    if (!questions.length) return null;

    const m = el("div", "m card");
    const project = historyBodies.question(m);
    const openDetail = ev.remote && !suppressDetails ? () => openTask(ev.remote.taskId) : undefined;
    let status;
    let settled;
    let settledInHeading = false;
    let online = ev.remote?.online !== false;
    const draw = () => project({
      questions, title: ev.title, host: ev.remote?.hostName, status, settled, settledInHeading,
      offline: online ? undefined : t("chat.approval.relay.offline", { host: ev.remote.hostName }),
      openDetail, answer: settle,
    });

    function finish(line, inHeading = false) {
      settled = line;
      settledInHeading = inHeading;
      status = undefined;
      m.classList.add("done");
      m.closest(".mw")?.classList.add("done");
      draw();
    }

    async function settle(answers) {
      if (!online || status?.sending || settled !== undefined) return;
      status = { sending: t("chat.ask.sending"), startedAt: Date.now() };
      draw();
      try {
        await historyActions.answer(ev.id, answers);
      } catch (e) {
        if (settled !== undefined) return;
        status = undefined;
        if (alreadyResolved(e, ev.id)) return foldElsewhere(ev.id);
        status = { error: `✕ ${t("chat.ask.sendFailedInline", { error: e.message })}` };
        draw();
        return;
      }
      if (settled !== undefined || !m.isConnected) return;
      finish(answers
        ? questions.map(q => `${q.header || q.question}: ${shownQuestionAnswer(q, answers[q.question])}`).join(" / ")
        : t("chat.ask.skipped"));
      activity.afterPermission();
    }

    draw();
    placeCard(m, ev, into);
    registerRelayCard(ev, {
      m, question: true,
      isSending: () => Boolean(status?.sending),
      isDone: () => settled !== undefined,
      setOnline(value) { online = value; if (settled === undefined) draw(); },
      drawFold: line => finish(line, true),
    });
    return m;
  }


  // ---------------------------------------------------------------- 承認カード
  // モーダルは使わない。ブラウザのダイアログは以降のイベントを止めるうえ、
  // 会話の流れから目を離させる（＝離れさせない、という価値命題に反する）。

  /**
   * ツールの承認を、走っているまとまりの最新の行の場所に出す（許可・拒否をその場で押せる）。決着したらカードが縮んで普通の行に戻り、
   * まとまりに残る（外に ◇ の 1 行を残さない）。行は「動詞・主役・補足」の並びのまま、押したら 3 つのボタンを止めて受け取りを待つ
   */
  function rowApprovalCard(ev, row, { activity: act = activity } = {}) {   // act: 稼働表示の持ち主（既定は主。子の会話の窓は自分の実例のもの）
    const details = row.querySelector(".tc-details");
    const line = row.querySelector(".tc-line");
    const host = row.closest(".in") ?? row;
    const box = el("div", "tc-appr");
    box.setAttribute("role", "group");
    box.dataset.permId = ev.id;
    const parts = Array.from(line.querySelectorAll(".tc-label, .tc-server, .tc-main, .tc-note"),
      node => ({ className: node.className, text: node.textContent, title: node.title || undefined }));
    // 書き込みは行数を補足に（行の右端の結果は、書き終えてから出る）
    const change = row.toolChange;
    if (change && !change.del && change.add && !parts.some(part => part.className === 'tc-note'))
      parts.push({ className: 'tc-note', text: t("timeline.result.lines", { count: change.add, n: change.add }) });
    box.setAttribute("aria-label", `${t("chat.approval.headingMark")}: ${line.querySelector(".tc-label")?.textContent ?? ""} ${line.querySelector(".tc-main")?.textContent ?? ""}`.trim());

    const canAlways = ev.canAlways && allowPersistentApproval();
    const original = ev.editableField ? ev.input?.[ev.editableField] : null;
    const editableText = typeof original === 'string' && original.length <= 1_000_000 ? original.replace(/\r\n?/g, '\n') : undefined;
    const project = historyBodies.inlinePermission(box);
    let status;
    const paint = () => project({ parts, editableText, canAlways, status, decide: settle });
    const verb = (ok, forever) => (ok ? (forever ? t("chat.approval.always") : t("chat.approval.allow")) : t("chat.approval.deny"));

    const settle = async ({ allow: ok, always: forever, editedInput }) => {
      if (box.dataset.sending) return;
      box.dataset.sending = "1";
      box.classList.add("sending");
      // 拒否の印は送る前に付ける（確認より先に結果が届いても、失敗と数えない）。送れなかったら外す
      const change = row.toolChange;
      if (!ok) { row.dataset.denied = "1"; row.toolChange = null; }
      status = { sending: t("chat.approval.sending", { action: verb(ok, forever) }), startedAt: Date.now() };
      paint();
      try {
        await historyActions.decide(ev.id, { allow: ok, always: forever, editedInput });
      } catch (e) {
        if (!box.isConnected) return;
        delete box.dataset.sending;
        box.classList.remove("sending");
        if (!ok) { delete row.dataset.denied; row.toolChange = change; }
        if (alreadyResolved(e, ev.id)) return foldElsewhere(ev.id);
        status = { error: `✕ ${t("chat.approval.sendFailedInline", { action: verb(ok, forever), error: e.message })}` };
        paint();
        return;
      }
      if (!box.isConnected) return;
      // カードを行に戻す。補足は「許可した」「常に許可した」、拒否は右端に弱い字で「拒否した」（失敗ではない。変更にも数えない）
      swapHeight(host, () => {
        box.remove();
        show(details);
        row.classList.remove("tc-waiting");
        const said = ok ? (forever ? t("chat.approval.allowedAlways") : t("chat.approval.allowed")) : "";
        row.updateToolHeading(parts => {
          const updated = parts.filter(part => part.className !== 'tc-note');
          if (said) updated.push({ tag: 'span', className: 'tc-note', text: said });
          return updated;
        });
        // 結果が確認より先に届いていたら（tc-done / tc-error）、終わった行に弧を付けない
        const finished = row.classList.contains("tc-done") || row.classList.contains("tc-error");
        if (ok) { if (!finished) markRunning(row); }
        else if (!finished) row.paintStatus({ text: t("chat.approval.denied") });
      });
      bundleOf(row)?.paint();
      act.afterPermission(undefined, { suspend: ok });
    };
    markWaiting(row);
    swapHeight(host, () => { details.hidden = true; row.append(box); paint(); });
    fadeIn(box);
    bundleOf(row)?.reveal(row);
    // よそで片付いた。行へ戻すだけ（どう答えたかは分からない。結果はツールの流れで届く）
    openCards.add(ev.id, { el: box, sending: () => Boolean(box.dataset.sending), fold: () => foldApprovalRow(ev.id, { box, row, details, host, act }) });
    return box;
  }

  /** ツールの行の中の承認を、答えを待たずに畳んで普通の行へ戻す（rowApprovalCard・computerApproval の行） */
  function foldApprovalRow(id, { box, row, details, host, act = activity }) {
    if (!box.isConnected) return;   // 答えて、もう行へ戻っている
    swapHeight(host, () => {
      box.remove();
      if (details) show(details);
      row.classList.remove("tc-waiting");
    });
    bundleOf(row)?.paint();
    act.afterPermission();
  }

  /**
   * Chrome の操作待ちのカード（waitingCards の browserHandoff。web/browser-handoff-card.mjs）。ターンが終わっても残り、
   * 一覧の同じカードで中身を替え、一覧から消えたら畳む。
   */
  const handoffCards = new Set();
  /** Chrome の操作待ちのカードの見出しの名前を引き直す（エージェントの一覧・会話の一覧が届いた後）。外れたカードは台帳から落とす */
  function renameHandoffCards() {
    for (const rename of [...handoffCards]) if (!rename()) handoffCards.delete(rename);
  }
  function browserHandoffCard(ev, into = null) {
    const m = el("div", "m card");
    const card = el("div", "card");
    m.append(card);
    const project = historyBodies.browserHandoff(card);
    let handoff = ev.browserHandoff, settled, busy = false, copied = false, copyTimer, status;
    const target = () => handoff.targetSessionId ?? ev.targetSessionId ?? ev.sessionId;
    // カードの持ち主のホスト（approvals の記録）。分からないときは手元へ送らずに失敗させる（安全な側に倒す）
    const cardHost = () => approvals.hostOf?.(ev.id) ?? null;
    const cardHostOrFail = () => {
      const host = cardHost();
      if (!host) throw Object.assign(new Error(t('chat.browserHandoff.unknownHost')), { code: 'unknown-id' });
      return host;
    };
    const paint = () => project({ handoff, settled, busy, copied, status, remote: isOtherHost(cardHost()) || Boolean(remoteBridge(window)),
      canOpenScreen: true, onHostScreen: isOwnHost(cardHost()), agent: handoff.agent || chromeAgentName(target()), choose, copy });
    async function choose(action) {
      if (busy || settled) return;
      const id = target();
      if (action === 'openScreen') { void openBrowserScreen(id, handoff.tabId, cardHost()).catch(reportPanelError); return; }
      busy = true;
      status = undefined;
      paint();
      try {
        switch (action) {
          case 'decline': await handoffActions.decide(ev.id, { allow: false }); break;
          case 'resume': await historyBrowser.resume({ sessionId: id, hostId: cardHostOrFail() }); break;
          case 'takeOver': await historyBrowser.takeOver({ sessionId: id, hostId: cardHostOrFail() }); break;
          case 'operateHere': await takeOverOnDevice(id, handoff.tabId, cardHostOrFail()); break;
          case 'enable': await handoffActions.enableChrome(cardHostOrFail()); break;
          case 'consent': await handoffActions.consentChrome(cardHostOrFail()); break;
          case 'connect': await handoffActions.connectChrome(); break;
          case 'raiseDialog': await handoffActions.raiseChromeDialog(); break;
        }
      } catch (error) {
        if (error?.code !== 'ALREADY_RESOLVED') status = { error: `✕ ${t('chat.browserHandoff.failed', { error: error?.message ?? String(error) })}` };
      } finally {
        busy = false;
        // 応答を待つ間に一覧から消えていたら（決着の便りが先に届いた）、通知のときと同じ決着で畳む。失敗を表示中は畳まない
        if (!settled && (status?.error || !foldIfResolved(ev.id)) && m.isConnected) paint();
      }
    }
    async function copy(address) {
      if (await writeClipboard(address)) {
        copied = true;
        clearTimeout(copyTimer);
        copyTimer = setTimeout(() => { copied = false; if (m.isConnected && !settled) paint(); }, 2000);
      } else status = { error: t('settings.browser.agentBrowser.setup.copyFailed') };
      if (m.isConnected && !settled) paint();
    }
    placeCard(m, ev, into);
    paint();
    handoffCards.add(() => {
      if (!m.isConnected || settled) return false;
      if (!busy) paint();
      return true;
    });
    registerRelayCard(ev, { m, card, isDone: () => Boolean(settled), isSending: () => busy,
      settled: settledEv => handoffSettledLine(t, settledEv), setOnline: () => {},
      drawFold: line => { settled = line; clearTimeout(copyTimer); card.classList.add('done'); paint(); },
      onUpdate: patch => { handoff = { ...handoff, ...patch.browserHandoff }; if (!busy && !settled) paint(); } });
    return m;
  }

  /**
   * 端末の依頼元に出る、ホストの Chrome の操作待ちのカード（web/chrome-wait-card.mjs）。1 会話 1 枚。
   * 状態の変わり（setup → permission → denied）は一覧の同じカードで中身を替え、一覧から消えたら ◇ の 1 行に縮む。
   * 「許可」は出さない。押せるのは「Chrome を使わずに続けてもらう」（子へは「人が Chrome を使わずに続けるよう選んだ」と返る）
   */
  function chromeWaitCard(ev, into = null, { suppressDetails = false } = {}) {
    const m = el("div", "m card");
    const card = el("div", "card cw-card");
    card.setAttribute("role", "group");
    m.append(card);
    card.setAttribute("aria-label", `${t("chat.browserHandoff.headingMark")} ${ev.title ?? ""}`.trim());
    const project = historyBodies.chromeWait(card);
    let wait = ev.chromeWait, online = ev.remote.online !== false, status, settled, busy = false, ownSettlement = false;
    placeCard(m, ev, into);
    const host = ev.remote.hostName;
    const detail = !suppressDetails ? () => openTask(ev.remote.taskId) : undefined;
    const paint = () => project({ wait, host, online, title: ev.title, now: Date.now(), status,
      busy, settled, ownSettlement, openDetail: detail, skip });
    async function skip() {
      if (busy || settled || !online) return;
      busy = true;
      status = { sending: t('chat.chromeWait.skipSending'), startedAt: Date.now() };
      paint();
      try {
        await historyActions.decide(ev.id, { allow: false });
        status = undefined;
      } catch (error) {
        if (error?.code === 'ALREADY_RESOLVED') { if (!foldIfResolved(ev.id)) foldElsewhere(ev.id); }
        else status = { error: `✕ ${t('chat.chromeWait.skipFailed', { error: error?.message ?? String(error) })}` };
      } finally {
        busy = false;
        // 応答を待つ間に一覧から消えていたら（決着の便りが先に届いた）、通知のときと同じ決着で畳む。失敗を表示中は畳まない
        if (!settled && (status?.error || !foldIfResolved(ev.id)) && m.isConnected) paint();
      }
    }
    const timer = setInterval(() => { if (!m.isConnected || settled) clearInterval(timer); else paint(); }, 30_000);
    registerRelayCard(ev, { m, card, isDone: () => Boolean(settled), isSending: () => busy,
      doneLine: ({ by, allow }) => chromeSettledLine(t, { by, allow, reason: wait.reason, host }),
      drawFold: (line, own) => { settled = line; ownSettlement = own; clearInterval(timer); card.classList.add('done'); paint(); },
      setOnline: flag => { online = flag; if (!settled) { card.classList.toggle('relay-offline', !online); paint(); } },
      onUpdate: patch => { wait = { ...wait, ...patch.chromeWait }; if (!settled) paint(); } });
    paint();
    return m;
  }

  function permissionCard(ev, into = null, { suppressDetails = false } = {}) {
    if (ev.remote?.hostOnly) return hostOnlyCard(ev, into, { suppressDetails });
    if (ev.answerable === false) return othersCard(ev, into?.matches?.(".tc") ? null : into);
    if (ev.secretRequest?.requestId) return secretRequestCard(ev, into);
    const settingChange = ev.settingChange ? approvalChange(ev.settingChange) : null;
    if (settingChange) return settingChangeApproval(ev, settingChange, into);
    if (ev.browserHandoff) return browserHandoffCard(ev, into);
    if (ev.chromeWait && ev.remote) return chromeWaitCard(ev, into, { suppressDetails });
    const computerApp = ev.computerApp ? approvalApps(ev.computerApp) : null;
    if (computerApp) {
      const row = into?.matches?.(".tc") ? into : null;
      return computerApproval(ev, computerApp, row, row ? null : into, { suppressDetails });
    }
    if (into?.matches?.(".tc")) return rowApprovalCard(ev, into);
    const m = el("div", "m card");
    const project = historyBodies.permission(m);
    const canAlways = ev.canAlways && (ev.browserSite || allowPersistentApproval());
    const openDetail = ev.remote && !suppressDetails ? () => openTask(ev.remote.taskId) : undefined;
    let online = ev.remote?.online !== false;
    let input = ev.input;
    let inputLoaded = false;
    let inputLoading = false;
    let inputFailed = false;
    let status;
    let settled;

    function draw() {
      const original = ev.editableField ? input?.[ev.editableField] : undefined;
      project({
        title: ev.title, tool: ev.toolName, input, inputPreview: ev.inputPreview, browserSite: ev.browserSite,
        canAlways, host: ev.remote?.hostName, device: ev.remoteOrigin?.deviceName, status, settled, openDetail,
        offline: online ? undefined : t("chat.approval.relay.offline", { host: ev.remote.hostName }),
        target: settled === undefined ? undefined : approvalTarget(input),
        editableText: typeof original === 'string' && original.length <= 1_000_000 ? original : undefined,
        inputLoaded, inputLoading, inputFailed, loadInput: ev.lazyInput && !ev.browserSite ? loadInput : undefined,
        decide,
      });
    }

    async function loadInput() {
      if (inputLoading || inputLoaded || settled !== undefined) return;
      inputLoading = true;
      inputFailed = false;
      draw();
      try {
        const full = await fetchToolInput({ ...ev.lazyInput, id: ev.id, sessionId: ev.sessionId, waiting: true });
        if (settled !== undefined || !m.isConnected || !approvals.cards.has(ev.id)) return;
        input = full;
        inputLoaded = true;
      } catch {
        inputFailed = true;
      } finally {
        inputLoading = false;
        if (settled === undefined && m.isConnected) draw();
      }
    }

    function finish(line) {
      status = undefined;
      settled = line;
      m.classList.add("done");
      m.closest(".mw")?.classList.add("done");
      draw();
    }

    async function decide(choice) {
      if (!online || status?.sending || settled !== undefined) return;
      const { allow, always } = choice;
      const action = allow ? (always ? t("chat.approval.always") : t("chat.approval.allow")) : t("chat.approval.deny");
      status = { sending: t("chat.approval.sending", { action }), startedAt: Date.now() };
      draw();
      try {
        await historyActions.decide(ev.id, choice);
      } catch (e) {
        if (settled !== undefined || !m.isConnected) return;
        status = undefined;
        if (alreadyResolved(e, ev.id)) return foldElsewhere(ev.id);
        status = { error: `✕ ${t("chat.approval.sendFailedInline", { action, error: e.message })}` };
        draw();
        return;
      }
      if (settled !== undefined || !m.isConnected) return;
      const result = allow ? (always ? t("chat.approval.allowedAlways") : t("chat.approval.allowed")) : t("chat.approval.denied");
      finish(`${result} · ${hhmm(new Date())}`);
      activity.afterPermission(allow ? t("activity.runningTool", { tool: ev.toolName }) : t("activity.continuing"));
    }

    draw();
    placeCard(m, ev, into);
    registerRelayCard(ev, {
      m, isSending: () => Boolean(status?.sending), isDone: () => settled !== undefined,
      setOnline(value) { online = value; if (settled === undefined) draw(); },
      drawFold: finish,
    });
    return m;
  }

  /** ホストの画面でしか答えられない承認の知らせ（答えるボタンは無い。「詳細を見る」は作業の窓のそのタスクの詳細を開く） */
  function hostOnlyCard(ev, into = null, { suppressDetails = false } = {}) {
    return noticeCard(ev, into, historyBodies.hostApproval, { title: ev.title ?? "", host: ev.remote.hostName,
      client: remoteBridge(window) ? 'mobile' : desktopBridge(window) ? 'desktop' : 'browser',
      openDetail: suppressDetails ? undefined : () => openTask(ev.remote.taskId) });
  }

  /**
   * 組織のチャンネルで、この人が答えられない承認の知らせ（ホストが ev.answerable === false を付けて送る）。
   * 答えるボタンは無く、誰の承認待ちかだけを出す。答えられたら「〇〇が許可した」の 1 行に畳む（docs/specs/host.md）。
   */
  function othersCard(ev, into = null) {
    return noticeCard(ev, into, historyBodies.othersApproval,
      { title: ev.title ?? ev.toolName ?? "", waitingOn: typeof ev.waitingOn === "string" && ev.waitingOn ? ev.waitingOn : undefined },
      ev.kind === "question");
  }

  /** 答えるボタンの無い知らせのカード（ホストだけ・ほかの人）。片付いたら決着の 1 行を足して描き直す */
  function noticeCard(ev, into, body, props, question = false) {
    const m = el("div", "m card");
    const project = body(m);
    placeCard(m, ev, into);
    project(props);
    let settled = false;
    registerRelayCard(ev, { m, question, isDone: () => settled, drawFold: line => {
      settled = true;
      project({ ...props, settled: line });
    } });
    return m;
  }

  // 出ている承認・質問のカード（permission id → カードの集合。web/card-roll.mjs）。ほかで片付いたときに畳むための名簿。
  // 同じ承認のカードが 2 か所に出ることがある（ホストの子の承認は、依頼元の会話と作業の窓の詳細の両方）ので、id ごとに集合で持つ。
  // 端末の会話のカード（ev.remote）はホストのオフラインでボタンを止め、ホストで先に答えられたら 1 行に畳む。
  // ホストの側の子のカード（ev.remoteOrigin）は、端末で答えられたら 1 行に畳む（docs/specs/remote-relay.md）。
  const openCards = approvals.open;
  const isRouterError = err => err?.code === 'unknown-id' || err?.code === 'ambiguous-id' || err?.code === 'no-transport' || Boolean(err?.hostId);
  const alreadyResolved = (err, id) => err?.code === 'ALREADY_RESOLVED' || (!isRouterError(err) && !approvals.cards.has(id));
  const foldElsewhere = id => openCards.fold(id, { by: 'elsewhere' });
  /**
   * 応答を待つ間に一覧から消えたカードを、通知のときと同じ決着で畳む（web/history-approvals.mjs の takeDeferredFold）。
   * まだ一覧に残っていれば何もせず false（応答の後の描き直しは呼び出し側）。
   */
  const foldIfResolved = id => {
    if (approvals.cards.has(id)) return false;
    openCards.fold(id, approvals.takeDeferredFold?.(id) ?? { by: 'elsewhere' });
    return true;
  };
  let waitingTrace = false, waitingConnection;
  const tracedWaitingNodes = new WeakSet();

  function traceWaiting(phase, revision, { id }, surface) {
    const entry = { phase, revision, id, connectionId: waitingConnection, surface };
    console.debug('[waitingCards]', JSON.stringify(entry));
    recordWaiting(entry);
  }

  function traceWaitingDraw(card, node, surface) {
    if (!waitingTrace || !node || tracedWaitingNodes.has(node)) return;
    const revision = approvals.revision;
    const generation = connectionGeneration();
    requestAnimationFrame(() => {
      if (generation !== connectionGeneration() || !node.isConnected || tracedWaitingNodes.has(node)) return;
      tracedWaitingNodes.add(node);
      traceWaiting('drawn', revision, card, surface);
    });
  }

  function applyWaitingCards(ev) {
    if (ev.hostInstance !== approvals.host || !Number.isSafeInteger(ev.revision) || !Array.isArray(ev.cards)) return;
    if (waitingTrace) {
      waitingConnection = ev.connectionId;
      const phase = ev.revision > approvals.revision ? 'received' : 'ignored';
      for (const card of ev.cards) traceWaiting(phase, ev.revision, card);
    }
    approvals.apply(ev);
  }

  function registerRelayCard(ev, parts) {
    const { m, question = false, settled, doneLine, setOnline, drawFold, isDone, isSending, onUpdate } = parts;
    const fold = ({ by, allow, peer, settled: settledEv }) => {
      const threadCard = m.closest('.th-perms .mw');
      if (threadCard) { threadCard.remove(); return; }
      // 誰がどこで答えたか分からない決着（つなぎ直しで消えた・タスクが止まった）は、カードごと下げる
      if (!by) { (m.closest('.mw') ?? m).remove(); activity.afterPermission(); return; }
      if (isDone()) return;
      const what = question ? t("chat.approval.relay.answered") : allow ? t("chat.approval.allowed") : t("chat.approval.denied");
      // Chrome の操作待ちの中継は、ホストでつながった・断った・子が待つのをやめた、をカード自身の字で 1 行にする（◇ とその 1 行だけ）
      const own = doneLine && by !== "elsewhere" && by !== "handoff" ? doneLine({ by, allow, peer }) : null;
      // この端末（の別の窓）で答えた決着は、ふつうの承認と同じ「許可した · 時刻」。ホストで先に答えられたら「ホスト名で…」、ホストの子のカードは「端末名で…」。
      // 別の場所（別の窓・子の会話の側・ターンの終わりや中断）で片付いたものは、どう答えたかを問わず「別の場所で処理されました · 時刻」
      // 組織のチャンネルでほかの人が答えたもの（by: 'person'、peer はその人の名前）は「〇〇が許可した · 時刻」
      const line = by === "handoff" && settled ? `${settled(settledEv)} · ${hhmm(new Date())}` : by === "elsewhere" ? `${t("chat.approval.elsewhere")} · ${hhmm(new Date())}`
        : by === "person" ? (peer ? t("chat.approval.answeredByPerson", { person: peer, what, time: hhmm(new Date()) }) : `${t("chat.approval.answeredBySomeone", { what })} · ${hhmm(new Date())}`)
        : ev.remote ? (by === "device" ? `${what} · ${hhmm(new Date())}` : t("chat.approval.relay.answeredByHost", { host: peer || ev.remote.hostName, what, time: hhmm(new Date()) }))
        : t("chat.approval.relay.answeredByDevice", { device: peer || ev.remoteOrigin?.deviceName || "", what, time: hhmm(new Date()) });
      m.classList.add("done");
      m.closest(".mw")?.classList.add("done");
      drawFold(own ? `${own} · ${hhmm(new Date())}` : line, Boolean(own));
      activity.afterPermission();
    };
    // 同じ承認のカードが依頼元の会話と詳細の両方に出ることがある。先に答えた方で決まり、残りは同じ決着で畳む（名簿は id ごとの集合）
    openCards.add(ev.id, { el: m, sending: isSending ?? (() => false), setOnline, fold, update: onUpdate });
    if (ev.remote?.online === false) setOnline?.(false);
  }

  /**
   * 承認・質問のカードを筋へ出す。届いたときと、その会話を開き直したときの両方から通る。
   * 同じ承認を二度描かない（枝の切り替えでは筋の前半が残るため）。
   */
  function renderPermission(ev) {
    if (thread.querySelector(`.mw[data-key="perm:${CSS.escape(ev.id)}"], [data-perm-id="${CSS.escape(ev.id)}"]`)) return;
    // ホストの画面でしか答えられない承認（設定の変更など。ホストの子の承認の中継）は、答えるボタンの無い知らせのカード
    if (ev.remote?.hostOnly) { closeTurnEl(); activity.show(t("activity.waitingApproval")); return hostOnlyCard(ev); }
    // 組織のチャンネルで、ほかの人（呼んだ人・owner・admin）が答える承認は、誰の承認待ちかだけの知らせ
    if (ev.answerable === false) { closeTurnEl(); activity.show(t("activity.waitingApproval")); return othersCard(ev); }
    // 設定の変更の承認（pleiad_control の guarded）。読めなければ（形が違う）ふつうの承認として出す
    // 秘密情報の入力のカード（secrets.request）
    if (ev.secretRequest?.requestId) {
      closeTurnEl();
      return secretRequestCard(ev);
    }
    const settingChange = ev.settingChange ? approvalChange(ev.settingChange) : null;
    if (settingChange) {
      closeTurnEl();
      return settingChangeApproval(ev, settingChange);
    }
    // Chrome の操作待ち（hand_to_user・接続の案内）。ターンの外でも残る札なので、稼働表示は「承認を待っている」にする
    if (ev.browserHandoff) {
      closeTurnEl();
      if (isRunningHere()) activity.show(t("activity.waitingApproval"));
      return browserHandoffCard(ev);
    }
    // アプリの承認（コンピューターの操作）。アプリが読めなければ（形が違う）ふつうの承認として出す
    const computerApp = ev.computerApp ? approvalApps(ev.computerApp) : null;
    if (computerApp) {
      const row = computerApprovalRow(ev);
      if (row) { markWaiting(row); activity.suspend(); return computerApproval(ev, computerApp, row); }
      closeTurnEl();
      activity.show(t("activity.waitingApproval"));
      return computerApproval(ev, computerApp, null);
    }
    // 実行中の行は元の所属へ戻して承認カードにする。本文が先に来てまとまりを閉じた場合も同じ。
    const row = ev.kind !== "question" && !ev.lazyInput && !ev.browserSite && ev.toolUseID ? findToolCard(ev.toolUseID) : null;
    if (row?.isConnected && (row.classList.contains("tc-at-end") || bundleOf(row)?.live)) {
      markWaiting(row);
      activity.suspend();   // 承認カードが「承認を待っている」を語る
      return permissionCard(ev, row);
    }
    closeTurnEl();
    // 質問は承認ではない。専用のカードで選択肢を出す
    if (ev.kind === "question") {
      activity.show(t("activity.waitingAnswer"));
      const card = questionCard(ev);
      if (card) return card;
    }
    activity.show(ev.chromeWait && ev.remote ? t("activity.waitingChrome") : t("activity.waitingApproval"));
    return permissionCard(ev);
  }

  /** 開いている会話で、まだ答えていない承認を描き直す。clearThread() の後に呼ぶ。 */
  function paintPendingPerms(id) {
    for (const ev of approvals.cards.values()) if (ev.sessionId === id) traceWaitingDraw(ev, renderPermission(ev), 'conversation');
  }

  function renderDetailApproval(event, into) {
    const options = { suppressDetails: true };
    if (event.remote?.hostOnly) return hostOnlyCard(event, into, options);
    if (event.answerable === false) return othersCard(event, into);
    if (event.kind === 'question') return questionCard(event, into, options);
    return permissionCard(event, into, options);
  }

  function pruneSettingCards() {
    for (const [requestId, entries] of settingCardsOpen) {
      for (const entry of entries) if (!entry.m.isConnected) entries.delete(entry);
      if (!entries.size) settingCardsOpen.delete(requestId);
    }
  }

  return {
    applyWaitingCards, onComputerState, paintComputerWait, paintPendingPerms, permissionCard,
    pruneSettingCards, questionCard, renameHandoffCards, renderDetailApproval, rowApprovalCard,
    settleSettingCards, stopComputer, traceWaitingDraw,
    clearSettingCards: () => settingCardsOpen.clear(),
    enableWaitingTrace: enabled => { waitingTrace = enabled; },
  };
}
