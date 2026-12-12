// 終わった通話の控え（ホスト側）。docs/specs/host.md「終わった通話をページに残す」。
// 書き起こしのスレッドがある通話が終わると、そのスレッドに「通話が終わりました · N 分」のシステムの行（Post.notice の callEnded）を書き、
// 控え（通話の id・チャンネル・スレッド・始まりと終わり・入った全員の uid・残すか）を call-records.json に 1 件足す。
// 入った人の画面は call.ended でこの控えから「自分が入った通話」を引き、自分の PC のページへ写す（web/call/pages.mjs）。
// 入った人の一覧はホストのものを正とする（PC が途中で落ちた人も拾える）。PC はスレッドの投稿を読むだけで、声は扱わない。
//
// 組織の止め方: 組織（チャンネルのワークスペース）の owner・admin が「この組織の通話をページに残さない」にすると、
// その後に終わった通話の知らせは keep: false になり、PC はページを作らない（既定は残す）。組織でないチャンネルは止めない。
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { writeAtomic } from '../atomic-file.mjs';

/** 持つ控えの件数（古いものから捨てる。PC は数日のうちに写すので、これで足りる） */
export const RECORDS_MAX = 500;

const minutesOf = (ms) => Math.max(1, Math.round(ms / 60_000));

/** 通話の投稿を専用の表示にできない画面に残す代替文。t は言語を選択済み。 */
export function callNoticeText(notice, t) {
  if (notice.kind === 'callStarted') return t('ui:inbox.line.call');
  const params = { minutes: minutesOf(notice.endedAt - notice.startedAt) };
  return notice.keep ? t('agent:channel.call.ended', params) : t('agent:channel.call.endedNotKept', params);
}

// 分割位置でサロゲートペアを切らない。続きにも再取得時に同じ識別子を付ける。
export function* splitPost(post, limit) {
  let offset = 0;
  do {
    let end = offset + limit;
    if (end < post.text.length && /[\uD800-\uDBFF]/.test(post.text[end - 1])) end--;
    const id = offset ? createHash('sha256').update(JSON.stringify([post.id, limit, offset])).digest('hex') : post.id;
    yield { ...post, id, text: post.text.slice(offset, end) };
    offset = end;
  } while (offset < post.text.length);
}

/** uid の無い人の投稿（ホストのオーナー。Plus でない PC）の話し手の id */
export const OWNER = 'owner';
/** 終わった後に書かれた投稿も、少しの間（最後の書き起こしが遅れて届く分）は写す */
export const LATE_MS = 120_000;

/**
 * スレッドの投稿から、ページへ写す「話した文」を選ぶ（core/ops/call.mjs の call.transcript）。
 * 写すのは人と bot の投稿だけ。システムの行（終わりの行など）・共有の印・消した・取り下げた投稿・終わって LATE_MS より後の投稿は写さない。
 * 返す: [{ id, at（始まりからの ms）, author: { kind: 'person' | 'bot', id, name: null }, text }]（名前は呼ぶ側が引く）
 */
export function transcriptPosts(posts, record) {
  const markers = new Set(record.markers ?? []);
  const out = [];
  for (const p of posts ?? []) {
    if (!p || typeof p.id !== 'string' || markers.has(p.id) || p.notice || p.deletedAt || p.withdrawnAt) continue;
    if (!Number.isFinite(p.at) || p.at > record.endedAt + LATE_MS) continue;
    const text = typeof p.text === 'string' ? p.text.trim() : '';
    if (!text) continue;
    let author;
    if (p.author?.kind === 'human') author = { kind: 'person', id: typeof p.author.uid === 'string' && p.author.uid ? p.author.uid : OWNER, name: null };
    else if (p.author?.kind === 'bot' && typeof p.author.botId === 'string') author = { kind: 'bot', id: p.author.botId, name: null };
    else continue;
    out.push({ id: p.id, at: Math.max(0, p.at - record.startedAt), author, text });
  }
  return out;
}

/**
 * @param {object} d
 * @param {string} d.file  call-records.json
 * @param {(input: { channelId: string, threadId: string, text: string, notice: object }) => Promise<{ id: string }|null>} d.postNotice  システムの投稿
 * @param {(channelId: string) => Promise<string|null>} d.workspaceOf  チャンネルの組織（個人は null）
 * @param {(lng: string, key: string, params?: object) => string} d.t
 */
