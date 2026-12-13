// tests/unit の本文まわりの試験が使う、実際の createLiveTurn の小さな画面。
// withReactHistory の JSDOM の中で作る。rAF は手で進め、本文の描画は注入して回数と確定を見る。
import { createLiveTurn } from '../../web/live-turn.mjs';

export function liveTurnProbe({ bottom = true, stopping = () => false, paintStream } = {}) {
  const thread = document.querySelector('main');
  thread.replaceChildren();
  const log = document.createElement('div');
  log.id = 'log';
  document.body.append(log);
  Object.defineProperty(log, 'scrollHeight', { get: () => 1000, configurable: true });

  const frames = [];
  const previousRaf = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
  const previousCancel = Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame');
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    value: cb => { frames.push(cb); return frames.length; }, configurable: true, writable: true,
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    value: id => { frames[id - 1] = null; }, configurable: true, writable: true,
  });

  const counts = { conversions: 0, finals: 0, layouts: 0, shows: 0 };
  const paint = paintStream ?? ((target, raw, final) => {
    counts.conversions++;
    if (final) counts.finals++;
    target.innerHTML = `<p>${raw}</p>`;
  });
  const live = createLiveTurn({
    thread, log,
    isRunning: () => true, stopping, behind: () => null, backgroundCounts: () => ({ live: 0, ended: 0 }),
    turnStart: () => null,
    aiMsg: () => {
      const node = document.createElement('div');
      node.className = 'm ai';
      return node;
    },
    placeRow: node => {
      const wrap = document.createElement('div');
      wrap.className = `mw${node.classList.contains('activity') ? ' activity' : ''}`;
      wrap.append(node);
      thread.append(wrap);
      return wrap;
    },
    atBottom: () => bottom,
    followBottom: () => { log.scrollTop = log.scrollHeight; },
    relayout: () => { counts.layouts++; },
    onActivity: () => {},
    stopComputer: () => {},
    replaying: () => false, painting: () => false, nextSeq: () => 1,
    paintStream: paint,
  });

  const activityShow = live.activity.show.bind(live.activity);
  live.activity.show = (...args) => { counts.shows++; return activityShow(...args); };

  return {
    live, thread, log, counts, frames,
    frame() { const cbs = frames.splice(0); for (const cb of cbs) cb?.(); },
    dispose() {
      live.activity.hide();
      live.cancelStream();
      log.remove();
      if (previousRaf) Object.defineProperty(globalThis, 'requestAnimationFrame', previousRaf);
      else delete globalThis.requestAnimationFrame;
      if (previousCancel) Object.defineProperty(globalThis, 'cancelAnimationFrame', previousCancel);
      else delete globalThis.cancelAnimationFrame;
    },
  };
}
