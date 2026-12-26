// 無人の実行の問題報告（notifications.report）: 種類付きで受信箱に載る・同じ問題はまとまって回数が増える・ルーティンの実行中の報告はその実行のスレッドに結ぶ・
// ルーティンの会話の指示にだけ 1 行入る（日本語・英語・毎回同じ文）・受信箱の行の文と飛び先。LLM もネットワークも使わない。
// 実行から実行の記録を引く runOf は tests/unit/routines-schedule.mjs。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createNotifications, REPORT_CATEGORIES } from '../../core/notifications.mjs';
import { notificationOps } from '../../core/ops/notifications.mjs';
import { narrowNotifications } from '../../core/ops/workspace-scope.mjs';
import { botInstructions } from '../../core/bots/sessions.mjs';
import { describeNotification, notificationTarget } from '../../web/notification-inbox.mjs';
import { lang as webLang, t as tr, setLanguage } from '../../web/i18n.mjs';

export const name = 'notification-report';
export const title = '無人の実行の問題報告: 種類付きで受信箱に載る・同じ問題はまとまる・ルーティンの実行に結ぶ・ルーティンの指示にだけ 1 行・受信箱の文と飛び先（日本語・英語）';

export default async function (t) {
  const previousLanguage = webLang;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'notification-report-'));
  let clock = new Date(2026, 11, 16, 9, 0, 0).getTime();
  const inbox = createNotifications({ dataDir: dir, now: () => clock });
  try {
    // ---- 載る・まとまる
    const a = inbox.report({ category: 'auth', summary: 'gh の認証が切れている', scope: 'run_1', sessionId: 's1' });
    t.ok('報告は kind: report・種類（problem）・一言（title）・回数 1 の未読の行になる', a.kind === 'report' && a.problem === 'auth' && a.title === 'gh の認証が切れている' && a.count === 1 && a.unread === true && inbox.counts().unread === 1, JSON.stringify(a));
    clock += 1000;
    const again = inbox.report({ category: 'auth', summary: ' gh の認証が　切れている ', scope: 'run_1', sessionId: 's1' });
    t.ok('同じ実行・同じ種類・同じ文（空白の違いは無視）は 1 行にまとまり、回数だけ増える', again.id === a.id && again.count === 2 && inbox.list().items.length === 1, JSON.stringify(again));
    inbox.report({ category: 'env', summary: 'gh の認証が切れている', scope: 'run_1' });
    inbox.report({ category: 'auth', summary: 'gh の認証が切れている', scope: 'run_2' });
    inbox.report({ category: 'auth', summary: 'npm のトークンが無い', scope: 'run_1' });
    t.ok('種類・実行・文のどれかが違えば別の行', inbox.list().items.length === 4);
    t.ok('決まりの外の種類は other に落ちる', inbox.report({ category: 'weird', summary: 'x' }).problem === 'other' && REPORT_CATEGORIES.join() === 'auth,env,tool,permission,other');
    t.ok('一言が空なら投げる', (() => { try { inbox.report({ category: 'tool', summary: '  ' }); return false; } catch { return true; } })());
    t.ok('120 字までに切る', [...inbox.report({ category: 'tool', summary: 'あ'.repeat(300) }).title].length === 120);

    // ---- ルーティンの実行に結ぶ
    const linked = inbox.report({ category: 'tool', summary: 'ブラウザーが開かない', scope: 'run_9', sessionId: 's9', channelId: 'c1', threadId: 'p1', routineId: 'r_1', runId: 'run_9' });
    t.ok('実行から出た報告は、その実行（ルーティン・runId）と根の投稿のスレッドを指す', linked.routineId === 'r_1' && linked.runId === 'run_9' && linked.target.channelId === 'c1' && linked.target.threadId === 'p1', JSON.stringify(linked));
    t.ok('再読み込みしても残る（routineId・runId・problem・count）', (() => { const row = inbox.list().items.find((x) => x.id === linked.id); return row.problem === 'tool' && row.routineId === 'r_1' && row.runId === 'run_9' && row.count === 1; })());

    // ---- op
    const op = notificationOps.find((o) => o.id === 'notifications.report');
    t.ok('op は書く操作で、画面には出さず AI・CLI から呼べる（道具は増やさない）', op.risk === 'write' && op.surfaces.ui === false && op.surfaces.mcp === 'catalog' && op.surfaces.cli.path.join(' ') === 'notifications report');
    const ctxFor = (by, sessionId, run) => ({ notifications: narrowNotifications(inbox, async row => row.target?.sessionId === sessionId), principal: { by }, actor: { sessionId }, routines: { runOf: (id) => (id === 's-run' ? run : null) } });
    const run = { routineId: 'r_2', runId: 'run_42', channelId: 'c2', postId: 'p2' };
    const first = await op.handler(ctxFor('agent', 's-run', run), { category: 'permission', summary: 'push が拒否された' });
    const second = await op.handler(ctxFor('agent', 's-run', run), { category: 'permission', summary: 'push が拒否された' });
    t.ok('ルーティンの実行中の AI の報告は、その実行に結ばれ、繰り返しは回数が増える', first.merged === false && second.merged === true && second.count === 2 && second.id === first.id
      && (() => { const row = inbox.list().items.find((x) => x.id === first.id); return row.routineId === 'r_2' && row.runId === 'run_42' && row.target.channelId === 'c2' && row.target.threadId === 'p2' && row.target.sessionId === 's-run'; })());
    const plain = await op.handler(ctxFor('agent', 's-chat', null), { category: 'env', summary: '.env が無い' });
    t.ok('実行の会話でない AI の報告は、会話だけを指す（実行には結ばない）', (() => { const row = inbox.list().items.find((x) => x.id === plain.id); return row.target.sessionId === 's-chat' && !row.routineId && !row.target.channelId; })());
    const human = await op.handler(ctxFor('human', 's-run', run), { category: 'other', summary: '人が試した' });
    t.ok('人の呼び出しは会話にも実行にも結ばない（host の行）', (() => { const row = inbox.list().items.find((x) => x.id === human.id); return !row.routineId && !row.target.sessionId; })());
    t.ok('入力の検査: 種類は決まりの中だけ・一言は 1〜500 字', !op.input.safeParse({ category: 'x', summary: 'a' }).success && !op.input.safeParse({ category: 'auth', summary: '' }).success && op.input.safeParse({ category: 'auth', summary: 'a' }).success);

    // ---- 指示の 1 行（ルーティンの会話だけ）
    const owl = { id: 'b_owl', name: 'Owl', icon: '🦉', persona: '朝型' };
    const thread = { kind: 'thread', botId: 'b_owl', threadId: 't1' };
    const routine = { kind: 'routine', botId: 'b_owl', threadId: 't1', routineId: 'r_1' };
    for (const lang of ['ja', 'en']) {
      const normal = botInstructions(owl, lang, { session: thread });
      const unattended = botInstructions(owl, lang, { session: routine });
      const added = unattended.split('\n\n').filter((p) => !normal.split('\n\n').includes(p));
      t.ok(`${lang}: ルーティンの会話の指示にだけ報告の手段の段が 1 つ増える（ほかの会話・bot なしには入らない）`,
        added.length === 1 && added[0].includes('notifications.report') && !normal.includes('notifications.report') && !botInstructions({ plain: true }, lang).includes('notifications.report') && !added[0].includes('\n'), added.join('|'));
      t.ok(`${lang}: 毎ターン同じ文（揺れない）で、強調語を使わない`, unattended === botInstructions({ ...owl }, lang, { session: { ...routine } }) && !/必ず|絶対|重要|MUST|ALWAYS|NEVER|IMPORTANT/.test(added[0]));
      t.ok(`${lang}: 種類の名前が全部載る`, REPORT_CATEGORIES.every((c) => added[0].includes(c)));
    }

    // ---- 受信箱の行の文と飛び先
    for (const lang of ['ja', 'en']) {
      await setLanguage(lang);
      const row = { ...linked, count: 1 };
      const once = describeNotification(row, tr);
      const many = describeNotification({ ...row, count: 3 }, tr);
      t.ok(`${lang}: 行の文は「種類: 一言」・繰り返しは回数つき・記号は report`, once.icon === 'report' && once.line.includes('ブラウザーが開かない') && !once.line.includes('inbox.') && many.line.includes('3') && many.line !== once.line
        && REPORT_CATEGORIES.every((c) => !tr(`inbox.report.${c}`).startsWith('inbox.')), `${once.line} / ${many.line}`);
    }
    t.ok('押すと、実行のスレッド（チャンネル・根の投稿）を開く。会話の指定は外す', (() => { const to = notificationTarget(linked); return to.channelId === 'c1' && to.threadId === 'p1' && !to.sessionId; })());
    t.ok('実行に結ばない報告は会話を開く', notificationTarget(inbox.list().items.find((x) => x.id === plain.id)).sessionId === 's-chat');
  } finally {
    await setLanguage(previousLanguage);
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
