import { el, chevron } from '../dom.mjs';
import { backendLogo } from '../side.mjs';
import { modelDisplayName } from '../composer-labels.mjs';
import { actionButtons } from '../message-actions.mjs';
import { interruptLineText } from '../interrupt.mjs';
import { hhmm } from '../client-format.mjs';
import { t } from '../i18n.mjs';
import { whenText, timeText } from '../schedule-times.mjs';
import { paintUserBody, attachmentImageSrc, showAttachmentList } from '../user-message.mjs';
import { copyPathText } from '../file-actions.mjs';
import { parseSettingNotices, parseTaskNotice } from '../task-notice.mjs';
import { shellFailed } from '../system-messages.mjs';
import { backgroundTitle } from '../background-model.mjs';
import { stillMark } from '../arc.mjs';
import { plainTextHtml } from '../render.mjs';

export function createMessageRows(dependencies) {
  const {
    activeBackendId, cachedVocabFor, capsOf, changeShellSkip, historyActions, historyBodies,
    labelOf, openConversation, openLightbox, openWork, retiredHere, setUuid, state,
    syncTopbar, wireActions,
  } = dependencies;
  /**
   * 発言者の行。「[ロゴ] 名前 …… 時刻」。ロゴ（エージェントの発言だけ。「あなた」には付けない）は名前の左に置き、読み上げには出さない。
   * 時刻は触れている・焦点がある間だけ見える（style.css。場所は取ったままなので並びは動かない）。右端の操作の列（24px）は ⋯、
   * 時刻の左にコピー（actions: false は操作を持たない行。wireActions が押したときの動きを付ける）
   */
  function whoLine(who, at, { backend, account = '', actions = true, model = '' } = {}) {
    const w = el("div", "who");
    if (backend) {
      const logo = backendLogo(backend, who);
      logo.removeAttribute("title");
      logo.setAttribute("aria-hidden", "true");
      w.append(logo);
    }
    w.append(el("span", null, who));
    // 選んだモデルと違うモデルが書いた返答は、名前の後ろにそのモデルを弱い字で添える（「Claude Code · Opus 4.8」）
    if (model) w.append(el("span", "who-model", `· ${modelDisplayName(cachedVocabFor(backend ?? activeBackendId(), account)?.models ?? state.models ?? {}, model)}`));
    if (actions) {
      const { copy, more } = actionButtons();
      w.classList.add("acts");
      w.append(copy, el("span", "when", hhmm(at)), more);
    } else w.append(el("span", "when", hhmm(at)));
    return w;
  }

  /**
   * 自分の発言。本文は Markdown で描き、この発言に結び付いた添付（presents。human の present）は本文の印の位置に置く
   * （web/user-message.mjs）。markdown: false は今までの平文（委譲の子の会話を読む面）
   */
  function userMsg(text, { uuid, at, presents = [], markdown = true, scheduledFor, sentBy = null, history = false } = {}) {
    const m = el("div", "m user");
    m.dataset.role = "user";
    if (at) m.dataset.at = at;
    m.append(whoLine(t("chat.message.you"), at));
    if (sentBy) markSentBy(m, sentBy);
    wireActions(m);
    setUuid(m, uuid);
    const markLate = () => { if (scheduledFor) markSentLate(m, at, scheduledFor); };
    if (history) {
      m.attached = presents;
      historyBodies.user(m, {
        text, attachments: presents,
        onMounted: () => {
          const body = m.querySelector(":scope > .body");
          const tools = m.querySelector(":scope > .msg-tools");
          if (tools) body.after(tools);
          markLate();
        },
      });
      paintUserTools(m, true);
    } else {
      m.append(el("div", "body"));
      paintUser(m, text, presents, { markdown });
      markLate();
    }
    return m;
  }

  /**
   * 別の会話の AI が送った発言（sessions.send）。見出しの「あなた」に「<送り手> があなたの代わりに送信」を添え、送った会話を開けるようにする
   * （`!` の行の「{agent} に渡した」と同じ並び）。送り手は bot の名前（name）、無ければ送った会話の題
   */
  function markSentBy(m, sentBy) {
    const who = m.querySelector(':scope > .who');
    if (!who || who.querySelector('.sent-by')) return;
    const sender = (sentBy.name ? [sentBy.icon, sentBy.name].filter(Boolean).join(' ') : '') || (sentBy.title ? t('chat.message.sentByConversation', { title: sentBy.title }) : t('chat.message.sentByAnother'));
    m.classList.add('relayed');
    who.firstChild.append(' · ', el('span', 'handed sent-by', t('chat.message.sentBy', { sender })));
    if (!sentBy.sessionId) return;
    const open = el('button', 'who-act', t('chat.message.openSender'));
    open.type = 'button';
    open.title = t('chat.message.openSenderTitle');
    open.onclick = (e) => { e.stopPropagation(); openConversation(sentBy.sessionId); };
    who.firstChild.append(open);
  }

  /** 送信予定の時刻に遅れて送った発言の下の一言「9:00 の予定を 9:32 に送りました」。時刻どおり（2 分以内）なら出さない */
  const LATE_NOTE_MS = 2 * 60_000;

  function markSentLate(m, at, planned) {
    m.querySelector(':scope > .sent-late')?.remove();
    const sent = Date.parse(at ?? '');
    if (!Number.isFinite(sent) || !Number.isFinite(planned) || sent - planned < LATE_NOTE_MS) return;
    const note = el('div', 'sent-late', t('schedule.late', { planned: whenText(planned, sent), sent: timeText(sent) }));
    m.querySelector(':scope > .body')?.after(note);
  }

  /** 発言の原文。描画は原文から作り直せるよう、吹き出しが持つ（履歴との突き合わせ・添付の突き合わせもこれを読む） */
  const userRaw = (m) => m.querySelector(":scope > .body")?.dataset.raw ?? m.querySelector(":scope > .body")?.textContent ?? "";

  /** 発言の本文と、その下の行（添付 N 件・原文）を描く。m.attached は結び付いた添付 */
  function paintUser(m, text, presents = [], { markdown = m.querySelector(":scope > .body")?.classList.contains("md-user") ?? true } = {}) {
    const body = m.querySelector(":scope > .body");
    m.attached = presents;
    paintUserBody(body, text, presents, { markdown });
    if (markdown) paintUserTools(m);
    else m.querySelector(":scope > .msg-tools")?.remove();
  }

  /** 発言の下の「📎 N ▾」。結び付いた添付（m.attached）から作り直す（本文は触らない） */
  function paintUserTools(m, deferred = false) {
    m.querySelector(":scope > .msg-tools")?.remove();
    const presents = m.attached ?? [];
    const actions = {
      openItem: (item, present) => {
        const src = present && attachmentImageSrc(present);
        if (src) openLightbox(src, item.name, item.path);
        else if (item.path) dependencies.filePreview.open({ path: item.path, line: null }, null);
      },
      copyPath: (path) => copyPathText(path),
    };
    const body = m.querySelector(":scope > .body");
    historyBodies.attachmentControl(m, body, {
      attachments: presents,
      openList: (anchor, items) => showAttachmentList(anchor, presents, items, actions),
    }, deferred);
  }

  /**
   * 送った直後の吹き出しに渡す仮の添付（入力欄の添付から。web/attachment-frame.mjs）。パスの字を出さず、画像は枠から始める。
   * 後から同じパスの present が届いたら、描き直さずに中身だけ差し替える（present のハンドラ）
   */
  const provisionalPresent = (a) => ({ by: 'human', provisional: true, kind: a.kind === 'image' ? 'image' : 'file', path: a.path,
    captionParams: { name: a.name }, mime: a.mime ?? '',
    ...(a.from === 'host' || a.from === 'device' ? { origin: a.from } : {}), ...(Number.isFinite(a.size) ? { size: a.size } : {}),
    ...(a.width > 0 && a.height > 0 ? { width: a.width, height: a.height } : {}) });

  const systemLine = () => el('div', 'm sys');

  function sysFold(label, body, at = '', deferred = false) {
    const node = systemLine();
    if (body == null) node.textContent = label;
    else historyBodies.systemMessage(node, { label, body, at }, deferred);
    return node;
  }

  function taskNoticeNode(text, at = '', deferred = false) {
    // 設定と操作の承認結果は、開ける 1 行にする
    const settings = parseSettingNotices(text);
    if (settings.length > 1) return sysFold(settings.every((n) => n.kind === 'setting')
      ? t('chat.sys.settingResults', { count: settings.length }) : t('chat.sys.opResults', { count: settings.length }), text, at, deferred);
    // i18n-dynamic: chat.sys.settingState.
    // i18n-dynamic: chat.sys.opState.
    if (settings.length) {
      const n = settings[0];
      const state = n.kind === 'setting' ? t(`chat.sys.settingState.${n.outcome}`)
        : n.outcome === 'allowed' ? t(`chat.sys.opState.${n.words}.allowed`, { defaultValue: t('chat.sys.opState.op.allowed') })
          : n.outcome === 'failed' ? t(`chat.opApproval.${n.words}.failed`, { defaultValue: t('chat.opApproval.op.failed') })
            : t(`chat.sys.opState.${n.outcome}`);
      return sysFold(n.kind === 'setting' ? t('chat.sys.settingResult', { state }) : t('chat.sys.opResult', { state }), text, at, deferred);
    }
    const notice = parseTaskNotice(text);
    if (!notice) return sysFold(t('chat.sys.taskResumed'), text || null, at, deferred);
    const task = dependencies.taskById(notice.taskId);
    const first = notice.task.split(/\r?\n/).find(Boolean) ?? '';
    const title = task ? backgroundTitle(task) : [...first].slice(0, 40).join('');
    const backend = task?.backend || notice.backend;
    const failed = notice.status === 'failed';
    const resultName = t('chat.sys.taskResultState', { state: dependencies.TASK_STATUS[notice.status] ?? notice.status });
    const mark = stillMark(notice.status === 'completed' ? 'done' : failed ? 'fail' : 'stop', resultName);
    const m = el('div', 'm sys task-notice' + (failed ? ' failed' : ''));
    const d = el('details', 'sys-fold');
    const s = el('summary');
    s.setAttribute('aria-label', `${resultName}: ${title}`);
    const verb = el('span', 'tn-verb');
    verb.append(mark);
    const res = el('span', 'tn-res');
    res.append(el('span', 'tc-go-slot'));   // 行の外に重ねた矢印（.tc-go）の場所
    if (at) res.append(el('span', 't', at));
    const logo = backend ? dependencies.routingLogo(backend) : null;
    logo?.setAttribute('aria-hidden', 'true');
    s.append(verb, ...(logo ? [logo] : []), el('span', 'tn-title', title), res, chevron());
    dependencies.watchValueWidth(res);
    // 字は書いたとおり。URL だけリンクにする（sysFold と同じ。パスは字のまま）
    const linked = (source) => { const box = el('div', 'sys-body'); box.innerHTML = plainTextHtml(source, { paths: false }); return box; };
    const body = linked(notice.result || text);
    const full = el('details', 'tc-fold tc-json');
    full.append(el('summary', null, t('chat.sys.taskFull')), linked(text));
    d.append(s, body, full);
    m.append(d);
    if (task) m.append(dependencies.goButton(t('timeline.delegate.openChild'), () => openWork(`t:${task.taskId}`)));
    return m;
  }

  /**
   * 履歴のシステム側のメッセージ（サーバーが kind を付けた発言。core/system-messages.mjs）の行。
   * 落とすものは null、システム側のものでなければ undefined（呼び出し側が普通の発言として描く）
   */
  function systemHistoryNode(m, history = false) {
    if (m.kind === 'turnFailure') return dependencies.turnFailedRow(m, { mount: false });
    if (m.kind === 'compactSummary') return null;   // 区切りの「要約を表示」に入っている（サーバーが外す。念のため）
    if (m.kind === 'interrupt') {
      const line = systemLine();
      line.classList.add('interrupted');
      line.dataset.interrupted = 'user';
      historyBodies.interruption(line, { label: interruptLineText({ reason: 'user' }), at: hhmm(m.at) }, history);
      return line;
    }
    if (m.kind === 'teammate') return sysFold(m.from ? t('chat.system.teammateFrom', { from: m.from }) : t('chat.system.teammate'), m.body ?? '', hhmm(m.at), history);
    if (m.kind === 'command' || m.kind === 'shell') return commandMsg(m, history ? 'history' : null);
    // 中断で止めたものを Pleiad がエージェントへ伝えた文。開くと中身が読める
    // 作業中の設定の変更で止めたとき（hidden）は、エージェントへは伝えるが画面には出さない
    if (m.kind === 'interruptionNote') return m.hidden ? null : sysFold((m.reason === 'auth' ? t('chat.sys.authRestartNote') : t('chat.sys.interruptionNote')), m.body ?? '', '', history);
    if (m.kind === 'modelSwitch') return dependencies.switchRow(m);
    // bot の会話の先頭の包み（core/system-messages.mjs の splitLeadingNotes）。チャンネルの出来事は「#チャンネル · 発言者」、記憶は渡した印。開くと中身が読める
    if (m.kind === 'channelEvent') return sysFold(m.history ? t('channels:event.thread', { channel: m.channel }) : t('channels:event.post', { channel: m.channel, from: m.from }), m.body ?? '', hhmm(m.at), history);
    if (m.kind === 'contextNote') return sysFold(m.tag === 'memory-core' ? t('channels:event.memoryCore') : m.tag === 'bot-recent' ? t('channels:event.botRecent') : m.tag === 'inner' ? (m.innerKind === 'wake' ? t('channels:event.wake') : t('channels:event.inner')) : t('channels:event.turnContext'), m.body ?? '', hhmm(m.at), history);
    // Pleiad の完了通知。「タスクの結果で再開」の 1 行を開くと、エージェントに渡した本文が読める
    if (m.internalTaskNotice) return taskNoticeNode(m.text, hhmm(m.at), history);
    return undefined;
  }

  /**
   * スラッシュコマンド・`!` モードの 1 行。発言者は「あなた」、吹き出しは付けない（web/system-messages.mjs）。
   * 操作は「ここから分岐」だけ。`!` は「入力欄に写す」（走らせない）も。編集して再送信・再送信は付けない
   */
  function commandMsg(m, presentation = null) {
    const node = el('div', 'm user cmd' + (shellFailed(m) ? ' failed' : ''));
    node.dataset.role = 'user';
    if (m.at) node.dataset.at = m.at;
    const who = whoLine(t('chat.message.you'), m.at);
    const deferred = presentation === 'history';
    const heading = m.kind === 'shell' ? historyBodies.shellHeading(who.firstChild, deferred) : null;
    const paint = historyBodies.command(node, deferred);
    // 入力欄の `!`: 渡す前は「次の発言で {agent} に渡す」、渡した後は「{agent} に渡した」。
    // ホストで走らせる会話は、渡す前なら行ごとに「渡さない」を選べる。渡さなかった行は「{agent} に渡していない」で残る
    const agent = labelOf(m.backend ?? activeBackendId()) || t('browser.agentFallback');
    // 操作は ⋯ のメニュー（コピー・`!` は「入力欄に写す」・ここから分岐）。走らせ直した行の内容は、その時点の行から読む
    node.commandText = () => (m.runId ? dependencies.shellHistory.message(m.runId) : null)?.command ?? m.command ?? '';
    node.shellCommand = () => { const x = (m.runId ? dependencies.shellHistory.message(m.runId) : null) ?? m; return !retiredHere() && x.kind === 'shell' && x.command && !x.running ? x.command : null; };
    const stop = m.runId ? () => historyActions.stopShell(m.runId).catch(() => {}) : undefined;
    node.append(who);
    const update = () => {
      if (heading) {
        const readOnly = retiredHere();
        const label = readOnly && m.pending ? t('ui:deletedBotReadOnly') : m.kept ? t('chat.shell.kept', { agent }) : m.pending ? (m.skip ? t('chat.shell.skipped', { agent }) : t('chat.shell.pending', { agent })) : t('chat.system.handedTo', { agent });
        const skip = !readOnly && m.pending && m.runId && capsOf(m.backend ?? activeBackendId()).shell === 'host'
          ? { skipped: Boolean(m.skip), change: value => changeShellSkip(m, value) } : undefined;
        heading({ label, skip });
      }
      node.classList.toggle('failed', shellFailed(m));
      paint({ message: { ...m }, stop });
    };
    update();
    if (m.runId) {
      node.dataset.runId = m.runId;
      dependencies.shellHistory.register(m, node, update);
    }
    wireActions(node);
    if (m.uuid) node.dataset.uuid = m.uuid;
    return node;
  }

  function paintHeaderUsage() { try { dependencies.controls.paint(); syncTopbar().catch(() => {}); } catch {} }

  function aiMsg({ uuid, at, cont, backend, model } = {}) {
    const m = el("div", "m ai" + (cont ? " cont" : ""));
    m.dataset.role = "assistant";
    if (at) m.dataset.at = at;
    const be = backend ?? activeBackendId();
    m.append(whoLine(labelOf(be) || "AI", at, { backend: be, model: cont ? "" : model }));
    wireActions(m);
    setUuid(m, uuid);
    return m;
  }

  /** まとまりの外に置くツール（委譲・サブエージェント）。子は親のターンの後も動くので、閉じても見える。tools はその発言のエージェントの申告（subagentToolsOf） */
  const isBoundaryTool = (name, tools) => dependencies.isDelegateTool(name) || name === 'invoke_subagent' || tools.has(name);

  return {
    whoLine, userMsg, markSentBy, markSentLate, userRaw, paintUser, paintUserTools, provisionalPresent,
    taskNoticeNode, systemHistoryNode, commandMsg, paintHeaderUsage, aiMsg, isBoundaryTool,
  };
}
