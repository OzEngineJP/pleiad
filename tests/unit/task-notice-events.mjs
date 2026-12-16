// 完了通知の「これまでの出来事」の行と「結果」「エラー」の段落（core/task-notice-events.mjs）。文だけを確かめる。
//   - 子が止まっている: 最後の回の返答は「結果」の段落に載せ、出来事の行には載せない（同じ返答を 2 度載せない）
//   - 結果を書かずに止まった回（始まる前・取り直しの途中で止めた）: 行に残る前の回の結果を「結果」として出さない
//   - 子が動いている: 「結果」「エラー」の段落を出さず、どの回の返答も出来事の行に 1 度だけ載る
//   - 例外で失敗した回（エラーだけ）: 「エラー」は出し、「結果」は出さない
//   - 出来事を持たない古い行: 今までどおり「結果」を出す
import { agentT } from '../../core/i18n.mjs';
import { eventsNotice, noticeResultParts, buildCompletionNotice, withNoticeHeading } from '../../core/task-notice-events.mjs';

export const name = 'task-notice-events';
export const title = '完了通知の出来事の行と「結果」「エラー」の段落: 止まっている・結果を書かずに止まった・動いている・失敗・古い行。使用量の上限で止まった子も全文・見出しは必ず taskId 付き';

const run = (status, extra = {}) => ({ id: `e-${Math.random()}`, at: 1, kind: 'run', status, stoppedBy: null, cause: [], result: '', ...extra });
const count = (text, part) => text.split(part).length - 1;

