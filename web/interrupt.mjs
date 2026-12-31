import { ACTIVITY_LABEL } from "./live-turn.mjs";
import { liveDelegatedCount } from "./background-model.mjs";
import { el } from "./dom.mjs";
import { hhmm } from "./client-format.mjs";
// 中断した会話の見せ方。
// 中断はサーバーが会話ごとの状態として持つ（client のセッションの interrupted: {at, reason} | null、turnEnd にも載る）。
// 次のターンが始まったら消える。ここは印・文言・数え方だけを持ち、DOM の置き場所は client.mjs と side.mjs が決める。
import { svgEl } from "./dom.mjs";
import { t } from "./i18n.mjs";
import { whenText } from "./schedule-times.mjs";
import { setShownOnChange } from "./ui/shown-state.mjs";

// i18n-dynamic: interrupt.label.
// i18n-dynamic: interrupt.line.
/** 理由。user = 中断ボタン、update = 更新のため、quit = 終了のため、restart = 落ちた・強制終了、hostAway = ホスト不在の猶予切れ、
 * limit = 使用量の上限、auth = ログイン切れ（Issue #232。backend と auth { mode, accountId, name, email } が添えられる）、
 * hostRemoved = 共有ホストがそのワークスペースから外されたため、メンバーが始めた会話を止めた（core/remote/shared-host.mjs） */
export const REASONS = ["user", "update", "quit", "restart", "hostAway", "limit", "auth", "hostRemoved"];
/** 行の 2 行目に理由の字も出す理由（自分で押した中断ではないもの。モックの場面 5） */
const META_REASONS = new Set(["update", "quit", "restart", "auth"]);
/** 中断が入れ替わりで何も止めなかったときの一行（入力欄の上）を出しておく時間 */
const STOP_NOTE_MS = 6000;

/** 知らない理由・欠けた理由は user と読む（サーバーの abort と同じ） */
export const reasonOf = (interrupted) => (REASONS.includes(interrupted?.reason) ? interrupted.reason : "user");

/** 中断状態か。interrupted が null・undefined なら違う */
export const isInterrupted = (session) => Boolean(session?.interrupted && typeof session.interrupted === "object");

/** A successful resume keeps its pending state until the host starts or ends the turn. */
export function createResumeController({ resume, holdMs = 15_000 }) {
  const pending = new Map();
  const listeners = new Set();
  let disposed = false;
  function publish(id) { for (const listener of listeners) listener(id); }
  function settle(id) {
    const entry = pending.get(id);
    if (!entry) return false;
    clearTimeout(entry.timer);
    pending.delete(id);
    publish(id);
    return true;
  }
  async function start(id) {
    if (!id || disposed || pending.has(id)) return false;
    const entry = { timer: null };
    pending.set(id, entry);
    publish(id);
    try {
      await resume(id);
    } catch (error) {
      if (pending.get(id) === entry) settle(id);
      throw error;
    }
    if (pending.get(id) === entry) entry.timer = setTimeout(() => settle(id), holdMs);
    return true;
  }
  return {
    start, settle,
    pending: id => pending.has(id),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    model({ id, interrupted, running, waiting, text = '', attached = false, paused = 0 }) {
      if (!interrupted) return {};
      return {
        show: resumeVisible({ interrupted, running, waiting, text, attached }),
        label: resumeLabel(paused), disabled: pending.has(id),
        note: running ? '' : resumeNoteText(paused), quiet: !(text.trim() || attached),
        placeholder: running ? '' : t('interrupt.placeholder'),
      };
    },
    async startAll(ids, eligible) {
      const failed = [];
      for (const id of ids) {
        if (!eligible(id)) continue;
        try { await start(id); }
        catch (error) { if (error.code !== 'NOT_INTERRUPTED') failed.push(error); }
      }
      return failed;
    },
    dispose() {
      disposed = true;
      listeners.clear();
      for (const id of pending.keys()) settle(id);
    },
  };
}

const RESUME_STRIP_KEY = 'pleiad-update-interrupts-dismissed';

