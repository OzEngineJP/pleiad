// チャンネルの流れに混ぜる、ほかのホストの分。どのスレッドがあるかは行の口（web/rows/other-rows.mjs の channel）から、
// 投稿の文はつながっている各ホストの channels.read から読む。止まっているホストと、まだ読めていないホストの分は、
// 行だけから作った投稿（away: 題・返信の数・日時）にする。
// 投稿は hostId を持ち、id はホストが違っても重ならない。DOM を持たない（試験は tests/unit/feed-others.mjs）。
// ボードは投稿を読んでいないスレッドもカードにする。そのスレッドのホストは行の口の行から分かり、
// 印とメニューに要る欄（sessions・live・cwd）は、そのホストの channels.threads の行で足す（index。手元のカードと同じ行）。

const REFRESH_MS = 400;
// 開いた時に、ほかのホストの文を待つ時間。過ぎたら行だけの形で先に出し、届いたら差し替える
const FIRST_READ_MS = 800;
// channels.threads の rootIds に 1 回で渡せる数（core/channels/service.mjs の LIMITS.readMax）
const INDEX_MAX = 100;

/** 未読か（行の新しい動きが、読んだ所より後） */
export const rowUnread = (row) => Boolean(row.newsAt && row.newsAt > (row.readAt ?? 0));

/** 行だけから作る投稿と、その足元。動作中などの印は、つながっているホストの物だけ */
function awayEntry({ hostId, offline }, row) {
  return {
    post: { id: row.id, hostId, at: row.createdAt, away: true, archived: row.status === 'archive' },
    summary: { count: row.replyCount, lastAt: row.activityAt },
    thread: null,
    row: { threadId: row.id, title: row.title, unread: rowUnread(row), statusName: row.status, ...(offline || !row.state ? {} : { state: row.state }) },
  };
}

/**
 * @param {object} o
 * @param {(channelId: string) => { hostId: string, offline: boolean, rows: object[] }[]} o.rows ほかのホストの行
 * @param {(hostId: string, op: string, args: object) => Promise<any>} o.invokeOn
 * @param {() => number} o.limit 1 回に読む数
 * @param {(posts: object[], summaries: object) => object[]} o.keep 読んだ投稿のうち流れに並べる物
 * @param {(ids: Set<string>) => void} o.onChange 足した・変わった・外れた投稿の id
 */
