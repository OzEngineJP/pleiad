import { t } from './i18n.mjs';

// A synchronous lease prevents new work between the idle check and shutdown.
// The lease can also be taken before a short drain: new work is refused first,
// while already running write operations finish or time out with their names visible.
export function createUpdateGate() {
  let active = 0, turns = 0, lease, leaseSince = 0;
  const entries = new Set();
  return {
    enter({ blocking = true, turn = false, label = null, sessionId = null } = {}) {
      if (lease !== undefined) throw new Error(t('update.preparing'));
      // Reads may be waiting on an unresponsive agent. They have no pending
      // write to protect, but must still respect a lease already acquired.
      if (!blocking) return () => {};
      const entry = { label: String(label || (turn ? 'turn' : 'operation')).slice(0, 160), sessionId: sessionId ?? null, turn: turn === true, startedAt: Date.now() };
      entries.add(entry);
      if (turn) turns++;
      else active++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        entries.delete(entry);
        if (turn) turns--;
        else active--;
      };
    },
    acquire(busy = false, { preservedTurns = 0, owner = null } = {}) {
      if (lease !== undefined || active || turns > preservedTurns || busy) return false;
      lease = owner;
      leaseSince = Date.now();
      return true;
    },
    /** ドレイン用に、処理中の操作があっても新規着手を先に止める。成功なら true。既に借りられていれば false */
    forceAcquire(owner = null) {
      if (lease !== undefined) return false;
      lease = owner;
      leaseSince = Date.now();
      return true;
    },
    release(owner = null) { if (lease === owner) { lease = undefined; leaseSince = 0; } },
    /** ドレインと診断用の今の状態。entries は写し（中身を変えられない） */
    state() {
      return {
        active, turns,
        lease: lease === undefined ? null : { owner: lease ?? null, since: leaseSince || null },
        entries: [...entries].map(entry => ({ ...entry })),
      };
    },
    get locked() { return lease !== undefined; },
  };
}