/**
 * 「更新で中断した会話が N 件あります」の帯。sessions・startedAt は手元の一覧と起動時刻。others はつながっているほかのホストの
 * { hostId, sessions, startedAt }（web/rows/other-rows.mjs の hostRows）。更新で起動し直したかはホストごとに違うので、そのホストの起動時刻で数える
 */
export function createResumeStrip({ resume, sessions, startedAt, others = () => [], applying, storage, present }) {
  let busy = false, error = '', disposed = false, dismissed = 0;
  try { dismissed = Number(storage.getItem(RESUME_STRIP_KEY)) || 0; } catch { /* Storage can be unavailable in embedded browsers. */ }
  const groups = () => [{ hostId: '', sessions: sessions(), startedAt: startedAt() ?? 0 }, ...others()];
  const summary = cutoff => {
    const each = groups().map(group => updateInterrupted(group.sessions, cutoff, { startedAt: group.startedAt ?? 0 }));
    return { ids: [...new Set(each.flatMap(one => one.ids))], maxAt: Math.max(0, ...each.map(one => one.maxAt)), show: each.some(one => one.show) };
  };
  const rowsById = () => {
    const found = new Map();
    for (const group of groups()) for (const row of group.sessions) if (!found.has(row.id)) found.set(row.id, { row, hostId: group.hostId });
    return found;
  };
  function sync() {
    if (disposed) return;
    const { ids, show } = summary(dismissed);
    present({ visible: !applying() && Boolean(show || error), failed: Boolean(error),
      text: error || t('interrupt.strip', { count: ids.length }), canResume: Boolean(ids.length), busy });
  }
  return {
    sync,
    /** 帯が再開する会話のホスト。手元の会話・知らない会話は undefined（ルーターが決める） */
    hostOf: id => rowsById().get(id)?.hostId || undefined,
    async startAll() {
      if (busy || disposed) return;
      busy = true;
      error = '';
      sync();
      try {
        const failed = await resume.startAll(summary(0).ids, id => {
          const session = rowsById().get(id)?.row;
          return !disposed && !session?.deletedBot && isInterrupted(session) && !resume.pending(id);
        });
        if (failed.length) error = t('interrupt.resumeAllFailed', { count: failed.length, error: failed[0].message });
      } finally { busy = false; sync(); }
    },
    dismiss() {
      dismissed = Math.max(summary(0).maxAt, dismissed);
      try { storage.setItem(RESUME_STRIP_KEY, String(dismissed)); } catch { /* Keep the in-memory dismissal. */ }
      error = '';
      sync();
    },
    dispose() { disposed = true; },
  };
}

/**
 * 未読か。readAt は確認済みの完了時刻（サーバーの markRead が completedAt までに丸める）。
 * 中断で終わったターンは interrupted.at と completedAt がほぼ同じなので、小さい方と比べる
 * （at だけと比べると、丸められた readAt が永遠に届かず未読のままになる）
 */
export function interruptUnread(session, readAt) {
  if (!isInterrupted(session)) return false;
  const at = Number(session.interrupted.at);
  const done = Number.isFinite(session.completedAt) ? session.completedAt : at;
  const point = Number.isFinite(at) ? Math.min(at, done) : done;
  return Number.isFinite(point) && point > (Number.isFinite(readAt) ? readAt : 0);
}

/** 確認したとして送る時刻（完了と中断の大きい方。サーバーが completedAt に丸める） */
export function interruptReadPoint(session) {
  const at = Number(session?.interrupted?.at);
  return Math.max(Number.isFinite(session?.completedAt) ? session.completedAt : 0, Number.isFinite(at) ? at : 0);
}

/** 行の 2 行目に理由の字を出すか */
export const showsReasonInMeta = (interrupted) => META_REASONS.has(reasonOf(interrupted));
/** 文のキー。アカウントの確認の断り（Antigravity）は、中断の理由はログイン切れと同じで、文だけ分ける */
const textKey = (interrupted) => interrupted?.auth?.verification ? 'verification' : reasonOf(interrupted);
/** 短い理由（三角の title・行の 2 行目）。「中断」「更新のため中断」 */
export const interruptLabel = (interrupted) => t(`interrupt.label.${textKey(interrupted)}`);
/** 会話の末尾の一行の文。「中断しました」「Pleiad の更新のため中断しました」 */
export const interruptLineText = (interrupted) => t(`interrupt.line.${textKey(interrupted)}`);