export function createFeedOthers({ rows, invokeOn, limit, keep, onChange }) {
  let channelId = null, base = null, turn = 0, reading = false;
  const parts = new Map();   // ホスト → { hostId, offline, rows, byId, indexed, page, entries, sig, request, timer }
  const setRows = (part, list) => { part.rows = list; part.byId = new Map(list.map((row) => [row.id, row])); };
  const partOf = (id) => { for (const part of parts.values()) if (part.entries.has(id) || part.byId.has(id)) return part; return null; };

  const oldest = (part) => part.page?.posts[0]?.at ?? Infinity;
  const live = (part) => Boolean(part.page) && !part.offline;
  const older = (part) => live(part) && Boolean(part.page.nextBefore);

  /** 並べる投稿を作り直し、変わった id を返す */
  function build(part) {
    const next = new Map();
    if (live(part)) {
      const { posts, summaries, threads, rows: threadRows } = part.page;
      for (const post of posts) next.set(post.id, { post, summary: summaries[post.id], thread: threads[post.id], row: threadRows[post.id] });
    } else for (const row of part.rows) next.set(row.id, awayEntry(part, row));
    const changed = new Set([...part.entries.keys()].filter((id) => !next.has(id)));
    const sigs = new Map();
    for (const [id, entry] of next) {
      const sig = JSON.stringify(entry);
      sigs.set(id, sig);
      if (part.sigs.get(id) !== sig) changed.add(id);
    }
    part.entries = next;
    part.sigs = sigs;
    return changed;
  }
  function rebuild(list) {
    const changed = new Set(list.flatMap((part) => [...build(part)]));
    if (changed.size) onChange(changed);
  }

  /** 1 頁読む。older は前の続き、そうでなければ読んである所までを読み直す */
  async function read(part, { more = false, retry = true } = {}) {
    part.failed = false;
    const mine = turn, request = ++part.request, page = part.page;
    clearTimeout(part.timer);
    try {
      const got = await invokeOn(part.hostId, 'channels.read', { channelId, limit: limit(), channelFeed: true,
        ...(more ? { before: page.nextBefore } : page ? { feedThrough: page.nextBefore } : {}) });
      if (mine !== turn || request !== part.request) return;
      const posts = keep((got?.posts ?? []).map((post) => ({ ...post, hostId: part.hostId })), got?.summaries ?? {});
      const threads = Object.fromEntries((got?.threads ?? []).map((th) => [th.threadId, th]));
      const threadRows = Object.fromEntries((got?.rows ?? []).map((row) => [row.threadId, row]));
      part.page = {
        posts: more ? [...posts, ...page.posts] : posts,
        summaries: { ...(more ? page.summaries : {}), ...got?.summaries },
        threads: { ...(more ? page.threads : {}), ...threads },
        rows: { ...(more ? page.rows : {}), ...threadRows },
        nextBefore: got?.nextBefore ?? null,
      };
    } catch {
      if (mine !== turn || request !== part.request) return;
      // 初回の失敗は一度だけ自動で再試行。その後も行の更新を待たずに読み直せる。
      if (!page) {
        part.failed = true;
        if (retry) part.timer = setTimeout(() => void read(part, { retry: false }), REFRESH_MS);
      }
    }
    if (mine === turn) rebuild([part]);
  }
  const readSoon = (part) => { clearTimeout(part.timer); part.timer = setTimeout(() => void read(part), REFRESH_MS); };

  /** 行の口が動いた。つながった・切れた・行が増えた物を当てる */
  function sync() {
    if (!channelId) return [];
    const started = [];
    const seen = new Set();
    for (const { hostId, offline, rows: list } of rows(channelId)) {
      if (hostId === base) continue;
      seen.add(hostId);
      let part = parts.get(hostId);
      if (!part) parts.set(hostId, part = { hostId, offline, rows: [], byId: new Map(), indexed: new Map(), page: null, entries: new Map(), sigs: new Map(), sig: null, request: 0, timer: null });
      const sig = JSON.stringify(list), moved = part.sig !== null && part.sig !== sig, back = part.offline && !offline;
      Object.assign(part, { offline, sig });
      setRows(part, list);
      if (back) part.indexed.clear();
      if (offline) { part.request++; part.page = null; clearTimeout(part.timer); }
      else if (reading && (!part.page || back) && (part.request === 0 || back || moved || part.failed)) started.push(read(part));
      else if (reading && moved) readSoon(part);
    }
    const gone = [...parts.values()].filter((part) => !seen.has(part.hostId));
    for (const part of gone) { clearTimeout(part.timer); Object.assign(part, { offline: true, page: null }); setRows(part, []); part.request++; }
    rebuild([...parts.values()]);
    for (const part of gone) parts.delete(part.hostId);
    return started;
  }

  function close() {
    turn++;
    for (const part of parts.values()) clearTimeout(part.timer);
    parts.clear();
    channelId = null;
    reading = false;
  }

  const entryOf = (id) => { for (const part of parts.values()) { const entry = part.entries.get(id); if (entry) return entry; } return null; };

  /** スレッドの 1 行（本文を読んでいなくてもある）。状態・題・未読はカードと同じく行の口から、ほかは index で読んだ行から */
  function rowOfThread(id) {
    const part = partOf(id);
    if (!part) return undefined;
    const entry = part.entries.get(id);
    if (entry && (part.offline || !entry.post.away)) return entry.row;
    const listed = part.byId.get(id), indexed = part.indexed.get(id)?.row;
    if (!listed || !indexed) return entry?.row ?? (listed && awayEntry(part, listed).row);
    const { statusId, ...rest } = indexed;   // 状態はカードの列と同じく、行の口の状態の名前から決める
    return { ...rest, threadId: id, title: listed.title, unread: rowUnread(listed), statusName: listed.status };
  }

  /** 本文を読んでいないスレッドの行を読む。行の口の行が変わっていなければ読み直さない */
  async function indexPart(part, wanted) {
    const mine = turn;
    for (const { id, sig } of wanted) part.indexed.set(id, { sig, row: part.indexed.get(id)?.row ?? null });
    let got;
    try {
      got = await invokeOn(part.hostId, 'channels.threads', { channelId, everyRoot: true, rootIds: wanted.map((w) => w.id) });
    } catch {
      // 読めなければ行の口の欄だけで出す。次にボードを描くときに読み直す
      if (mine === turn) for (const { id, sig } of wanted) { const at = part.indexed.get(id); if (at?.sig === sig) at.sig = null; }
      return;
    }
    if (mine !== turn || part.offline) return;
    const found = new Map((got?.threads ?? []).map((row) => [row.threadId, row]));
    const changed = new Set();
    for (const { id, sig } of wanted) {
      const at = part.indexed.get(id), row = found.get(id) ?? null;
      if (at?.sig !== sig || JSON.stringify(at.row) === JSON.stringify(row)) continue;
      at.row = row;
      changed.add(id);
    }
    if (changed.size) onChange(changed);
  }

  return {
    /** チャンネルを開く。baseHostId は流れの読み元のホスト（ここには混ぜない） */
    open(id, baseHostId) { close(); channelId = id; base = baseHostId; sync(); },
    close, sync,
    /** 投稿の文を読み始める。最初の頁が揃うか、少し待つまでの Promise を返す */
    read() {
      reading = true;
      const started = sync();
      if (!started.length) return Promise.resolve();
      return Promise.race([Promise.all(started), new Promise((done) => setTimeout(done, FIRST_READ_MS))]);
    },
    /** そのホストで、このチャンネルの何かが動いた */
    touched(hostId) { const part = parts.get(hostId); if (part && !part.offline && (part.page || part.failed)) readSoon(part); },
    find: entryOf,
    get(id) { return entryOf(id)?.post ?? null; },
    /** そのスレッドのホスト（本文を読んでいなくても、行があれば分かる）。ほかのホストの物でなければ null */
    hostId: (id) => partOf(id)?.hostId ?? null,
    row: rowOfThread,
    /** ボードを描くときに呼ぶ。本文を読んでいないスレッドの行を、つながっているホストから読む（読めたら onChange） */
    index() {
      if (!channelId) return;
      for (const part of parts.values()) {
        if (part.offline) continue;   // 止まっている・切れているホストは読みに行かない（起こさない）
        const wanted = [];
        for (const row of part.rows) {
          const entry = part.entries.get(row.id);
          if (entry && !entry.post.away) continue;
          const sig = JSON.stringify(row);
          if (part.indexed.get(row.id)?.sig !== sig) wanted.push({ id: row.id, sig });
        }
        for (let i = 0; i < wanted.length; i += INDEX_MAX) void indexPart(part, wanted.slice(i, i + INDEX_MAX));
      }
    },
    /** 行の口が持つ内容の印。本文を読んでいないカードの題・状態・返信の数が変わったかを見る */
    sig: () => [...parts.values()].map((part) => `${part.hostId}:${part.offline}:${part.sig}`).join('\n'),
    more: () => [...parts.values()].some(older),
    /** 読んである所の印。続きを読んで進んだかを見る */
    mark: () => [...parts.values()].map((part) => part.page?.nextBefore ?? '').join('\n'),
    /** at より新しい所までしか読めていないホストの続きを読む */
    async readBefore(at) { await Promise.all([...parts.values()].filter((part) => older(part) && oldest(part) >= at).map((part) => read(part, { more: true }))); },
    /** at の投稿まで届くように読む（古い投稿へ飛んだ時） */
    async readTo(at) { while ([...parts.values()].some((part) => older(part) && oldest(part) > at)) { const was = this.mark(); await this.readBefore(at); if (this.mark() === was) return; } },
    /** 続きのあるホストの、読めている一番古い投稿の日時のうち一番新しい物。これより前は、まだ並びが決まらない */
    floor: () => Math.max(-Infinity, ...[...parts.values()].filter(older).map(oldest)),
    /**
     * 流れの読み元の投稿と、日時の順に合わせる。ほかのホストの分が無ければ posts をそのまま返す
     * @param {object[]} posts 読み元の投稿（古い順）
     * @param {{ older: boolean, newer: boolean }} edge 読み元に、前・後の続きがあるか
     */
    merge(posts, { older: baseOlder, newer }) {
      const mixed = [...parts.values()].flatMap((part) => [...part.entries.values()].map((entry) => entry.post));
      if (!mixed.length) return posts;
      const from = Math.max(this.floor(), baseOlder && posts.length ? posts[0].at : -Infinity);
      const to = newer && posts.length ? posts.at(-1).at : Infinity;
      return [...posts, ...mixed].filter((post) => !post.archived && post.at >= from && post.at <= to).sort((a, b) => a.at - b.at);
    },
    /** 読めているほかのホストごとの投稿（既読を付ける） */
    shown: () => [...parts.values()].filter(live).map((part) => ({ hostId: part.hostId, posts: part.page.posts })),
    /** ほかのホストの行（ボードのカード） */
    rows: () => [...parts.values()].flatMap((part) => part.rows),
    /** そのスレッドのホストがつながっていないか（題と状態を変えられない） */
    offline: (id) => Boolean(partOf(id)?.offline),
    /** そのホストで始めたばかりのスレッドの投稿を足す（出来事で届くのを待たない） */
    add(hostId, post) {
      const part = parts.get(hostId);
      if (!part?.page || part.entries.has(post.id)) return;
      part.page.posts = [...part.page.posts, { ...post, hostId }];
      rebuild([part]);
    },
    /** 状態を先に動かして見せる。次に届く行と読み直しが正す */
    setStatus(id, statusId, name) {
      const part = partOf(id);
      if (!part) return;
      setRows(part, part.rows.map((row) => (row.id === id ? { ...row, status: name } : row)));
      if (part.page) {
        if (part.page.threads[id]) part.page.threads[id] = { ...part.page.threads[id], statusId };
        if (part.page.rows[id]) part.page.rows[id] = { ...part.page.rows[id], statusId };
        if (name === 'archive') part.page.posts = part.page.posts.filter((post) => post.id !== id);
      }
      rebuild([part]);
    },
    /** 投稿のあるホストと、その投稿が流れの物か（スレッドの中の投稿なら threadId） */
    async locate(postId) {
      const mine = turn;
      const tries = await Promise.all([...parts.values()].filter((part) => !part.offline).map(async ({ hostId }) => {
        const page = await invokeOn(hostId, 'channels.read', { channelId, around: postId, limit: 1, channelFeed: true }).catch(() => null);
        const post = page?.posts?.find((p) => p.id === postId);
        if (post) return { hostId, at: post.at };
        const root = await invokeOn(hostId, 'channels.read', { channelId, threadId: postId, limit: 1 }).catch(() => null);
        return root?.posts?.[0] ? { hostId, threadId: root.posts[0].id } : null;
      }));
      return mine === turn ? tries.find(Boolean) ?? null : null;
    },
  };
}
