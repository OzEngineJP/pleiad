// 音声入力（ディクテーション）の 1 接続（/voice-ws?mode=dictate。承認済み 2026-12-15）。
// 通話（session.mjs）・ノートテイカー（notes-session.mjs）と同じ、PC の中の聞き取り（createTranscriber）を 1 本だけ回し、
// 確定した言葉を送るのではなく入力欄へ入れるために返す。読み上げ・エージェントの出来事・まとめ送信は無い。音は残さない。
//
// 上り（画面 → ホスト）
//   { t: 'hello', language?, polish?, place?, mentions? }
//       language = 言語の符号（無ければ設定・画面の言語）。polish: true = 画面が polished を受け取れる（古い画面は名乗らず、整えない）。
//       place = 話している場所の id（{ sessionId } か { channelId, threadId? }）。mentions = 下書きで @ した bot の id
//   バイナリ  [16kHz s16le モノラル]（通話と同じ。録り方のバイトは付けない: マイクの 1 本だけ）
//   { t: 'stop', raw? }    録るのを終える。話している途中の分も確定させ、出そろったら stopped。raw: true = 文字を打って止めた（整えない）
//   { t: 'cancel' }  取り消す。確定を待たず、これ以上の出来事は送らない（画面は押す前の文に戻す）
// 下り（ホスト → 画面）
//   ready { language } / partial { utt, text }（話している途中の文字。同じ utt の final か drop で置き換わる／消える）/
//   final { utt, text } / drop { utt } / stt-status { status, reason?, percent? } / error { code } /
//   polished { text }（確定した全文を整えた文。stopped の前に 1 回。停止から POLISH_WAIT_MS までに無ければ送らない）/ stopped {}
import { createTranscriber } from './stt.mjs';
import { languageOf } from './settings.mjs';
import { POLISH_WAIT_MS } from './dictate-polish.mjs';

const MAX_JSON_BYTES = 64 * 1024;

/**
 * @param {object} d
 * @param {(o: object) => void} d.send
 * @param {() => void} d.close
 * @param {() => Promise<{ settings: object, uiLang: string }>} d.hello
 * @param {{ stt?: object }} [d.clients]  テスト用の差し替え
 * @param {(at: { place: unknown, mentions: unknown }) => ReturnType<import('./dictate-polish.mjs').createPolisher>} [d.polish]  文字を整える（無ければ整えない）
 */
export function createDictateSession({ send, close, hello, log = () => {}, now = Date.now, clients = {}, polish }) {
  let ctx = null, stt = null, started = false, closed = false, listening = false, stopping = null;
  let polisher = null, fixed = '';

  const dropPolisher = () => { polisher?.close(); polisher = null; };

  const onStt = (ev) => {
    if (closed) return;
    switch (ev.type) {
      case 'final':
        send({ t: 'final', utt: ev.utt, text: ev.text });
        fixed += ev.text;
        polisher?.update(fixed);
        break;
      case 'partial': if (typeof ev.text === 'string') send({ t: 'partial', utt: ev.utt, text: ev.text }); break;
      case 'drop': send({ t: 'drop', utt: ev.utt }); break;
      case 'status': send({ t: 'stt-status', status: ev.status, ...(ev.reason ? { reason: ev.reason } : {}), ...(Number.isFinite(ev.percent) ? { percent: ev.percent } : {}) }); break;
      case 'error':
        dropPolisher();
        if (ev.utt !== undefined) send({ t: 'drop', utt: ev.utt });
        send({ t: 'error', code: 'stt' });
        break;
    }
  };

  const setup = async (msg) => {
    started = true;
    ctx = await hello();
    if (closed) return;
    if (!clients.stt) { send({ t: 'error', code: 'start', fatal: true }); close(); return; }
    const language = typeof msg.language === 'string' && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(msg.language) ? msg.language.split('-')[0] : languageOf(ctx.settings, ctx.uiLang);
    stt = createTranscriber({ client: clients.stt, language, now, log, emit: onStt });
    // 設定が切・古い画面なら、支払い先も文脈も読まない
    if (msg.polish === true && ctx.settings.polishDictation !== false) polisher = polish?.({ place: msg.place, mentions: msg.mentions }) ?? null;
    listening = true;
    send({ t: 'ready', language });
    log('dictate.start', { sttModel: clients.stt?.model ?? null });
  };

  /** 録るのを終える。話している途中の分を確定させ、整えた文があれば送ってから stopped（接続は画面が閉じる） */
  function stop(raw) {
    if (stopping) return stopping;
    stopping = (async () => {
      // 整えた文を待つのは、停止を押した時点から（聞き取りの確定の時間も含む）
      if (raw) dropPolisher();
      polisher?.stopBy(now() + POLISH_WAIT_MS);
      if (listening) {
        listening = false;
        stt.finish();
        await stt.drain();
      }
      const text = closed || !polisher ? null : await polisher.finish(fixed);
      if (closed) return;
      if (text !== null) send({ t: 'polished', text });
      send({ t: 'stopped' });
    })();
    return stopping;
  }

  function end() {
    if (closed) return;
    closed = true;
    listening = false;
    dropPolisher();
    stt?.close();
  }

  return {
    get active() { return started && !closed; },
    async onMessage(data, isBinary) {
      if (closed) return;
      if (isBinary) {
        if (!listening) return;
        const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.length);
        if (bytes.length < 2) return;
        stt.push(bytes);
        return;
      }
      if (data.length > MAX_JSON_BYTES) return;
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      switch (msg?.t) {
        case 'hello': if (!started && !ctx) await setup(msg).catch((e) => { log('dictate.start_failed', { error: String(e?.message ?? e).slice(0, 200) }); if (!closed) { send({ t: 'error', code: 'start', fatal: true }); close(); } }); break;
        case 'stop': if (listening) await stop(msg.raw === true); break;
        case 'cancel': end(); close(); break;
      }
    },
    close() { end(); },
  };
}
