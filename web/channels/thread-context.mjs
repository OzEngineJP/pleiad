// スレッドの入力欄に出す、bot の会話の文脈メーターと自動圧縮の状態（承認済み 2026-12-05）。
// 対象は、スレッドに bot が 1 体ならその会話、複数ならいま動いている（作業中・あなた待ち）bot、いなければいちばん最近返事をした bot の会話。
// DOM を触らない純粋関数として切り出し、tests/unit/channels-thread-context.mjs が直接検証する。

import { meterLine } from '../context-limit.mjs';

const LIVE_STATES =new Set(['working', 'waiting']);

function validUsage(usage) {
  return Boolean(usage && Number.isFinite(usage.usedTokens) && Number.isFinite(usage.windowTokens) && usage.windowTokens > 0);
}

/**
 * スレッドの文脈メーターが対象にする bot と会話を選ぶ。
 * 優先順: いま動いている（working / waiting）bot の最新の投稿 → いちばん最近返事をした bot の投稿 → スレッドに紐づく会話の末尾。
 * @param {{ thread?: object|null, posts?: object[], bots?: Map<string, object> }} o
 * @returns {{ botId: string|null, bot: object|null, sessionId: string, multiBot: boolean } | null}
 */
export function pickThreadContextTarget({ thread = null, posts = [], bots = new Map() } = {}) {
  const sessionsMap = thread?.sessions ?? {};
  const botIds = new Set();
  for (const [botId, sid] of Object.entries(sessionsMap)) {
    if (sid) botIds.add(botId);
  }
  for (const p of posts) {
    if (!p || p.deletedAt) continue;
    const botId = p.turn?.botId ?? (p.author?.kind === 'bot' ? p.author.botId : null);
    const sid = p.turn?.sessionId ?? (botId ? sessionsMap[botId] : null);
    if (botId && sid) botIds.add(botId);
  }
  const multiBot = botIds.size > 1;
  const make = (botId, sessionId) => {
    if (!sessionId) return null;
    const bot = botId ? (bots.get?.(botId) ?? { id: botId, name: '' }) : null;
    return { botId: botId ?? null, bot, sessionId, multiBot };
  };

  for (let i = posts.length - 1; i >= 0; i--) {
    const p = posts[i];
    if (!p || p.deletedAt || !LIVE_STATES.has(p.state)) continue;
    const botId = p.turn?.botId ?? (p.author?.kind === 'bot' ? p.author.botId : null);
    const sid = p.turn?.sessionId ?? (botId ? sessionsMap[botId] : null);
    if (sid) return make(botId, sid);
  }
  for (let i = posts.length - 1; i >= 0; i--) {
    const p = posts[i];
    if (!p || p.deletedAt) continue;
    const botId = p.turn?.botId ?? (p.author?.kind === 'bot' ? p.author.botId : null);
    const sid = p.turn?.sessionId ?? (botId ? sessionsMap[botId] : null);
    if (sid) return make(botId, sid);
  }
  const entries = Object.entries(sessionsMap);
  for (let i = entries.length - 1; i >= 0; i--) {
    const [botId, sid] = entries[i];
    if (sid) return make(botId, sid);
  }
  return null;
}

/**
 * セッションごとのリアルタイムの文脈・圧縮・組み立て直し状態を保持し、sessions.list の行と統合して返す。
 */
