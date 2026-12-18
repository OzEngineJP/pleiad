// スレッドの状態の組（core/channels/thread-statuses.mjs・web/channels/thread-statuses.mjs と service.mjs の読み替え）。
// 前の版のフォルダー（threadFolders）・アーカイブ・スレッドの状態の名前（status）を、読み込みのときに新しい形へ読み替え、何も失わないことを確かめる。
// 組はチャンネルごと。前の版のワークスペースに 1 組の組は、そのチャンネルで直すまで見せ、書き換えずに残すことも確かめる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createChannelService } from '../../core/channels/service.mjs';
import { applyStatusAction, planStatusMigration } from '../../core/channels/thread-statuses.mjs';
import { isReservedStatusName, restoreTargetOf, statusIdOf } from '../../web/channels/thread-statuses.mjs';

export const name = 'channels-thread-statuses';
export const title = 'スレッドの状態の組: チャンネルごとの組・前の版のフォルダー・アーカイブの読み替えと組の操作';

const HUMAN = { kind: 'human' };
const BOT = { kind: 'bot', botId: 'b_owl' };
const throwsInvalid = (fn) => { try { fn(); return false; } catch (e) { return Boolean(e?.invalidDetail); } };

export default async function (t) {
  // ---- 共有の決まり（純粋）
  t.ok('固定の名前は大文字小文字・前後の空白を区別せずに当てる', isReservedStatusName(' アーカイブ ') && isReservedStatusName('Archive') && isReservedStatusName('状態なし') && !isReservedStatusName('アーカイブ待ち'));
  const set = [{ id: 's1', name: '進行中' }, { id: 's2', name: 'レビュー' }];
  t.ok('組に無い id は状態なしとして読む', statusIdOf({ statusId: 's9' }, set) === '' && statusIdOf({ statusId: 's1' }, set) === 's1' && statusIdOf({ statusId: 'archive' }, set) === 'archive');
  t.ok('戻り先は組にある前の状態だけ', restoreTargetOf({ statusId: 'archive', prevStatusId: 's2' }, set) === 's2' && restoreTargetOf({ statusId: 'archive', prevStatusId: 'gone' }, set) === '');

  // ---- 組の操作（純粋）
  let s = applyStatusAction([], 'createStatus', { name: '  進行  中 ' }).set;
  t.ok('作ると空白を詰めた名前で末尾に足す', s.length === 1 && s[0].name === '進行 中' && typeof s[0].id === 'string');
  s = applyStatusAction(s, 'createStatus', { name: '先頭', beforeId: s[0].id }).set;
  t.ok('beforeId の前に足す', s.map((x) => x.name).join() === '先頭,進行 中');
  t.ok('同じ名前・固定の名前・空・61 字は断る', throwsInvalid(() => applyStatusAction(s, 'createStatus', { name: '先頭' }))
    && throwsInvalid(() => applyStatusAction(s, 'createStatus', { name: 'アーカイブ' }))
    && throwsInvalid(() => applyStatusAction(s, 'createStatus', { name: '  ' }))
    && throwsInvalid(() => applyStatusAction(s, 'createStatus', { name: 'あ'.repeat(61) })));
  t.ok('100 個を超えて作れない', throwsInvalid(() => applyStatusAction(Array.from({ length: 100 }, (_, i) => ({ id: `x${i}`, name: `n${i}` })), 'createStatus', { name: 'over' })));
  const moved = applyStatusAction(s, 'moveStatus', { statusId: s[0].id, beforeId: null }).set;
  t.ok('null で末尾へ並べ替える', moved.map((x) => x.name).join() === '進行 中,先頭');
  const del = applyStatusAction(moved, 'deleteStatus', { statusId: moved[0].id });
  const back = applyStatusAction(del.set, 'restoreStatus', del.removed).set;
  t.ok('消したものを同じ id・同じ位置へ戻せる', del.set.length === 1 && back.map((x) => x.id).join() === moved.map((x) => x.id).join());
  t.ok('同じ id がまだある・アーカイブの id は戻せない', throwsInvalid(() => applyStatusAction(back, 'restoreStatus', del.removed))
    && throwsInvalid(() => applyStatusAction([], 'restoreStatus', { status: { id: 'archive', name: 'x' }, index: 0 })));

  // ---- 読み替えの計画（純粋）。組はチャンネルごと。前の版のワークスペースの組（'' の鍵）が見えているチャンネルは、そこから同じ id で始める
  const legacyPersonal = [{ id: 's_old', name: 'あとで' }];
  const legacySets = { '': legacyPersonal };
  const plan = planStatusMigration({
    channels: [
      { id: 'c_b', name: 'beta', createdAt: 2, threadFolders: { folders: [{ id: 'f_b1', name: 'レビュー' }, { id: 'f_b2', name: 'アーカイブ' }],
        groups: { root: ['t_b0'], f_b1: ['t_b1'], f_b2: ['t_b2'], archive: ['t_b3', 't_b1'] }, restore: { t_b3: { folderId: 'f_b1' } } } },
      { id: 'c_a', name: 'alpha', createdAt: 1, threadFolders: { folders: [{ id: 'f_a1', name: ' レビュー ' }, { id: 'f_a2', name: '進行中' }, { id: 'f_a9', name: 'レビュー' }],
        groups: { root: [], f_a1: ['t_a1'], f_a2: [], archive: ['t_a3'] }, restore: { t_a3: { folderId: 'gone' } } } },
      { id: 'c_t', name: 'team', createdAt: 3, workspaceId: 'w_team', threadFolders: { folders: [{ id: 'f_a1', name: 'レビュー' }], groups: { f_a1: ['t_t1'] } } },
      { id: 'c_z', name: 'zeta', createdAt: 4 },
    ],
    states: [
      { channelId: 'c_a', threadId: 't_a4', status: 'あとで' },
      { channelId: 'c_a', threadId: 't_a1', status: 'あとで' },
      { channelId: 'c_b', threadId: 't_b5', status: 'あとで', statusId: 'already' },
    ],
    sets: legacySets,
    seedOf: (c) => legacySets[c.id] ?? legacySets[c.workspaceId ?? ''] ?? [],
  });
  const alpha = plan.sets.c_a ?? [];
  const beta = plan.sets.c_b ?? [];
  const patchOf = (threadId) => plan.patches.find((p) => p.threadId === threadId);
  t.ok('フォルダーはそのチャンネルの組の状態になる（同じチャンネルの同じ名前は 1 つにまとめ、ほかのチャンネルとは混ぜない）',
    alpha.map((x) => x.name).join() === 'あとで,レビュー,進行中' && beta.map((x) => x.name).join() === 'あとで,レビュー,アーカイブ（フォルダー）'
    && alpha[1].id === 'f_a1' && beta[1].id === 'f_b1', JSON.stringify(plan.sets));
  t.ok('チャンネルの組は、今見えている前の版のワークスペースの組から同じ id で始める。前の版の組は変えない',
    alpha[0].id === 's_old' && beta[0].id === 's_old' && JSON.stringify(plan.sets['']) === JSON.stringify(legacyPersonal) && JSON.stringify(legacySets['']) === JSON.stringify(legacyPersonal));
  t.ok('別のワークスペースのチャンネルも自分の組（id がほかの組とぶつかれば新しい id）', plan.sets.c_t?.length === 1 && plan.sets.c_t[0].name === 'レビュー' && plan.sets.c_t[0].id !== 'f_a1'
    && patchOf('t_t1').statusId === plan.sets.c_t[0].id && !('w_team' in plan.sets));
  t.ok('読み替えるものの無いチャンネルには組を作らない', !('c_z' in plan.sets));
  t.ok('フォルダーのスレッドはそのチャンネルの状態へ。直下は状態なしのまま', patchOf('t_a1').statusId === 'f_a1' && patchOf('t_b1').statusId === 'f_b1' && !patchOf('t_b0'));
  t.ok('固定の名前のフォルダーは名前を添えて残す', patchOf('t_b2').statusId === beta.find((x) => x.name === 'アーカイブ（フォルダー）')?.id);
  t.ok('アーカイブは archive へ。戻り先のフォルダーが分かれば覚える', patchOf('t_b3').statusId === 'archive' && patchOf('t_b3').prevStatusId === 'f_b1'
    && patchOf('t_a3').statusId === 'archive' && !('prevStatusId' in patchOf('t_a3')));
  t.ok('前の版の画面と同じく、先に載った器（フォルダー）が勝つ', patchOf('t_b1').statusId === 'f_b1');
  t.ok('フォルダーの無いスレッドの状態の名前は、そのチャンネルに見えている同じ名前の状態になる。フォルダーの方が強い',
    patchOf('t_a4').statusId === 's_old' && patchOf('t_a1').statusId === 'f_a1');
  t.ok('新しい欄を持つスレッドは書き換えない', !patchOf('t_b5'));

  // ---- 本物の保存で: 前の版の index.json とスレッドの状態の名前を、起動の読み込みで読み替える
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'channels-thread-statuses-'));
  const dir = path.join(tmp, 'channels');
  let clock = 1_000;
  try {
    const first = createChannelService({ dir, now: () => ++clock, listBots: () => [] });
    await first.start();
    const a = (await first.create({ name: 'alpha' }, HUMAN)).id;
    const post = async (text, threadId = null, author = HUMAN) => (await first.post({ channelId: a, threadId, text }, author)).id;
    const roots = [];
    for (let i = 0; i < 4; i++) roots.push(await post(`根 ${i}`));
    for (const r of roots) await post('返信', r, BOT);
    // 前の版の状態の名前（会話と同じ状態のグループ）
    await first.threads.update(a, roots[3], { status: 'あとで' });
    await first.close();

    // 前の版の形に戻す: 読み替えの印と組（index.json の外のファイル）を外し、フォルダーとアーカイブを書く
    const file = path.join(dir, 'index.json');
    const statusFile = path.join(dir, 'thread-statuses.json');
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    await fs.rm(statusFile, { force: true });
    const legacy = { folders: [{ id: 'f_doing', name: '作業中' }], groups: { root: [roots[0]], f_doing: [roots[1]], archive: [roots[2]] }, restore: { [roots[2]]: { folderId: 'f_doing' } } };
    raw.channels = raw.channels.map((c) => (c.id === a ? { ...c, threadFolders: legacy } : c));
    await fs.writeFile(file, JSON.stringify(raw));

    // 1 件目の読み替えの書き込みを失敗させる: 組は書くが印は書かず、次の起動でやり直す
    let failOnce = true;
    const flaky = createChannelService({
      dir, now: () => ++clock, listBots: () => [],
      wrapThreadStoreForTest: (s) => {
        const update = s.update;
        s.update = (...args) => {
          if (failOnce && args[2]?.statusId !== undefined) { failOnce = false; return Promise.reject(new Error('disk full (test)')); }
          return update(...args);
        };
        return s;
      },
    });
    const quiet = console.error;
    console.error = () => {};
    try { await flaky.start(); } finally { console.error = quiet; }
    const half = JSON.parse(await fs.readFile(statusFile, 'utf8'));
    const halfIndex = JSON.parse(await fs.readFile(file, 'utf8'));
    t.ok('1 件でも書けなければ印を書かない（組は書く）。読み替えの材料は残す', !failOnce && half.threadStatusVersion === 0
      && half.threadStatuses[a]?.map((x) => x.name).join() === '作業中,あとで' && !('' in half.threadStatuses)
      && Boolean(halfIndex.channels.find((c) => c.id === a).threadFolders), JSON.stringify(half));
    await flaky.close();

    const second = createChannelService({ dir, now: () => ++clock, listBots: () => [] });
    await second.start();
    const channel = await second.get({ channelId: a });
    const rows = new Map((await second.threadIndex({ channelId: a, perChannel: 50 })).threads.map((r) => [r.threadId, r]));
    const later = channel.threadStatuses.find((x) => x.name === 'あとで');
    t.ok('起動で組ができる（フォルダー・状態の名前から）', channel.threadStatuses.map((x) => x.name).join() === '作業中,あとで', JSON.stringify(channel.threadStatuses));
    t.ok('スレッドは前と同じ場所に読み替わる', !rows.get(roots[0]).statusId && rows.get(roots[1]).statusId === 'f_doing'
      && rows.get(roots[2]).statusId === 'archive' && rows.get(roots[2]).restoreTo === 'f_doing' && rows.get(roots[3]).statusId === later?.id);
    t.ok('アーカイブは流れに出ない', !(await second.read({ channelId: a, channelFeed: true })).posts.some((p) => p.id === roots[2]));
    const saved = JSON.parse(await fs.readFile(file, 'utf8'));
    t.ok('読み替えに使った前の版のフォルダーは消える・印は index.json の外に書く',
      JSON.parse(await fs.readFile(statusFile, 'utf8')).threadStatusVersion === 1 && !('threadStatusVersion' in saved) && !('threadStatuses' in saved)
      && !('threadFolders' in saved.channels.find((c) => c.id === a)));
    // 印があれば 2 回目は読み替えない（その後に人が動かしたものを戻さない）
    await second.organizeThreads({ channelId: a, action: 'moveThread', threadId: roots[1], statusId: '' });
    await second.close();
    const third = createChannelService({ dir, now: () => ++clock, listBots: () => [] });
    await third.start();
    const again = (await third.threadIndex({ channelId: a, perChannel: 50 })).threads.find((r) => r.threadId === roots[1]);
    t.ok('読み替えは 1 回だけ（人が動かした状態を戻さない）', !again.statusId);
    await third.close();

    // 印は付いているのに前の版の欄だけ残ったデータ（すでに新しい版へ進んだ利用者）も、起動の読み込みで片付ける
    const marked = JSON.parse(await fs.readFile(file, 'utf8'));
    marked.channels = marked.channels.map((c) => (c.id === a ? { ...c, threadFolders: legacy } : c));
    await fs.writeFile(file, JSON.stringify(marked));
    const cleanup = createChannelService({ dir, now: () => ++clock, listBots: () => [] });
    await cleanup.start();
    const cleaned = JSON.parse(await fs.readFile(file, 'utf8'));
    t.ok('印が付いた後に残っている前の版のフォルダーは消える', !('threadFolders' in cleaned.channels.find((c) => c.id === a))
      && JSON.parse(await fs.readFile(statusFile, 'utf8')).threadStatusVersion === 1);
    const keptAfterCleanup = (await cleanup.threadIndex({ channelId: a, perChannel: 50 })).threads.find((r) => r.threadId === roots[1]);
    t.ok('残ったフォルダーの片付けは、読み替え済みの状態を動かさない', !keptAfterCleanup.statusId);
    await cleanup.close();

    // 前の版が index.json を書き直す（{ version, channels, reads } だけを残す 41672c0d2 の形）。組・印・スレッドの状態は消えない
    const before = JSON.parse(await fs.readFile(file, 'utf8'));
    await fs.writeFile(file, JSON.stringify({ version: before.version, channels: before.channels, reads: before.reads }, null, 2));
    const fourth = createChannelService({ dir, now: () => ++clock, listBots: () => [] });
    await fourth.start();
    const kept = await fourth.get({ channelId: a });
    const keptRows = new Map((await fourth.threadIndex({ channelId: a, perChannel: 50 })).threads.map((r) => [r.threadId, r]));
    t.ok('前の版が index.json を書き直しても、状態の組は残る', kept.threadStatuses.map((x) => x.name).join() === '作業中,あとで', JSON.stringify(kept.threadStatuses));
    t.ok('前の版が index.json を書き直しても、各スレッドの状態は残る', !keptRows.get(roots[1]).statusId && keptRows.get(roots[2]).statusId === 'archive'
      && keptRows.get(roots[3]).statusId === later?.id);
    await fourth.close();
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }

  // ---- 状態の組はチャンネルごと。前の版のワークスペースに 1 組の組は、そのチャンネルで直すまでそのまま見せる（移し替えない）
  const tmp2 = await fs.mkdtemp(path.join(os.tmpdir(), 'channels-thread-statuses-own-'));
  const dir2 = path.join(tmp2, 'channels');
  const statusFile2 = path.join(dir2, 'thread-statuses.json');
  const events = [];
  const open = async () => {
    const s = createChannelService({ dir: dir2, now: () => ++clock, emit: (e) => events.push(e), listBots: () => [] });
    await s.start();
    return s;
  };
  try {
    let svc = await open();
    const p = (await svc.create({ name: 'pleiad-dev' }, HUMAN)).id;
    const d = (await svc.create({ name: 'design' }, HUMAN)).id;
    const madeFile = JSON.parse(await fs.readFile(statusFile2, 'utf8'));
    t.ok('新しいチャンネルは空の組（状態なしとアーカイブだけ）から始まる', (await svc.get({ channelId: p })).threadStatuses.length === 0
      && Array.isArray(madeFile.threadStatuses[p]) && madeFile.threadStatuses[p].length === 0, JSON.stringify(madeFile));
    const rootIn = async (channelId, text) => {
      const id = (await svc.post({ channelId, text }, HUMAN)).id;
      await svc.post({ channelId, threadId: id, text: '返信' }, BOT);
      return id;
    };
    const pr = await rootIn(p, 'p の根');
    const dr = await rootIn(d, 'd の根');
    const dr2 = await rootIn(d, 'd の根 2');
    await svc.close();

    // 前の版の形: チャンネルの組は無く、ワークスペースに 1 組（個人のワークスペースは ''）
    const legacySet = [{ id: 's_rev', name: 'レビュー' }, { id: 's_wait', name: '保留', icon: '⏸' }];
    await fs.writeFile(statusFile2, JSON.stringify({ version: 1, threadStatuses: { '': legacySet }, threadStatusVersion: 1 }));
    svc = await open();
    const setText = async (channelId) => (await svc.get({ channelId })).threadStatuses.map((s) => [s.id, s.name, s.icon ?? ''].join(':')).join();
    const legacyText = 's_rev:レビュー:,s_wait:保留:⏸';
    t.ok('チャンネルの組が無ければ、前の版のワークスペースの組をそのまま見せる', await setText(p) === legacyText && await setText(d) === legacyText);
    await svc.setThreadStatus({ channelId: p, threadId: pr, statusId: 's_rev' }, HUMAN);
    await svc.setThreadStatus({ channelId: d, threadId: dr, statusId: 's_rev' }, HUMAN);
    await svc.setThreadStatus({ channelId: d, threadId: dr2, statusId: 's_wait' }, HUMAN);

    events.length = 0;
    await svc.organizeThreads({ channelId: d, action: 'setStatusIcon', statusId: 's_wait', icon: '🧊' });
    t.ok('あるチャンネルで直すと、そのチャンネルの組だけが変わる（今見えている組を同じ id で写す）',
      await setText(d) === 's_rev:レビュー:,s_wait:保留:🧊' && await setText(p) === legacyText);
    const edited = JSON.parse(await fs.readFile(statusFile2, 'utf8'));
    t.ok('前の版のワークスペースの組は書き換えずに残す（古い版に戻しても今までの列が出る）',
      JSON.stringify(edited.threadStatuses['']) === JSON.stringify(legacySet) && !(p in edited.threadStatuses) && edited.threadStatuses[d]?.length === 2, JSON.stringify(edited));
    t.ok('配り直すのは直したチャンネルだけ', events.filter((e) => e.type === 'channelsChanged').map((e) => e.channel?.id).join() === d);

    const statusOf = async (channelId, threadId) => (await svc.threadIndex({ channelId, perChannel: 50 })).threads.find((r) => r.threadId === threadId)?.statusId;
    const del = await svc.organizeThreads({ channelId: d, action: 'deleteStatus', statusId: 's_rev' });
    t.ok('消すと、そのチャンネルのスレッドだけが状態なしになる（ほかのチャンネルの組とスレッドはそのまま）',
      !await statusOf(d, dr) && await statusOf(d, dr2) === 's_wait' && await statusOf(p, pr) === 's_rev' && await setText(p) === legacyText
      && del.changed.removed.threads.map((x) => `${x.channelId}/${x.threadId}`).join() === `${d}/${dr}`);
    // 元に戻す: ほかのチャンネルのスレッドを渡されても触らない
    await svc.setThreadStatus({ channelId: p, threadId: pr, statusId: 'none' }, HUMAN);
    await svc.organizeThreads({ channelId: d, action: 'restoreStatus', ...del.changed.removed, threads: [...del.changed.removed.threads, { channelId: p, threadId: pr }] });
    t.ok('元に戻すと、そのチャンネルのスレッドだけが戻る', await statusOf(d, dr) === 's_rev' && !await statusOf(p, pr) && await setText(d) === 's_rev:レビュー:,s_wait:保留:🧊');

    const made = await svc.setThreadStatus({ channelId: p, threadId: pr, status: '確認待ち' }, BOT);
    t.ok('名前で付けて新しく作る状態も、そのチャンネルの組だけに入る（前の組の続きに足す）',
      await setText(p) === `${legacyText},${made.statusId}:確認待ち:` && !(await setText(d)).includes('確認待ち') && await statusOf(p, pr) === made.statusId);

    await svc.archive({ channelId: d, on: true }, HUMAN);
    await svc.deleteChannel({ channelId: d }, HUMAN);
    const gone = JSON.parse(await fs.readFile(statusFile2, 'utf8'));
    t.ok('チャンネルを消すと、その組も消える（ほかのチャンネルの組と前の版の組は残す）',
      !(d in gone.threadStatuses) && gone.threadStatuses[p]?.length === 3 && JSON.stringify(gone.threadStatuses['']) === JSON.stringify(legacySet), JSON.stringify(gone));
    await svc.close();
  } finally {
    await fs.rm(tmp2, { recursive: true, force: true }).catch(() => {});
  }
}
