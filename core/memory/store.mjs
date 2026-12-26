// 記憶の読み書き（層は bot ごとだけ）。正本は中継側の置き場で、ここはその写し（core/place/index.mjs の places）の見え方を作る。docs/specs/host.md
//   memory      今の記憶。1 件 1 つ。中身は下の entryOf が読む欄と、覚えたホストの印 h（公開の欄は hostId）。知らない欄は、書き直しでもそのまま残す
//               （新しい版が足した欄を古い版が書き直しても消さないため）
//   memory_log  変更履歴。変更 1 つにつき 1 つで、記憶と必ず同じ回に書く。{ op: 'add'|'edit'|'forget'|'unforget'|'kept', id, text, fp, by, via?, entry?, h? }
//     forget は entry（消した記憶の中身）と fp（墓石。正規化した本文の sha256 の先頭 16 字）を残す。unforget は forget の entry から戻し、墓石を外す。
//     ほかの端末が先に同じ欄を変えていて当てなかった本文は、unapplied: { op, text } に残る。何も当たらなかった変更（取りやめた forget も）は op が 'kept'（relay/items/merge.mjs）。
//     via は書いた会話の sessionId（その会話の末尾の差分には同じ記憶を重ねて出さないため）。
//     edit で段・作業場所が変わったときは place: { from, to }（それぞれ { tier?, workspace? }）も残す。コードの一括移行（既存の約束を保存だけにするなど）は
//     migration: '<名前>' を付け、by は { kind: 'system' }。段を外せば元に戻り、同じ名前の移行は同じ id にやり直さない（migrated(name)）。
//     夜の整理の振り分け（core/memory/sort.mjs）も同じ印（migration: 'sort:<走りの id>'）と、短い理由 reason を付ける。取り消しは 'sort-undo:<走りの id>'。
//     夜の整理の変更は runId と前後（before・after）を残し、1 件ずつ取り消せる。
//     oldRev は、正本へ移す前の履歴の番号（その頃の会話が、どこまで渡したかを覚えている）。
//   memory_use  使った時刻。id は記憶の id。h は記憶を覚えたホストの印
// 順の番号（rev）は置き場が付ける。まだ送れていない履歴は 0 で、送れたら付く。
// このホストの memory_state には、このホストだけの物を持つ: 前に印に使った hostId（memory.ownHost）と、使った時刻を数え始めた時刻（memory.use-since）。
import { isDeepStrictEqual } from 'node:util';
import crypto from 'node:crypto';
import { openData } from '../data-schema.mjs';
import { memoryStateTable } from '../db.mjs';
import { localDay } from '../local-day.mjs';
import { newId, isId, isAuthor, authorKey } from '../channels/types.mjs';
import { isMemoryKind, isMemoryStatus, isWeight } from './strength.mjs';

export const MEMORY_TEXT_MAX = 300;
const OWN_HOST_KIND = 'memory.ownHost';
const USE_SINCE_KIND = 'memory.use-since';
const USE_SINCE_ID = 'since';
/** 出どころ 1 件の同一判定の鍵（発言・投稿の場所と引用） */
const sourceKey = (s) => JSON.stringify([s?.kind, s?.sessionId, s?.messageId, s?.channelId, s?.postId, s?.quote]);

/** 段。always = いつも渡す・workspace = その作業場所の会話にだけ渡す・archive = 保存だけ。段なし = 未振り分け（従来どおり） */
export const MEMORY_TIERS = ['always', 'workspace', 'standard', 'archive'];
export const isTier = (tier) => MEMORY_TIERS.includes(tier);
export const WORKSPACE_MAX = 500;
/** 作業場所の形か（スラッシュ形・末尾なし・500 字まで）。canonical は core/git-root.mjs の canonicalWorkspace が作る */
export const isWorkspace = (value) => typeof value === 'string' && value.length >= 1 && value.length <= WORKSPACE_MAX
  && !value.includes('\\') && !value.includes('\0') && !/[\r\n]/.test(value) && (value.length === 1 || !value.endsWith('/') || /^[A-Za-z]:\/$/.test(value));
/** 覚えたホストの印（正本の h・公開の欄は hostId）。自分のホストの安定した ID と同じ形 */
export const isHostMark = (value) => typeof value === 'string' && /^[a-z2-7]{26}$/.test(value);

/** 層の id か（bot の id） */
export const isLayer = (layer) => isId(layer, 'bot');

