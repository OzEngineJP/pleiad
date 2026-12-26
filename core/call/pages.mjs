// 終わった通話をページに残す（この PC の側）。docs/specs/host.md。
// 入った人の画面（web/call/pages.mjs）が、通話のホストから call.ended・call.transcript で読んだ控えと投稿を callPages.save で渡す。
// ここはこの PC のページ（「この PC › 通話の記録」）に、1 つの通話につき 1 ページ、ノートテイカーのブロック 1 つで書き起こしを写す。
//   - 親の「通話の記録」が無ければ作る（消されていたら作り直す）
//   - 通話のページが既にあれば、行だけを投稿に合わせ直す（直した投稿は文を差し替え、消した投稿の行は外す）。要約・メモは残す
//   - 人が消したページは作り直さない（控えに gone を付ける）。スレッドの書き起こしは残る
//   - 組織が止めた通話（keep: false）・設定 › 通話「終わった通話をページに残す」が OFF の間は、新しく作らない
// どの通話をどのページに写したかは call-pages.json に置く（ページの本文の形は変えない。チャンネルの名前・ホストはここから引く）。
import fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { writeAtomic } from '../atomic-file.mjs';
import { addPost, emptyTranscript, removePost, NOTETAKER_LIMITS } from '../notetaker/record.mjs';
import { PageChunk } from './contract.mjs';
import { splitPost } from './record-format.mjs';

const ref = id => id.length <= NOTETAKER_LIMITS.ref ? id : createHash('sha256').update(id).digest('hex');
const pageKey = (hostId, callId) => JSON.stringify([hostId, callId]);

function recordName(author, selfId, selfName) {
  return author.kind === 'person' && author.id === selfId && selfName ? selfName : author.name;
}

// 確定行は不変。再同期では未反映の末尾だけを加え、話者の編集・メモ・要約を保つ。
function appendBlocks(store, page, attrs, { call, posts, selfId, selfName }) {
  const blocks = page.blocks.filter(b => b.type === 'notetaker' && b.attrs.origin?.call === ref(call.callId));
  const last = blocks.at(-1);
  if (!last && !attrs) return false;
  const seen = new Set(blocks.flatMap(b => b.attrs.transcript?.rows.map(r => r.post) ?? []));
  const edits = [];
  let transcript = last?.attrs.transcript ?? emptyTranscript();
  let rows = [...transcript.rows];
  let block = last;
  let at = last ? page.blocks.indexOf(last) + 1 : 0;
  function flush() {
    if (block && rows.length === (block.attrs.transcript?.rows.length ?? 0)) return;
    transcript = { ...transcript, rows: rows.sort((a, b) => a.at - b.at) };
    if (block) edits.push({ type: 'attributes', blockId: block.attrs.blockId, attributes: { transcript } });
    else edits.push({ type: 'insert', at: at++, block: { type: 'notetaker', attrs: { ...attrs, transcript } } });
  }
  for (const post of posts) for (const part of splitPost(post, NOTETAKER_LIMITS.text)) {
    const id = ref(part.id);
    if (seen.has(id)) continue;
    seen.add(id);
    const speaker = ref(part.author.id);
    const known = Object.values(transcript.speakers).find(s => s.ref === speaker);
    if (rows.length >= NOTETAKER_LIMITS.rows || (!known && Object.keys(transcript.speakers).length >= NOTETAKER_LIMITS.speakers)) {
      flush();
      if (!attrs) {
        const { title, startedAt, endedAt, durationMs, origin } = last.attrs;
        attrs = { title, startedAt, endedAt, durationMs, origin, memo: [] };
      }
      block = null;
      rows = [];
      transcript = emptyTranscript();
    }
    const name = known?.name ?? (recordName(part.author, selfId, selfName) || '');
    const author = { ...part.author, id: speaker, name };
    transcript = addPost({ ...transcript, rows: [] }, { ...part, id, author }, ref(selfId));
    if (!transcript.rows.length) throw Object.assign(new Error('INVALID'), { code: 'INVALID' });
    rows.push(transcript.rows[0]);
  }
  flush();
  if (!edits.length) return false;
  store.editBlocks({ id: page.id, ifRevision: page.revision, edits });
  return true;
}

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
 * 自分は表示名を優先する。名前が無ければ画面の既定の名前を使う。
 * @param {object|null} transcript 今の書き起こし
 * @param {Array<{ id: string, at: number, author: { kind: string, id: string, name: string|null }, text: string }>} posts
 */