/**
 * 注意の三角（14px・線 1.6・角丸・「!」）。未読は --ink、既読は --ink-weak（.read）。
 * 承認待ちの差し色（--ink-mark）は使わない（あなた待ちと見分けがつかなくなる）
 */
export function warnMark(label, { read = false } = {}) {
  const svg = svgEl("svg", { viewBox: "0 0 14 14", class: `warn-mark${read ? " read" : ""}`, role: "img", "aria-label": label });
  const title = svgEl("title");
  title.textContent = label;
  svg.append(title,
    svgEl("path", { d: "M6.1 2.6a1 1 0 0 1 1.8 0l4.9 8.4a1 1 0 0 1-.9 1.5H2.1a1 1 0 0 1-.9-1.5z" }),
    svgEl("path", { d: "M7 6v2.4M7 10.35v.01" }));
  return svg;
}

/** 会話の末尾の「■ 中断しました」の四角（中断ボタンの塗りの四角と同じ形を 14px に） */
export function stopMark() {
  const svg = svgEl("svg", { viewBox: "0 0 14 14", class: "stop-mark", "aria-hidden": "true" });
  svg.append(svgEl("rect", { x: 2.5, y: 2.5, width: 9, height: 9, rx: 1.8 }));
  return svg;
}

/** 中断で保留になった未送信の数（再開はこれを送る） */
export const pausedCount = (messages) => (messages ?? []).filter((m) => m?.status === "paused").length;

/** 解除の時刻。今日なら「2:30」、ほかの日は「10/7（水）9:00」。分からなければ null */
export const limitTime = (at, now = Date.now()) => Number.isFinite(at) ? whenText(at, now) : null;

/**
 * 再開ボタンの字。保留があれば「保留中の N 件を送って再開」。
 * 上限で止まった会話も同じ（解除前でも押せる。先回りして待たせない）。まだ上限なら、送ってもう一度止まるだけ
 */
export function resumeLabel(paused) {
  return paused > 0 ? t("interrupt.resumeOutbox", { count: paused }) : t("interrupt.resume");
}

/** 入力欄の下の一行。保留があれば「送ると、保留中の N 件の後にこの指示で続けます」（サーバーが保留を先に送り直す） */
export function resumeNoteText(paused) {
  return paused > 0 ? t("interrupt.resumeNoteHeld", { count: paused }) : '';
}

/** 会話の末尾の 2 行目は、中断時に分かった解除時刻。 */
export function limitLineNote(interrupted, now = Date.now()) {
  const time = limitTime(interrupted.resetsAt, now);
  return time ? t('interrupt.limitResetAt', { time }) : t('interrupt.limitResetUnknown');
}

/**
 * 再開ボタンを出すか。中断状態・走っていない・承認を待っていない・入力欄が空のとき。
 * 字があれば隠す（送ればその指示で続く。方針を変える道）
 */
export function resumeVisible({ interrupted, running, waiting, text, attached }) {
  return Boolean(interrupted) && !running && !waiting && !String(text ?? "").trim() && !attached;
}

/**
 * 更新で止めた会話のうち、まだ閉じていない分（脇の下の「更新で中断した会話が N 件あります」）。
 * dismissedAt は × で閉じたときの最大の at（localStorage）。それより新しい中断があれば、また出す。
 * startedAt（サーバーの起動時刻。ready で届く）を渡したら、それより前の中断だけを数える。更新で Pleiad が
 * 再起動したときだけ出すため（中断した後に更新が失敗した・30 秒で止まらなかったなら、サーバーは起動し直していない）
 */
export function updateInterrupted(sessions, dismissedAt = 0, { startedAt } = {}) {
  const before = startedAt === undefined ? Infinity : Number(startedAt);
  const list = (sessions ?? []).filter((s) => !s.deletedBot && isInterrupted(s) && reasonOf(s.interrupted) === "update" && !s.delegation
    && Number(s.interrupted.at) < before);
  const maxAt = list.reduce((m, s) => Math.max(m, Number(s.interrupted.at) || 0), 0);
  return { ids: list.map((s) => s.id), maxAt, show: list.length > 0 && maxAt > (Number(dismissedAt) || 0) };
}

