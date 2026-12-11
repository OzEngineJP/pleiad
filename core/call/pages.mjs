// 終わった通話をページに残す（この PC の側）。docs/specs/host.md「終わった通話をページに残す」。
// 入った人の画面（web/call/pages.mjs）が、通話のホストから call.ended・call.transcript で読んだ控えと投稿を callPages.save で渡す。
// ここはこの PC のページ（「この PC › 通話の記録」）に、1 つの通話につき 1 ページ、ノートテイカーのブロック 1 つで書き起こしを写す。
//   - 親の「通話の記録」が無ければ作る（消されていたら作り直す）
//   - 通話のページが既にあれば、行だけを投稿に合わせ直す（直した投稿は文を差し替え、消した投稿の行は外す）。要約・メモは残す
//   - 人が消したページは作り直さない（控えに gone を付ける）。スレッドの書き起こしは残る
//   - 組織が止めた通話（keep: false）・設定 › 通話「終わった通話をページに残す」が OFF の間は、新しく作らない
// どの通話をどのページに写したかは call-pages.json に置く（ページの本文の形は変えない。チャンネルの名前・ホストはここから引く）。
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { writeAtomic } from '../atomic-file.mjs';
import { addPost, emptyTranscript, removePost } from '../notetaker/record.mjs';

/** 持つ控えの件数（古いものから捨てる） */
export const PAGES_MAX = 2000;

const two = (n) => String(n).padStart(2, '0');
/** ページの見出しの日時（この PC の時刻で M/D HH:MM） */
export const titleParts = (ms) => {
  const d = new Date(ms);
  return { date: `${d.getMonth() + 1}/${d.getDate()}`, time: `${two(d.getHours())}:${two(d.getMinutes())}` };
};

const missing = (error) => error?.code === 'NOT_FOUND';

/**
 * 投稿を写した書き起こし。now の行のうち、もう無い投稿の行は外し、ある投稿は足すか差し替える。
 * 名前の無い話し手は、自分なら selfName、ほかは今の名前のまま（無ければ空 = 画面の既定の名前）
 * @param {object|null} transcript 今の書き起こし
 * @param {Array<{ id: string, at: number, author: { kind: string, id: string, name: string|null }, text: string }>} posts
 */
export function transcriptOf(transcript, posts, selfId, selfName = null) {
  let out = transcript ?? emptyTranscript();
  const keep = new Set(posts.map((p) => p.id));
  for (const row of out.rows) if (row.post && !keep.has(row.post)) out = removePost(out, row.post);
  for (const p of posts) {
    const known = Object.values(out.speakers ?? {}).find((s) => s.ref === p.author.id)?.name;
    const name = p.author.name || (p.author.id === selfId ? selfName : null) || known || '';
    out = addPost(out, { ...p, author: { ...p.author, name } }, selfId);
  }
  return out;
}

/**
 * @param {object} d
 * @param {string} d.file  call-pages.json
 * @param {() => object} d.openLocal  この PC のページの置き場所を開く（core/workspace-data/store.mjs。使い終えたら close）
 * @param {() => boolean|Promise<boolean>} d.enabled  設定 › 通話「終わった通話をページに残す」
 * @param {(key: string, params?: object) => string} d.t  core の訳（agent の名前空間）
 */
