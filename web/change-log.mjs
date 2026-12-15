// 会話の変更の記録（会話の記録の history。時刻・誰が・前 → 後・理由）。脇の会話の行の ⋯ / 右クリックの「変更の記録」から開く。
// 会話の中には設定の変化を知らせる行を出さない。変更者と理由はこの記録で確認する。
// 行の組み立て（changeRows）は DOM に触れない（tests/unit/change-log.mjs から直接呼ぶ）。
import { t } from './i18n.mjs';
import { savedReason } from './saved-text.mjs';
import { fallbackName } from './delegation-routing-view.mjs';

// i18n-dynamic: changeLog.field.
// i18n-dynamic: changeLog.by.
/** 記録に出す項目（会話の設定として人が見分けられるもの）。context・parent は内部の記録なので出さない */
const FIELDS = ['status', 'title', 'cwd', 'mode', 'model', 'backend', 'effort', 'account'];

const known = (prefix, value) => {
  const key = `${prefix}.${value}`;
  const text = t(key);
  return text === key ? String(value ?? '') : text;
};
/** 誰が。human → あなた、ai・agent → AI（agent は操作の一覧からの変更）、ply・pleiad → Pleiad（知らない値は届いたまま） */
export const byText = (by) => known('changeLog.by', by === 'ply' ? 'pleiad' : by);
const valueText = (v) => (v == null || v === '' ? t('changeLog.none') : String(v));
/** エージェントの行は id でなく名前（Claude Code・Codex・Antigravity。知らない id はそのまま） */
const fieldValue = (field, v) => field === 'backend' && v ? String(fallbackName('backend', String(v), String(v))) : valueText(v);

/** 記録を新しい順の行にする。
 * @param {{ at: string | number, field: string, from: unknown, to: unknown, by: string, reason?: string }[]} changes
 */
export function changeRows(changes) {
  return (changes ?? []).filter(c => FIELDS.includes(c?.field)).map(c => ({
    at: c.at, field: c.field, label: known('changeLog.field', c.field), from: fieldValue(c.field, c.from), to: fieldValue(c.field, c.to),
    by: c.by, byText: byText(c.by), ai: c.by === 'ai' || c.by === 'agent', reason: savedReason(c),
  })).reverse();
}