/**
 * 版の違うサーバーにつながったとき（無停止の更新の切り替え。docs/specs/desktop.md）、画面を 1 回だけ読み直すか。
 * served は画面を配ったサーバーの版（index.html の pleiad-build。サーバーが「<版>+<ビルド>」を埋める）。空なら
 * アプリに同梱した画面（スマホ）なので読み直さない（版ずれは今どおり protocolVersion で見る）。
 * done はこのタブで読み直した版の印（sessionStorage）。同じ版のためには 2 度読み直さない。
 * 戻り値: 読み直すなら新しい版の印（読み直す前に done として残す）、読み直さないなら null
 */
export function versionReload(served, ready, done = null) {
  if (!served) return null;
  const key = `${ready?.version ?? ""}+${ready?.build ?? ""}`;
  return key === served || key === done ? null : key;
}

export function createClientInterrupt(dependencies) {
  const currentSession = () => dependencies.conversationRows.current();

  let resume;

  let resumeSettled;

  // 再開ボタンが出ているか。隠す動きの間は hidden がまだ外れているので、頼んだ側で持つ
  let resumeShown = null;

  /**
   * 会話の末尾の「■ 中断しました · 14:32」。保存された中断（セッションの interrupted）から描くので読み直しても消えない。
   * ライブの中断（turnResult）も同じ関数で描く。最後の人間の発言より後に既に 1 行あれば、文だけ合わせて足さない
   */
  function paintInterruptLine(live) {
    const s = currentSession();
    const interrupted = live ?? (isInterrupted(s) ? s.interrupted : null);
    if (!interrupted || (!live && isRunningHere())) return;
    const last = [...dependencies.thread.querySelectorAll('.m.sys[data-interrupted]')].at(-1);
    const lastUser = [...dependencies.thread.querySelectorAll('.m.user')].at(-1);
    const line = last && (!lastUser || lastUser.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING) ? last : null;
    // ライブの行は届いた理由・時刻で描いてある。保存された方が正なので、同じ行を描き直す
    if (reasonOf(interrupted) === 'auth') { paintAuthInterrupt(interrupted, line, lastUser, s); return; }
    const reason = reasonOf(interrupted);
    const previousAuth = line?.dataset.interrupted === 'auth';
    const m = line && !previousAuth ? line : el('div', 'm sys interrupted');
    m.dataset.interrupted = reason;
    const at = Number(interrupted.at);
    let label = interruptLineText(interrupted);
    let limitNote;
    if (reason === 'limit') {
      // 1 行目は「■ 使用量の上限に達したため中断しました（private · 5 時間枠）· 01:43」。2 行目に解除の時刻
      const scope = [dependencies.capsOf(interrupted.backend).accounts ? dependencies.accountLabel(interrupted.account) : '',
        interrupted.window === 'five_hour' ? t('interrupt.limitWindowFiveHour') : interrupted.window ?? ''].filter(Boolean).join(' · ');
      if (scope) label = t('interrupt.limitHead', { line: label, scope });
      limitNote = limitLineNote(interrupted);
    }
    m.classList.toggle('limit', reason === 'limit');
    dependencies.historyBodies.interruption(m, {
      label, at: Number.isFinite(at) && at > 0 ? hhmm(at) : undefined, limitNote,
    });
    if (previousAuth) line.replaceWith(m);
    else if (!line) dependencies.append(m);
  }

  /**
   * ログインが切れて止まった会話の末尾（Issue #232）。「ログインが切れたため止まりました · 時刻」と、何が切れたか（アカウントの名前）・
   * ログインし直す入口（web/auth-expired.mjs。ライブの失敗の行と同じ）。止まったばかりで同じターンのライブの行があれば、そちらに任せて足さない
   */
  function paintAuthInterrupt(interrupted, line, lastUser, s) {
    const after = (n) => !lastUser || (lastUser.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING);
    const liveRow = [...dependencies.thread.querySelectorAll('.m.sys.auth-fail:not([data-interrupted])')].at(-1);
    if (liveRow && after(liveRow)) { line?.remove(); return; }
    // 描いた行は描き直さない（ログインの途中の状態を消さない）
    if (line?.dataset.interrupted === 'auth' && line.dataset.authAt === String(interrupted.at)) return;
    const m = el('div', 'm sys interrupted');
    m.dataset.interrupted = 'auth';
    m.dataset.authAt = String(interrupted.at);
    dependencies.authFailureRow(m, { backend: interrupted.backend, auth: interrupted.auth ?? { mode: 'cli' }, sessionId: s?.id ?? dependencies.state.current, pristine: false, stored: true });
    const head = m.firstElementChild;
    const at = Number(interrupted.at);
    if (head) {
      head.replaceChildren(stopMark(), el('b', null, interruptLineText(interrupted)), ...[...head.childNodes].slice(1));
      if (Number.isFinite(at) && at > 0) head.append(el('span', 'sep', ' · '), el('span', 't', hhmm(at)));
    }
    if (line) line.replaceWith(m); else dependencies.append(m);
  }

  /**
   * 入力欄の「▶ 再開」。中断状態・走っていない・欄が空のときだけ「中断」の位置に出す。
   * 字を書くと再開を隠す。保留の未送信があるときは、欄の下に注記を出す。
   * 中断中だけプレースホルダを「指示を変えて続ける…」にする
   */
  function syncResume() {
    const s = currentSession();
    const interrupted = isInterrupted(s) && !dependencies.retiredHere() && dependencies.state.current !== dependencies.freshSessionId;
    const running = isRunningHere() || dependencies.submittingMessages.has(dependencies.state.current);
    const text = dependencies.$('prompt').value;
    const attached = dependencies.state.attached.length > 0 || dependencies.uploadsHere().length > 0;   // 送っている途中の添付も「書いてある」に数える
    const { show = false, label = resumeLabel(0), disabled = false, note: noteText = '', quiet = false, placeholder: resumePlaceholder } = resume.model({
      id: dependencies.state.current, interrupted, running, waiting: isWaitingHere(), text, attached, paused: pausedCount(dependencies.outboxes.get(dependencies.state.current)),
    });
    const button = dependencies.$('resume');
    if (dependencies.$('resumeLabel').textContent !== label) {
      dependencies.$('resumeLabel').textContent = label;
      button.title = label;
      button.setAttribute('aria-label', label);
    }
    // 上限で止まった会話も、解除前から押せる（先回りして待たせない。まだ上限ならもう一度止まるだけ）
    button.disabled = disabled || Boolean(dependencies.connStatus?.sendBlocked);
    const note = dependencies.$('resumeNote');
    // 保留があれば、送った指示は保留の後ろに並ぶ（サーバーが保留を先に送り直す。sendMessage）
    // 薄れる間は中身を残し、隠れてから空にする（出し直されていたら空にしない）
    if (noteText) {
      if (note.textContent !== noteText) note.textContent = noteText;
      setShownOnChange(note, true, { kind: 'fast' });
    } else {
      const hiding = setShownOnChange(note, false, { kind: 'fast' });
      const clear = () => { if (note.hidden && note.textContent) note.textContent = ''; };
      if (note.hidden) clear(); else hiding.then(clear);
    }
    // 書いていない間も高さは取っておく（書き始めたときに入力欄が跳ねない）
    note.classList.toggle('quiet', Boolean(noteText) && quiet);
    const placeholder = t('interrupt.placeholder');
    if (!dependencies.$('prompt').disabled) {
      if (resumePlaceholder) dependencies.$('prompt').placeholder = resumePlaceholder;
      else if (dependencies.$('prompt').placeholder === placeholder) dependencies.$('prompt').placeholder = dependencies.promptPlaceholder();
    }
    resumeShown ??= !button.hidden;
    if (resumeShown !== show) { resumeShown = show; setShownOnChange(button, show, { kind: 'fast' }); dependencies.controls.fit(); }
    dependencies.syncSendMore();
    syncWorkResume();   // モーダルの子の「再開」も同じ流れで描き直す
  }

  /**
   * 再開。サーバーが保留・送れなかった未送信を送るか、理由に合った「続けて」の文を普通の送信で送る（WS resume）。
   * 中断の印はここでは下ろさない。ターンが始まれば applyRunning と turnEnd が下ろす。それまでボタンは押せない
   */
  async function resumeSession(sessionId) {
    if (dependencies.connStatus?.sendBlocked) return;
    try { return await resume.start(sessionId); }
    finally { dependencies.renderSessions(); }
  }

  /**
   * 子の会話のモーダルの「▶ 再開」と欄の下の一行。出す条件と字はメインの syncResume と同じ（web/interrupt.mjs）。
   * 子が中断状態・走っていない・承認待ちでない・欄が空のときだけ再開を出す。
   */
  function syncWorkResume() {
    if (!dependencies.workComposer) return;
    const id = dependencies.workComposer.childId;
    const s = id ? dependencies.conversationRows.find(id, dependencies.bg?.scope?.hostId) : null;
    const interrupted = Boolean(s) && isInterrupted(s) && !s.deletedBot && !s.retired;
    if (!interrupted) { dependencies.workComposer.setResume({}); return; }
    const running = (dependencies.currentActivity?.(dependencies.bg?.scope?.hostId) ?? dependencies.state).runningIds.has(id) || dependencies.submittingMessages.has(id);
    const waiting = [...dependencies.state.waitingCards.values()].some((p) => (p.blocking ?? !p.detached) && p.sessionId === id);
    dependencies.workComposer.setResume(resume.model({
      id, interrupted, running, waiting, attached: dependencies.workComposer.hasDraft(), paused: pausedCount(dependencies.outboxes.get(id)),
    }));
  }

  function bindResume() {
    resume = createResumeController({ resume: sessionId => dependencies.conversationSupport.resume(sessionId, resumeHost(sessionId)) });
    resumeSettled = resume.settle;
    resume.subscribe(() => syncResume());
    dependencies.$('resume').onclick = () => {
      const sessionId = dependencies.state.current;
      dependencies.completionNotifications.requestPermission();
      dependencies.$('settingsError').textContent = '';
      resumeSession(sessionId).catch(e => { dependencies.$('settingsError').textContent = t('interrupt.resumeFailed', { error: e.message }); });
    };
    return { resume, resumeSettled };
  }

  let resumeStrip;

  /** 再開を送るホスト。子の会話のモーダルはそのホスト、帯の会話は行を持つホスト。開いている会話はルーターが決める */
  function resumeHost(sessionId) {
    if (sessionId === dependencies.state.current) return undefined;
    if (dependencies.workComposer?.childId === sessionId && dependencies.bg?.scope?.hostId) return dependencies.bg.scope.hostId;
    return resumeStrip?.hostOf(sessionId);
  }

  const syncResumeStrip = () => resumeStrip.sync();

  function mountResume() {
    resumeStrip = createResumeStrip({
      resume, sessions: () => dependencies.state.sessions, startedAt: () => dependencies.runtime.serverStartedAt ?? 0,
      others: () => dependencies.hostRows?.loaded() ?? [],
      applying: () => dependencies.updatesUi?.applying, storage: { getItem: key => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value) },
      present: resumeStrip => dependencies.uiStore.setState({ resumeStrip }),
    });
    dependencies.mountResumeStrip(dependencies.$('resumeStripHost'), { store: dependencies.uiStore, resumeLabel: t('interrupt.resumeAll'),
      closeLabel: t('interrupt.stripClose'), resume: resumeStrip.startAll, dismiss: resumeStrip.dismiss });
    return { resumeStrip };
  }

  /** いま表示しているセッションが走っているか。並行実行するので画面ごとに違う。 */
  function isRunningHere() {
    return dependencies.state.current ? (dependencies.currentActivity?.() ?? dependencies.state).runningIds.has(dependencies.state.current) : dependencies.state.submitting;
  }

  // 設定の変更の承認（detached）はターンを止めていない。中断しても残るので、中断・再開の判断には数えない
  const isWaitingHere = () => [...dependencies.state.waitingCards.values()].some((p) => (p.blocking ?? !p.detached) && dependencies.belongsHere(p));

  /** いま表示している会話の中断を受け付けて、止まり終えるのを待っているか */
  function stoppingHere() {
    return Boolean(dependencies.state.current) && (dependencies.currentActivity?.() ?? dependencies.state).stopping.has(dependencies.state.current);
  }

  // 中断の確かめ（bindStop で作る）。開いた時の会話と、そのとき走っていた応答の印を覚える。
  // 会話が替わった・止めるものが無くなった・応答が入れ替わったら閉じる
  let abortConfirm = null;
  let askedSession = null;
  let askedTurn = null;

  /** いま見ている会話の、走っているターンの印（サーバーの running のターンの開始時刻。ターンごとに違う）。走っていなければ null */
  let staleTurn;
  const turnMarkHere = () => {
    const activity = dependencies.currentActivity?.() ?? dependencies.state;
    const mark = activity.work?.turns?.find(dependencies.belongsHere)?.startedAt ?? null;
    return staleTurn?.activity === activity && staleTurn.sessionId === dependencies.state.current && staleTurn.mark === mark ? null : mark;
  };

  function noteFor(sessionId, text) {
    if (dependencies.state.current !== sessionId) return;
    const note = dependencies.$("settingsError");
    if (!note) return;
    note.textContent = text;
    setTimeout(() => { if (note.textContent === text) note.textContent = ""; }, STOP_NOTE_MS);
  }

  /** 入れ替わっていて何も止めなかったことを、入力欄の上の一行で知らせる（黙って閉じない）。まだ応答が走っているなら「もう一度押すと今の応答を止める」、もう無いなら「すでに終わっていた」 */
  function noteNothingStopped(sessionId) {
    noteFor(sessionId, isRunningHere() ? t("interrupt.confirm.stale") : t("interrupt.confirm.ended"));
  }

  /** 中断の要求の返事が無かったとき。返事だけが失われていることがあるので、動いていると決めつけずに読み直した後で出す */
  function noteStopFailed(sessionId) {
    noteFor(sessionId, t("interrupt.confirm.failed"));
  }

  /** 中断の要求の後に running を読み直す。読み直せなければ fresh: false（古い画面の状態で走っていると決めつけない） */
  async function rereadTurn(sessionId) {
    if (!dependencies.readRunning) return undefined;
    try {
      const work = await dependencies.readRunning(sessionId);
      return { fresh: true, turn: (work?.turns ?? []).find((turn) => turn?.sessionId === sessionId) ?? null };
    } catch {
      return { fresh: false, turn: null };
    }
  }

  function syncStopAndResume() {
    const running = isRunningHere();
    const stoppable = running || isWaitingHere();
    setShownOnChange(dependencies.$("abort"), stoppable, { kind: "fast" });
    // 応答が自然に終わった・別の会話に替わった・次の応答に入れ替わったら確かめも閉じる（止めるものが無い・開いた時のものと違うのに「中断する」を押せる状態を残さない）
    if (abortConfirm?.open && (!stoppable || dependencies.state.current !== askedSession || (askedTurn && turnMarkHere() !== askedTurn))) abortConfirm.close();
    // 受け付けた中断は、止まり終えるまで押し直せない。
    dependencies.$("abort").disabled = running && stoppingHere();
    dependencies.syncWorkStop();
    syncResume();
  }

  /**
   * 止めるのは今見ているセッションだけ。他のセッションは走らせたままにする。
   * turn = 確かめを開いた時に走っていたターンの印。サーバーは今走っているターンがこれと違えば（確かめている間に
   * 終わった・次の応答に替わった）何も止めない。印が無い（走っていない・承認を待っているだけ）ときは今までどおり止める
   */
  function stopSession(sessionId, turn = null) {
    // 画面がもう入れ替わりを知っているなら、頼まない（新しい応答を止めない）。黙って終えず知らせる
    if (turn && turnMarkHere() !== turn) { noteNothingStopped(sessionId); return; }
    // 走っているターンの中断は、押した瞬間に受け付けた見た目にする（サーバの running が追って確かめる）。
    // 承認を待っているだけ（ターンの外）なら止まり終える待ちは無いので印を立てない
    const running = isRunningHere();
    const activity = dependencies.currentActivity?.() ?? dependencies.state;
    if (sessionId && running) {
      activity.stopping.add(sessionId);
      dependencies.syncRunState();
      dependencies.activity.show(ACTIVITY_LABEL.stopping);
    }
    const release = ({ restoreRunning = true } = {}) => {
      if (sessionId) activity.stopping.delete(sessionId);
      dependencies.syncRunState();
      // 何も止まらなかった（入れ替わり・頼みの失敗）。出した「中断している」を、読み直して走っていると分かったときだけ走っている表示に戻す
      if (restoreRunning && running && dependencies.state.current === sessionId && isRunningHere()) dependencies.activity.show(ACTIVITY_LABEL.running);
    };
    const settleAfterReread = async ({ failed = false, nothingStopped = false } = {}) => {
      const fresh = await rereadTurn(sessionId);
      // 返事だけが失われ、サーバーでは中断を受け付けていた: 中断している表示のまま待つ（失敗とは言わない）
      if (fresh?.fresh && fresh.turn?.stopping) return;
      const stillRunning = fresh?.fresh ? Boolean(fresh.turn) : null;
      release({ restoreRunning: stillRunning === true });
      // 読み直せなかった。走っていると決めつけて戻さないが、出した「中断している」もそのまま残さない
      if (stillRunning === null && dependencies.state.current === sessionId && dependencies.activity.text === ACTIVITY_LABEL.stopping) dependencies.activity.hide();
      if (failed) noteStopFailed(sessionId);
      else if (nothingStopped) noteNothingStopped(sessionId);
    };
    dependencies.conversationRequests.abort(sessionId, turn).then(async (result) => {
      // 返事が壊れている（空・aborted が数でない）。成功とは見なさず、届かなかったときと同じく読み直して失敗を知らせる
      if (!result || typeof result.aborted !== 'number') { await settleAfterReread({ failed: true }); return; }
      if (!result.stale) {
        // 応答のターンは無いが委譲の子や保留だけを止めたときは、何も止まらなかったとは言わない。
        // それも無ければ「中断している」を残さず、読み直した running で終わり・入れ替わりを知らせる
        if (result.aborted > 0) return;
        const stoppedOther = (result.tasks ?? 0) + (result.pausedMessages ?? 0) > 0;
        await settleAfterReread({ nothingStopped: !stoppedOther });
        return;
      }
      // 画面が知るより先に入れ替わっていた（サーバーは何も止めなかった）。受け付けた見た目を戻し、黙って終えず知らせる。
      // ほかのホストの会話に覚えた古い印は捨てる（次の押しは印なし = 今の応答を止める。印のせいで何度押しても止まらない、にしない）
      if (turn && activity !== dependencies.state) staleTurn = { activity, sessionId, mark: turn };
      release();
      noteNothingStopped(sessionId);
    }).catch(() => { settleAfterReread({ failed: true }).catch(() => {}); });
  }

  function bindStop() {
    // 押してすぐ止めず、確かめてから止める（押し間違い。スレッドの入力欄と同じ部品）
    abortConfirm = dependencies.createAbortConfirmation();
    dependencies.$("abort").onclick = () => {
      const sessionId = dependencies.state.current;
      askedSession = sessionId;
      const turn = sessionId ? turnMarkHere() : null;
      askedTurn = turn;
      abortConfirm.ask({
        opener: dependencies.$("abort"),
        // 開いている間に子が増減しても、止まる子と本文の数が食い違わない
        children: () => liveDelegatedCount(dependencies.backgroundItems()),
        watch: dependencies.watchBackground,
        confirm: () => stopSession(sessionId, turn),
      });
    };
  }

  function bindResumeInput() {
    dependencies.$("prompt").addEventListener("input", () => syncResume());
  }

  return {
    paintInterruptLine, syncResume, resumeSession, syncWorkResume,
    bindResume, syncResumeStrip, mountResume, isRunningHere, stoppingHere, syncStopAndResume,
    bindStop, bindResumeInput,
  };
}
