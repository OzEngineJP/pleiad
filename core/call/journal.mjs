// 通話ホスト専用。公開操作と本人・所属の解決は呼び出し側で行う。
import { memoryStateTable } from '../db.mjs';
import { Notice, Row, parseCallInput, TEXT_LIMIT } from './contract.mjs';
import { OWNER, RECORDS_MAX, callNoticeText, splitPost } from './record-format.mjs';

const SESSION = 'call.v2.session';
const ROW = 'call.v2.row';
const FINAL = 'call.v2.final';
const RETENTION = 14 * 86400_000;
const key = id => JSON.stringify([id]);
const rowKey = (id, index) => key(id) + ':' + index;
const fail = code => { throw Object.assign(new Error(code), { code }); };
const chatThread = ({ room, startId }) => room.kind === 'channel' ? startId : room.threadId ?? null;

/**
 * writeNotice は channels.writeCallNotice。t はホストの言語の翻訳関数。
 * canRead は現在の所属・閲覧権を確かめる。外部招待者は参加時にも guest として記録する。
 * 起動時は受付前に recover()、入退室時は remember() で参加履歴を残す。
 */
export function createCallJournal({ db, writeNotice, policy, t, canRead, channelName, now = Date.now, log = () => {} }) {
  const table = memoryStateTable(db);
  const sessions = () => Object.values(table.ofKind(SESSION));
  const get = id => table.get(SESSION, key(id));
  const put = s => [SESSION, key(s.callId), s];
  const pending = new Map();

  function serial(id, fn) {
    const run = (pending.get(id) ?? Promise.resolve()).then(fn);
    const settled = run.catch(() => {}).finally(() => {
      if (pending.get(id) === settled) pending.delete(id);
    });
    pending.set(id, settled);
    return run;
  }

  function removeRows(s) {
    const ids = Object.keys(table.ofKind(FINAL, key(s.callId) + ':'));
    return [...ids.map(id => [FINAL, id, undefined]),
      ...Array.from({ length: s.size }, (_, i) => [ROW, rowKey(s.callId, i), undefined])];
  }

  const removeSession = s => [...removeRows(s), [SESSION, key(s.callId), undefined]];

  function prune() {
    const calls = sessions().filter(s => s.status === 'done').sort((a, b) => b.endedAt - a.endedAt);
    const cutoff = now() - RETENTION;
    table.save(calls.flatMap((s, i) => i >= RECORDS_MAX || s.endedAt < cutoff
      ? removeSession(s) : []));
  }

  async function start(s) {
    const { room, startedAt, callId } = s;
    const notice = Notice.parse({ kind: 'callStarted', call: callId, room, startedAt, ...(s.by && { by: s.by }) });
    if (!s.startId) {
      const { id } = await writeNotice({ channelId: room.channelId, threadId: room.threadId ?? null,
        notice, text: callNoticeText(notice, t) });
      s = { ...get(callId), startId: id, status: 'active' };
      table.save([put(s)]);
    }
    return { startId: s.startId, chat: { channelId: room.channelId, threadId: chatThread(s) } };
  }

  async function end(s) {
    const { callId, room, startedAt, startId, endedAt, keep } = s;
    const notice = Notice.parse({ kind: 'callEnded', call: callId, startId, startedAt, endedAt, keep, count: s.people.length });
    const { id } = await writeNotice({ channelId: room.channelId,
      threadId: chatThread(s), notice, text: callNoticeText(notice, t) });
    table.save([put({ ...get(callId), noticeId: id, status: 'done' })]);
    prune();
  }

  async function visible(s, viewer) {
    return s?.status === 'done' && s.endedAt >= now() - RETENTION && viewer && !viewer.guest &&
      s.people.includes(viewer.uid) && !s.guests.includes(viewer.uid) &&
      await canRead(viewer, s.room, s.workspaceId);
  }

  return {
    begin({ room, callId, startedAt, workspaceId, by }) {
      return serial(callId, async () => {
        Notice.parse({ kind: 'callStarted', call: callId, room, startedAt, by });
        let s = get(callId);
        if (!s) {
          s = { room, callId, startedAt, workspaceId, by, people: [], guests: [], size: 0,
            keep: (await policy(workspaceId)).keep, status: 'starting' };
          table.save([put(s)]);
        }
        if (s.endedAt != null || s.room.channelId !== room.channelId || s.room.kind !== room.kind ||
            s.room.threadId !== room.threadId || s.workspaceId !== workspaceId) fail('CALL_ENDED');
        try { return await start(s); }
        catch (error) {
          if (s.status === 'starting') table.save(removeSession(s));
          throw error;
        }
      });
    },

    remember({ callId, uid, guest = false }) {
      const s = get(callId);
      if (!s || s.status !== 'active') return;
      if (!s.people.includes(uid)) s.people.push(uid);
      if (guest && !s.guests.includes(uid)) s.guests.push(uid);
      table.save([put(s)]);
    },

    markGap({ callId }) {
      return serial(callId, () => {
        const s = get(callId);
        if (s?.keep && s.status === 'active' && !s.incomplete) table.save([put({ ...s, incomplete: true })]);
      });
    },

    appendFinal({ callId, row }) {
      return serial(callId, async () => {
        const current = get(callId);
        if (!current?.keep || !(await policy(current.workspaceId)).keep) return;
        // 設定の読み込み中に remember が参加者を追加することがある。
        const s = get(callId);
        if (!s?.keep) return;
        const { id, at, speaker, text, phase, task } = Row.parse(row);
        if (phase !== 'final') fail('INVALID');
        const marker = rowKey(callId, key(id));
        const author = { kind: speaker.kind, id: speaker.id, name: speaker.name.slice(0, 200) };
        if (task) {
          const status = t(`channels:call.v2.task.status.${task.status}`);
          const line = t('channels:call.v2.task.record', { title: task.title, status });
          const known = table.get(FINAL, marker);
          if (known?.rev >= row.rev) return;
          const index = Number.isInteger(known?.index) ? known.index : s.size++;
          table.save([[FINAL, marker, { index, rev: row.rev }], [ROW, rowKey(callId, index), { id, at, author, text: line }], put(s)]);
          return;
        }
        if (table.get(FINAL, marker)) return;
        const changes = [[FINAL, marker, true]];
        for (const post of splitPost({ id, at, author, text }, TEXT_LIMIT)) {
          changes.push([ROW, rowKey(callId, s.size++), post]);
        }
        table.save([...changes, put(s)]);
      });
    },

    finish({ callId, endedAt, people }) {
      return serial(callId, async () => {
        const current = get(callId);
        if (!current || current.status === 'done') return;
        if (!current.startId) fail('CALL_NOT_JOINED');
        if (current.status === 'ending') return end(current);
        const keep = current.keep && (await policy(current.workspaceId)).keep;
        const s = get(callId);
        const changes = keep ? [] : removeRows(s);
        s.keep = keep;
        if (!keep) s.size = 0;
        s.people = [...new Set([...s.people, ...people])];
        s.endedAt = endedAt;
        s.status = 'ending';
        table.save([...changes, put(s)]);
        await end(s);
        // done に移した一度だけ返す。記録を残せるときだけ確定行を読む。
        if (keep && s.size) return {
          channelId: s.room.channelId, threadId: chatThread(s), workspaceId: s.workspaceId,
          rows: () => Array.from({ length: s.size }, (_, i) => table.get(ROW, rowKey(callId, i))),
        };
      });
    },

    async recover() {
      prune();
      for (const s of sessions()) {
        if (s.status === 'done') continue;
        try {
          if (!s.startId) await start(s);
          await this.finish({ callId: s.callId, endedAt: s.endedAt ?? now(), people: s.people });
        } catch (error) {
          table.save(removeSession(s));
          log('call.recover_failed', { code: error?.code ?? 'INVALID' });
        }
      }
    },

    async ended(input, viewer) {
      const { since } = parseCallInput('call.ended', input);
      const calls = [];
      for (const s of sessions()) {
        if (s.endedAt < since || !await visible(s, viewer)) continue;
        const { callId, room, startId, noticeId, startedAt, endedAt, workspaceId } = s;
        calls.push({ callId, room, channelId: room.channelId, channelName: await channelName(room.channelId, viewer.uid) ?? null,
          threadId: chatThread(s),
          startId, noticeId, startedAt, endedAt, workspaceId, keep: s.keep });
      }
      return { calls: calls.sort((a, b) => b.endedAt - a.endedAt) };
    },

    async transcript(input, viewer) {
      const { callId, offset, limit } = parseCallInput('call.transcript', input);
      const s = get(callId);
      if (!await visible(s, viewer)) fail('CALL_NOT_MEMBER');
      if (!s.keep) fail('CALL_PAGES_POLICY_DENIED');
      const posts = [];
      for (let i = offset; i < s.size && posts.length < limit; i++) posts.push(table.get(ROW, rowKey(callId, i)));
      const next = offset + posts.length;
      return { callId, selfId: viewer.uid ?? OWNER, posts, nextOffset: next < s.size ? next : null };
    },
  };
}