export function createCallRecords({ file, postNotice, workspaceOf, t, log = () => {} }) {
  let data = null;
  let writing = Promise.resolve();

  async function load() {
    if (data) return data;
    try {
      const raw = JSON.parse(await fs.readFile(file, 'utf8'));
      data = {
        calls: Array.isArray(raw?.calls) ? raw.calls.filter((c) => typeof c?.callId === 'string') : [],
        orgs: raw?.orgs && typeof raw.orgs === 'object' && !Array.isArray(raw.orgs) ? raw.orgs : {},
      };
    } catch { data = { calls: [], orgs: {} }; }
    return data;
  }

  function save() {
    const text = JSON.stringify({ version: 1, calls: data.calls, orgs: data.orgs }) + '\n';
    writing = writing.catch(() => {}).then(() => writeAtomic(file, text));
    return writing;
  }

  /** その組織の通話をページに残すか（既定は残す） */
  async function keepFor(workspaceId) {
    if (!workspaceId) return true;
    return (await load()).orgs[workspaceId]?.keep !== false;
  }

  return {
    /**
     * 書き起こしのスレッドがある通話が終わった（core/voice/call-voice.mjs）。スレッドに終わりの行を書き、控えを足す。
     * 行が書けなければ控えも足さない（PC が「開く」の行を出す先が無いため）
     */
    async ended({ channelId, threadId, callId, startedAt, endedAt, people, markers = [], lng }) {
      if (!channelId || !threadId || !callId || !Number.isFinite(startedAt) || !Number.isFinite(endedAt)) return null;
      const workspaceId = await workspaceOf(channelId).catch(() => null) ?? null;
      const keep = await keepFor(workspaceId);
      const notice = { kind: 'callEnded', call: callId, startedAt, endedAt, keep };
      // 組織が止めた通話は、終わりの行に「残さない」を載せる（入った人の PC はページを作らない）
      // i18n-dynamic: agent:channel.call.ended
      const text = t(lng, keep ? 'channel.call.ended' : 'channel.call.endedNotKept', { minutes: minutesOf(endedAt - startedAt) });
      const posted = await postNotice({ channelId, threadId, text, notice });
      if (!posted?.id) return null;
      await load();
      // markers: 画面共有の印の投稿（ページへ写さない）
      const record = { callId, channelId, threadId, noticeId: posted.id, startedAt, endedAt, people: [...new Set(people ?? [])],
        markers: (markers ?? []).filter((id) => typeof id === 'string').slice(0, 200), keep, workspaceId };
      data.calls = [...data.calls.filter((c) => c.callId !== callId), record].slice(-RECORDS_MAX);
      await save().catch((e) => log('call.records_write_failed', { error: String(e?.message ?? e).slice(0, 120) }));
      return record;
    },

    /** uid の人が入った通話（新しい順）。since（ms）より後に終わったものだけ */
    async listFor(uid, { since = 0 } = {}) {
      const me = uid ?? null;
      return (await load()).calls
        .filter((c) => c.endedAt > since && c.people.includes(me))
        .sort((a, b) => b.endedAt - a.endedAt)
        .map((c) => ({ callId: c.callId, channelId: c.channelId, threadId: c.threadId, noticeId: c.noticeId, startedAt: c.startedAt, endedAt: c.endedAt,
          markers: Array.isArray(c.markers) ? c.markers : [], keep: c.keep, workspaceId: c.workspaceId ?? null }));
    },

    /** 1 件の控え（無ければ null） */
    async get(callId) {
      const c = (await load()).calls.find((x) => x.callId === callId);
      return c ? { ...c, people: [...c.people], markers: Array.isArray(c.markers) ? [...c.markers] : [] } : null;
    },

    /** 組織の決まり（読む） */
    async policy(workspaceId) { return { keep: await keepFor(workspaceId) }; },

    /** 組織の決まり（書く。確かめるのは呼ぶ側の op） */
    async setPolicy(workspaceId, keep, by = null, at = Date.now()) {
      await load();
      if (keep) delete data.orgs[workspaceId];
      else data.orgs[workspaceId] = { keep: false, by, at };
      await save();
      return { keep: await keepFor(workspaceId) };
    },

    flush: () => writing,
  };
}
