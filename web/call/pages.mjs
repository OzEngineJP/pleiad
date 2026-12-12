// 終わった通話を、入った人の「この PC › 通話の記録」のページへ写す画面の側（docs/specs/host.md「終わった通話をページに残す」）。
//   読む先    通話のホスト（call.ended・call.transcript）。手元のホストもほかのホストも同じ口で読む。
//   書く先    いつも手元の PC（callPages.save）。ページを書くのは core/call/pages.mjs。Plus のブラウザー（PC の無い画面）では何もしない。
//   いつ      開いた時（閉じていた間に終わった通話・直された投稿をまとめて合わせ直す）、通話の終わりの行が届いた時、
//             写した通話のスレッドの投稿が直された・消された時、開いているホストを SYNC_MS ごとに。
//   画面      スレッドの「通話が終わりました」の下の「開く」の行（saved）と、ブロックの頭のチャンネル（pleiad:open-call-thread）。


/** 開いているホストに、新しく終わった通話が無いか見る間隔 */
export const SYNC_MS = 60_000;
/** さかのぼって写す通話の幅（この間に終わった通話だけ。閉じていた間の分もここまでは拾う） */
export const WINDOW_MS = 14 * 24 * 60 * 60_000;
/** 投稿を直した・消したのを、まとめてページへ写すまでの間 */
export const EDIT_WAIT_MS = 1500;
/** 終わりの後に届いた書き起こしも写す間（ホストが写す投稿の幅。core/call/records.mjs と同じ 2 分） */
export const LATE_MS = 2 * 60_000;
/** 古いホスト（call.ended を受けない）・つながらないホストに、もう一度聞くまでの間 */
export const SKIP_MS = 10 * 60_000;
/** ブロックの頭のチャンネルを押したときの合図（web/ui/workspace-pages/notetaker/Notetaker.tsx が出す） */
export const OPEN_THREAD_EVENT = 'pleiad:open-call-thread';

/**
 * @param {object} host web/channels/index.mjs の host（invokeOn・navigate・hostConnections・ownHostId・openPage・plusBrowser）
 * @param {object} [deps] 試験用の差し替え（now・setTimeout・clearTimeout・setInterval・clearInterval・target）
 */
