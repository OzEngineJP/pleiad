// 通話ごとに途中行と直近の確定行を持つ。音声も本文も操作・会話の投稿には渡さない。
import { createHash, randomUUID } from 'node:crypto';
import { Row, Transcription } from './contract.mjs';
import { OWNER } from './record-format.mjs';

const FINAL_WAIT_MS = 2000;
const RECENT_ROWS = 100;

export function createCallTranscript({
  voiceSeat, publishRow, publishTranscription, appendFinal, markGap, onHumanPartial, onHumanFinal, onHumanDrop,
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  const calls = new Map();
  const latest = new WeakMap();
  let request = 0;

  function announce(c) {
    const inputs = [...c.inputs.values()].filter(s => !s.stopping);
    const activePeerIds = inputs.filter(s => s.status === 'active').map(s => s.peer);
    const error = inputs.some(s => s.status === 'error');
    const status = activePeerIds.length ? (activePeerIds.length === c.peers.length ? 'active' : 'partial')
      : error ? 'error' : inputs.length ? 'starting' : 'off';
    const transcription = Transcription.parse({ status, activePeerIds, ...(error ? { reason: 'stt' } : {}) });
    if (JSON.stringify(c.transcription) === JSON.stringify(transcription)) return;
    c.transcription = transcription;
    publishTranscription({ callId: c.callId, transcription });
  }

  function onSeats(callId, peers, left) {
    if (!calls.has(callId)) calls.set(callId, {
      callId, inputs: new Map(), rows: new Map(), writes: new Set(),
    });
    const c = calls.get(callId);
    c.peers = peers;
    if (left) {
      const input = c.inputs.get(left.peer);
      if (left.reason === 'leave') input?.finish();
      else input?.abort();
    }
    announce(c);
  }

  function write(c, row) {
    async function persist() {
      if (row) {
        try { return await appendFinal({ callId: c.callId, row }); }
        catch { /* 保存に失敗しても欠落は記録する */ }
      }
      await markGap({ callId: c.callId });
    }
    const save = persist().catch(() => { c.failed = true; }).finally(() => c.writes.delete(save));
    c.writes.add(save);
  }

  function publish(c, row, shareWithGuests) {
    c.rows.set(row.id, row);
    if (c.rows.size > RECENT_ROWS) c.rows.delete(c.rows.keys().next().value);
    if (row.phase === 'final') write(c, row);
    publishRow({ callId: c.callId, row, shareWithGuests });
  }

  async function open(actor, target, prepare, disconnect) {
    const order = ++request;
    const { callId, peer } = target;
    const c = calls.get(callId);
    const [seat, start] = await Promise.all([voiceSeat(actor, target), prepare()]);
    if (!c || c.ending || !seat?.valid() || latest.get(seat.person) > order) return null;
    latest.set(seat.person, order);
    c.inputs.get(peer)?.abort();

    const streamId = randomUUID();
    const { uid, name, avatarVersion } = seat.person;
    const speaker = { kind: 'person', id: uid ?? OWNER, name, avatarVersion };
    const prefix = createHash('sha256').update(JSON.stringify([callId, peer, streamId])).digest('hex');
    const pending = new Map();
    const starts = new Map();
    const done = Promise.withResolvers();
    let stt, timer, busy = false, completed = 0;
    const input = {
      peer, streamId, status: 'starting', stopping: false,
      receiving: () => !input.stopping && seat.valid() && c.inputs.get(peer) === input,
      push(frame) { if (!input.stopping && valid()) stt.push(frame); },
      mute() { if (!input.stopping && valid()) stt.finish(); },
      abort() { stop(true); },
      finish() {
        if (!input.stopping) {
          input.stopping = true;
          announce(c);
          timer = setTimer(input.abort, FINAL_WAIT_MS);
          stt.finish();
          if (!busy) stop(false);
        }
        return done.promise;
      },
    };

    function stop(forced) {
      if (c.inputs.get(peer) !== input) return;
      c.inputs.delete(peer);
      input.stopping = true;
      clearTimer(timer);
      if (forced && (busy || pending.size)) write(c);
      for (const row of pending.values()) discard(row);
      if (pending.size) onHumanDrop?.(callId);
      stt?.close();
      done.resolve();
      disconnect();
      announce(c);
    }

    // 空の確定行は取り消しの通知だけに使い、保存や bot への入力には回さない。
    function discard(row) {
      c.rows.delete(row.id);
      publishRow({ callId, row: Row.parse({ ...row, phase: 'final', text: '', rev: row.rev + 1 }) });
    }

    function valid() {
      if (c.inputs.get(peer) !== input) return false;
      if (input.stopping || seat.valid()) return true;
      input.abort();
      return false;
    }

    // createTranscriber は発話番号順に final / drop / error を出し、最後に busy を下ろす。
    function emit(e) {
      if (!valid()) return;
      const { type, utt } = e;
      if (type === 'busy') {
        busy = e.on;
        if (busy && !starts.has(e.last)) starts.set(e.last, Math.max(0, now() - seat.startedAt));
        if (!busy && input.stopping) stop(false);
        return;
      }
      if (type === 'status') {
        input.status = e.status === 'ready' ? 'active' : e.status === 'unavailable' ? 'error' : 'starting';
        announce(c);
        return;
      }
      if (!['partial', 'final', 'error', 'drop'].includes(type) || utt <= completed) return;
      const previous = pending.get(utt);
      const at = starts.get(utt) ?? previous?.at ?? Math.max(0, now() - seat.startedAt);
      if (type !== 'partial') {
        completed = utt;
        pending.delete(utt);
        starts.delete(utt);
      }
      if (type === 'error' || type === 'drop' || e.degraded) {
        onHumanDrop?.(callId);
        if (previous) discard(previous);
        if (type !== 'drop') {
          input.status = 'error';
          write(c);
          announce(c);
        }
        return;
      }
      const row = Row.parse({
        id: prefix + '-' + utt, rev: (previous?.rev ?? 0) + 1,
        at,
        speaker, text: e.text, phase: type,
      });
      if (type === 'partial') {
        onHumanPartial?.(callId);
        pending.set(utt, row);
      }
      if (type === 'final' && !row.text.trim()) {
        onHumanDrop?.(callId);
        return discard(row);
      }
      publish(c, row);
      if (type === 'final' && c.peers.length && !c.ending) onHumanFinal({ callId, row, actorProofRef: actor.actorProofRef, guest: !!target.guestRef });
    }

    c.inputs.set(peer, input);
    announce(c);
    try {
      stt = start(emit);
      return input;
    } catch {
      input.abort();
      return null;
    }
  }

  return {
    open, onSeats,
    botPartial({ callId, row, shareWithGuests }) {
      const c = calls.get(callId);
      if (c?.peers.length && !c.ending && c.rows.get(row.id)?.phase !== 'final') publish(c, Row.parse(row), shareWithGuests);
    },
    botFinal({ callId, row, shareWithGuests }) {
      const c = calls.get(callId);
      if (!c || c.ending) return false;
      const previous = c.rows.get(row.id);
      if (previous?.phase === 'final' || (!c.peers.length && previous?.speaker.kind !== 'bot')) return false;
      if (row.speaker.kind !== 'bot' || row.phase !== 'final' || !row.text.trim()) return false;
      publish(c, Row.parse(row), shareWithGuests);
      return true;
    },
    task({ callId, row, shareWithGuests }) {
      const c = calls.get(callId);
      if (!c || c.ending) return false;
      const previous = c.rows.get(row.id);
      if (previous?.phase === 'final' && previous.rev >= row.rev) return false;
      if (row.speaker.kind !== 'bot' || row.phase !== 'final' || !row.task) return false;
      publish(c, Row.parse(row), shareWithGuests);
      return true;
    },
    live(callId) {
      const c = calls.get(callId);
      return c ? { rows: [...c.rows.values()], transcription: c.transcription } : {};
    },
    async flush(callId) {
      const c = calls.get(callId);
      if (!c) return;
      c.ending = true;
      await Promise.all([...c.inputs.values()].map(input => input.finish()));
      await Promise.all(c.writes);
      calls.delete(callId);
      if (c.failed) throw new Error('Transcript write failed');
    },
  };
}
