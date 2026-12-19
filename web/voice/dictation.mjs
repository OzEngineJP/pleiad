// 音声入力は画面ごとに一つ。録音中だけマイクを持ち、最後の確定まで送信を保留する。
import { deferMenuSend } from '../send-menu.mjs';
import { createLink } from './link.mjs';
import { createCapture } from './capture.mjs';
import { mountDictation } from '../generated/react.mjs';
import { shellPassesVoice } from '../remote-shell.mjs';
import { t } from '../i18n.mjs';
import { shortcutLabel } from '../keyboard.mjs';

const METER_MS = 100;
const SILENCE_MS = 60_000;
const FINISH_MS = 30_000;
const LEVEL_THRESHOLD = 0.012;
const clock = s => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');

export function createDictation({ token, openChatVoiceSocket, usable, calling }) {
  const entries = new Set();
  let active, channel = false;
  const inCall = () => channel || calling();
  const refresh = () => { for (const entry of entries) entry.refresh(); };

  function mount(composer, target, allowed = () => true) {
    if (!shellPassesVoice()) return;
    const { editor, els: { composer: form, prompt, send } } = composer;
    const slot = composer.voiceSlot();
    const events = new AbortController();
    const canUse = () => usable() && allowed();
    let run, note = '', previous;
    const view = mountDictation(slot, { toggle, cancel, close: () => { note = ''; paint(); } }, {
      start: t('voice.dictation.start', { key: shortcutLabel('Space', { shift: true }) }), stop: t('voice.hint.stop'), cancel: t('voice.hold.cancel'),
      close: t('voice.note.close'), finishing: t('voice.dictation.finishing'),
    });

    function paint() {
      const phase = !canUse() || inCall() ? 'hidden' : run?.phase ?? 'idle';
      const changed = previous !== phase;
      previous = phase;
      form.classList.toggle('dictating', Boolean(run));
      view.paint({ phase, note, level: run?.level ?? 0, time: clock(run?.seconds ?? 0) });
      if (changed) slot.refit();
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
    function reset() {
      if (run) {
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
    function finish(error = '', discard = false) {
      if (!current()) return reset();
      const r = run;
      reset();
      const text = discard ? '' : r.fixed + (error ? [...r.pending.values()].join('') : '') + r.typed;
      const ok = r.write(text, '', true);
      note = error || (!discard && !text && r.phase !== 'starting' ? t('voice.note.stt') : '');
      paint();
      if (!ok) return;
      if (!inCall() && (form.contains(document.activeElement) || !document.activeElement?.matches(':focus'))) {
        prompt.focus({ preventScroll: true });
        const pos = prompt.selectionStart;
        prompt.setSelectionRange(pos, pos);
      }
      if (!discard && !error && r.fixed.trim() && !r.pending.size && !send.disabled) r.submit?.();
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
      r.link.send({ t: 'stop' });
      paint();
    }
    function receive(msg) {
      if (!current()) return reset();
      const r = run;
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
        case 'stopped': return finish();
        case 'partial': r.pending.set(msg.utt, msg.text); break;
        case 'final': r.fixed += msg.text; r.pending.delete(msg.utt); break;
        case 'drop': r.pending.delete(msg.utt); break;
        default: return;
      }
      if (!r.write(r.fixed, [...r.pending.values()].join(''))) reset();
    }
    function toggle() {
      if (!canUse()) return;
      if (inCall()) { note = t('voice.dictation.inCall'); return paint(); }
      if (run) return stop();
      if (active || prompt.disabled || prompt.readOnly || editor.whenIdle(toggle)) return;
      const r = { target: target(), write: editor.beginDictation(), fixed: '', pending: new Map(), typed: '', phase: 'starting' };
      active = run = r;
      deferMenuSend(send, stop);
      note = '';
      prompt.focus({ preventScroll: true });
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
          if (!current() || !canUse()) return reset();
          if (r.phase !== 'recording') return;
          const now = performance.now();
          r.seconds = Math.floor((now - r.start) / 1000);
          if (now - r.last >= SILENCE_MS) stop();
          else paint();
        }, METER_MS);
        r.link.connect().then(() => r.link.send({ t: 'hello' })).catch(fail);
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
        if (run.phase !== 'finishing') run.typed = e.key;
        stop();
      }
    }
    const capture = { capture: true, signal: events.signal };
    document.addEventListener('keydown', key, capture);
    form.addEventListener('submit', e => {
      if (!run) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      stop(submitForm);
    }, capture);
    // 変換の開始後はブラウザーに編集を任せ、遅れて届いた読みで変換範囲を上書きしない。
    prompt.addEventListener('compositionstart', () => { if (run) reset(); }, capture);
    prompt.addEventListener('beforeinput', e => {
      if (!run || e.isComposing) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      run.typed = e.data ?? '';
      stop();
    }, capture);
    const entry = {
      refresh() {
        if (run && (!canUse() || run.target !== target())) return reset();
        if (run && inCall()) stop();
        paint();
      },
      reset,
      destroy() { reset(); events.abort(); entries.delete(entry); view.destroy(); },
    };
    entries.add(entry);
    paint();
    return entry;
  }
  return { mount, refresh, channelCall(on) { channel = on; refresh(); } };
}