export function createThreadContextStore() {
  const entries = new Map();
  const ensure = (id) => {
    let e = entries.get(id);
    if (!e) { e = {}; entries.set(id, e); }
    return e;
  };
  const rowStamp = (row) => row ? `${row.contextWindow?.usedTokens}/${row.contextWindow?.windowTokens}` : null;
  // 出来事の値を置き、その時点の行の値を覚える（行が変わるまでは出来事の値が新しい）
  const putUsage = (e, sessionId, sessions, usage) => {
    e.contextWindow = usage;
    e.rowStamp = rowStamp(sessions?.find((s) => s.id === sessionId));
  };
  const windowOf = (sessionId, entry, sessions) => {
    if (validUsage(entry?.contextWindow)) return entry.contextWindow.windowTokens;
    const row = sessions?.find((s) => s.id === sessionId);
    return validUsage(row?.contextWindow) ? row.contextWindow.windowTokens : null;
  };

  return {
    /** リアルタイムの出来事を反映する。状態が変わる出来事なら true */
    onEvent(ev, sessions = []) {
      const id = ev?.sessionId;
      if (!id) return false;
      if (ev.type === 'contextWindow') {
        if (!validUsage(ev)) return false;
        const e = ensure(id);
        putUsage(e, id, sessions, { usedTokens: ev.usedTokens, windowTokens: ev.windowTokens });
        return true;
      }
      if (ev.type === 'compactionSchedule') {
        const e = ensure(id);
        e.hasCompactionAt = true;
        e.compactionAt = ev.at ?? null;
        return true;
      }
      if (ev.type === 'compaction') {
        const e = ensure(id);
        if (ev.phase === 'start' || ev.phase === 'failed') {
          e.compactionPhase = ev;
        } else if (ev.phase === 'complete') {
          e.compactionPhase = null;
          if (Number.isFinite(ev.afterTokens)) {
            const w = windowOf(id, e, sessions);
            if (w) putUsage(e, id, sessions, { usedTokens: ev.afterTokens, windowTokens: w });
          }
        }
        return true;
      }
      if (ev.type === 'contextRebuild') {
        const e = ensure(id);
        if (ev.phase === 'start') {
          e.rebuildPhase = ev;
        } else if (ev.phase === 'complete' || ev.phase === 'failed') {
          e.rebuildPhase = null;
          if (ev.phase === 'complete' && Number.isFinite(ev.afterTokens)) {
            const w = windowOf(id, e, sessions);
            if (w) putUsage(e, id, sessions, { usedTokens: ev.afterTokens, windowTokens: w });
          }
        }
        return true;
      }
      return false;
    },
    /**
     * sessions.list の新しいスナップショットが届いた: サーバー正本の contextWindow・compactionAt へ戻す。
     * 行の contextWindow はターンの終わりにしか保存されないので、変わっていなければ出来事の値を残す（ターンの途中で前の値へ戻さない）
     */
    onSessionsRefreshed(sessions = []) {
      for (const [id, e] of entries) {
        const row = sessions?.find((s) => s.id === id);
        if (!row) continue;
        const stamp = rowStamp(row);
        if (e.rowStamp != null && stamp !== e.rowStamp && validUsage(row.contextWindow)) delete e.contextWindow;
        e.rowStamp = stamp;
        if (e.hasCompactionAt) {
          e.hasCompactionAt = false;
          delete e.compactionAt;
        }
      }
    },
    /** 指定セッションの現在の文脈・圧縮状態を返す */
    read(sessionId, sessions = []) {
      if (!sessionId) return null;
      const row = sessions?.find((s) => s.id === sessionId) ?? null;
      const e = entries.get(sessionId) ?? null;
      const usage = validUsage(e?.contextWindow) ? e.contextWindow
        : validUsage(row?.contextWindow) ? row.contextWindow : null;
      const compactionAt = e?.hasCompactionAt ? (e.compactionAt ?? null) : (row?.compactionAt ?? null);
      return {
        usage,
        limit: row?.contextLimit ?? null,
        bot: Boolean(row?.bot),
        compactionAt,
        compactionPhase: e?.compactionPhase ?? null,
        rebuildPhase: e?.rebuildPhase ?? null,
      };
    },
    clear() { entries.clear(); },
  };
}

/**
 * メーターと状態の描画用データを組み立てる（チャットの context-strip.mjs と同じ見せ方、読み取り専用）。
 */
export function buildThreadContextView({ target, context, narrow = false, t, compactNumber, compactTime }) {
  if (!target || !context) return { show: false };
  const { usage, compactionAt, compactionPhase } = context;
  const line = usage ? meterLine({ limit: context.limit, windowTokens: usage.windowTokens, bot: context.bot }) : null;
  // 記録からの組み立て直しの間は、帯に待機文を出さない。動く印は会話の中の区切りの位置にだけ出す
  const show = Boolean(usage || compactionAt || compactionPhase);
  if (!show) return { show: false };

  const phase = compactionPhase?.phase === 'start' ? 'running'
    : compactionPhase?.phase === 'failed' ? 'failed'
      : compactionAt ? 'scheduled' : null;
  const time = compactionAt ? compactTime(compactionAt) : '';
  const amounts = usage && line ? {
    rate: Math.round(100 * usage.usedTokens / line),
    used: compactNumber(usage.usedTokens),
    window: compactNumber(line),
  } : null;
  const showMeter = Boolean((usage || (narrow && phase === 'scheduled')) && !(narrow && (phase === 'running' || phase === 'failed')));
  const scheduled = phase === 'scheduled';
  const subject = target.multiBot ? (target.bot?.name ?? '') : '';

  const spoken = [];
  if (amounts) spoken.push(t('compaction.meterLabel', amounts));
  if (scheduled) spoken.push(t('compaction.scheduledSpoken', { time }));
  const body = spoken.join(t('compaction.spokenJoin'));
  const meterLabel = subject && body ? `${subject} · ${body}` : body;

  return {
    show: true,
    showMeter,
    phase,
    amounts,
    scheduled,
    time,
    subject,
    meterLabel,
    status: {
      phase,
      narrow,
      time,
      reason: compactionPhase?.reason,
    },
  };
}
