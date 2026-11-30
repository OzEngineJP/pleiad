// 中断した会話の見せ方（docs/design-system.md「中断と再開」、ADR 0036）。
// 中断はサーバーが会話ごとの状態として持つ（client のセッションの interrupted: {at, reason} | null、turnEnd にも載る）。
// 次のターンが始まったら消える。ここは印・文言・数え方だけを持ち、DOM の置き場所は client.mjs と side.mjs が決める。
import { svgEl } from "./dom.mjs";
import { t } from "./i18n.mjs";
import { whenText } from "./schedule-times.mjs";

// i18n-dynamic: interrupt.label.
// i18n-dynamic: interrupt.line.
/** 理由。user = 中断ボタン、update = 更新のため、quit = 終了のため、restart = 落ちた・強制終了、hostAway = ホスト不在の猶予切れ、
 * limit = 使用量の上限、auth = ログイン切れ（Issue #232。backend と auth { mode, accountId, name, email } が添えられる） */
export const REASONS = ["user", "update", "quit", "restart", "hostAway", "limit", "auth"];
/** 行の 2 行目に理由の字も出す理由（自分で押した中断ではないもの。モックの場面 5） */
const META_REASONS = new Set(["update", "quit", "restart", "auth"]);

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

const RESUME_STRIP_KEY = 'ply-update-interrupts-dismissed';

export function createResumeStrip({ resume, sessions, startedAt, applying, storage, present }) {
  let busy = false, error = '', disposed = false, dismissed = 0;
  try { dismissed = Number(storage.getItem(RESUME_STRIP_KEY)) || 0; } catch { /* Storage can be unavailable in embedded browsers. */ }
  const summary = cutoff => updateInterrupted(sessions(), cutoff, { startedAt: startedAt() ?? 0 });
  function sync() {
    if (disposed) return;
    const { ids, show } = summary(dismissed);
    present({ visible: !applying() && Boolean(show || error), failed: Boolean(error),
      text: error || t('interrupt.strip', { count: ids.length }), canResume: Boolean(ids.length), busy });
  }
  return {
    sync,
    async startAll() {
      if (busy || disposed) return;
      busy = true;
      error = '';
      sync();
      try {
        const failed = await resume.startAll(summary(0).ids, id => {
          const session = sessions().find(item => item.id === id);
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
/** 短い理由（三角の title・行の 2 行目）。「中断」「更新のため中断」 */
export const interruptLabel = (interrupted) => t(`interrupt.label.${reasonOf(interrupted)}`);
/** 会話の末尾の一行の文。「中断しました」「Pleiad の更新のため中断しました」 */
export const interruptLineText = (interrupted) => t(`interrupt.line.${reasonOf(interrupted)}`);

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

/** 再開の再生の三角（24×24、既存のアイコンと同じ線画） */
export const PLAY_PATH = "M8.5 6.2v11.6a.8.8 0 0 0 1.2.7l9-5.8a.8.8 0 0 0 0-1.4l-9-5.8a.8.8 0 0 0-1.2.7z";

/** 中断で保留になった未送信の数（再開はこれを送る） */
export const pausedCount = (messages) => (messages ?? []).filter((m) => m?.status === "paused").length;

/** 解除の時刻。今日なら「2:30」、ほかの日は「10/7（水）9:00」。分からなければ null */
export const limitTime = (at, now = Date.now()) => Number.isFinite(at) ? whenText(at, now) : null;

/**
 * 再開ボタンの字。保留があれば「保留中の N 件を送って再開」。
 * 上限で止まった会話も同じ（解除前でも押せる。先回りして待たせない。ADR 0352）。まだ上限なら、送ってもう一度止まるだけ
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
 * 版の違うサーバーにつながったとき（無停止の更新の切り替え。docs/zero-downtime-update/design.md §8）、画面を 1 回だけ読み直すか。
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
