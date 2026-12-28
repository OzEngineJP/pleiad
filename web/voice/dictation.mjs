// 音声入力は画面ごとに一つ。録音中だけマイクを持ち、最後の確定まで送信を保留する。
import { deferMenuSend } from '../send-menu.mjs';
import { createLink } from './link.mjs';
import { createCapture } from './capture.mjs';
import { mountDictation } from '../generated/react.mjs';
import { shellPassesVoice } from '../remote-shell.mjs';
import { t } from '../i18n.mjs';
import { shortcutLabel } from '../keyboard.mjs';
import { changedSpans, trackSpan } from './dictation-diff.mjs';
import { holdHeight } from './dictation-hold.mjs';

const METER_MS = 100;
const FLASH_MS = 1200;      // 整えて変わった字を --ink-blue で見せる時間
const SETTLE_MS = 300;      // 本文の色へ戻る間（--dur 240ms より長く。動きを減らす設定では --dur が 0）
const SILENCE_MS = 60_000;
const FINISH_MS = 30_000;
const LEVEL_THRESHOLD = 0.012;
const clock = s => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
/** 欄に出す確定済みの文: 整えた文 + まだ整っていない元の文字 */
const shownText = r => r.polished ? r.polished.text + r.fixed.slice(r.polished.chars) : r.fixed;
const pendingText = r => [...r.pending.values()].join('');

// 色の合図は同時に 1 つ（録音も画面に 1 つ）
let flashTimer, flashed;
function clearFlash() {
  clearTimeout(flashTimer);
  globalThis.CSS?.highlights?.delete('dictation-fix');
  flashed?.classList.remove('dic-fix', 'dic-settle');
  flashed = null;
}
function flash(prompt, ranges) {
  clearFlash();
  if (!globalThis.CSS?.highlights || !ranges.length) return;
  flashed = prompt;
  prompt.classList.add('dic-fix');
  CSS.highlights.set('dictation-fix', new Highlight(...ranges));
  flashTimer = setTimeout(() => {
    prompt.classList.add('dic-settle');
    prompt.classList.remove('dic-fix');
    flashTimer = setTimeout(clearFlash, SETTLE_MS);
  }, FLASH_MS);
}

