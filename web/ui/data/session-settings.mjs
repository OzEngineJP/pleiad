import { t as translate } from '../../i18n.mjs';
import { el as element } from '../../dom.mjs';
import { branchIcon } from '../../icons.mjs';
import { resolvedModel } from '../../composer-controls.mjs';
import { compatModelText } from '../../compat-models.mjs';
import { createSaveOperation } from './save-operation.mjs';
import { setShownOnChange } from '../shown-state.mjs';
import { hostOrOwn } from '../../host-ref.mjs';

/** 予約の帯と、その中の札の出し隠し。描き直しのたびに呼ばれるので、変わるときだけ短く動かす（Issue #184） */
const showNote = (node, on) => setShownOnChange(node, on, { kind: 'fast' });

/** The ordered nextSettings events own the confirmed fields. This holds local choices only. */
export function createSessionSettings({ request, changed, generation, notConnected }) {
  const savesById = new Map();
  const writes = new Map();
  const failures = new Map();
  let sequence = 0;

  function settle(id, operationIds) {
    const saves = savesById.get(id);
    if (!saves) return;
    for (const operationId of operationIds) saves.settle(operationId);
    if (!saves.store.getState().operations.length) savesById.delete(id);
  }
  const operations = id => savesById.get(id)?.store.getState().operations ?? [];
  const unknownIds = id => operations(id).filter(item => item.status === 'unknown').map(item => item.id);

  return {
    writes, failures, operations,
    save(id, patch) {
      const saves = savesById.get(id) ?? createSaveOperation(null, (_value, choice) => choice);
      savesById.set(id, saves);
      const operationId = String(++sequence);
      const opened = generation();
      let value;
      const write = saves.save(operationId, patch, async () => {
        if (opened !== generation()) throw Object.assign(new Error(notConnected()), { commandRejected: true });
        value = await request({ sessionId: id, ...patch });
        // Applying the response here could overwrite a later event from another connection.
        settle(id, [operationId, ...unknownIds(id)]);
      }).then(() => {
        failures.delete(id);
        return value;
      }, error => {
        failures.set(id, { patch, error: error.message, unknown: !error.commandRejected });
        throw error;
      }).finally(() => {
        if (writes.get(id) === write) writes.delete(id);
        if (savesById.get(id) === saves && !operations(id).length) savesById.delete(id);
        changed(id);
      });
      writes.set(id, write);
      write.catch(() => {});
      changed(id);
      return write;
    },
    discardFailure(id) {
      failures.delete(id);
      settle(id, unknownIds(id));
    },
    unknownSnapshot() {
      return [...savesById.keys()].map(id => [id, unknownIds(id), failures.get(id)]).filter(([, ids]) => ids.length);
    },
    reconcile(snapshot) {
      for (const [id, ids, failure] of snapshot) {
        settle(id, ids);
        if (failure?.unknown && failures.get(id) === failure) failures.delete(id);
      }
    },
  };
}

/** Convert the reservation notification to fields of the published list row. */
export function nextSettingsFields(event, previous) {
  const patch = { nextSettings: event.nextSettings };
  if (typeof event.worktreePending === 'boolean') patch.worktreePending = event.worktreePending;
  if (event.contextLimit !== undefined) patch.contextLimit = event.contextLimit;
  if (event.applied === true && event.nextSettings == null && previous) {
    for (const key of ['backend', 'model', 'effort', 'mode', 'cwd']) {
      if (previous[key] !== undefined) patch[key] = previous[key];
    }
    if (previous.account !== undefined) patch.claudeAccount = previous.account;
    if (previous.endpoint !== undefined) patch.compatEndpoint = previous.endpoint;
  }
  return patch;
}

