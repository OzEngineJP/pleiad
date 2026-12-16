// 実行の予算（core/execution-budget.mjs。Issue #583）。
//   台帳で shown: true の上限は、予算の文に出る / 本当の期限が無ければ「期限なし」/ 偽のカウントダウンを出さない /
//   道具の結果の末尾の経過の 1 行 / bot の末尾の時刻の行と 1 つになる / ja・en の言葉の鍵がそろう。
import fs from 'node:fs';
import { LEDGER } from '../../core/execution-limits.mjs';
import { turnContext, formatNow } from '../../core/memory/tail.mjs';
import {
  BUDGET_KINDS, SHOWN_LIMITS, executionBudget, budgetLine, elapsedLine, withElapsed, shownLedgerNames, formatSpan,
} from '../../core/execution-budget.mjs';

export const name = 'execution-budget';
export const title = '実行の予算: 台帳の「見せる」上限が文に出る・期限なしを偽らない・経過の 1 行・bot の時刻の行と 1 つ';

const START = Date.UTC(2026, 11, 16, 3, 0, 0);
const MIN = 60_000;

export default function (t) {
  // ── 台帳の shown: true は、すべて SHOWN_LIMITS にあり、その種類の予算の文に台帳の値が出る
  t.ok('SHOWN_LIMITS の名前が、台帳の shown: true と同じ', JSON.stringify(Object.keys(SHOWN_LIMITS).sort()) === JSON.stringify(shownLedgerNames().sort()),
    `${Object.keys(SHOWN_LIMITS).join(',')} / ${shownLedgerNames().join(',')}`);
  for (const locale of ['ja', 'en']) {
    for (const key of shownLedgerNames()) {
      const { kinds, format } = SHOWN_LIMITS[key];
      for (const kind of kinds) {
        const budget = executionBudget({ kind, startedAtMs: START, compactAt: kind === 'child' ? 250_000 : null });
        const line = budgetLine(budget, locale);
        const shown = format(LEDGER[key].value, locale);
        t.ok(`[${locale}] ${kind} の予算の文に ${key} の値（${shown}）が出る`, line.includes(shown), line);
      }
    }
  }

  // ── bot・ルーティンの圧縮の行は、組み立て直し 20 万 + 安全網 5 万 = 25 万。選んだ線があれば、その線から出た数
  for (const locale of ['ja', 'en']) {
    const fmt = SHOWN_LIMITS.BOT_REBUILD_TOKENS.format;
    for (const kind of ['bot', 'routine']) {
      const row = budgetLine(executionBudget({ kind, startedAtMs: START }), locale);
      t.ok(`[${locale}] ${kind} の既定の圧縮の行: 約 ${fmt(250_000, locale)}（組み立て直し ${fmt(200_000, locale)} + 安全網 ${fmt(50_000, locale)}）`,
        row.includes(fmt(250_000, locale)) && row.includes(fmt(200_000, locale)) && row.includes(fmt(50_000, locale)), row);
      const chosen = budgetLine(executionBudget({ kind, startedAtMs: START, compactAt: 400_000, rebuildAt: 350_000 }), locale);
      t.ok(`[${locale}] ${kind} は選んだ線 40 万なら、約 ${fmt(400_000, locale)}・組み立て直し ${fmt(350_000, locale)}`,
        chosen.includes(fmt(400_000, locale)) && chosen.includes(fmt(350_000, locale)) && !chosen.includes(fmt(250_000, locale)), chosen);
    }
  }

  // ── 期限は本当にあるときだけ。無ければ「期限なし」。速さの既定は「資源を使ってよい」
  const plain = executionBudget({ kind: 'conversation', startedAtMs: START });
  t.ok('期限が無い予算は「期限なし」と書く', budgetLine(plain, 'ja').includes('期限なし') && budgetLine(plain, 'en').includes('no deadline'), budgetLine(plain, 'ja'));
  t.ok('速さの既定は「資源を使ってよい」', plain.pace === 'free' && budgetLine(plain, 'ja').includes('資源を使ってよい'));
  t.ok('速さを fast にすると「早く終える」', budgetLine(executionBudget({ kind: 'child', startedAtMs: START, pace: 'fast' }), 'ja').includes('早く終える'));
  const dated = executionBudget({ kind: 'child', startedAtMs: START, deadlineAtMs: START + 90 * MIN });
  t.ok('本当の期限があれば、期限と所要が出る', budgetLine(dated, 'ja').includes('1 時間 30 分') && !budgetLine(dated, 'ja').includes('期限なし'), budgetLine(dated, 'ja'));
  t.ok('普通の会話には圧縮の位置を出さない（CLI の既定のまま）', !/圧縮/.test(budgetLine(plain, 'ja')));
  t.ok('ルーティンは承認待ちを全体の期限と別に書く', /承認.*30/.test(budgetLine(executionBudget({ kind: 'routine', startedAtMs: START }), 'ja'))
    && /承認.*45/.test(budgetLine(executionBudget({ kind: 'routine', startedAtMs: START, approvalMin: 45 }), 'ja')));
  let threw = false;
  try { executionBudget({ kind: 'nope', startedAtMs: START }); } catch { threw = true; }
  t.ok('知らない種類は投げる', threw && BUDGET_KINDS.length === 4);
  t.ok('壊れた期限（NaN・文字列）は期限なしに倒す', executionBudget({ kind: 'child', startedAtMs: START, deadlineAtMs: 'soon' }).deadlineAtMs === null);
  t.ok('内部呼び出しには予算の種類が無い（題・要約・記憶・心拍の依頼に足さない）', !BUDGET_KINDS.includes('internal') && LEDGER.INTERNAL_TIMEOUT_MS.shown === false);

  // ── 経過の 1 行
  t.ok('期限なしの経過は、経過だけで残りを書かない', !/残り|left/.test(elapsedLine(plain, 'ja', START + 5 * MIN)) && elapsedLine(plain, 'ja', START + 5 * MIN).includes('5 分'), elapsedLine(plain, 'ja', START + 5 * MIN));
  t.ok('期限ありの経過は、残りを書く', /30 分/.test(elapsedLine(dated, 'ja', START + 60 * MIN)), elapsedLine(dated, 'ja', START + 60 * MIN));
  t.ok('期限を過ぎたら過ぎたと書く', /過ぎ/.test(elapsedLine(dated, 'ja', START + 100 * MIN)), elapsedLine(dated, 'ja', START + 100 * MIN));
  t.ok('予算が無ければ経過の行も無い', elapsedLine(null, 'ja') === null);
  t.ok('1 分未満は秒で書く', formatSpan(40_000, 'ja').includes('40') && formatSpan(40_000, 'ja').includes('秒'));

  const base = { content: [{ type: 'text', text: '{"ok":true}' }] };
  const out = withElapsed(base, '経過 3 分');
  t.ok('結果の末尾に別の text として足す（本文は変えない）', out.content.length === 2 && out.content[0].text === '{"ok":true}' && out.content[1].text === '経過 3 分' && base.content.length === 1);
  t.ok('行が無ければ結果をそのまま返す', withElapsed(base, null) === base && withElapsed({ x: 1 }, 'a').x === 1);
  t.ok('isError の印を保つ', withElapsed({ isError: true, content: [{ type: 'text', text: 'e' }] }, 'a').isError === true);

  // ── bot: 末尾の時刻の行と 1 つにする（時刻の行が重ならない）
  const botLine = budgetLine(executionBudget({ kind: 'bot', startedAtMs: START }), 'ja');
  const withBudget = turnContext({ now: START, locale: 'ja', budget: botLine });
  const withoutBudget = turnContext({ now: START, locale: 'ja' });
  t.ok('bot の末尾に予算の行が入る', withBudget.includes(botLine), withBudget);
  // 時刻の表記は開始時刻の 1 回だけ（予算の行の中）。予算なしの版には、時刻だけの行がある
  const stamp = formatNow(START, 'ja');
  const count = (text) => text.split(stamp).length - 1;
  t.ok('予算を入れたら、時刻の表記は予算の行の 1 回だけ（二重にしない）', count(withBudget) === 1 && count(withoutBudget) === 1 && withBudget.includes(botLine) && !withoutBudget.includes('実行の予算'));

  // ── ja・en の言葉の鍵がそろう
  const keys = (locale) => Object.keys(JSON.parse(fs.readFileSync(new URL(`../../web/locales/${locale}/agent.json`, import.meta.url), 'utf8')).budget ?? {}).sort();
  t.ok('budget の鍵が ja・en で同じ', JSON.stringify(keys('ja')) === JSON.stringify(keys('en')) && keys('ja').length > 10, `${keys('ja').join(',')} / ${keys('en').join(',')}`);
}
