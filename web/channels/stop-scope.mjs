// スレッドの「中断」が止める範囲（このスレッドと、そこから bot が起こして新しくできた派生のスレッド）。
// サーバーの core/bots/dispatch.mjs の derivedThreads（stopThread・stopTargets が止める範囲）と同じ辿り方で、origin で結ばれたものを孫まで拾う。
// 確かめのダイアログが数える「一緒に止まる動いている子」の範囲を、止める側の範囲と食い違わせないための部品。

/**
 * 開いているスレッドから origin で辿れる派生のスレッドの行（threadIndex の threads）。同じチャンネルの中だけ。輪になっていても 1 度ずつ
 * @param {Array<{channelId:string, threadId:string, origin?:{channelId?:string, threadId?:string}, sessions?:Record<string,string>}>} rows
 */
export function derivedThreadRows(rows, channelId, threadId) {
  const seen = new Set([threadId]);
  const found = [];
  for (let queue = [threadId]; queue.length;) {
    const from = queue.shift();
    for (const row of rows ?? []) {
      if (row.channelId !== channelId || seen.has(row.threadId) || row.origin?.channelId !== channelId || row.origin?.threadId !== from) continue;
      seen.add(row.threadId); found.push(row); queue.push(row.threadId);
    }
  }
  return found;
}

/** 派生のスレッドの bot の会話（委譲の子の持ち主）の id */
export function derivedSessionIds(rows, channelId, threadId) {
  return derivedThreadRows(rows, channelId, threadId)
    .flatMap((row) => Object.values(row.sessions ?? {}))
    .filter((id) => typeof id === 'string' && id);
}
