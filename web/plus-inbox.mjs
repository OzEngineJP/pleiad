// 設定 › Pleiad Plus › 同期の「届いた変更」。
// ほかの PC から届いた skill・指示ファイル（消すものも）を 1 件ずつ開き、差分を見て「取り込む」か「捨てる」。
// 開くのは 1 件だけ。押したら、その行に「取り込みました」などを残して次の 1 件を開く。
// 「すべて取り込む」は置かない（中身を見ずに通す道を作らない）。
// 見ている間に新しい版が届いた（取り込む・捨てるが changed）: 「新しい版が届きました」を出して差分を読み直す。
// 文字として見せられないものは、大きさと sha256 と警告を出し、「取り込む」の後にもう一度確かめる。
// 見えない文字（向きを変える制御文字・幅の無い文字）は差分の中で ⟨U+XXXX⟩ と書き、改行コードだけの違いも一言出す。
// 差分と通知文の組み立て。画面は web/ui/frame/settings/PlusInbox.tsx。
import { el, relTime } from './dom.mjs';
import { t } from './i18n.mjs';
import { button, rmIcon } from './remote-parts.mjs';
import { lineDiff } from './line-diff.mjs';

/** 「同期」のまとまりの行「届いた変更 N 件」。押すと届いた変更の面を開く */
export function inboxRow(count, onOpen) {
  const row = button('', onOpen, 'rm-row');
  row.dataset.fk = 'syncInbox';
  const text = el('span', 'rm-rt');
  text.append(el('span', 'rm-nm', t('settings.plus.syncInbox', { count })));
  const end = el('span', 'rm-end');
  end.append(rmIcon('chevron'));
  row.append(el('span', 'card-kind', '◆'), text, end);
  return row;
}

/** 文字の行（終わりの改行 1 つが作る空の行は落とす） */
const linesOf = s => {
  const lines = String(s ?? '').split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
};

/** 向きを変える制御文字（Bidi）と、幅の無い文字 */
const BIDI_RX = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const INVISIBLE_RX = /[\u200B-\u200D\u2060-\u2064\uFEFF]/;
const HIDDEN_RX = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
/** 見えない文字を ⟨U+XXXX⟩ と書く */
const showHidden = s => s.replace(HIDDEN_RX, c => `⟨U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`);

/** 差分の行。新しいファイルは全部 +、消すものは全部 −、変更は手元（before）と届いたもの（after）の差。見えない文字は書き出す */
export function inboxDiffOps(item) {
  const ops = item.kind === 'new' ? linesOf(item.after).map(s => ({ t: '+', s }))
    : item.kind === 'delete' ? linesOf(item.before).map(s => ({ t: '-', s }))
      : lineDiff(item.before ?? '', item.after ?? '');
  return ops.map(o => ({ ...o, s: showHidden(o.s) }));
}

/**
 * 差分の上に出す印: bidi（届いた版に向きを変える制御文字）・invisible（幅の無い文字）・eol（改行コードだけが違う）。
 * 消すものは届いた版が無いので見ない
 */
export function inboxHiddenNotes(item) {
  if (item.kind === 'delete' || typeof item.after !== 'string') return [];
  const notes = [];
  if (BIDI_RX.test(item.after)) notes.push('bidi');
  if (INVISIBLE_RX.test(item.after.replace(/^﻿/, ''))) notes.push('invisible');   // 頭の BOM は数えない
  if (item.kind === 'change' && typeof item.before === 'string' && item.before !== item.after
    && item.before.replace(/\r\n/g, '\n') === item.after.replace(/\r\n/g, '\n')) notes.push('eol');
  return notes;
}

/** 大きさ（バイト）の見せ方 */
export function sizeText(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return t('settings.plus.inboxBytes', { count: n });
  return n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// i18n-dynamic: settings.plus.inboxKind.
/** 行の 2 行目: 「変更 · LAPTOP-7 · 12分前」 */
export function inboxSub(item) {
  return [t(`settings.plus.inboxKind.${item.kind === 'new' || item.kind === 'delete' ? item.kind : 'change'}`),
    item.fromName || t('settings.plus.inboxFromUnknown'), item.at ? relTime(item.at) : ''].filter(Boolean).join(' · ');
}
