// 終わった通話をページに残す（入った人の個人の保存先）。docs/specs/host.md。
// 入った人の画面（web/call/pages.mjs）が、通話のホストから call.ended・call.transcript で読んだ控えと投稿を callPages.save で渡す。
// ここは個人のページの今の保存先（この PC・Pleiad Plus・自分のサーバー）の「通話の記録」に、1 つの通話につき 1 ページ、ノートテイカーのブロックで書き起こしを写す。
//   - 親の「通話の記録」が無ければ作る（消されていたら作り直す）
//   - 通話のページの id と作る要求の id は通話のホストと通話 id から決まる。2 台が同時に作っても 1 つになり、消されたページは作り直されない
//   - 通話のページが既にあれば、行だけを投稿に合わせ直す（直した投稿は文を差し替え、消した投稿の行は外す）。要約・メモは残す
//   - 人が消したページは作り直さない（控えに gone を付ける）。スレッドの書き起こしは残る
//   - 組織が止めた通話（keep: false）・設定 › 通話「終わった通話をページに残す」が OFF の間は、新しく作らない
// どの通話をどのページに写したかは call-pages.json に控える。控えに無い通話のページは、決まった id と本文の origin で引く。
import fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { writeAtomic } from '../atomic-file.mjs';
import { addPost, emptyTranscript, removePost, NOTETAKER_LIMITS } from '../notetaker/record.mjs';
import { PageChunk } from './contract.mjs';
import { splitPost } from './record-format.mjs';

const ref = id => id.length <= NOTETAKER_LIMITS.ref ? id : createHash('sha256').update(id).digest('hex');
const pageKey = (hostId, callId) => JSON.stringify([hostId, callId]);

