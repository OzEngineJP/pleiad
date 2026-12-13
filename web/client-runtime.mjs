import { syncServerClock } from './server-clock.mjs';

/** @returns {Storage | undefined} */
export function readLocalStorage() {
  try { return globalThis.localStorage; } catch { return undefined; }
}

// Plus reads the current screen connection directly. A late ready message cannot restore an old grant.
export function createClientRuntime({ isConnected, browserScoped = false, plusHost = null }) {
  let homeDir = '';
  let serverStartedAt = null;
  let hostCaps;
  let osActions = false;
  let hostTimeZone = null;
  let voice;
  let browserAccess = null;
  const onlineWaiters = new Set();
  function whenOnline(err) {
    if (isConnected()) return Promise.reject(err);   // 切れたのではない失敗
    return new Promise((res, rej) => {
      const done = () => { clearTimeout(timer); onlineWaiters.delete(done); res(); };
      const timer = setTimeout(() => { onlineWaiters.delete(done); rej(err); }, 120_000);
      onlineWaiters.add(done);
    });
  }

  return {
    get homeDir() { return homeDir; },
    get serverStartedAt() { return serverStartedAt; },
    get hostCaps() { return hostCaps; },
    get osActions() { return osActions; },
    get hostTimeZone() { return hostTimeZone; },
    get voice() {
      if (!plusHost) return voice;
      const signal = plusHost.chatVoiceSignal;
      return isConnected() && Boolean(signal && !signal.aborted);
    },
    /** Plus のブラウザーの接続で、ホストが許す範囲（'remote' | 'conversation'）。古いホスト・ほかの接続は null */
    get browserAccess() { return browserAccess; },
    /** ホストが会話の操作だけ許すブラウザー接続（組織のワークスペースや古いホスト）か */
    get conversationOnly() { return browserAccess === 'conversation' || (browserScoped && browserAccess !== 'remote'); },

    receiveVoice(ready) { if (!plusHost) voice = ready.voice === 1; },
    receiveClock(ready) {
      if (ready.homeDir) homeDir = ready.homeDir;
      // 接続ごとの READY の値なので、ここで一緒に受ける（client.mjs の行を増やさない）
      browserAccess = ready.browserAccess === 'remote' || ready.browserAccess === 'conversation' ? ready.browserAccess : null;
      serverStartedAt = Number.isFinite(ready.startedAt) ? ready.startedAt : null;
      syncServerClock(ready.now);
    },
    receiveTimeZone(ready) { hostTimeZone = ready.hostTimeZone ?? null; },
    receiveCapabilities(capabilities) { hostCaps = capabilities ?? null; },
    receiveHostScreen(capabilities, remote) { osActions = capabilities?.osActions === true && !remote; },
    whenOnline,
    resumeOnline() { for (const wake of [...onlineWaiters]) wake(); },
  };
}
