// 作業中に設定を変えた跡の行（present kind: 'settingsChange'。docs/design-system.md「作業中の設定の変更」）。
//   「Claude Code から OpenAI Codex に切り替えました」「エフォートを high から xhigh に変えました」
//   「作業の途中でエフォートを medium から max に変えました」（止めずに切り替えたとき）
// 止めたことは行にも開いた中身にも出さない。エージェントの切り替えだけ、開くと引き継ぐもの・引き継がないもの・変わるものが読める（chat.next.handoff.*）。
// 値は id のまま届くので、表示名は setSettingsTraceLabels で渡された引き方で今の言語に引く（web/client.mjs）。
import { t } from './i18n.mjs';

const FIELDS = ['backend', 'model', 'effort', 'mode'];
let labels = { backend: (id) => id, model: (id) => id, effort: (id) => id, mode: (id) => id };

/** 値の表示名の引き方（client が state の一覧から引く）。'' は「既定」 */
export function setSettingsTraceLabels(next) { labels = { ...labels, ...next }; }

const valueText = (field, id) => (id ? String(labels[field]?.(id) ?? id) : t('chat.settingsTrace.default'));

// 値を太字にするための印。訳文の中の {{from}} などをこの印で包んだ値に置き換えてから、印で切って要素にする
const OPEN = '\u0001', CLOSE = '\u0002';
const mark = (text, logo = '') => `${OPEN}${logo}\u0003${text}${CLOSE}`;
/** 値を印で包む（bot の使用量の上限の知らせも同じ書き方にする。web/channels/agent-run.mjs） */
export const traceMark = mark;

/** 印つきの文を、値（太字・エージェントはロゴつき）と地の文の要素に分ける */
export function settingsTraceParts(change) { return markedParts(traceTemplate(change)); }

/** 印つきの文（訳文の {{from}} などを traceMark の値に置き換えたもの）を、地の文の文字列と値 { logo, value } に切る */
export function markedParts(template) {
  const out = [];
  for (const part of template.split(new RegExp(`(${OPEN}[^${CLOSE}]*${CLOSE})`))) {
    if (!part) continue;
    if (!part.startsWith(OPEN)) { out.push(part); continue; }
    const [logo, value] = part.slice(1, -1).split('\u0003');
    out.push({ logo, value });
  }
  return out;
}

/** 行の文（印つき）。エージェントの切り替えがあればそれだけを言う（モデル・承認モードは切り替え先の設定になる。開いた中身の「変わる」） */
function traceTemplate(change) {
  const changes = (change?.changes ?? []).filter((c) => FIELDS.includes(c?.field));
  const agent = changes.find((c) => c.field === 'backend');
  if (agent) {
    // i18n-dynamic: chat.settingsTrace.switched
    return t(change.live ? 'chat.settingsTrace.switchedLive' : 'chat.settingsTrace.switched', {
      from: mark(valueText('backend', agent.from), agent.from), to: mark(valueText('backend', agent.to), agent.to),
    });
  }
  const items = changes.map((c) => t('chat.settingsTrace.item', {
    // i18n-dynamic: chat.settingsTrace.name.
    name: t(`chat.settingsTrace.name.${c.field}`), from: mark(valueText(c.field, c.from)), to: mark(valueText(c.field, c.to)),
  }));
  if (!items.length) return '';
  // i18n-dynamic: chat.settingsTrace.changed
  return t(change.live ? 'chat.settingsTrace.changedLive' : 'chat.settingsTrace.changed', { items: items.join(t('chat.settingsTrace.sep')) });
}

export function settingsTraceHandoff(agent) {
  const from = valueText('backend', agent.from), to = valueText('backend', agent.to);
  return /** @type {[string, string][]} */ ([
    [t('chat.next.handoff.keep'), t('chat.next.handoff.keepValue')],
    [t('chat.next.handoff.drop'), t('chat.next.handoff.dropValue', { from, to })],
    [t('chat.next.handoff.change'), t('chat.next.handoff.changeValue', { to })],
  ]);
}