export function mountMainSessionSettings(ports) {
  const {
    transport, state, composerWait, $, labelOf,
    worktreeNextText, capsOf, conversationRequests,
    t = translate, el = element, document = globalThis.document,
  } = ports;

  const turnSettings = createSessionSettings({
    request: args => transport.request("setTurnSettings", args),
    generation: () => transport.generation,
    notConnected: () => t("app.notConnected"),
    changed: repaintSavedSettings,
  });
  const { writes: settingsWrites, failures: settingsFailures } = turnSettings;
  const modeWrites = new Map();

  function writeMode(sessionId, mode) {
    const write = reserveSettings({ mode, rememberMode: true }, sessionId);
    modeWrites.set(sessionId, write);
    write.finally(() => { if (modeWrites.get(sessionId) === write) modeWrites.delete(sessionId); }).catch(() => {});
    return write;
  }
  function reserveSettings(patch, id = state.current) {
    if (id) return turnSettings.save(id, patch);
  }
  function repaintSavedSettings(id) {
    if (state.current === id) { syncSettingsHold(); ports.syncTopbar().catch(() => {}); }
    else ports.syncWorkResume();
  }
  function receiveNextSettings(ev) {
    if (!ev.sessionId || !Object.hasOwn(ev, "nextSettings")) return;
    // ほかのホストの会話は手元の一覧に無い。開いている会話なら、そのホストから読んだ行（web/open-remote-session.mjs）に重ねる
    const listed = state.sessions.find(row => row.id === ev.sessionId);
    const previous = (listed ?? ports.openRemote?.peek(ev.sessionId))?.nextSettings;
    const patch = nextSettingsFields(ev, previous);
    ports.applySessionListDelta({ rows: [{ id: ev.sessionId, ...patch }], existingOnly: true });
    if (!listed) ports.openRemote?.patch(ev.sessionId, patch);
    if (ev.sessionId === state.current) {
      paintSettingsNotice();
      ports.syncTopbar().catch(() => {});
      ports.shellComposer.sync();
      ports.paintWorktreeLines();
    }
    ports.scheduleSessionPaint();
  }
  /**
   * 設定のチップの入口。会話があれば次のターンへ予約する。新しい会話の欄（まだ会話が無い・作っている間）なら state.draft.changes に
   * 選んだ順に集め、会話ができたら startNew が同じ順で流す（できた後に選んだ分は、その場で新しい会話へ流す）。
   * 作業場所は state.draft.cwd（applyCwd）。集めた変更はチップの表示（syncTopbar → draftView）にも使うので、一覧の読み直しでチップが戻らない
   */
  function chooseSettings(patch) {
    if (!state.current) { noteDraftChange(patch); ports.syncTopbar().catch(() => {}); return; }
    if (justCreated()) noteDraftChange(patch);
    return reserveSettings(patch);
  }
  /** いま開いているのは、作ったばかりの会話か（startNew の途中。一覧の行が載るまでは、集めた変更が表示の元になる） */
  function justCreated() {
    return Boolean(state.draft.created) && state.current === state.draft.created;
  }
  function noteDraftChange(patch) {
    const changes = state.draft.changes ??= [];
    const last = changes.at(-1);
    // 同じ項目の続けての変更（モデルを何度か選び直した）は最後の 1 つにまとめる
    if (last && Object.keys(last).sort().join() === Object.keys(patch).sort().join()) changes[changes.length - 1] = patch;
    else changes.push(patch);
  }
  /**
   * 集めた変更を、いまの値の見え方に畳む。エージェント・接続先を変えると、その先の既定へ戻る（core/server.mjs の reserveTurnSettings と同じ）。
   * base: 別の会話から新しい会話を作るときの、作る前に見えていた選択（startNew の draft.base）。サーバーが引き継ぐ値と同じなので、
   * 作っている間・できた後でチップのモデルが既定（prefs）へ戻らない。別のエージェントを選んだら base は使わない（その先の既定）
   */
  function draftView(changes, base = null) {
    const view = base && !(changes ?? []).some((patch) => "backend" in patch && patch.backend !== base.backend) ? { ...base } : {};
    for (const patch of changes ?? []) {
      if ("backend" in patch) { delete view.effort; delete view.mode; delete view.endpoint; if (patch.backend !== view.backend) delete view.account; }
      if ("endpoint" in patch) { delete view.effort; view.model = ""; }
      Object.assign(view, patch);
    }
    return view;
  }
  /**
   * できた会話へ、作っている間に選んだ設定を流す（作業場所 → 選んだ順の変更）。newSession の引数に載せた分（持ち越した設定）も、
   * 覚える印（rememberModel など）とエージェントの切り替えに伴う既定への戻りは予約を通すのが正本なので、もう一度流す（同じ値なら予約は変わらない）
   */
  function sendDraftSettings(draft, sessionId, requestedCwd, { inherited = false, hostId } = {}) {
    const chosenCwd = draft.cwd;
    if (chosenCwd && chosenCwd !== requestedCwd) reserveSettings({ cwd: chosenCwd }, sessionId);
    for (const patch of draft.changes ?? []) reserveSettings(patch, sessionId);
    // 元の会話（sourceSessionId）があるときはサーバーが引き継いだ「子にも許可」をそのまま使い、
    // 人が送信前に選び直したときと元の会話が無いとき（[] = 0 台）だけ保存する
    const explicit = Array.isArray(draft.childHosts);
    if (!explicit && inherited) return Promise.resolve();
    const childHosts = explicit ? draft.childHosts : [];
    return Promise.resolve(ports.applyNewChildHosts?.(sessionId, childHosts, { hostId: hostOrOwn(hostId) })).catch(() => {});
  }
  /**
   * 設定を保存できなかった会話では、入力欄の上に理由と「再試行」「選び直す」（作業ディレクトリのとき）「取り消す」を出し、
   * 送信を止める（web/composer-wait.mjs の hold）。開いている会話に合わせて出し入れする
   */
  function syncSettingsHold() {
    const id = state.current;
    const failure = settingsFailures.get(id);
    if (!failure) { composerWait.release(); return; }
    const { patch, error, unknown } = failure;
    const cwd = typeof patch.cwd === "string" ? patch.cwd : null;
    const drop = () => { turnSettings.discardFailure(id); composerWait.release(); };
    // 押したボタンは一行ごと消える。結果が出たら、また失敗なら出し直した一行の「再試行」へ、通れば入力欄へフォーカスを移す
    // （その間にほかへ移っていたら動かさない）
    const retry = (event) => {
      // 閉じる動きの途中で保存が終わると、押したボタンにまだ焦点がある。
      const button = event.currentTarget;
      drop();
      const work = reserveSettings(patch, id);
      const lost = () => !document.activeElement || document.activeElement === document.body || document.activeElement === button;
      Promise.resolve(work).then(() => { if (state.current === id && lost()) $("prompt").focus(); }, () => { if (state.current === id && lost() && !composerWait.focusAction()) $("prompt").focus(); });
    };
    const actions = unknown ? [] : [{ label: t("chat.settingsHold.retry"), onClick: retry }];
    if (cwd != null && !unknown) actions.push({ label: t("chat.settingsHold.rechoose"), onClick: () => { drop(); ports.syncTopbar().catch(() => {}); ports.controls.panels.folder.show(); ports.controls.typeCwd(cwd); } });
    actions.push({ label: t("chat.settingsHold.cancel"), onClick: () => { drop(); ports.syncTopbar().catch(() => {}); $("prompt").focus(); } });
    const reason = unknown ? t("pending.saveUnknown") : cwd != null ? t("chat.settingsHold.cwd", { error }) : t("chat.settingsHold.settings", { error });
    composerWait.hold(`✕ ${reason}`, actions);
  }
  function paintSettingsNotice() {
    const s = ports.conversationRows.current();
    const next = s?.nextSettings;
    const pendingWorktree = Boolean(s?.unsent && s.worktreePending);
    // main が返答を終えて裏だけを待っている間（ターンの phase が waiting）は、送信が予約より先に今のターンへ届く（途中送信）。
    const behind = Boolean(next) && ((ports.currentActivity?.() ?? state).work?.turns ?? []).find(ports.belongsHere)?.phase === "waiting";
    // 走っているターンが無いときは、次に送るメッセージがそのまま新しい設定で動き、チップも新しい値を出している。
    // 帯は「今のターンには効かない」ことを伝えるためのものなので、走っているターン（と裏の作業待ち）があるときだけ出す
    const show = pendingWorktree || Boolean(next) && (ports.isRunningHere() || behind);
    showNote($("nextSettings"), show);
    if (!show) {
      showNote($("applySettings"), false);
      showNote($("nextSettingsBehind"), false);
      $("nextSettings").classList.remove("wt-compact");
      paintHandoffNote(s, null);
      return;
    }
    // i18n-dynamic: worktree.pendingTitle
    // i18n-dynamic: worktree.pendingCancel
    $("nextSettings").querySelector('b').textContent = t(pendingWorktree ? 'worktree.pendingTitle' : 'chat.next.title');
    $("cancelSettings").title = t(pendingWorktree ? 'worktree.pendingCancel' : 'chat.next.cancel');
    $("cancelSettings").setAttribute('aria-label', $("cancelSettings").title);
    // ［今すぐ変える］は走っているターンがあるときだけ（裏だけを待っている間は止めない。送ったメッセージは差し込み、予約は次のターンへ）
    const applyNow = !pendingWorktree && Boolean(next) && !behind && ports.isRunningHere();
    showNote($("applySettings"), applyNow);
    // i18n-dynamic: chat.next.applyLive
    // i18n-dynamic: chat.next.applyStop
    if (applyNow) $("applySettings").title = t(reservedAppliesLive(s, next) ? 'chat.next.applyLive' : 'chat.next.applyStop');
    if (pendingWorktree) {
      const mark = el('span', 'wt-ic');
      mark.innerHTML = branchIcon;
      mark.setAttribute('aria-hidden', 'true');
      $("nextSettingsText").replaceChildren(mark, el('span', null, t('worktree.pendingSame')));
      $("nextSettings").classList.add('wt-compact');
      showNote($("nextSettingsBehind"), false);
      paintHandoffNote(s, null);
      return;
    }
    if (!next) $("nextSettings").classList.remove("wt-compact");
    // 予約は次のターンから効くので、そう書く（docs/specs/host.md）
    showNote($("nextSettingsBehind"), behind);
    if (behind) $("nextSettingsBehind").textContent = t("chat.next.behindNote");
    if (next) {
      // 項目は「名前: 値」（値だけ太字）。変わったものだけを、エージェント → モデル → エフォート → 承認モードの順に
      const items = [];
      const item = (field, value) => {
        const node = el("span", "next-item");
        // i18n-dynamic: chat.next.name.
        node.append(document.createTextNode(t("chat.next.itemLabel", { name: t(`chat.next.name.${field}`) })), el("b", null, value));
        items.push(node);
      };
      // 既定のモデルは実際に当たる名前を添える（分からなければ「既定」だけ）
      const fallback = state.models[""]?.resolvesTo || state.models[""]?.resolvedLabel ? t("chat.model.defaultResolved", { model: resolvedModel(state.models, "").label }) : t("chat.model.default");
      const nextEndpoint = next.endpoint ?? (next.backend !== s.backend ? "" : s.compatEndpoint ?? "");
      // 互換の接続先のモデルは表示名（web/compat-models.mjs。札を置けないので 1M は（1M））
      const host = ports.conversationRows.hostOf?.(s.id);
      const choices = host ? ports.hostAccounts?.of(host) : ports;
      const epMain = nextEndpoint ? choices?.compatEndpoints.get(nextEndpoint)?.roles?.main : "";
      const epFallback = nextEndpoint ? t("chat.model.defaultResolved", { model: epMain ? compatModelText(epMain) : t("chat.next.endpointMain") }) : fallback;
      const switching = next.backend !== s.backend;
      if (switching) item("backend", labelOf(next.backend));
      if (switching || next.model !== (s.model ?? "")) item("model", `${next.model ? (nextEndpoint ? compatModelText(next.model) : state.models[next.model]?.label ?? next.model) : epFallback}${switching && !next.model && fallback === t("chat.model.default") ? t("chat.next.targetDefault") : ""}`);
      if (next.effort !== undefined && next.effort !== (s.effort ?? "")) item("effort", next.effort || t("chat.next.useDefault"));
      if (next.mode !== undefined && next.mode !== s.mode) item("mode", state.modes[next.mode]?.label ?? next.mode);
      if (next.cwd) item("cwd", worktreeNextText(next.cwd) ?? next.cwd);
      // 接続先は 1 項目（互換ならその名前、公式ならアカウントの名前。'' は CLI のログイン）
      const connChanged = next.endpoint !== undefined && next.endpoint !== (s.compatEndpoint ?? "")
        || !nextEndpoint && next.account !== undefined && next.account !== (s.claudeAccount ?? "");
      if (connChanged && choices && (!host || (nextEndpoint ? choices.hasEndpoints() : choices.hasAccounts(next.backend))))
        item("endpoint", nextEndpoint ? choices.endpointLabel(nextEndpoint) : choices.accountLabel(next.account ?? s.claudeAccount ?? "", next.backend));
      if (!items.length) {
        showNote($("nextSettings"), false);
        showNote($("applySettings"), false);
        showNote($("nextSettingsBehind"), false);
        $("nextSettings").classList.remove("wt-compact");
        $("nextSettingsText").replaceChildren();
        paintHandoffNote(s, null);
        return;
      }
      // 変えるのが worktree だけのときは、軽い 1 行（「次のターンから適用」＋枝分かれの印の札）
      const compact = !behind && items.length === 1 && Boolean(next.cwd && worktreeNextText(next.cwd));
      $("nextSettings").classList.toggle("wt-compact", compact);
      if (compact) {
        const mark = el("span", "wt-ic");
        mark.innerHTML = branchIcon;
        mark.setAttribute("aria-hidden", "true");
        $("nextSettingsText").replaceChildren(mark, el("span", null, worktreeNextText(next.cwd)));
        $("nextSettings").querySelector('b').textContent = t('chat.next.titleCompact');
      } else $("nextSettingsText").replaceChildren(...items);
    }
    paintHandoffNote(s, next);
  }
  /**
   * 予約が全部、止めずにその場で効くか（［今すぐ変える］の title の出し分け。決めるのはサーバーの applyReservedNow で、これは見込み）。
   * エージェント・作業ディレクトリ・接続先・アカウントを変えるときはいつも止める。Claude Code の Bypass は、Bypass で始めたターンでなければ止める
   */
  function reservedAppliesLive(s, next) {
    if (!s || !next || (next.backend && next.backend !== s.backend) || next.cwd || next.endpoint !== undefined || next.account !== undefined) return false;
    const caps = capsOf(s.backend);
    if (next.model !== undefined && next.model !== (s.model ?? "") && (!next.model || caps.liveModel !== true)) return false;
    if (next.effort !== undefined && next.effort !== (s.effort ?? "") && caps.liveEffort !== true) return false;
    if (next.mode !== undefined && next.mode !== s.mode && (caps.liveMode !== true || (s.backend === "claude" && next.mode === "bypass"))) return false;   // backend-allow: Claude の SDK は Bypass をクエリーの開始でしか許さない（claude.mjs の bypassQueries）。ボタンの説明の見込みだけ
    return true;
  }
  /**
   * エージェントを変える予約のときだけ、引き継がないものを 1 行で出し、残りは「詳しく」に畳む（既定は閉じる。デスクトップもスマホも）。
   * 境界は docs/specs/host.md（発言・ツールの記録は渡す。過去の承認・考えた内容・元のエージェントの内部の状態は渡さない）
   */
  function paintHandoffNote(s, next) {
    const box = $("nextHandoff");
    const switching = Boolean(next?.backend) && next.backend !== s?.backend;
    showNote(box, switching);
    if (!switching) { box.replaceChildren(); delete box.dataset.key; return; }
    const from = labelOf(s.backend), to = labelOf(next.backend);
    // 同じ切り替えなら作り直さない（開いた「詳しく」を閉じない）
    const key = `${s.backend}>${next.backend}`;
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    box.open = false;
    const summary = el("summary");
    summary.append(el("span", null, t("chat.next.handoff.line")), el("span", "more", t("chat.next.handoff.more")));
    const rows = el("dl");
    const facts = [
      [t("chat.next.handoff.keep"), t("chat.next.handoff.keepValue")],
      [t("chat.next.handoff.drop"), t("chat.next.handoff.dropValue", { from, to })],
      [t("chat.next.handoff.change"), t("chat.next.handoff.changeValue", { to })],
    ];
    for (const [label, value] of facts) {
      const row = el("div");
      row.append(el("dt", null, label), el("dd", null, value));
      rows.append(row);
    }
    box.replaceChildren(summary, rows);
  }
  // ［今すぐ変える］: 全部がその場で効けば止めずに切り替え、1 つでも効かなければ止めて新しい設定で続けさせる（サーバーが決める）
  $("applySettings").onclick = async () => {
    const sessionId = state.current;
    const button = $("applySettings");
    button.disabled = true;
    try {
      await conversationRequests.applyTurnSettingsNow({ sessionId });
      $("settingsError").textContent = "";
    } catch (e) {
      if (state.current === sessionId) $("settingsError").textContent = e.message;
    } finally {
      button.disabled = false;
    }
  };
  $("cancelSettings").onclick = () => {
    const s = ports.conversationRows.current();
    if (s?.unsent && s.worktreePending) {
      s.worktreePending = false;
      reserveSettings({ worktreePending: false });
      ports.controls.paint();
      paintSettingsNotice();
    } else reserveSettings({ cancel: true });
  };

  return {
    turnSettings, settingsWrites, settingsFailures, modeWrites, writeMode,
    reserveSettings, receiveNextSettings, chooseSettings, justCreated, noteDraftChange,
    draftView, sendDraftSettings, syncSettingsHold, paintSettingsNotice,
    receiveBackendChange: () => ports.refresh().then(() => ports.shellComposer.sync()),
    receiveSelectionChange: () => ports.refresh(),
  };
}