export function createDictation({ token, openChatVoiceSocket, usable, calling }) {
  const entries = new Set();
  let active, channel = false;
  const inCall = () => channel || calling();
  const refresh = () => { for (const entry of entries) entry.refresh(); };

  /**
   * @param {() => ({ place: object|null, mentions?: string[] })} [context]  録音を始めたときの場所の id（ホストが整えるときの文脈を読む）
   */
  function mount(composer, target, allowed = () => true, context = () => ({})) {
    if (!shellPassesVoice()) return;
    const { editor, els: { composer: form, prompt, send } } = composer;
    const slot = composer.voiceSlot();
    const events = new AbortController();
    const canUse = () => usable() && allowed();
    // undoable = タッチの「元の文字に戻す」の対象 { target, value, raw, span, step, changed, top }
    let run, note = '', previous, undoable = null;
    const hold = holdHeight(prompt, target);
    const view = mountDictation(slot, { toggle, cancel, undo, close: () => { note = ''; paint(); } }, {
      start: t('voice.dictation.start', { key: shortcutLabel('Space', { shift: true }) }), stop: t('voice.hint.stop'), cancel: t('voice.hold.cancel'),
      close: t('voice.note.close'), finishing: t('voice.dictation.finishing'), undo: t('voice.dictation.undo'),
    });

    function paint() {
      const phase = !canUse() || inCall() ? 'hidden' : run?.phase ?? 'idle';
      if (undoable && (phase !== 'idle' || undoable.target !== target())) undoable = null;
      const shown = undoable ? phase + ':undo' : phase;
      const changed = previous !== shown;
      previous = shown;
      form.classList.toggle('dictating', Boolean(run));
      view.paint({ phase, note, level: run?.level ?? 0, time: clock(run?.seconds ?? 0), undo: Boolean(undoable) });
      if (changed) slot.refit();
    }
    /** 「元の文字に戻す」を消す（送る・録音する・戻す・話した所を直すのどれか） */
    function forget() {
      if (!undoable) return;
      undoable = null;
      paint();
    }
    /** 欄の中身が変わった。話した所の外を書き足している間は、戻すボタンを残す */
    function track() {
      if (!undoable || prompt.value === undoable.value) return;
      const value = prompt.value;
      const span = undoable.span && trackSpan(undoable.value, value, undoable.span);
      if (!span) return forget();
      undoable = { ...undoable, value, span, changed: true };
    }
    function offer(spoken) {
      undoable = { ...spoken, target: target(), value: prompt.value, top: editor.historyTop() };
      paint();
    }
    function undo() {
      track();
      const spoken = undoable;
      forget();
      clearFlash();
      if (!spoken) return;
      // 停止で止めてから何も書いていなければ、Ctrl+Z と同じ 1 段。書き足した後は、話した所だけを元の文字にする。
      // 送っている途中の添付は字が変わらないので、戻す記録の先頭も見る（1 段戻すと、話した所でなく添付が外れる）
      if (spoken.step && !spoken.changed && editor.historyTop() === spoken.top) return editor.undo();
      if (!spoken.span) return;
      const [from, to] = spoken.span, at = prompt.selectionStart;
      editor.replaceRange(spoken.raw, from, to);
      const next = at >= to ? at + spoken.raw.length - (to - from) : at <= from ? at : from + spoken.raw.length;
      prompt.setSelectionRange(next, next);
    }
    function current() {
      return run && run.target === target() && form.isConnected && form.getClientRects().length;
    }
    function release(r) {
      clearInterval(r.timer);
      r.capture?.stop();
      if (r.context && r.context.state !== 'closed') void r.context.close();
      r.context = null;
    }
    /** 止め方ごとに、整えた文が残ったかをホストの記録へ（字数だけ。整えない古いホストは読み捨てる） */
    function report(r, how) {
      if (r.fixed) r.link.send({ t: 'kept', how, chars: r.fixed.length, polished: how === 'cancel' ? 0 : r.polished?.chars ?? 0 });
    }
    /** 録音を片付ける。欄の高さをどうするかは呼び出し側が決める */
    function reset(how = 'leave') {
      if (run) {
        run.write.end();
        report(run, how);
        release(run);
        clearTimeout(run.deadline);
        run.link.close();
        if (run.locked) prompt.readOnly = false;
        CSS.highlights?.delete('dictation');
        deferMenuSend(send, null);
        run = active = null;
      }
      note = '';
      paint();
    }
    /** 会話を離れた・使えなくなった */
    function leave() { reset(); hold.release(); }
    function finish(error = '', discard = false) {
      if (!current()) return leave();
      const r = run;
      reset(discard ? 'cancel' : error ? 'error' : r.raw ? 'type' : r.submit ? 'send' : 'stop');
      const tail = error ? pendingText(r) : '';
      const raw = discard ? '' : r.fixed + tail, shown = discard ? '' : shownText(r) + tail, typed = discard ? '' : r.typed;
      // 元の文字 → 残す文（→ 打った字）の順に書く。Ctrl+Z は新しい順に、打った字 → 元の文字 → 話す前と戻る
      let ok = r.write(raw, '', true);
      if (ok && shown !== raw) ok = r.write(shown, '', true);
      const span = ok && shown !== raw ? r.write.span?.() : null;
      if (ok && typed) ok = r.write(shown + typed, '', true);
      note = error || (!discard && !raw && !typed && r.phase !== 'starting' ? t('voice.note.stt') : '');
      paint();
      // 打って止めたときは、書いている最中に行を動かさない。ほかはここで 1 回だけ詰める
      if (r.raw) hold.untilFilled();
      else hold.release();
      if (!ok) return;
      if (!inCall() && (form.contains(document.activeElement) || !document.activeElement?.matches(':focus'))) {
        // 停止ボタンに焦点が移っていた間の書き込みはキャレットを置けず、focus() は先頭に置く
        prompt.focus({ preventScroll: true });
        r.write.place();
      }
      if (!discard && !error && r.fixed.trim() && !r.pending.size && !send.disabled && r.submit) return r.submit();
      if (shown === raw) return;
      if (!error && !r.raw) flash(prompt, r.write.ranges?.(changedSpans(raw, shown)) ?? []);
      if (matchMedia('(pointer:coarse)').matches && (span || !typed)) offer({ raw, span, step: !typed });
    }
    function cancel() { if (run) finish('', true); }
    const submitForm = () => form.requestSubmit();
    function stop(submit) {
      const r = run;
      if (!r) return;
      r.submit ||= submit;
      if (r.phase === 'finishing') return;
      if (r.phase === 'starting') return finish();
      r.phase = 'finishing';
      release(r);
      r.locked = !prompt.readOnly;
      prompt.readOnly = true;
      r.deadline = setTimeout(() => finish(t('voice.note.stt')), FINISH_MS);
      // 文字を打って止めたときは、整えを待たない
      r.link.send(r.raw ? { t: 'stop', raw: true } : { t: 'stop' });
      paint();
    }
    function receive(msg) {
      if (!current()) return leave();
      const r = run;
      const written = r.polished;   // 欄に書けなかった整文は残さない（止め方の記録の字数に数えない）
      switch (msg.t) {
        case 'ready':
          r.capture.start().then(() => {
            if (run !== r) return;
            r.phase = 'recording';
            r.start = r.last = performance.now();
            paint();
          }).catch(e => {
            if (run !== r) return;
            const reason = e.reason === 'denied' ? t('voice.note.denied') : e.reason === 'no-device' ? t('voice.note.noDevice') : t('voice.note.busy');
            finish(reason.replace(/ ·$/, ''));
          });
          return;
        case 'stt-status':
          if (msg.status === 'unavailable') return finish(t('voice.note.sttUnavailable'));
          note = msg.status === 'downloading' ? t('voice.note.sttDownloading', { percent: msg.percent }) : '';
          return paint();
        case 'error': return finish(msg.fatal ? t('voice.note.sttUnavailable') : t('voice.note.stt'));
        case 'polished': {
          // 打って止めた後は、文を入れ替えない。chars（元の文字のどこまでを整えたか）の無い古いホストは全文
          const chars = msg.chars ?? r.fixed.length;
          if (r.raw || typeof msg.text !== 'string' || !msg.text || !(Number.isInteger(chars) && chars >= 0 && chars <= r.fixed.length)) return;
          const was = shownText(r);
          r.polished = { text: msg.text, chars };
          if (shownText(r) === was) return;
          break;
        }
        case 'stopped': return finish();
        case 'partial': r.pending.set(msg.utt, msg.text); break;
        case 'final': r.fixed += msg.text; r.pending.delete(msg.utt); break;
        case 'drop': r.pending.delete(msg.utt); break;
        default: return;
      }
      // 欄がほかの操作で変わっていた（貼り付けなど）ら、そこで録音を終える
      if (!r.write(shownText(r), pendingText(r))) { r.polished = written; reset('edit'); hold.untilFilled(); return; }
      hold.keep();
    }
    function toggle() {
      if (!canUse()) return;
      if (inCall()) { note = t('voice.dictation.inCall'); return paint(); }
      if (run) return stop();
      if (active || prompt.disabled || prompt.readOnly || editor.whenIdle(toggle)) return;
      clearFlash();
      const at = context();
      const r = { target: target(), write: editor.beginDictation(), fixed: '', pending: new Map(), typed: '', phase: 'starting' };
      active = run = r;
      deferMenuSend(send, stop);
      hold.keep();
      note = '';
      prompt.focus({ preventScroll: true });
      r.write.place();   // focus() は先頭に置く。録音中に貼る添付が、話す位置に合うようにする
      paint();
      const fail = () => { if (run === r) finish(t('voice.note.sttUnavailable')); };
      r.link = createLink({ token, mode: 'dictate', openChatVoiceSocket, onAudio() {}, onClose: fail,
        onJson: msg => { if (run === r) receive(msg); } });
      try {
        r.context = new AudioContext();
        r.capture = createCapture({ context: r.context, onFrame({ rms, pcm }) {
          if (run !== r || r.phase !== 'recording') return;
          if (rms >= LEVEL_THRESHOLD) r.last = performance.now();
          r.level = Math.min(1, rms * 12);
          r.link.sendAudio(pcm);
        } });
        r.timer = setInterval(() => {
          if (!current() || !canUse()) return leave();
          if (r.phase !== 'recording') return;
          const now = performance.now();
          r.seconds = Math.floor((now - r.start) / 1000);
          if (now - r.last >= SILENCE_MS) stop();
          else paint();
        }, METER_MS);
        r.link.connect().then(() => r.link.send({ t: 'hello', polish: true, live: true, ...at })).catch(fail);
      } catch { fail(); }
    }
    function key(e) {
      if (e.isComposing || e.keyCode === 229) return;
      const shortcut = (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === 'Space';
      if (!run && (!shortcut || !form.contains(e.target) || !canUse())) return;
      if (shortcut || e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) shortcut ? toggle() : cancel();
      } else if (e.target === prompt && e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
        stop(submitForm);
      } else if (e.target === prompt && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) {
        e.preventDefault();
        if (run.phase !== 'finishing') { run.typed = e.key; run.raw = true; }
        stop();
      }
    }
    const capture = { capture: true, signal: events.signal };
    document.addEventListener('keydown', key, capture);
    prompt.addEventListener('input', () => { track(); hold.check(); }, capture);
    // 送信などで、input イベントを出さずに中身が変わることがある
    const observer = new MutationObserver(() => { track(); hold.check(); });
    observer.observe(prompt, { childList: true, subtree: true, characterData: true });
    addEventListener('resize', hold.resize, { signal: events.signal });
    form.addEventListener('submit', e => {
      forget();
      if (!run) return hold.release();
      e.preventDefault();
      e.stopImmediatePropagation();
      stop(submitForm);
    }, capture);
    // 変換の開始後はブラウザーに編集を任せ、遅れて届いた読みで変換範囲を上書きしない。
    // 画面に出ている文はそのまま残し、欄は描き直さずに、元の文字 → 出ている文を戻す記録にだけ積む（承認済み 2026-12-28）。
    prompt.addEventListener('compositionstart', () => {
      const r = run;
      if (!r) return;
      const tail = pendingText(r), raw = r.fixed + tail, shown = shownText(r) + tail;
      const span = raw === shown ? null : r.write.span?.();
      const remembered = !!raw && !!r.write.remember?.([raw, shown]);
      reset('compose');
      hold.untilFilled();
      if (remembered && span && matchMedia('(pointer:coarse)').matches) offer({ raw, span, step: false });
    }, capture);
    prompt.addEventListener('beforeinput', e => {
      if (!run || e.isComposing) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      run.typed = e.data ?? '';
      if (run.phase !== 'finishing') run.raw = true;
      stop();
    }, capture);
    const entry = {
      refresh() {
        if (run && (!canUse() || run.target !== target())) return leave();
        if (run && inCall()) stop();
        hold.check();
        paint();
      },
      reset: leave,
      destroy() { leave(); clearFlash(); events.abort(); observer.disconnect(); entries.delete(entry); view.destroy(); },
    };
    entries.add(entry);
    paint();
    return entry;
  }
  return { mount, refresh, channelCall(on) { channel = on; refresh(); } };
}
