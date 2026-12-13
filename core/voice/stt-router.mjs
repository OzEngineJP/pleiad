// 聞き取りの振り分け。設定で 2B（Cohere Transcribe 2.0・GPU）が選ばれ、worker の用意ができているときだけ 2B で読み、
// それ以外（取得中・読み込み中・GPU が使えない・worker が死んだ・時間切れ）は標準の Nano（stt-local.mjs）で読む。通話は止めない。
// 通話・チャンネルの通話・ノートテイカーは、これを 1 つの聞き取り（clients.stt）として分け合う。推論はここで 1 列に並べる。
const aborted = () => Object.assign(new Error('aborted'), { name: 'AbortError', code: 'aborted' });

/**
 * @param {{ nano: object, speech: object, selected: () => boolean, log?: Function, now?: () => number }} d
 */
export function createSttRouter({ nano, speech, selected, log = () => {}, now = Date.now }) {
  let tail = Promise.resolve(), closed = false;
  const using = () => selected() && speech.ready;

  async function run(pcm, kind, options, enqueuedAt) {
    const { signal } = options;
    if (signal?.aborted) throw aborted();
    if (using()) {
      const started = now();
      try {
        const result = await speech.transcribe(pcm, { signal, language: options.language === 'auto' ? 'ja' : options.language });
        return { text: result.text, model: result.model, tookMs: now() - started, queueMs: started - enqueuedAt, inferMs: result.tookMs, cpuMs: null, audioMs: result.audioMs, words: [] };
      } catch (error) {
        if (error?.name === 'AbortError' || signal?.aborted) throw error;
        log('voice.stt2b.fallback', { code: error?.code ?? 'error' });   // この 1 回は Nano で読む。2B は worker が生きていれば次も使う
      }
    }
    return nano.transcribe(pcm, kind, options);
  }

  return {
    get model() { return using() ? speech.id : nano.model; },
    get state() { return using() ? 'ready' : nano.state; },
    get failure() { return using() ? null : nano.failure; },
    speech,
    nano,
    /**
     * 新しい通話・録音の始まり。2B が選ばれていれば裏で用意を始める（待たない）。2B がもう読めるなら ready を知らせる（2B を使うあいだ Nano はメモリーに読まない。2B が落ちたら、その 1 回目の読みで Nano を読み込む）。
     * 読めないうちは Nano を用意し、その進み具合を知らせる。
     */
    begin(options = {}) {
      if (selected()) speech.begin();
      if (using()) options.onStatus?.({ status: 'ready' });
      else nano.begin(options);
    },
    transcribe(pcm, kind = 'stream', options = {}) {
      if (closed) return Promise.reject(Object.assign(new Error('stt is closed'), { code: 'closed' }));
      if (options.signal?.aborted) return Promise.reject(aborted());
      const enqueuedAt = now();
      const out = tail.then(() => run(pcm, kind, options, enqueuedAt));
      tail = out.catch(() => {});
      return out;
    },
    async close() {
      closed = true;
      await tail.catch(() => {});
      await Promise.allSettled([nano.close(), speech.close()]);
    },
  };
}