/** 指紋用の正規化: NFKC・小文字・空白と記号を落とす（言い回しの細かい違いで墓石をすり抜けない） */
export const fingerprintOf = (text) => crypto.createHash('sha256')
  .update(String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')).digest('hex').slice(0, 16);

/** 本文を 1 行にそろえる（改行・連続の空白を 1 つに） */
export const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** 使い道のラベル（使い道の軸）。rule = いつものふるまい・scene = 場面のふるまい・fact = 事実と置き場所・dated = 期限つき。
 *  無い記憶は今の段だけで扱う（段が正本。古い版でも段だけで動くよう、新しい値は段・種類には足さず、新しいキーで持つ） */
export const MEMORY_USES = ['rule', 'scene', 'fact', 'dated'];
export const isUse = (value) => MEMORY_USES.includes(value);
/** 使い道から渡し方（段）を決める。段が正本で、古い版も段だけで動く。rule → いつも・scene → 作業場所が分かれば workspace・ほかは standard */
export const tierOfUse = (use, { hasWorkspace = false } = {}) => (use === 'rule' ? 'always' : use === 'scene' && hasWorkspace ? 'workspace' : 'standard');
/** 話の軸。human = 人の話・bot = bot の話 */
export const MEMORY_ORGS = ['human', 'bot'];
export const isOrg = (value) => MEMORY_ORGS.includes(value);
/** 期日（YYYY-MM-DD。実在する日だけ） */
export const isExpires = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
export const REF_MAX = 200;
/** 置き場所の形（Issue・会話の発言・投稿のどれか。任意の URL は入れない） */
export const isRef = (value) => typeof value === 'string' && value.length <= REF_MAX
  && /^(issue:[\w.-]+\/[\w.-]+#\d{1,9}|msg:[\w-]+\/[\w-]+|post:[\w-]+\/[\w-]+)$/.test(value);
export const SCENE_MAX = 200;
/** 場面の中身（会社・作業の種類。作業場所は workspace に持つ） */
export const isScene = (value) => typeof value === 'string' && value.length >= 1 && value.length <= SCENE_MAX && !/[\r\n\0]/.test(value);

/** 種類・重み・状態・段・作業場所・使い道・話の軸・期日・置き場所・場面（どれも任意）。正しくない値は無いものとして読む */
export const tagsOf = (value) => ({
  ...(isMemoryKind(value?.kind) ? { kind: value.kind } : {}),
  ...(isWeight(value?.weight) ? { weight: value.weight } : {}),
  ...(isMemoryStatus(value?.status) ? { status: value.status } : {}),
  ...(isTier(value?.tier) ? { tier: value.tier } : {}),
  ...(isWorkspace(value?.workspace) ? { workspace: value.workspace } : {}),
  ...(isUse(value?.use) ? { use: value.use } : {}),
  ...(isOrg(value?.org) ? { org: value.org } : {}),
  ...(isExpires(value?.expires) ? { expires: value.expires } : {}),
  ...(isRef(value?.ref) ? { ref: value.ref } : {}),
  ...(isScene(value?.scene) ? { scene: value.scene } : {}),
});

/** 段と作業場所だけの形（記録の place の前後） */
const placeOf = (entry) => ({ ...(entry.tier ? { tier: entry.tier } : {}), ...(entry.workspace ? { workspace: entry.workspace } : {}) });

/** 正本の中身 → MemoryEntry（core/channels/types.mjs）。知らない欄は出さない */
const entryOf = (id, data) => ({
  id, layer: data.botId, text: data.text,
  ...(typeof data.why === 'string' && data.why ? { why: data.why } : {}),
  sources: Array.isArray(data.sources) ? data.sources : [],
  at: data.at, updatedAt: data.updatedAt,
  by: isAuthor(data.by) ? data.by : { kind: 'human' },
  ...(isAuthor(data.origBy) ? { origBy: data.origBy } : {}),
  ...(isHostMark(data.h) ? { hostId: data.h } : {}),
  ...tagsOf(data),
});

/** 履歴 1 つ。key は正本の id（id は記憶の id）、before・after は正本の中身のまま */
const recordOf = ({ id: key, rev, data: { botId, entry, ...rest } }) => ({ ...rest, key, rev, layer: botId, ...(entry ? { entry: entryOf(rest.id, entry), kept: entry } : {}) });

/** まだ送れていない（番号の無い）履歴は最後 */
const orderOf = ({ rev }) => rev || Number.MAX_SAFE_INTEGER;
/** 置き場の番号は書いた時刻（ms）以上。これより小さければ、正本へ移す前の番号 */
const OLD_REV_MAX = 1e11;

/**
 * createMemoryStore({ dataDir, places, now, log, changed }) — changed(layers) は、このホストとほかのホストの変更で、中身が変わった層
 *   entries(layer?) / get(id) / hasLayer(layer)
 *   add / edit / forget / unforget … 変更。返りは { entry }。食い違ったら、今の中身から作り直して書く
 *   rev(layer) / recordsSince(rev, layer) / isTombstoned(fp) / hash()  … 会話へ渡した所の印・索引の鮮度の印
 */
export function createMemoryStore({ dataDir, places, now = Date.now, log = () => {}, changed = () => {} } = {}) {
  let handle = null, state = null;
  const hostState = () => { if (!state) { handle = openData(dataDir); state = memoryStateTable(handle.db); } return state; };
  // このホストがこれまで印に使った hostId（id = hostId）。リモートの入切やアカウントの切り替えで hostId が変わっても、前の印を別のホストにしない
  let ownHosts = null;
  const ownHostSet = () => {
    if (!ownHosts) { try { ownHosts = new Set(Object.keys(hostState().ofKind(OWN_HOST_KIND))); } catch { return new Set(); } }
    return ownHosts;
  };

  // ── 写しの見え方。写しが変わったら捨てて、次に読む時に作る
  let view = null, uses = null;
  const recentUses = new Map();   // まだ写しに入っていない、使った時刻

  function build() {
    const homes = new Map(places.all('bot').map(({ id, workspaceId }) => [id, workspaceId]));
    const records = places.all('memory_log').map(recordOf).sort((a, b) => orderOf(a) - orderOf(b));
    const forgotten = new Map();    // id → 最後の forget の記録（unforget の元）
    const tombstones = new Map();   // fp → forget した記憶の id
    const born = new Map();         // id → 並び。足した（戻した）順
    records.forEach((record, n) => {
      if (record.op === 'add' || record.op === 'unforget' || !born.has(record.id)) born.set(record.id, n);
      if (record.op === 'forget') {
        forgotten.set(record.id, record);
        if (record.fp) tombstones.set(record.fp, record.id);
      } else if (record.op === 'unforget') {
        forgotten.delete(record.id);
        if (record.fp && tombstones.get(record.fp) === record.id) tombstones.delete(record.fp);
      }
    });
    const place = ({ id }) => born.get(id) ?? records.length;
    const all = places.all('memory').map(({ id, data }) => entryOf(id, data)).sort((a, b) => place(a) - place(b));
    const layers = new Map();
    for (const entry of all) { if (!layers.has(entry.layer)) layers.set(entry.layer, []); layers.get(entry.layer).push(entry); }
    return { homes, records, forgotten, tombstones, layers, all, byId: new Map(all.map((entry) => [entry.id, entry])), hash: null };
  }
  const look = () => (view ??= build());
  const dataOf = (entry) => places.of(look().homes.get(entry.layer)).get('memory', entry.id).data;

  const stop = places.onChange((workspaceId, marks) => {
    if (marks && !marks.some(({ kind }) => kind === 'bot' || kind.startsWith('memory'))) return;
    const mirror = places.of(workspaceId);
    const layers = new Set(marks ? [] : mirror.list('bot').map(({ id }) => id));
    for (const { kind, id } of marks ?? []) {
      if (kind === 'bot') { if (!mirror.get(kind, id)) layers.add(id); }
      else if (kind === 'memory' || kind === 'memory_log') layers.add(mirror.get(kind, id)?.data.botId ?? view?.byId.get(id)?.layer);
    }
    layers.delete(undefined);
    uses = null;
    if (!marks || marks.some(({ kind }) => kind !== 'memory_use')) view = null;
    if (layers.size) changed([...layers]);
  });

  /**
   * 1 件の変更と履歴を、1 回で書く。plan() は { id, data, record } を返す（data が null なら消す。書かないなら null）。
   * ほかの書き手と食い違うたびに、今の中身からもう一度呼ばれる。返りは実際に入った中身（ほかの端末が本文を直していて、忘れなかった時は null）
   */
  async function commit(layer, plan) {
    if (!look().homes.has(layer)) return null;
    const key = `l_${crypto.randomUUID().replaceAll('-', '')}`;
    const at = now();
    let done;
    await places.of(look().homes.get(layer)).write((mirror) => {
      done = plan();
      if (!done) return [];
      const { id, data, record } = done;
      const { h } = data ?? record.entry;
      // PC だけの物を忘れる時、元の内容を含む履歴を行き先に作らない。
      const history = !data && mirror.get('memory', id)?.localOnly
        ? mirror.list('memory_log').filter(row => row.localOnly && row.data.id === id).map(row => mirror.change('memory_log', row.id, null))
        : [mirror.change('memory_log', key, { botId: layer, id, at, ...record, ...(h ? { h } : {}) })];
      return [
        mirror.change('memory', id, data),
        ...(!data && mirror.get('memory_use', id) ? [mirror.change('memory_use', id, null)] : []),
        ...history,
      ];
    });
    if (!done) return null;
    const live = liveEntry(done.id);
    if (!done.data) return live ? null : { entry: entryOf(done.id, done.record.entry) };
    return { entry: live ? copy(live) : entryOf(done.id, done.data) };
  }
  const liveEntry = (id) => look().byId.get(id);
  const copy = (entry) => ({ ...entry });

  const api = {
    entries: (layer) => (layer ? look().layers.get(layer) ?? [] : look().all).map(copy),
    get: (id) => (liveEntry(id) ? copy(liveEntry(id)) : null),
    hasLayer: (layer) => look().homes.has(layer),
    isTeam: (layer) => look().homes.get(layer) != null,
    /** 層の履歴の、置き場に入っている最後の番号 */
    rev: (layer) => look().records.findLast((record) => record.layer === layer && record.rev)?.rev ?? 0,
    /** since より後の履歴。まだ送れていない物は、番号が付いてから 1 回だけ出す */
    recordsSince: (since, layer) => look().records.filter((record) => record.layer === layer && record.rev
      && (since < OLD_REV_MAX && record.oldRev !== undefined ? record.oldRev : record.rev) > since),
    /** 今のつなぎ先（番号は、つなぎ先ごとに別） */
    placeKey: (layer) => places.of(look().homes.get(layer) ?? null).key,
    isTombstoned: (fp) => look().tombstones.has(fp),
    /** 忘れた直後で、戻せる記憶（最後の操作が forget）の写し。無ければ null */
    forgottenEntry: (id) => { const gone = look().forgotten.get(id); return gone?.entry && !liveEntry(id) ? copy(gone.entry) : null; },
    /** 索引の鮮度の印（全層の entries の内容から） */
    hash: () => (look().hash ??= crypto.createHash('sha256').update(JSON.stringify(look().all
      .map((e) => [e.layer, e.id, e.text, e.why ?? '', e.updatedAt, e.tier ?? '', e.workspace ?? '', e.hostId ?? '']))).digest('hex')),
    close() { stop(); handle?.release(); handle = null; state = null; ownHosts = null; },

    /** 追加。by は発言者、via は書いた会話。duplicateOf(entry) が真の記憶が層にあれば、足さずに { duplicate: true }。層の bot が無ければ null */
    async add({ layer, text, why, sources = [], by, via, duplicateOf = () => false, runId, reason, hostId, ...tags }) {
      const at = now();
      const id = newId('memory', at);
      const data = { botId: layer, text: oneLine(text), ...(why ? { why } : {}), sources, at, updatedAt: at, by, ...(isHostMark(hostId) ? { h: hostId } : {}), ...tagsOf(tags) };
      let duplicate = false;
      const done = await commit(layer, () => {
        duplicate = (look().layers.get(layer) ?? []).some(duplicateOf);
        return duplicate ? null : { id, data, record: { op: 'add', text: data.text, fp: fingerprintOf(data.text), by, ...(via ? { via } : {}), ...(runId ? { runId, reason, after: data } : {}) } };
      });
      return duplicate ? { duplicate } : done;
    },

    /** 本文・理由・出どころ・種類・重み・状態・段・作業場所を直す。種類・重み・状態・段・作業場所は null で外す（undefined は触らない）。hostId は覚えたホストの印を替える時だけ。
     *  段・作業場所・印だけの直し（振り分け）は updatedAt を進めない（記憶の強さ・並び・「直した」の表示を、振り分けで動かさないため）。無い id は null */
    async edit({ id, text, why, sources, by, via, hostId, migration, reason, runId, ifCurrent, ...tags }) {
      const at = now();
      return commit(liveEntry(id)?.layer, () => {
        const old = liveEntry(id);
        if (!old || (ifCurrent && !ifCurrent(copy(old)))) return null;
        // by は今の本文を書いた者なので、本文が変わるときだけ替える（理由・種類・重みだけの直しや同じ本文の直しで、
        // AI が人の行を自分の行にしてしまわないため。そうすると次から承認なしで本文を書き換えられる）。直した者は履歴の by に残る
        const textChanged = text !== undefined && oneLine(text) !== old.text;
        // 段・作業場所・使い道などのラベルだけの直しは「付け直し」で、updatedAt を進めない
        const rewritten = [text, why, sources, tags.kind, tags.weight, tags.status].some((v) => v !== undefined)
          || (hostId === undefined && Object.values(tags).every((v) => v === undefined));
        const before = dataOf(old);
        const data = {
          ...before,
          ...(text !== undefined ? { text: oneLine(text) } : {}),
          // 足す出どころのうち、すでにある同じ発言・投稿（同じ引用）は重ねない（見直しが保存済みの出どころを出し直しても増えない）
          sources: sources ? [...old.sources, ...sources.filter((s) => !old.sources.some((o) => sourceKey(o) === sourceKey(s)))] : old.sources,
          updatedAt: rewritten ? at : old.updatedAt, by: textChanged ? by : old.by,
          ...(isHostMark(hostId) ? { h: hostId } : {}),
        };
        if (why) data.why = why; else if (why !== undefined) delete data.why;
        for (const [key, value] of Object.entries(tags)) if (value === null) delete data[key]; else Object.assign(data, tagsOf({ [key]: value }));
        // 書き手が替わったら、元の書き手を残す（人の行を AI が直したときに、元が人だったと分かるように）
        if (authorKey(old.by) !== authorKey(data.by)) data.origBy = old.origBy ?? old.by;
        // 段・作業場所が変わったときは前後を記録に残す（戻すとき・後から見るとき用）
        const from = placeOf(old), to = placeOf(data);
        return { id, data, record: { op: 'edit', text: data.text, fp: fingerprintOf(data.text), by,
          ...(data.origBy ? { origBy: data.origBy } : {}), ...(via ? { via } : {}),
          ...(isDeepStrictEqual(from, to) ? {} : { place: { from, to } }), ...(migration ? { migration } : {}), ...(reason ? { reason } : {}),
          ...(runId ? { runId, before, after: data } : {}) } };
      });
    },

    /** 夜の整理 runId が変えた記憶ごとの、最初の前と最後の後。その後に変わっていなければ取り消せる */
    runChanges(runId) {
      const { records } = look();
      const changes = new Map();
      const last = new Map(records.map((record) => [record.id, record.key]));
      for (const { id, key, rev, layer, before, after, reason, ...record } of records) {
        if (record.runId !== runId || !after) continue;
        const current = liveEntry(id);
        changes.set(id, { id, layer, rev, before: changes.has(id) ? changes.get(id).before : before ? entryOf(id, before) : null, after: entryOf(id, after), reason: reason ?? 'organizer',
          canUndo: Boolean(current && last.get(id) === key && isDeepStrictEqual(dataOf(current), after)) });
      }
      return [...changes.values()];
    },

    async undoRunChange(runId, id, rev) {
      return Boolean(await commit(liveEntry(id)?.layer, () => {
        if (!api.runChanges(runId).some((row) => row.id === id && row.rev === rev && row.canUndo)) return null;
        const after = dataOf(liveEntry(id));
        const before = look().records.find((record) => record.runId === runId && record.id === id).before ?? null;
        const { text } = before ?? after;
        return { id, data: before, record: { op: before ? 'edit' : 'forget', text, fp: fingerprintOf(text), by: { kind: 'human' }, reason: 'undo',
          ...(before ? { place: { from: placeOf(after), to: placeOf(before) } } : { entry: after }) } };
      }));
    },

    /** コードの一括移行 name（edit の migration）を、すでに行った記憶の id。人が段を外しても、次の起動で同じ移行をやり直さないために使う */
    migrated: (name) => new Set(look().records.filter((record) => record.op === 'edit' && record.migration === name).map((record) => record.id)),

    /** 一括移行 name が段・作業場所を変えた記憶ごとの、最初の前（from）と最後の後（to）。振り分けを取り消すとき、今も to のままのものだけ戻すために使う */
    migrations: (name) => {
      const out = new Map();
      for (const r of look().records) {
        if (r.op !== 'edit' || r.migration !== name || !r.place) continue;
        out.set(r.id, { from: out.get(r.id)?.from ?? r.place.from, to: r.place.to });
      }
      return out;
    },

    /** 移行後に段・作業場所が変わった行や、忘れた行、もう revert を行った行を除く。本文だけを直した行は戻せる。 */
    placementsToRevert: (name, revert) => {
      const done = api.migrated(revert);
      const out = new Map();
      for (const record of look().records) {
        if (done.has(record.id)) continue;
        if (record.op !== 'edit') out.delete(record.id);
        else if (record.place && record.migration === name) out.set(record.id, record.place);
        else if (record.place) out.delete(record.id);
      }
      return out;
    },

    /** 記憶 id の段・作業場所を最後に変えた記録の by（無ければ null）。夜の整理が、人が選んだ段を付け直さないために使う */
    lastPlacedBy: (id) => look().records.findLast((record) => record.id === id && record.op === 'edit' && record.place)?.by ?? null,

    /** 忘れる（墓石を残す）。無い id は null。tombstone: false は夜の整理の自動の消去用（墓石を残さない。記録の entry は残すので unforget では戻せる）。使った時刻の記録も消す */
    forget: ({ id, by, via, tombstone = true, reason, ifCurrent }) => commit(liveEntry(id)?.layer, () => {
      const old = liveEntry(id);
      if (!old || (ifCurrent && !ifCurrent(copy(old)))) return null;   // 書く時の今の行と比べる（呼び出し側が読んだ後に直された行は消さない）
      return { id, data: null, record: { op: 'forget', text: old.text, ...(tombstone ? { fp: fingerprintOf(old.text) } : {}), by, ...(via ? { via } : {}), ...(reason ? { reason } : {}), entry: dataOf(old) } };
    }),

    /** 忘れたものを戻す（人の操作の取り消しとして記録）。墓石も外す。戻せるもの（最後の操作が forget）が無ければ null */
    async unforget({ id, by, via }) {
      const at = now();
      return commit(look().forgotten.get(id)?.layer, () => {
        const gone = look().forgotten.get(id);
        if (!gone?.kept || liveEntry(id)) return null;
        const data = { ...gone.kept, botId: gone.layer, updatedAt: at, by };
        return { id, data, record: { op: 'unforget', text: data.text, fp: gone.fp ?? fingerprintOf(data.text), by, ...(via ? { via } : {}) } };
      });
    },

    /** このホストが印に使う hostId を覚える */
    noteOwnHost(id) {
      if (!isHostMark(id) || ownHostSet().has(id)) return;
      hostState().save([[OWN_HOST_KIND, id, true]]);
      ownHostSet().add(id);
    },
    isOwnHost: (id) => ownHostSet().has(id),

    /** 使った時刻（検索で返した・関係する記憶として渡した）を残す。ms。同じ日の 2 回目からは書かない。答えを待たせないよう、裏で書く */
    markUsed(ids, at = now()) {
      const used = api.usedAt();
      const byHome = new Map();
      for (const id of new Set(ids)) {
        const layer = liveEntry(id)?.layer, last = used.get(id);
        if (!layer || last >= at || (last !== undefined && localDay(last) === localDay(at))) continue;
        recentUses.set(id, at);
        const home = look().homes.get(layer);
        byHome.set(home, [...(byHome.get(home) ?? []), id]);
      }
      for (const [home, own] of byHome) {
        places.of(home).write((mirror) => own.flatMap((id) => {
          const memory = mirror.get('memory', id), last = mirror.get('memory_use', id)?.data;
          return memory && !(last?.at >= at) ? [mirror.change('memory_use', id, { ...last, botId: memory.data.botId, at, h: memory.data.h })] : [];
        })).catch((error) => log(`memory: could not record the time of use: ${error?.code ?? error?.name}`))
          .finally(() => { for (const id of own) if (recentUses.get(id) === at) recentUses.delete(id); });
      }
    },
    /** 使った時刻の一覧（id → ms）。記録の無い記憶は含まれない */
    usedAt: () => new Map([...(uses ??= places.all('memory_use').map(({ id, data }) => [id, data.at])), ...recentUses]),
    /** 使った時刻を数え始めた時刻（初めて聞かれたときに 1 行だけ残す）。それ以前の「使われていない」は数えない（導入前から使われていた記憶を、導入直後に消さないため） */
    usedSince(at = now()) {
      try {
        const saved = hostState().get(USE_SINCE_KIND, USE_SINCE_ID);
        if (Number.isFinite(saved)) return saved;
        hostState().save([[USE_SINCE_KIND, USE_SINCE_ID, at]]);
      } catch { /* 残せなければ今を返す（消すのは次に聞かれたときまで先へ延びる） */ }
      return at;
    },
  };
  return api;
}