export function createCallPagesSync(host, deps = {}) {
  const env = {
    now: () => Date.now(),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    target: globalThis.window ?? null,
    ...deps,
  };
  const off = Boolean(typeof host.plusBrowser === 'function' ? host.plusBrowser() : host.plusBrowser);
  let disabled = off;        // ページを書けない画面（Plus のブラウザー・共有ホストのメンバーの画面）
  let disposed = false;
  const modern = Boolean(host.conversationCalls);
  const saved = new Map();   // callId → { pageId, title, hostId }（写したページ。消されたページは入れない）
  const threadCalls = new Map();   // ホスト\0スレッド → callId の集まり（直された投稿から通話を引く）
  const synced = new Set();  // この画面を開いてから、全部の通話を合わせ直したホスト
  const dirty = new Map();   // ホスト → 合わせ直す callId
  const skip = new Map();    // ホスト → この時刻まで聞かない
  const running = new Map(); // ホスト → 走っている同期（終わったら、溜まった分をもう一度）
  const again = new Set();
  const listeners = new Set();
  const editTimers = new Map();

  const hostKey = (hostId) => {
    if (!hostId || hostId === 'local') return 'local';
    const own = typeof host.ownHostId === 'function' ? host.ownHostId() : host.ownHostId;
    return own && hostId === own ? 'local' : hostId;
  };
  const threadKey = (hostId, threadId) => `${hostId}\u0000${threadId}`;
  const changed = () => { for (const fn of [...listeners]) fn(); };

  const pageKey = (at, id) => JSON.stringify([at, id]);
  async function lookup(at, ids) {
    const pages = [];
    const batch = 200; // callPages.info の上限
    for (let i = 0; i < ids.length; i += batch) {
      const result = await host.invokeOn('local', 'callPages.info', { callIds: ids.slice(i, i + batch) });
      pages.push(...result.pages);
    }
    return new Map(pages.filter(p => p.room && hostKey(p.hostId) === at).map(p => [p.callId, p]));
  }

  async function syncRecords(at) {
    const { PageChunk, POST_LIMIT, parseCallOutput } = host.conversationCalls.contract;
    const input = { version: 2, since: Math.max(0, env.now() - WINDOW_MS) };
    const { calls } = parseCallOutput('call.ended', input, await host.invokeOn(at, 'call.ended', input));
    const ids = calls.filter(c => c.keep).map(c => c.callId);
    let pages = ids.length ? await lookup(at, ids) : new Map();
    let wrote = false;
    for (const call of calls) {
      if (disposed || disabled) return;
      if (!call.keep || pages.has(call.callId)) continue; // 消されたページも控えに残る
      let offset = 0;
      try {
        do {
          const args = { version: 2, callId: call.callId, offset, limit: POST_LIMIT };
          const tx = parseCallOutput('call.transcript', args, await host.invokeOn(at, 'call.transcript', args));
          if (disposed) return;
          const result = await host.invokeOn('local', 'callPages.save', PageChunk.parse({
            hostId: at, call, selfId: tx.selfId, selfName: host.conversationCalls.selfName(at),
            posts: tx.posts, offset, complete: tx.nextOffset === null,
          }));
          if (result?.reason === 'off' || result?.reason === 'gone') break;
          offset = tx.nextOffset;
          wrote ||= Boolean(result?.pageId);
        } while (offset !== null);
      } catch (error) {
        if (error.code === 'CALL_PAGES_UNAVAILABLE') throw error;
        // 途中で失敗した回は次回、先頭から送り直す。
      }
    }
    if (wrote) pages = await lookup(at, ids);
    const next = new Map();
    for (const id of ids) {
      const p = pages.get(id);
      if (p?.pageId) next.set(pageKey(at, id), p);
    }
    let touched = false;
    for (const [key, p] of saved) {
      if (hostKey(p.hostId) === at && !next.has(key)) touched = saved.delete(key) || touched;
    }
    for (const [key, p] of next) {
      if (saved.get(key)?.pageId !== p.pageId || saved.get(key)?.title !== p.title) touched = true;
      saved.set(key, p);
    }
    if (touched) changed();
  }

  async function syncHost(hostId) {
    if (disabled || disposed) return;
    const state = hostId === 'local' ? undefined : host.hostConnections?.hostStateIfOpen?.(hostId);
    if (state !== undefined && state !== 'ready') return;
    if ((skip.get(hostId) ?? 0) > env.now()) return;
    if (modern) {
      try { await syncRecords(hostId); }
      catch (error) {
        if (error.code === 'CALL_PAGES_UNAVAILABLE') {
          disabled = true;
          saved.clear();
          changed();
        }
      }
      return;
    }
    let calls;
    try {
      calls = (await host.invokeOn(hostId, 'call.ended', { since: env.now() - WINDOW_MS }))?.calls ?? [];
    } catch (e) {
      if (e?.state !== 'connecting') skip.set(hostId, env.now() + SKIP_MS);
      return;
    }
    const all = !synced.has(hostId);
    const want = dirty.get(hostId) ?? new Set();
    dirty.delete(hostId);
    for (const c of calls) {
      const key = threadKey(hostId, c.threadId);
      if (!threadCalls.has(key)) threadCalls.set(key, new Map());
      threadCalls.get(key).set(c.callId, c.endedAt);
    }
    if (!calls.length) { synced.add(hostId); return; }
    let info;
    try {
      info = new Map(((await host.invokeOn('local', 'callPages.info', { callIds: calls.map((c) => c.callId) }))?.pages ?? []).map((p) => [p.callId, p]));
    } catch { return; }
    let touched = false;
    for (const [callId, p] of info) {
      if (p.pageId && saved.get(callId)?.pageId !== p.pageId) { saved.set(callId, { pageId: p.pageId, title: p.title, hostId }); touched = true; }
      if (!p.pageId && saved.delete(callId)) touched = true;
    }
    for (const c of calls) {
      if (disabled || disposed) break;
      const page = info.get(c.callId);
      if (page && !page.pageId) continue;     // 人が消したページは作り直さない
      if (!page && !c.keep) continue;         // 組織が止めた通話はページを作らない
      if (page && !all && !want.has(c.callId)) continue;
      try {
        const tx = await host.invokeOn(hostId, 'call.transcript', { callId: c.callId });
        const r = await host.invokeOn('local', 'callPages.save', {
          hostId: hostId === 'local' ? null : hostId,
          call: { callId: c.callId, channelId: c.channelId, channelName: c.channelName ?? null, threadId: c.threadId,
            startedAt: c.startedAt, endedAt: c.endedAt, workspaceId: c.workspaceId ?? null, keep: c.keep },
          selfId: tx.selfId, posts: tx.posts ?? [],
        });
        if (r?.pageId) {
          if (saved.get(c.callId)?.pageId !== r.pageId) touched = true;
          saved.set(c.callId, { pageId: r.pageId, title: r.title ?? page?.title ?? '', hostId });
        } else if (saved.delete(c.callId)) touched = true;
      } catch (e) {
        if (e?.code === 'CALL_PAGES_UNAVAILABLE') { disabled = true; break; }
        // ほかの失敗（スレッドが読めない・外された）は、この通話だけ次の回に回す
      }
    }
    if (!disabled) synced.add(hostId);
    if (touched) changed();
  }

  /** 1 つのホストの同期を走らせる（走っていれば、終わった後にもう一度） */
  function sync(hostId) {
    const at = hostKey(hostId);
    if (disabled || disposed) return Promise.resolve();
    if (running.has(at)) { again.add(at); return running.get(at); }
    const run = (async () => {
      try { await syncHost(at); }
      finally {
        running.delete(at);
        if (again.delete(at)) void sync(at);
      }
    })();
    running.set(at, run);
    return run;
  }

  function openHosts() {
    return [...new Set(['local', ...(host.hostConnections?.openHosts?.() ?? []).map(hostKey)])];
  }

  /** 開いているホストのうち、まだ全部を合わせ直していないもの（つながった後・開いた時）と、全部（時間ごと） */
  function tick() {
    if (globalThis.document?.hidden) return;
    for (const hostId of openHosts()) void sync(hostId);
  }

  function onEvent(ev) {
    if (disabled || disposed || ev?.type !== 'channelPost' || !ev.post) return;
    const at = hostKey(ev.hostId);
    const p = ev.post;
    if (p.notice?.kind === 'callEnded') { void sync(at); return; }
    if (modern) return;
    const calls = p.threadId ? threadCalls.get(threadKey(at, p.threadId)) : null;
    if (!calls?.size) return;
    // 直した・消した投稿は行に写す。足した投稿は、終わりの直後（遅れて届いた書き起こし）だけ
    const late = (endedAt) => ev.op === 'add' && env.now() <= endedAt + LATE_MS;
    const hit = [...calls].filter(([, endedAt]) => ev.op === 'edit' || ev.op === 'delete' || ev.op === 'withdraw' || late(endedAt)).map(([callId]) => callId);
    if (!hit.length) return;
    if (!dirty.has(at)) dirty.set(at, new Set());
    for (const callId of hit) dirty.get(at).add(callId);
    env.clearTimeout(editTimers.get(at));
    editTimers.set(at, env.setTimeout(() => { editTimers.delete(at); void sync(at); }, EDIT_WAIT_MS));   // wait: 続けて直す間はまとめて写す
  }

  /** ブロックの頭のチャンネル: 写した通話のスレッドを、そのホストで開く */
  async function openCallThread({ call, channel, thread } = {}) {
    if (!channel || !thread) return;
    if (modern && call) {
      const info = await host.invokeOn('local', 'callPages.info', { callIds: [call] }).catch(() => null);
      const matches = info?.pages.filter(p => p.pageId && p.channelId === channel && (p.threadId ?? p.startId) === thread);
      if (matches?.length !== 1) return;
      const p = matches[0];
      return host.navigate?.({ channelId: channel, ...(p.room?.kind === 'dm' ? { postId: p.startId } : { threadId: thread }),
        ...(hostKey(p.hostId) !== 'local' ? { hostId: p.hostId } : {}) });
    }
    // ホストは写したときの控え（call-pages.json）から引く。この画面でまだ同期していない通話も開ける
    let hostId = call ? saved.get(call)?.hostId : null;
    if (call && hostId === undefined) {
      hostId = (await host.invokeOn('local', 'callPages.info', { callIds: [call] }).catch(() => null))?.pages?.[0]?.hostId ?? null;
    }
    await host.navigate?.({ channelId: channel, threadId: thread, ...(hostId && hostId !== 'local' ? { hostId } : {}) });
  }
  const onOpen = (event) => { void openCallThread(event?.detail ?? {}); };
  env.target?.addEventListener?.(OPEN_THREAD_EVENT, onOpen);

  let timer = null;
  if (!off) {
    timer = env.setInterval(tick, SYNC_MS);   // wait: ほかのホストで終わった通話（出来事の届かないホスト）を拾う
    timer?.unref?.();   // 試験（node）でこの時計が終わりを止めない
    env.setTimeout(tick, 0)?.unref?.();
  }

  return {
    onEvent,
    /** 試験・つながり直した時 */
    sync,
    reconnected() { synced.clear(); tick(); },
    /** スレッドの「開く」の行。写していなければ null */
    saved(callId, hostId) {
      if (modern) {
        const at = hostKey(hostId);
        const page = saved.get(pageKey(at, callId));
        return page && !disabled ? { ...page, async open() {
          const current = await lookup(at, [callId]).catch(() => null);
          if (current?.get(callId)?.pageId === page.pageId) return host.openPage?.(page.pageId);
          saved.delete(pageKey(at, callId));
          changed();
        } } : null;
      }
      const s = saved.get(callId);
      return s ? { pageId: s.pageId, title: s.title, open: () => host.openPage?.(s.pageId) } : null;
    },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    openCallThread,
    get disabled() { return disabled; },
    dispose() {
      disposed = true;
      if (timer) env.clearInterval(timer);
      for (const t of editTimers.values()) env.clearTimeout(t);
      editTimers.clear();
      env.target?.removeEventListener?.(OPEN_THREAD_EVENT, onOpen);
      listeners.clear();
    },
  };
}
