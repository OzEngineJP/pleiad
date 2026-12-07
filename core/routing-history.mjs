import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { appendBounded } from './bounded-log.mjs';
import { stableStringify } from './ops/registry.mjs';
import { ownFields, ownMarks } from './settings-scope.mjs';
import { DEFAULTS } from './delegation-routing.mjs';

// 委譲の設定（prefs.json の delegationRouting）の保存の履歴と、保存の版の照合。
// 履歴は dataDir の routing-history.jsonl（1 行 1 件・追記だけ・上限を超えたら古い側を捨てる）。
// 載せるのは「いつ・どの層に・どの項目を・どこから・どう変えたか（変える前と後）」だけ。委譲の設定は段・強さ・しきい値などで、
// キー・トークンは持たない（自動選択のキーは別の口）。人の入力した長い値は切る

export const ROUTING_HISTORY_FILENAME = 'routing-history.jsonl';
export const DEFAULT_ROUTING_HISTORY_MAX_BYTES = 256 * 1024;
// 1 項目の前後の値を、この文字数（JSON にして）で切る
const VALUE_MAX_CHARS = 1500;
const SAFE_TOKEN_RE = /^[a-zA-Z0-9_.:-]{1,80}$/;
const OUTCOMES = new Set(['saved', 'rejected']);

const FIELD = 'delegationRouting';

/** 層（{ scope, folder }）が今持つ項目と墓標の印。保存の画面が読んだ版と、保存の直前の版を比べる */
export function routingVersion(prefs, layer) {
  const marks = [...ownMarks(prefs, FIELD, layer)].sort();
  return crypto.createHash('sha256').update(stableStringify([ownFields(prefs, FIELD, layer), marks])).digest('hex').slice(0, 16);
}

/** 層が自分で持つ項目（変えた項目だけ）。履歴に載せる前後の比べに使う */
export const routingOwn = (prefs, layer) => ownFields(prefs, FIELD, layer);

const clip = value => {
  if (value === undefined) return null;
  const text = stableStringify(value);
  return text.length <= VALUE_MAX_CHARS ? value : { clipped: text.slice(0, VALUE_MAX_CHARS) };
};
const token = value => (typeof value === 'string' && SAFE_TOKEN_RE.test(value) ? value : undefined);

const ROUTING_KEYS = new Set(Object.keys(DEFAULTS));
/** kinds の desc は利用者の自由文なので履歴に値を載せない。どの id の説明が変わったかは descChanged に残す */
const maskKinds = value => Array.isArray(value)
  ? value.map(kind => kind && typeof kind === 'object' && Object.hasOwn(kind, 'desc') ? { ...kind, desc: Boolean(kind.desc) } : kind)
  : value;
const maskValue = (key, value) => key === 'kinds' ? maskKinds(value) : value;
const descChanged = (before, after) => {
  const b = new Map((Array.isArray(before) ? before : []).map(kind => [kind?.id, kind?.desc ?? '']));
  const a = new Map((Array.isArray(after) ? after : []).map(kind => [kind?.id, kind?.desc ?? '']));
  return [...new Set([...b.keys(), ...a.keys()])].filter(id => id && b.get(id) !== a.get(id));
};

/** 変える前と後の層の項目から、変わった項目だけを { 項目: { before, after } } にする（変わらなければ空） */
export function routingChanges(before, after) {
  const out = {};
  for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
    if (stableStringify(before?.[key]) === stableStringify(after?.[key])) continue;
    out[key] = { before: clip(maskValue(key, before?.[key])), after: clip(maskValue(key, after?.[key])) };
    if (key === 'kinds') {
      const changed = descChanged(before?.[key], after?.[key]);
      if (changed.length) out[key].descChanged = changed;
    }
  }
  return out;
}

/** 断った保存の履歴に載せる、保存しようとした項目（null は「その項目を外す」の印のまま） */
export const routingAttempt = patch => Object.fromEntries(Object.entries(patch ?? {})
  .filter(([key]) => ROUTING_KEYS.has(key))
  .map(([key, value]) => [key, { before: null, after: value === null ? null : clip(maskValue(key, value)) }]));

/** 古い版の画面からの保存を断る印（画面は最新を読み直して知らせる） */
export const STALE_SETTINGS = 'STALE_SETTINGS';

/**
 * 保存の直列化と、画面が読んだ版の持ち回し。window の保存（setDelegationRouting）は版を付けて exclusive で包み、
 * 中の書き込み（applyRoutingSettings）は同じ列に入り直さずに版を読む（AsyncLocalStorage）。包まれていない書き込み
 * （AI の操作・別の掃除）は自分で列に入る。列に入っているのは、読む → 版を比べる → 書く を 1 件ずつにするため
 */
export function createRoutingWrites() {
  const als = new AsyncLocalStorage();
  let tail = Promise.resolve();
  return {
    async exclusive(fn, info = {}) {
      const held = als.getStore();
      if (held) return fn(held);
      const run = tail.then(() => als.run(info, () => fn(info)));
      tail = run.catch(() => {});
      return run;
    },
  };
}

export function createRoutingHistory({ dataDir, maxBytes = DEFAULT_ROUTING_HISTORY_MAX_BYTES, now = Date.now } = {}) {
  if (!dataDir) throw new Error('createRoutingHistory: dataDir is required');
  const filePath = path.join(dataDir, ROUTING_HISTORY_FILENAME);
  const limit = Math.max(1024, Math.floor(maxBytes));
  let queue = Promise.resolve();
  return {
    filePath,
    /**
     * 1 件書く。entry: { outcome: 'saved' | 'rejected', layer: { scope, folder? }, actor?: { by, via, sessionId },
     * changes, versionBefore, versionAfter?, baseVersion? }。書けなくても保存は止めない（履歴の失敗で設定を失わない）
     */
    record({ outcome, layer, actor, changes, versionBefore, versionAfter, baseVersion }) {
      if (!OUTCOMES.has(outcome)) return;
      const line = {
        at: new Date(now()).toISOString(),
        outcome,
        scope: token(layer?.scope) ?? 'host',
        ...(layer?.folder ? { folder: String(layer.folder).slice(0, 500) } : {}),
        by: token(actor?.by) ?? (actor ? 'human' : 'system'),
        ...(token(actor?.via) ? { via: actor.via } : {}),
        ...(token(actor?.sessionId) ? { sessionId: actor.sessionId } : {}),
        changes: changes ?? {},
        ...(token(versionBefore) ? { versionBefore } : {}),
        ...(token(versionAfter) ? { versionAfter } : {}),
        ...(token(baseVersion) ? { baseVersion } : {}),
      };
      queue = queue.then(() => appendBounded(filePath, `${JSON.stringify(line)}\n`, limit)).catch(() => {});
    },
    /** 新しい順の n 件（既定 50）。壊れた行は飛ばす */
    async read(n = 50) {
      await queue;
      const text = await fs.promises.readFile(filePath, 'utf8').catch(() => '');
      return text.split('\n').filter(Boolean).flatMap(row => { try { return [JSON.parse(row)]; } catch { return []; } }).slice(-n).reverse();
    },
    flush: () => queue,
  };
}