export function transcriptOf(transcript, posts, selfId, selfName = null) {
  let out = transcript ?? emptyTranscript();
  const keep = new Set(posts.map((p) => p.id));
  for (const row of out.rows) if (row.post && !keep.has(row.post)) out = removePost(out, row.post);
  for (const p of posts) {
    const known = Object.values(out.speakers ?? {}).find((s) => s.ref === p.author.id)?.name;
    const name = recordName(p.author, selfId, selfName) || known || '';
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
  const pending = new Map();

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

  function create(store, { call, selfId, selfName, posts, dm = false }) {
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
      origin: { kind: 'call', thread: ref(call.threadId ?? call.startId), call: ref(call.callId), channel: ref(call.channelId),
        ...(dm ? { dm: true } : {}),
        ...(call.workspaceId ? { org: ref(call.workspaceId) } : {}), ...(call.channelName ? { name: String(call.channelName).slice(0, 200) } : {}) },
    };
    if (call.room) appendBlocks(store, store.getPage({ id: page.id }), attrs, { call, posts, selfId, selfName });
    else {
      attrs.transcript = transcriptOf(null, posts, selfId, selfName);
      store.editBlocks({ id: page.id, ifRevision: page.revision, edits: [{ type: 'insert', at: 0, block: { type: 'notetaker', attrs } }] });
    }
    place(store, parent, page.id);
    return { pageId: page.id, title };
  }

  /** ページの行を投稿に合わせ直す。変わらなければ書かない */
  function update(store, pageId, { call, selfId, selfName, posts }) {
    const page = store.getPage({ id: pageId });
    if (call.room) return appendBlocks(store, page, null, { call, posts, selfId, selfName });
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
      if (input.call.room || 'offset' in input) input = PageChunk.parse(input);
      const { call, hostId = null } = input;
      await load();
      const key = call.room ? pageKey(hostId, call.callId) : call.callId;
      const entry = data.calls[key];
      if (call.room && !call.keep) {
        pending.delete(key);
        return { pageId: null, reason: 'org' };
      }
      if (entry?.gone) return { pageId: null, reason: 'gone' };
      if (!entry) {
        if (call.keep === false) return { pageId: null, reason: 'org' };
        if (!(await enabled())) {
          pending.delete(key);
          return { pageId: null, reason: 'off' };
        }
      }
      if (call.room) {
        const previous = pending.get(key);
        if (input.offset && (previous?.selfId !== input.selfId || previous.posts.length < input.offset)) {
          throw Object.assign(new Error('INVALID'), { code: 'INVALID' });
        }
        if (input.offset) input.posts = previous.posts.slice(0, input.offset).concat(input.posts);
        if (!input.complete) {
          pending.set(key, input);
          return { pageId: null, nextOffset: input.posts.length };
        }
      }
      const store = openLocal();
      try {
        if (entry) {
          let updated;
          try { updated = update(store, entry.pageId, input); }
          catch (error) {
            if (!missing(error)) throw error;
            entry.gone = true;
            pending.delete(key);
            await save();
            return { pageId: null, reason: 'gone' };
          }
          pending.delete(key);
          return { pageId: entry.pageId, title: entry.title, created: false, updated };
        }
        const made = create(store, input);
        data.calls[key] = { ...(call.room ? { room: call.room, callId: call.callId, startId: call.startId } : {}),
          pageId: made.pageId, title: made.title, hostId, channelId: call.channelId, channelName: call.channelName ?? null,
          threadId: call.threadId, endedAt: call.endedAt };
        await save();
        pending.delete(key);
        return { ...made, created: true, updated: false };
      } catch (error) {
        log('call.pages_failed', { error: call.room ? error?.code ?? 'INVALID' : String(error?.message ?? error).slice(0, 120) });
        throw error;
      } finally { store.close?.(); }
    }),

    /** 写した通話（画面の「開く」の行・ブロックの頭のチャンネル）。無い通話は返さない */
    async info(callIds) {
      await load();
      const out = [];
      const wanted = new Set(callIds);
      for (const [key, e] of Object.entries(data.calls)) {
        const callId = e.callId ?? key;
        if (!wanted.has(callId)) continue;
        out.push({ callId, ...(e.room ? { room: e.room, startId: e.startId } : {}),
          pageId: e.gone ? null : e.pageId, title: e.title, hostId: e.hostId ?? null, channelId: e.channelId, channelName: e.channelName ?? null, threadId: e.threadId });
      }
      return out;
    },

    /** ページの id が替わった（保存先を移した）。moved は 元 → 今 */
    adoptPages: (moved) => serial(async () => {
      await load();
      const to = (id) => moved[id] ?? id;
      data.parent = data.parent && to(data.parent);
      for (const entry of Object.values(data.calls)) entry.pageId = to(entry.pageId);
      await save();
    }),

    flush: () => queue,
  };
}
