// 終わった通話を、入った人の個人の保存先の「通話の記録」のページへ写す画面の側（docs/specs/host.md）。
//   読む先    通話のホスト（call.ended・call.transcript）。手元のホストもほかのホストも同じ口で読む。
//   書く先    手元のホストの個人の保存先（callPages.save）。ページを書くのは core/call/pages.mjs。書けるホストの無い Plus のブラウザーでは何もしない。
//   いつ      開いた時（閉じていた間に終わった通話・直された投稿をまとめて合わせ直す）、通話の終わりの行が届いた時、
//             写した通話のスレッドの投稿が直された・消された時、開いているホストを SYNC_MS ごとに。
//   画面      スレッドの「通話が終わりました」の下の「開く」の行（saved）と、ブロックの頭のチャンネル（pleiad:open-call-thread）。
import { hostOrOwn, isOwnHost, ownHostId, ownHostIdOrNull } from '../host-ref.mjs';

/** 開いているホストに、新しく終わった通話が無いか見る間隔 */
export const SYNC_MS = 60_000;
/** さかのぼって写す通話の幅（この間に終わった通話だけ。閉じていた間の分もここまでは拾う） */
export const WINDOW_MS = 14 * 24 * 60 * 60_000;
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
  const saved = new Map();   // callId → { pageId, title, hostId }（写したページ。消されたページは入れない）
  const running = new Map(); // ホスト → 走っている同期（終わったら、溜まった分をもう一度）
  const again = new Set();
  const listeners = new Set();

  const hostKey = (hostId) => hostOrOwn(hostId);
  const changed = () => { for (const fn of [...listeners]) fn(); };

  const pageKey = (at, id) => JSON.stringify([at, id]);
  async function lookup(at, ids) {
    const pages = [];
    const batch = 200; // callPages.info の上限
    for (let i = 0; i < ids.length; i += batch) {
      const result = await host.invokeOn(ownHostId(), 'callPages.info', { callIds: ids.slice(i, i + batch) });
      pages.push(...result.pages);
    }
    return new Map(pages.filter(p => p.room && hostKey(p.hostId) === at).map(p => [p.callId, p]));
  }

  async function syncRecords(at) {
    const { CALL_VERSION, PageChunk, POST_LIMIT, parseCallOutput } = host.conversationCalls.contract;
    const input = { version: CALL_VERSION, since: Math.max(0, env.now() - WINDOW_MS) };
    const { calls } = parseCallOutput('call.ended', input, await host.invokeOn(at, 'call.ended', input));
    const ids = calls.filter(c => c.keep).map(c => c.callId);
    let pages = ids.length ? await lookup(at, ids) : new Map();
    let wrote = false;
    for (const call of calls) {
      if (disposed || disabled) return;
      if (!call.keep || pages.has(call.callId)) continue; // 消されたページも控えに残る
      let offset = 0;
      try {
        const kind = call.room.kind === 'dm' ? 'dm' : (await host.invokeOn(at, 'channels.get', { channelId: call.channelId }).catch(() => null))?.kind;
        const dm = kind === 'dm' || kind === 'direct';
        do {
          const args = { version: CALL_VERSION, callId: call.callId, offset, limit: POST_LIMIT };
          const tx = parseCallOutput('call.transcript', args, await host.invokeOn(at, 'call.transcript', args));
          if (disposed) return;
          const result = await host.invokeOn(ownHostId(), 'callPages.save', PageChunk.parse({
            hostId: at, call, selfId: tx.selfId, selfName: host.conversationCalls.selfName(at),
            posts: tx.posts, offset, complete: tx.nextOffset === null, ...(dm && { dm }),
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
    const state = isOwnHost(hostId) ? undefined : host.hostConnections?.hostStateIfOpen?.(hostId);
    if (state !== undefined && state !== 'ready') return;
    try { await syncRecords(hostId); }
    catch (error) {
      if (error.code === 'CALL_PAGES_UNAVAILABLE') {
        disabled = true;
        saved.clear();
        changed();
      }
    }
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
    return [...new Set([ownHostIdOrNull(), ...(host.hostConnections?.openHosts?.() ?? []).map(hostKey)])].filter(Boolean);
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
  }

  /** ブロックの頭のチャンネル: 写した通話のスレッドを、そのホストで開く。控えに無ければ、ブロックの origin のホスト（from）で開く */
  async function openCallThread({ call, channel, thread, host: from } = {}) {
    if (!channel || !thread) return;
    if (call) {
      const info = await host.invokeOn(ownHostId(), 'callPages.info', { callIds: [call] }).catch(() => null);
      const matches = info?.pages.filter(p => p.pageId && p.channelId === channel && (p.threadId ?? p.startId) === thread);
      if (!matches || matches.length > 1 || (!matches.length && !from)) return;
      const p = matches[0];
      const at = p ? p.hostId : from;
      return host.navigate?.({ channelId: channel, ...(p?.room?.kind === 'dm' ? { postId: p.startId } : { threadId: thread }),
        ...(!isOwnHost(hostKey(at)) ? { hostId: at } : {}) });
    }
    await host.navigate?.({ channelId: channel, threadId: thread });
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
    reconnected() { tick(); },
    /** スレッドの「開く」の行。写していなければ null */
    saved(callId, hostId) {
      const at = hostKey(hostId);
      const page = saved.get(pageKey(at, callId));
      return page && !disabled ? { ...page, async open() {
        const current = await lookup(at, [callId]).catch(() => null);
        if (current?.get(callId)?.pageId === page.pageId) return host.openPage?.(page.pageId);
        saved.delete(pageKey(at, callId));
        changed();
      } } : null;
    },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    openCallThread,
    get disabled() { return disabled; },
    dispose() {
      disposed = true;
      if (timer) env.clearInterval(timer);
      env.target?.removeEventListener?.(OPEN_THREAD_EVENT, onOpen);
      listeners.clear();
    },
  };
}