export default async function(t) {
  const heading = agentT('ja', 'delegation.noticeResult', { text: '', more: '' }).split('\n')[0];
  t.ok('「結果」の見出しが取れる', heading.length > 0 && !heading.includes('{{'), heading);

  // ---- 止まっていて、最後の回が返答を書いた
  {
    const task = { status: 'completed', result: 'もう終わりました', error: null, events: [run('completed', { result: 'もう終わりました' })] };
    const parts = noticeResultParts('ja', task, 16000);
    const lines = eventsNotice('ja', task);
    t.ok('止まっている子: 最後の回の返答は「結果」の段落に載る', parts.result.includes(heading) && parts.result.includes('もう終わりました'), JSON.stringify(parts));
    t.ok('止まっている子: 同じ返答は出来事の行に載せない', !lines.includes('もう終わりました') && lines.includes(agentT('ja', 'delegation.eventEndCompleted')), lines);
  }

  // ---- 長い結果は limit 字で切り、続きの読み方を添える
  {
    const task = { status: 'completed', result: 'あ'.repeat(30), error: null, events: [run('completed', { result: 'あ'.repeat(30) })] };
    const parts = noticeResultParts('ja', task, 10);
    t.ok('結果は limit 字で切り、offset の案内を添える', parts.result.includes('あ'.repeat(10)) && !parts.result.includes('あ'.repeat(11)) && parts.result.includes('offset: 10'), parts.result);
  }

  // ---- 結果を書かずに止まった回: 行の result は前の回のまま
  {
    const task = { status: 'cancelled', stoppedBy: 'parent', result: '前の回の結果', error: null, events: [run('cancelled', { stoppedBy: 'parent' })] };
    const parts = noticeResultParts('ja', task, 16000);
    const lines = eventsNotice('ja', task);
    t.ok('結果を書かずに止まった回: 前の回の結果を「結果」として出さない', parts.result === '' && parts.error === '', JSON.stringify(parts));
    t.ok('結果を書かずに止まった回: 行にも前の回の結果は出ず、止めた側は出る', !lines.includes('前の回の結果') && lines.includes(agentT('ja', 'delegation.eventEndParent')), lines);
  }

  // ---- 動いている子: 終わった回の返答は行に 1 度だけ
  {
    const task = { status: 'running', result: '途中までの返答', error: null, events: [
      run('cancelled', { stoppedBy: 'human', result: '途中までの返答' }),
      { id: 'h', at: 2, kind: 'human', text: 'つぎはこれ', attachments: 0 },
    ] };
    const parts = noticeResultParts('ja', task, 16000);
    const lines = eventsNotice('ja', task);
    const all = parts.result + parts.error + lines;
    t.ok('動いている子: 「結果」「エラー」の段落を出さない', parts.result === '' && parts.error === '', JSON.stringify(parts));
    t.ok('動いている子: 終わった回の返答は出来事の行に 1 度だけ載る', count(all, '途中までの返答') === 1 && lines.includes(agentT('ja', 'delegation.eventPartial', { text: '途中までの返答' })), lines);
    t.ok('動いている子: 人が止めた・人の指示・今は動いている が載る', lines.includes(agentT('ja', 'delegation.eventEndHuman')) && lines.includes('つぎはこれ')
      && lines.includes(agentT('ja', 'delegation.eventStateRunning')), lines);
  }

  // ---- 例外で失敗した回（エラーだけ、返答なし）
  {
    const task = { status: 'failed', result: '前の回の結果', error: 'boom', events: [run('failed', { error: 'boom' })] };
    const parts = noticeResultParts('ja', task, 16000);
    const lines = eventsNotice('ja', task);
    t.ok('エラーだけの回: 「エラー」は出し、前の回の結果を「結果」として出さない', parts.error === 'boom' && parts.result === '', JSON.stringify(parts));
    t.ok('エラーだけの回: エラーは行に重ねて載せない', count(parts.error + lines, 'boom') === 1, lines);
  }

  // ---- 止まった子で、前の回（行に載る）と最後の回（結果の段落に載る）の返答
  {
    const task = { status: 'completed', result: '二回目', error: null, events: [
      run('completed', { result: '一回目' }),
      { id: 'h', at: 2, kind: 'human', text: 'もう一度', attachments: 0 },
      run('completed', { result: '二回目', cause: ['human'] }),
    ] };
    const parts = noticeResultParts('ja', task, 16000);
    const lines = eventsNotice('ja', task);
    const all = parts.result + lines;
    t.ok('前の回の返答は行に、最後の回の返答は「結果」に、それぞれ 1 度だけ', count(all, '一回目') === 1 && count(all, '二回目') === 1
      && lines.includes('一回目') && parts.result.includes('二回目') && lines.includes(agentT('ja', 'delegation.wakeHuman')), lines);
  }

  // ---- 出来事を持たない古い行（版を上げる前に積まれた通知）
  {
    const task = { status: 'completed', result: '古い結果', error: null };
    const parts = noticeResultParts('ja', task, 16000);
    const lines = eventsNotice('ja', task);
    t.ok('古い行: 「結果」を今までどおり出す', parts.result.includes('古い結果'), JSON.stringify(parts));
    t.ok('古い行: 状態から回の終わりを 1 行組み立てる', lines.includes(agentT('ja', 'delegation.eventEndCompleted')) && !lines.includes('古い結果'), lines);
  }

  // ---- 英語でも同じ形
  {
    const task = { status: 'cancelled', stoppedBy: 'human', result: 'old', error: null, events: [run('cancelled', { stoppedBy: 'human' })] };
    const parts = noticeResultParts('en', task, 16000);
    const lines = eventsNotice('en', task);
    t.ok('英語: 結果を書かずに止まった回は「結果」を出さない', parts.result === '' && !lines.includes('old') && lines.includes(agentT('en', 'delegation.eventEndHuman')), lines);
  }

  // ---- 圧縮の線を自動で広げた（Issue #1339）: 出来事の行に 1 行載る。モデルの長さまで広げたときは文が替わる
  for (const lng of ['ja', 'en']) {
    const widened = { id: 'l1', at: 2, kind: 'line', from: 170000, to: 270000, intervalMinutes: 10 };
    const task = { status: 'completed', result: 'done', error: null, events: [widened, run('completed', { result: 'done' })] };
    const lines = eventsNotice(lng, task);
    t.ok(`${lng}: 線を広げた事実が行に載る（前の線・新しい線・間隔）`, lines.includes('170000') && lines.includes('270000') && lines.includes('10') && !lines.includes('{{'), lines);
    const max = eventsNotice(lng, { ...task, events: [{ ...widened, to: 1000000, atModelLength: true }, run('completed', { result: 'done' })] });
    t.ok(`${lng}: モデルの長さまで広げたときは別の文`, max.includes('1000000') && max !== lines.replace('270000', '1000000'), max);
    t.ok(`${lng}: 広げた行は結果の段落に混ざらない`, !noticeResultParts(lng, task, 16000).result.includes('270000'));
  }

  // ---- 使用量の上限で止まった子: 1 行だけにせず、ほかの完了・失敗と同じ全文（見出し・題名・状態・結果・エラー）に上限の行と回復後に使える操作の説明を載せる。
  //      見出し（taskId 付き）は、上限だけの回・混ざった回・普通だけの回のどれでも必ず出る
  {
    const deps = { rejectionNotice: () => '', workspaceNotice: () => '', candidateNoticeName: target => target?.backend ?? '' };
    const resetsAt = Date.now() + 3 * 3_600_000;
    const limited = (taskId, extra = {}) => ({ taskId, backend: 'devin', status: 'failed', title: `題名-${taskId}`, result: '', error: 'rate limited by provider',
      limit: { resetsAt, window: 'five_hour' }, updatedAt: 2, events: [run('failed', { error: 'rate limited by provider' })], ...extra });
    const normal = taskId => ({ taskId, backend: 'claude', status: 'completed', title: `題名-${taskId}`, result: `結果-${taskId}`, error: null, updatedAt: 1, events: [run('completed', { result: `結果-${taskId}` })] });
    const heading = (lng, taskId) => agentT(lng, 'delegation.noticeHeading', { taskId });
    for (const lng of ['ja', 'en']) {
      const next = agentT(lng, 'delegation.noticeLimitNext');
      const only = buildCompletionNotice(lng, [limited('ply-task-aaaa')], deps);
      t.ok(`${lng}: 上限だけの回: 見出し・題名・状態・エラー・上限の行・回復後に使える操作の説明が全部ある`, only.startsWith(heading(lng, 'ply-task-aaaa'))
        && only.includes('題名-ply-task-aaaa') && only.includes('failed') && only.includes('rate limited by provider')
        && only.includes(agentT(lng, 'delegation.noticeLimit', { time: '@@' }).split('@@')[0]) && only.includes('pleiad_task_send') && !only.includes('pleiad_delegate') && only.includes(next), only);
      t.ok(`${lng}: 上限の行だけの 1 行にならない（複数行・見出しより後に上限の行）`, only.split('\n').length > 4 && only.indexOf(next) > only.indexOf(heading(lng, 'ply-task-aaaa')), only);
      const unknown = buildCompletionNotice(lng, [limited('ply-task-bbbb', { limit: { resetsAt: null } })], deps);
      t.ok(`${lng}: 枠が戻る時刻が分からなくても全文（見出し・分からない旨・回復後に使える操作の説明）`, unknown.startsWith(heading(lng, 'ply-task-bbbb'))
        && unknown.includes(agentT(lng, 'delegation.noticeLimitUnknown')) && unknown.includes(next), unknown);
      const mixed = buildCompletionNotice(lng, [limited('ply-task-cccc'), normal('ply-task-dddd')], deps);
      t.ok(`${lng}: 上限と普通が混ざった回: どちらも全文（taskId の節・題名・結果）で、上限の回復後に使える操作の説明は上限の子の節にだけある`,
        mixed.includes('--- ply-task-cccc ---') && mixed.includes('--- ply-task-dddd ---') && mixed.includes('題名-ply-task-cccc') && mixed.includes('題名-ply-task-dddd')
        && mixed.includes('結果-ply-task-dddd') && mixed.includes('rate limited by provider') && count(mixed, next) === 1
        && mixed.indexOf(next) > mixed.indexOf('--- ply-task-cccc ---')
        && mixed.startsWith(agentT(lng, 'delegation.noticeBatch', { count: 2, sections: '' }).split('\n')[0]), mixed);
      const plain = buildCompletionNotice(lng, [normal('ply-task-eeee')], deps);
      t.ok(`${lng}: 普通だけの回: 今までどおりの全文で、上限の文は出ない`, plain.startsWith(heading(lng, 'ply-task-eeee')) && plain.includes('結果-ply-task-eeee')
        && !plain.includes(next) && !plain.includes(agentT(lng, 'delegation.noticeLimitUnknown')), plain);
      // 出口の決まり: taskId を持たない文は見出しを足して返し、持つ文はそのまま返す
      const bare = withNoticeHeading(lng, 'ひとこと', ['ply-task-ffff']);
      t.ok(`${lng}: 出口の決まり: taskId の無い文には見出しを足し、あれば足さない`, bare === `${heading(lng, 'ply-task-ffff')}\nひとこと`
        && withNoticeHeading(lng, `x ply-task-ffff y`, ['ply-task-ffff']) === 'x ply-task-ffff y', bare);
    }
  }
}