export function createCallPages({ file, openLocal, enabled, t, log = () => {} }) {
  let data = null;
  let queue = Promise.resolve();

  async function load() {
    if (data) return data;
    try {
      const raw = JSON.parse(await fs.readFile(file, 'utf8'));
      data = {
        parent: typeof raw?.parent === 'string' ? raw.parent : null,
        calls: raw?.calls && typeof raw.calls === 'object' && !Array.isArray(raw.calls) ? raw.calls : {},
      };
    } catch { data = { parent: null, calls: {} }; }
    return data;
  }

  function save() {
    const entries = Object.entries(data.calls).sort((a, b) => (a[1].endedAt ?? 0) - (b[1].endedAt ?? 0)).slice(-PAGES_MAX);
    data.calls = Object.fromEntries(entries);
    return writeAtomic(file, JSON.stringify({ version: 1, parent: data.parent, calls: data.calls }) + '\n');
  }

  /** 1 つずつ（画面が 2 つあっても、同じ通話のページを 2 つ作らない） */
  const serial = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  /** 親の「通話の記録」（この PC の一番上）。無い・消されていたら作る */
  function ensureParent(store) {
    if (data.parent) {
      try { return store.getPage({ id: data.parent }); }
      catch (error) { if (!missing(error)) throw error; }
    }
    const page = store.createPage({ title: t('agent:callPages.parent'), parentId: null });
    data.parent = page.id;
    return store.getPage({ id: page.id });
  }

  function place(store, parent, pageId) {
    if (parent.blocks.some((b) => b?.type === 'childPage' && b.attrs?.pageId === pageId)) return;
    store.editBlocks({ id: parent.id, ifRevision: parent.revision, edits: [{ type: 'insert', at: 0, block: { type: 'childPage', attrs: { blockId: randomUUID(), pageId } } }] });
  }

  function create(store, { call, selfId, selfName, posts }) {
    const parent = ensureParent(store);
    const { date, time } = titleParts(call.startedAt);
    const title = t('agent:callPages.title', { channel: call.channelName || t('agent:callPages.channel'), date, time });
    const page = store.createPage({ title, parentId: parent.id });
    const attrs = {
      title,
      startedAt: new Date(call.startedAt).toISOString(),
      endedAt: new Date(call.endedAt).toISOString(),
      durationMs: Math.max(0, call.endedAt - call.startedAt),
      memo: [],
      transcript: transcriptOf(null, posts, selfId, selfName),
      origin: { kind: 'call', thread: call.threadId, call: call.callId, channel: call.channelId,
        ...(call.workspaceId ? { org: call.workspaceId } : {}), ...(call.channelName ? { name: String(call.channelName).slice(0, 200) } : {}) },
    };
    store.editBlocks({ id: page.id, ifRevision: page.revision, edits: [{ type: 'insert', at: 0, block: { type: 'notetaker', attrs } }] });
    place(store, parent, page.id);
    return { pageId: page.id, title };
  }

  /** ページの行を投稿に合わせ直す。変わらなければ書かない */
  function update(store, pageId, { call, selfId, selfName, posts }) {
    const page = store.getPage({ id: pageId });
    const block = page.blocks.find((b) => b?.type === 'notetaker' && b.attrs?.origin?.call === call.callId);
    if (!block) return false;
    const before = block.attrs.transcript ?? null;
    const next = transcriptOf(before, posts, selfId, selfName);
    if (JSON.stringify(next) === JSON.stringify(before)) return false;
    store.editBlocks({ id: pageId, ifRevision: page.revision, edits: [{ type: 'attributes', blockId: block.attrs.blockId, attributes: { transcript: next } }] });
    return true;
  }

  return {
    /**
     * 通話をページに写す（作るか、行を合わせ直す）。
     * call = { callId, channelId, channelName, threadId, startedAt, endedAt, workspaceId, keep }、hostId = 通話のホスト（スレッドを開く先）
     * 返す: { pageId, title, created, updated } か、作らなかったとき { pageId: null, reason: 'org' | 'off' | 'gone' }
     */
    save: (input) => serial(async () => {
      const { call, hostId = null } = input;
      await load();
      const entry = data.calls[call.callId];
      if (entry?.gone) return { pageId: null, reason: 'gone' };
      if (!entry) {
        if (call.keep === false) return { pageId: null, reason: 'org' };
        if (!(await enabled())) return { pageId: null, reason: 'off' };
      }
      const store = openLocal();
      try {
        if (entry) {
          let updated;
          try { updated = update(store, entry.pageId, input); }
          catch (error) {
            if (!missing(error)) throw error;
            entry.gone = true;
            await save();
            return { pageId: null, reason: 'gone' };
          }
          return { pageId: entry.pageId, title: entry.title, created: false, updated };
        }
        const made = create(store, input);
        data.calls[call.callId] = { pageId: made.pageId, title: made.title, hostId, channelId: call.channelId, channelName: call.channelName ?? null,
          threadId: call.threadId, endedAt: call.endedAt };
        await save();
        return { ...made, created: true, updated: false };
      } catch (error) {
        log('call.pages_failed', { error: String(error?.message ?? error).slice(0, 120) });
        throw error;
      } finally { store.close?.(); }
    }),

    /** 写した通話（画面の「開く」の行・ブロックの頭のチャンネル）。無い通話は返さない */
    async info(callIds) {
      await load();
      const out = [];
      for (const callId of callIds) {
        const e = data.calls[callId];
        if (!e) continue;
        out.push({ callId, pageId: e.gone ? null : e.pageId, title: e.title, hostId: e.hostId ?? null, channelId: e.channelId, channelName: e.channelName ?? null, threadId: e.threadId });
      }
      return out;
    },

    flush: () => queue,
  };
}
