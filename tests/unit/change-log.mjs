import { changeRows, byText } from '../../web/change-log.mjs';
import { lang, setLanguage } from '../../web/i18n.mjs';
import { savedEvent } from '../../web/saved-text.mjs';

export const name = 'change-log';
export const title = '変更の記録: 新しい順・項目の絞り込み・誰がの訳・理由の言語';

export default async function (t) {
  const changes = [
    { at: '2026-09-30T00:01:00.000Z', by: 'human', field: 'status', from: null, to: '進行中', reason: '手動で変更', reasonKey: 'manual' },
    { at: '2026-09-30T00:02:00.000Z', by: 'ai', field: 'status', from: '進行中', to: '保留', reason: '待ち', reasonKey: null },
    { at: '2026-09-30T00:03:00.000Z', by: 'ply', field: 'context', from: null, to: { pin: 1 }, reason: null },
    { at: '2026-09-30T00:04:00.000Z', by: 'ai', field: 'title', from: null, to: '会話の地図を筋と節にする', reason: null },
  ];
  const rows = changeRows(changes);
  t.ok('新旧どちらの管理元でも内部の変更を表示しない',
    changeRows([{ ...changes[2], by: 'pleiad' }, changes[2]]).length === 0);
  t.ok('内部の記録（context・parent）は出さない', rows.length === 3 && rows.every(r => r.field !== 'context'));
  t.ok('新しい順', rows[0].field === 'title' && rows.at(-1).at === changes[0].at);
  t.ok('前 → 後。空は「なし」', rows.at(-1).from === 'なし' && rows.at(-1).to === '進行中' && rows[1].from === '進行中' && rows[1].to === '保留');
  t.ok('誰がを訳す（human → あなた、ai・agent → AI、ply → Pleiad）', byText('human') === 'あなた' && byText('ai') === 'AI' && byText('agent') === 'AI' && byText('ply') === 'Pleiad' && byText('x') === 'x');
  t.ok('操作の一覧からの変更（by: agent）も AI の行', changeRows([{ at: '2026-10-03T00:00:00.000Z', by: 'agent', via: 'mcp', sessionId: 's1', field: 'title', from: null, to: 'x', reason: null }])[0].ai === true);
  const agentRows = changeRows([{ at: '2026-10-04T00:00:00.000Z', by: 'agent', via: 'mcp', bySession: 's1', field: 'backend', from: 'fake', to: 'codex', reason: '依頼元の AI が変更', reasonKey: 'parentChanged' },
    { at: '2026-10-04T00:00:01.000Z', by: 'agent', via: 'mcp', bySession: 's1', field: 'effort', from: '', to: 'high', reason: null }]);
  t.ok('委譲の依頼元が替えたエージェント・思考の強さも行に出す', agentRows.length === 2 && agentRows[0].label === '思考の強さ' && agentRows[1].label === 'エージェント'
    && agentRows[1].reason === '依頼元の AI が変更' && agentRows[0].from === 'なし' && agentRows[1].to === 'Codex' && agentRows[1].from === 'fake', JSON.stringify(agentRows));
  t.ok('AI が変えた行にだけ ai の印', rows.filter(r => r.ai).length === 2 && rows.at(-1).ai === false);
  t.ok('理由は今の言語の文（キーがあれば辞書）', rows.at(-1).reason === '手動で変更' && rows[1].reason === '待ち');

  const previous = lang;
  try {
    for (const [locale, split, back] of [['ja', 'worktree へ', '元の場所へ'], ['en', 'Moved to a worktree', 'Moved back to the original']]) {
      await setLanguage(locale);
      const moves = [
        { at: 1, field: 'cwd', by: 'ply', from: 'repo', to: 'branch', reasonKey: 'worktreeSplit' },
        { at: 2, field: 'cwd', by: 'pleiad', from: 'branch', to: 'repo', reasonKey: 'worktreeBack' },
      ];
      const history = changeRows(moves);
      t.ok(locale + ' 分離と復帰の履歴は新旧とも Pleiad と表示する',
        history.length === 2 && history.every(row => row.byText === 'Pleiad' && !row.ai)
        && history[0].by === 'pleiad' && history[0].reason === back && history[1].by === 'ply' && history[1].reason === split);
      t.ok(locale + ' 作業場所の通知は変更者と移動先を保って理由を訳す', moves.every(({ by, to, reasonKey }, i) => {
        const event = savedEvent({ type: 'cwd', by, cwd: to, reasonKey });
        return event.by === by && event.cwd === to && event.reason === [split, back][i];
      }));
      t.ok(locale + ' 未知の変更者はそのまま表示する', byText('other') === 'other');
    }
  } finally {
    await setLanguage(previous);
  }
}
