export function createWindowTable() {
  const rows = new Map();   // sessionId -> { windows, operating, windowIds, currentWindowId, pinnedWindowId, numbers, counter }
  return {
    /** イベントを当てる。変わったら true */
    apply(ev) {
      const id = ev?.sessionId;
      if (typeof id !== 'string' || !id) return false;
      const before = rows.get(id);
      if (!(ev.windows > 0)) { rows.delete(id); return Boolean(before); }
      const windowIds = Array.isArray(ev.windowIds) ? ev.windowIds.filter(Number.isSafeInteger) : [];
      // ウィンドウの番号は、見え始めた順に付けて変えない（途中のウィンドウが閉じても、残りの番号は動かない）。全部閉じたら 1 から
      const numbers = new Map(before?.numbers ?? []);
      let counter = before?.counter ?? 0;
      for (const windowId of windowIds) if (!numbers.has(windowId)) numbers.set(windowId, ++counter);
      for (const windowId of [...numbers.keys()]) if (!windowIds.includes(windowId)) numbers.delete(windowId);
      const next = { windows: Number(ev.windows), operating: ev.operating === true, windowIds,
        currentWindowId: Number.isSafeInteger(ev.currentWindowId) ? ev.currentWindowId : null,
        pinnedWindowId: Number.isSafeInteger(ev.pinnedWindowId) && windowIds.includes(ev.pinnedWindowId) ? ev.pinnedWindowId : null,
        numbers, counter };
      rows.set(id, next);
      return !before || before.windows !== next.windows || before.operating !== next.operating ||
        before.currentWindowId !== next.currentWindowId || before.pinnedWindowId !== next.pinnedWindowId || before.windowIds.join(',') !== next.windowIds.join(',');
    },
    has: id => (rows.get(id)?.windows ?? 0) > 0,
    count: id => rows.get(id)?.windows ?? 0,
    /** ウィンドウの並び（windowId は Chrome のウィンドウの id。知らされていなければ null）。current は今エージェントが操作するウィンドウ */
    list(id) {
      const row = rows.get(id);
      if (!row) return [];
      const ids = row.windowIds.length ? row.windowIds : Array.from({ length: row.windows }, () => null);
      return ids.map((windowId, index) => ({ number: windowId === null ? index + 1 : row.numbers.get(windowId) ?? index + 1, windowId,
        current: windowId !== null && windowId === row.currentWindowId, pinned: windowId !== null && windowId === row.pinnedWindowId }));
    },
    ids: id => rows.get(id)?.windowIds ?? [],
    /** エージェントが今操作するウィンドウ（なければ null） */
    current: id => rows.get(id)?.currentWindowId ?? null,
    /** 人が固定しているウィンドウ（なければ null） */
    pinned: id => rows.get(id)?.pinnedWindowId ?? null,
    numberOf: (id, windowId) => rows.get(id)?.numbers.get(windowId) ?? null,
    operating: id => rows.get(id)?.operating === true,
    clear() { rows.clear(); },
  };
}
