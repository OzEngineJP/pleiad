import { createVoiceSession } from './session.mjs';

export const START_MS = 12_000;
export const RECHECK_MS = 1000;
const valid = target => target?.kind === 'chat' &&
  (target.sessionId == null || (typeof target.sessionId === 'string' && !!target.sessionId));

// ホストごとに一つ。認可を待っている間は枠を使わず、推論の実体が終わるまで次に渡さない。
export function createVoiceSlot() {
  let busy = false;
  return function reserve(clients) {
    if (busy) return null;
    busy = true;
    let released = false;
    const running = new Set();
    function track(work) {
      if (released) return Promise.reject(new Error('closed'));
      const task = Promise.resolve(work());
      running.add(task);
      const done = () => running.delete(task);
      task.then(done, done);
      return task;
    }
    // 推論の実体を追跡する。同じ枠を使う別の利用者の clients も wrap で同じ追跡に載せる。
    function wrap(own) {
      const generate = (...args) => track(() => own.generate(...args));
      generate.prepare = own.generate?.prepare;
      const stt = { ...own.stt, transcribe: (...args) => track(() => own.stt.transcribe(...args)) };
      return { ...own, stt, generate };
    }
    return {
      clients: wrap(clients),
      wrap,
      release() {
        if (released) return;
        released = true;
        if (!running.size) busy = false;
        else void Promise.allSettled(running).then(() => { busy = false; });
      },
    };
  };
}

export function createCloudVoice({ startMs = START_MS, reserve = createVoiceSlot() } = {}) {

  return function connect(options, { screen, check }) {
    const { clients, send, sendBinary, close } = options;
    let ready = false, stopped = false, slot, starting = false, deadline, poll;
    let id = null, sent = null, requested = null;
    const ended = Promise.withResolvers();
    const live = () => !stopped && screen.live();

    function stop(code) {
      if (stopped) return;
      stopped = true;
      ended.resolve();
      queue = [];
      clearTimeout(deadline);
      clearInterval(poll);
      screen.signal.removeEventListener('abort', disconnect);
      if (screen.onFirstSend === firstSend) delete screen.onFirstSend;
      session.close();
      slot?.release();
      if (code && screen.live()) send({ t: 'error', code, fatal: true });
      close();
    }
    const disconnect = () => stop();
    const deny = () => stop('voice-target');

    // 同時に届いた差分はまとめて再検査。合成中に退出した場合に備え、出力時にも確認する。
    let queue = [], checking = false;
    async function guard(action) {
      if (!live()) return disconnect();
      queue.push(action);
      if (checking) return;
      checking = true;
      try {
        while (queue.length && live()) {
          const batch = queue;
          queue = [];
          if (!await check(id)) return deny();
          for (const run of batch) {
            if (!live()) return disconnect();
            run();
          }
        }
      } catch { deny(); }
      finally { checking = false; }
    }

    // 合成側の中断通知は実際の推論より先に返るので、generate 自体を追跡する。
    // 定期確認や切断通知より先に画面が閉じることがあるため、推論の直前にも確かめる。
    const infer = run => live() && slot ? run(slot.clients) : Promise.reject(new Error('closed'));
    const generate = (...args) => infer(c => c.generate(...args));
    const stt = {
      model: clients.stt.model,
      transcribe: (...args) => infer(c => c.stt.transcribe(...args)),
    };
    const session = createVoiceSession({
      ...options, clients: { ...clients, stt, generate },
      close: disconnect,
      send: frame => {
        if (frame.t === 'error' && frame.fatal) return stop(frame.code);
        if (frame.t === 'limit') return send(frame);
        void guard(() => {
          if (frame.t === 'ready') {
            clearTimeout(deadline);
            ready = true;
          }
          send(frame);
        });
      },
      sendBinary: bytes => guard(() => sendBinary(bytes)),
      prepare: async language => {
        const hearing = new Promise((resolve, reject) => {
          clients.stt.begin({ language, onStatus(event) {
            if (event.status === 'ready') resolve();
            if (event.status === 'unavailable') reject();
          } });
        }).catch(() => stop('stt'));
        const speech = Promise.resolve().then(() => clients.generate.prepare(() => {})).catch(() => stop('tts'));
        await Promise.race([Promise.all([hearing, speech]), ended.promise]);
        if (live() && !await check(id)) deny();
        if (!live()) disconnect();
      },
    });
    screen.signal.addEventListener('abort', disconnect, { once: true });

    // 画面での初回送信と音声側の target は別の通信なので、どちらが先でも両方を待つ。
    function firstSend(value) {
      sent ??= value;
      if (requested) bind();
    }
    function bind() {
      if (id || sent !== requested) return deny();
      delete screen.onFirstSend;
      id = sent;
      void guard(() => session.setTarget({ kind: 'chat', sessionId: id }));
    }
    let updates = Promise.resolve();
    async function update(msg) {
      if (!live()) return disconnect();
      if (!valid(msg.target)) return deny();
      const next = msg.target.sessionId ?? null;
      if (msg.t === 'target') {
        if (!session.active || id || requested || !next || (!sent && !screen.isDraft(next))) return deny();
        requested = next;
        if (sent) bind();
        return;
      }
      if (next && screen.isDraft(next)) return deny();
      id = next;
      if (!await check(id)) return deny();
      if (!live()) return disconnect();
      slot = reserve(clients);
      if (!slot) return stop('voice-capacity');
      if (!id) screen.onFirstSend = firstSend;
      poll = setInterval(() => guard(() => {}), RECHECK_MS);
      poll.unref?.();
      await session.onMessage(JSON.stringify(msg), false);
    }
    return {
      get target() { return live() ? session.target : null; },
      onAgentEvent(event) {
        if (id && event.sessionId === id) void guard(() => session.onAgentEvent(event));
      },
      async onMessage(data, binary) {
        if (!live()) return disconnect();
        if (binary) return ready ? session.onMessage(data, true) : undefined;
        if (data.length > 64 * 1024) return deny();
        let msg;
        try { msg = JSON.parse(data); } catch { return; }
        if (msg?.t === 'hello') {
          if (starting) return deny();
          starting = true;
          deadline = setTimeout(() => stop('timeout'), startMs);
          deadline.unref?.();
        } else if (msg?.t !== 'target') {
          if (msg?.t === 'handed' && !id) return;
          return session.onMessage(data, false);
        }
        updates = updates.then(() => update(msg)).catch(deny);
        await updates;
      },
      close: disconnect,
    };
  };
}
