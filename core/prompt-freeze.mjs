// 会話の間、エージェントに渡す共通の指示を固定する。
// 途中で変わると、プロンプトのキャッシュと Opus 5.5 の前のターンの思考が無効になる。
// 最初に渡した文を会話の記録（contextRecord.frozen）に持ち、以後のターンはその文を渡す。変わったことは、次の発言の末尾の知らせにする。
import crypto from 'node:crypto';
import { agentT } from './i18n.mjs';

// i18n-dynamic: agent:promptFreeze.parts.
const hash = text => crypto.createHash('sha1').update(text).digest('hex');
const norm = value => (typeof value === 'string' && value.trim() ? value : null);

/**
 * parts: 固定する文 { 名前: 今の文 | null }（context・visualize・browser・agent・control・shell・secrets）
 * watch: 渡す文ではなく、変わったかだけを見る文 { 名前: 今の文 | null }（targets: pleiad_delegate のホストと kind）
 * record: 前のターンまでの記録 { backend, parts: { 名前: { base, told } } } か null。base は固定した文、told は最後に伝えた文の hash
 * 記録が無い（会話の最初のターン）・エージェントが替わった会話は、今の文を固定し直す（知らせは無い）。
 * keep: 今の文を読み切れなかった parts の名前。前に伝えた文があれば、知らせを出さずに記録を前のままにする
 * 返りは { used: 渡す文（parts の名前ごと）, changes: [{ name, text, watched }]（text が null なら「もう適用しない」）, next: 渡った後に記録する形 }
 */
export function freezeParts(record, backend, parts = {}, watch = {}, { keep = [] } = {}) {
  const fresh = !record || record.backend !== backend || typeof record.parts !== 'object' || record.parts === null;
  const used = {}, changes = [], next = { backend, parts: {} };
  for (const [watched, group] of [[false, parts], [true, watch]]) {
    for (const [name, raw] of Object.entries(group)) {
      const text = norm(raw);
      const old = fresh ? null : record.parts[name] ?? { base: null, told: null };
      if (!watched && keep.includes(name) && old?.told) {
        used[name] = old.base ?? null;
        next.parts[name] = old;
        continue;
      }
      const base = watched ? null : fresh ? text : old.base ?? null;
      const told = text === null ? null : hash(text);
      if (!watched) used[name] = base;
      if (old && told !== (old.told ?? null)) changes.push({ name, text, watched });
      next.parts[name] = { base, told };
    }
  }
  return { used, changes, next };
}

/** 変わったことの知らせの本文（文の並び）。changes は freezeParts の返り。今回だけの知らせは固定せず末尾に添える */
export function freezeNotice(locale, changes, unavailable = null) {
  const notices = (changes ?? []).map(({ name, text, watched }) => {
    const part = agentT(locale, `promptFreeze.parts.${name}`);
    if (text === null) return agentT(locale, 'promptFreeze.removed', { part });
    if (watched) return agentT(locale, 'promptFreeze.watched', { part, text });
    return agentT(locale, 'promptFreeze.changed', { part, text });
  });
  if (unavailable) notices.push(unavailable);
  return notices.join('\n\n') || null;
}
