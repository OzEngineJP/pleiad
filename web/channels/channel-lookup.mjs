// 表示した出どころの名前だけを解決する。画面・ホストを替えるときは Map ごと取り替える。
export function channelLookup(read, repaint) {
  const rows = new Map();
  return {
    get(id) {
      if (id && !rows.has(id)) {
        rows.set(id, null);
        void read({ channelId: id, metadataOnly: true }).then(page => {
          const row = page?.channels?.find(c => c.id === id);
          if (row) { rows.set(id, row); repaint(); }
        }).catch(() => rows.delete(id));
      }
      return rows.get(id);
    },
  };
}

// 行き先を選ぶときだけ候補の表示用の欄を読む。
export async function channelChoices(read) {
  const channels = [];
  const seen = new Set();
  let after;
  do {
    const page = await read({ choices: true, limit: 100, after });
    channels.push(...(page?.channels ?? []));
    after = page?.next;
    if (seen.has(after)) break;
    seen.add(after);
  } while (after);
  return { channels };
}