/** どの PC でも同じ値になる UUID（Plus のページ id と requestId の形） */
function stableUuid(...parts) {
  const hex = createHash('sha256').update(JSON.stringify(['call-pages', ...parts])).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function identityOf(hostId, callId) {
  const host = hostId ? ref(hostId) : null;
  const call = ref(callId);
  return { host, call, pageId: stableUuid('page', host, call), requestId: stableUuid('create-page', host, call) };
}

/** origin がこの通話のものか。host の無い前からの記録は通話 id だけで見る */
const isOrigin = (origin, { host, call }) => origin?.kind === 'call' && origin.call === call && (!origin.host || origin.host === host);
const isRecord = (block, identity) => block.type === 'notetaker' && isOrigin(block.attrs.origin, identity);

function recordName(author, selfId, selfName) {
  return author.kind === 'person' && author.id === selfId && selfName ? selfName : author.name;
}

// 確定行は不変。再同期では未反映の末尾だけを加え、話者の編集・メモ・要約を保つ。
function appendEdits(page, attrs, { posts, selfId, selfName }, identity) {
  const blocks = page.blocks.filter(b => isRecord(b, identity));
  const last = blocks.at(-1);
  if (!last && !attrs) return [];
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
  return edits;
}

// Plus は、重なった 2 つの書き込みが両方残る。先のブロックに全部の行があり、メモも要約も無いブロックは、重なってできた写し
function copiedRecords(page, identity) {
  const seen = new Set();
  return page.blocks.filter(b => isRecord(b, identity)).flatMap((block, index) => {
    const posts = block.attrs.transcript?.rows.map(r => r.post) ?? [];
    const copy = index > 0 && !block.attrs.memo?.length && !block.attrs.summary && posts.every(post => seen.has(post));
    for (const post of posts) seen.add(post);
    return copy ? [{ type: 'delete', blockId: block.attrs.blockId }] : [];
  });
}

const linksTo = (page, pageId) => page.blocks.filter(b => b.type === 'childPage' && b.attrs.pageId === pageId);

/** 持つ控えの件数（古いものから捨てる） */
export const PAGES_MAX = 2000;

const two = (n) => String(n).padStart(2, '0');
/** ページの見出しの日時（この PC の時刻で M/D HH:MM） */
export const titleParts = (ms) => {
  const d = new Date(ms);
  return { date: `${d.getMonth() + 1}/${d.getDate()}`, time: `${two(d.getHours())}:${two(d.getMinutes())}` };
};

const missing = (error) => error?.code === 'NOT_FOUND';
const conflicted = (error) => error?.code === 'CONFLICT';
const RETRY = 4;
const PARENT_TRIES = 100; // wait: 消された親を順にたどる上限（作れないまま回り続けない）
const PARENT_TITLES = new Set(['Call records', '通話の記録']); // i18n-ignore: 保存済みの親のページを見出しで引くための照合値

async function getOrNull(run, id) {
  if (!id) return null;
  try { return await run('getPage', { id }); }
  catch (error) { if (missing(error)) return null; throw error; }
}

/** 決まった id と requestId で作る。同じ要求が済んでいるのにページが無ければ、消されたので null */
async function createOnce(run, input) {
  try { await run('createPage', input); }
  catch (error) { if (!conflicted(error)) throw error; }
  return getOrNull(run, input.id);
}

/** 読んだ版に編集を当てる。ほかの書き込みと重なったら、読み直して組み直す */
async function edit(run, id, build) {
  for (let attempt = 1; ; attempt++) {
    const page = await run('getPage', { id });
    const edits = build(page);
    if (!edits.length) return false;
    try {
      await run('editBlocks', { id, ifRevision: page.revision, edits });
      return true;
    } catch (error) { if (!conflicted(error) || attempt >= RETRY) throw error; }
  }
}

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
 * @param {() => (operation: string, input: object) => any} d.openPages  個人のページの今の保存先の操作を呼ぶ口
 * @param {() => boolean|Promise<boolean>} d.enabled  設定 › 通話「終わった通話をページに残す」
 * @param {(key: string, params?: object) => string} d.t  core の訳（agent の名前空間）
 */
export function createCallPages({ file, openPages, enabled, t, log = () => {} }) {
  let data = null;
  let queue = Promise.resolve();
  const pending = new Map();
  const origins = new Map(); // ページの id → 版と、本文の origin（同じ版は読み直さない）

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

  const listAll = run => run('listPages', { all: true, showInternal: true });

  /** 決まった id でないページ（前の版が作った・保存先を移して id が替わった）を、本文の origin で引く */
  async function findByOrigin(run, identity) {
    const pages = (await listAll(run)).filter(p => p.kind === 'page').sort((a, b) => a.id.localeCompare(b.id));
    for (const { id, revision } of pages) {
      let known = origins.get(id);
      if (!known || known.revision !== revision) {
        const page = await getOrNull(run, id);
        known = { revision, list: page?.blocks.filter(b => b.type === 'notetaker').map(b => b.attrs.origin) ?? [] };
        origins.set(id, known);
      }
      if (known.list.some(origin => isOrigin(origin, identity))) return getOrNull(run, id);
    }
    return null;
  }

  /** 親の「通話の記録」（一番上）。無い・消されていたら作る。作る id も順に決まっていて、2 台が同じものを作る */
  async function ensureParent(run) {
    const titled = (await listAll(run)).filter(p => (p.parentId ?? null) === null && PARENT_TITLES.has(p.title)).map(p => p.id).sort();
    for (const id of [...titled, data.parent]) {
      const page = await getOrNull(run, id);
      if (page) return page;
    }
    for (let n = 0; n < PARENT_TRIES; n++) {
      const page = await createOnce(run, { id: stableUuid('parent', n), parentId: null, title: t('agent:callPages.parent'),
        requestId: stableUuid('create-parent', n) });
      if (page) return page;
    }
    throw Object.assign(new Error('CONFLICT'), { code: 'CONFLICT' });
  }

  /** 通話のページを引くか作る。消されていたら null */
  async function pageFor(run, identity, entry, title) {
    const found = await getOrNull(run, entry?.pageId) ?? await getOrNull(run, identity.pageId) ?? await findByOrigin(run, identity);
    if (found) return { page: found, created: false };
    // 控えのある前の版のページ（id が決まっていない）が無いのは、消されたから
    if (entry && entry.pageId !== identity.pageId) return null;
    // 控えの無い PC は、前の版のページがゴミ箱にあることを見出しで知る。通話から決まる id（版 5）のページは別の通話なので見ない
    if (!entry && (await run('listTrash', {})).some(item => item.title === title && item.pageId[14] !== '5')) return null;
    const parent = await ensureParent(run);
    data.parent = parent.id;
    const page = await createOnce(run, { id: identity.pageId, parentId: parent.id, title, requestId: identity.requestId });
    return page && { page, created: true };
  }

  /** ページに通話のブロックを入れる */
  function fill(run, id, attrs, input, identity) {
    const { call, selfId, selfName, posts } = input;
    if (call.room) return edit(run, id, page => appendEdits(page, attrs, input, identity));
    const transcript = transcriptOf(null, posts, selfId, selfName);
    return edit(run, id, page => page.blocks.some(b => isRecord(b, identity)) ? []
      : [{ type: 'insert', at: 0, block: { type: 'notetaker', attrs: { ...attrs, transcript } } }]);
  }

  /** ページの行を投稿に合わせ直す。変わらなければ書かない */
  function update(run, id, input, identity) {
    const { call, selfId, selfName, posts } = input;
    if (call.room) return edit(run, id, page => appendEdits(page, null, input, identity));
    return edit(run, id, page => {
      const block = page.blocks.find(b => isRecord(b, identity));
      if (!block) return [];
      const before = block.attrs.transcript ?? null;
      const next = transcriptOf(before, posts, selfId, selfName);
      if (JSON.stringify(next) === JSON.stringify(before)) return [];
      return [{ type: 'attributes', blockId: block.attrs.blockId, attributes: { transcript: next } }];
    });
  }

  /** 通話をページに写す。消されていたら null */
  async function write(run, input, identity, entry, title) {
    const { call, dm = false } = input;
    const target = await pageFor(run, identity, entry, title);
    if (!target) return null;
    const { page, created } = target;
    // 作った直後か、作る途中で止まったページ（決まった id で、まだ何も入っていない）
    const empty = created || (!entry && page.id === identity.pageId && !page.blocks.length);
    let updated = false;
    if (empty) {
      if (page.parentId) await edit(run, page.parentId, parent => linksTo(parent, page.id).length ? []
        : [{ type: 'insert', at: 0, block: { type: 'childPage', attrs: { blockId: randomUUID(), pageId: page.id } } }]);
      await fill(run, page.id, {
        title,
        startedAt: new Date(call.startedAt).toISOString(),
        endedAt: new Date(call.endedAt).toISOString(),
        durationMs: Math.max(0, call.endedAt - call.startedAt),
        memo: [],
        origin: { kind: 'call', thread: ref(call.threadId ?? call.startId), call: identity.call, channel: ref(call.channelId),
          ...(identity.host ? { host: identity.host } : {}), ...(dm ? { dm: true } : {}),
          ...(call.workspaceId ? { org: ref(call.workspaceId) } : {}), ...(call.channelName ? { name: String(call.channelName).slice(0, 200) } : {}) },
      }, input, identity);
    } else updated = await update(run, page.id, input, identity);
    // 2 台が同時に書いた分を寄せる。後に書いた側は、この読み直しで両方が見える
    if (!entry && page.id === identity.pageId) {
      await edit(run, page.id, current => copiedRecords(current, identity));
      if (page.parentId) await edit(run, page.parentId, parent => linksTo(parent, page.id).slice(1)
        .map(b => ({ type: 'delete', blockId: b.attrs.blockId })));
    }
    return { pageId: page.id, title: entry?.title ?? (page.title || title), created, updated };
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
      try {
        const { date, time } = titleParts(call.startedAt);
        const title = entry?.title ?? t('agent:callPages.title', { channel: call.channelName || t('agent:callPages.channel'), date, time });
        const written = await write(openPages(), input, identityOf(hostId, call.callId), entry, title);
        data.calls[key] = { ...(call.room ? { room: call.room, callId: call.callId, startId: call.startId } : {}),
          pageId: written?.pageId ?? entry?.pageId ?? null, title: written?.title ?? title, hostId, channelId: call.channelId,
          channelName: call.channelName ?? null, threadId: call.threadId, endedAt: call.endedAt, ...(written ? {} : { gone: true }) };
        await save();
        pending.delete(key);
        return written ?? { pageId: null, reason: 'gone' };
      } catch (error) {
        log('call.pages_failed', { error: call.room ? error?.code ?? 'INVALID' : String(error?.message ?? error).slice(0, 120) });
        throw error;
      }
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
