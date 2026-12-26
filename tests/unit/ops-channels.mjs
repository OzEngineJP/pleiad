// channels.* の操作（core/ops/channels.mjs）: 主体から発言者を決める・自分の投稿だけ直せる・危険度と口（ui / mcp / cli）・modeGate・辞書の文の失敗。
// サーバーを立てずに、本物のチャンネルのサービス（一時ディレクトリ）と偽の botOfSession で registry.invoke を通す。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { registry } from '../../core/ops/index.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { memoryPlaces } from '../lib/places.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

export const name = 'ops-channels';
export const title = '操作の一覧（チャンネル）: 発言者を主体から決める・自分の投稿だけ・modeGate・口と危険度・失敗の文。サーバー越しの出来事と CLI';
const BIN = path.join(ROOT, 'bin', 'pleiad.mjs');

const HUMAN = { by: 'human', via: 'ui', local: true };
const agent = (sessionId, via = 'mcp') => ({ by: 'agent', via, ...(sessionId ? { sessionId } : {}) });
const IDS = ['list', 'get', 'read', 'search', 'create', 'update', 'archive', 'post', 'edit', 'delete', 'react', 'markRead', 'stopThread', 'wake', 'threads', 'setThreadStatus', 'setThreadTitle', 'schedulePost'].map((v) => `channels.${v}`);

export default async function (t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ops-channels-'));
  try {
    // ---- 定義
    t.ok('操作はスレッドの整理と次の行動の提案とチャンネルの削除と人の一覧と DM を含めて 31 個', IDS.every((id) => registry.get(id))
      && registry.get('channels.direct').surfaces.mcp === false && registry.ops.filter((o) => o.id.startsWith('channels.')).length === 31 && !registry.get('channels.threadBudget'));
    const deletion = registry.get('channels.deleteChannel');
    t.ok('完全な削除は guarded で画面からだけ使える', deletion.risk === 'guarded'
      && deletion.surfaces.ui && !deletion.surfaces.mcp && !deletion.surfaces.cli);
    const nextActions = registry.get('channels.nextActions');
    t.ok('次の行動の候補は画面から確認・採用する', nextActions.risk === 'write'
      && nextActions.surfaces.ui && !nextActions.surfaces.mcp && !nextActions.surfaces.cli);
    const organize = registry.get('channels.organizeThreads');
    t.ok('スレッドの整理は画面からだけ書き込める', organize.risk === 'write'
      && organize.surfaces.ui && !organize.surfaces.mcp && !organize.surfaces.cli);
    t.ok('送信待ち pending（読む）・withdrawPending（書く）は画面の道具だけ', registry.get('channels.pending').risk === 'read' && registry.get('channels.withdrawPending').risk === 'write'
      && [registry.get('channels.pending'), registry.get('channels.withdrawPending')].every((o) => o.surfaces.mcp === false && !o.surfaces.cli));
    t.ok('送り直し resend は書き込みで、画面の道具だけ（MCP・CLI に出さない。人だけ）', registry.get('channels.resend').risk === 'write' && registry.get('channels.resend').surfaces.mcp === false && !registry.get('channels.resend').surfaces.cli);
    t.ok('失敗したターンのやり直し retry は書き込みで、画面の道具だけ（MCP・CLI に出さない。人だけ）', registry.get('channels.retry').risk === 'write' && registry.get('channels.retry').surfaces.ui === true
      && registry.get('channels.retry').surfaces.mcp === false && !registry.get('channels.retry').surfaces.cli);
    t.ok('分岐 branchThread は書き込みで、画面の道具だけ（MCP・CLI に出さない。人だけ）', registry.get('channels.branchThread').risk === 'write' && registry.get('channels.branchThread').surfaces.mcp === false && !registry.get('channels.branchThread').surfaces.cli);
    t.ok('原文 deliveries は読み取りで、画面の道具だけ（MCP・CLI に出さない。人だけ）', registry.get('channels.deliveries').risk === 'read' && registry.get('channels.deliveries').surfaces.ui === true
      && registry.get('channels.deliveries').surfaces.mcp === false && !registry.get('channels.deliveries').surfaces.cli);
    const place = registry.get('channels.setThreadPlace');
    t.ok('入力欄の作業場所 setThreadPlace は書き込みで、画面の道具だけ（MCP・CLI に出さない。人だけ）', place.risk === 'write' && place.riskReason.length > 20
      && place.surfaces.ui === true && place.surfaces.mcp === false && !place.surfaces.cli);
    const risk = (id) => registry.get(id).risk;
    t.ok('危険度: 読む 6 つは read・書く 12 は write・wake は guarded（human-only はない。つ以外は AI も使える）', ['list', 'get', 'read', 'search', 'wakePreview', 'threads'].every((v) => risk(`channels.${v}`) === 'read')
      && ['create', 'update', 'archive', 'post', 'edit', 'delete', 'react', 'markRead', 'stopThread', 'setThreadStatus', 'setThreadTitle'].every((v) => risk(`channels.${v}`) === 'write') && risk('channels.wake') === 'guarded' && risk('channels.schedulePost') === 'guarded');
    t.ok('modeGate: false は post・react・stopThread だけ（読み取り・計画の bot も返事・リアクション・停止はできる）', IDS.filter((id) => registry.get(id).modeGate === false).join() === 'channels.post,channels.react,channels.stopThread');
    t.ok('口: どれも画面から。MCP は catalog（直のツールは足さない。返信の予定 schedulePost は AI に作らせないので MCP に出さない）。CLI は全部（markRead も AI・CLI に出す）',
      IDS.every((id) => registry.get(id).surfaces.ui === true && registry.get(id).surfaces.mcp === (id === 'channels.schedulePost' ? false : 'catalog') && registry.get(id).surfaces.cli));
    t.ok('write の理由（riskReason）を持つ', IDS.filter((id) => risk(id) === 'write').every((id) => registry.get(id).riskReason.length > 20));
    t.ok('CLI のコマンド: channels list / get / read / search / create / update / archive / post / edit / delete / react / mark-read 相当（位置引数は post が channelId と text）', registry.get('channels.post').surfaces.cli.positional.join() === 'channelId,text'
      && registry.get('channels.get').surfaces.cli.path.join(' ') === 'channels get');
    const people = registry.get('channels.people');
    t.ok('チャンネルの人の一覧（組織の名簿の名前）は画面からだけ読める。AI の口（MCP・CLI）には出さない', people?.risk === 'read' && people.surfaces.ui === true && people.surfaces.mcp === false && people.surfaces.cli === false);
    const aiSees = registry.describe({ by: 'agent', via: 'cli' }, 'ja').map((o) => o.id);
    t.ok('AI（CLI）の一覧にチャンネルの操作が全部出る。直のツールは 0', IDS.every((id) => aiSees.includes(id)) && registry.describe({ by: 'agent', via: 'mcp' }, 'ja').filter((o) => o.id.startsWith('channels.')).every((o) => o.tool === null));
    t.ok('集団宛てのプレビューは読み取り操作で画面から使える', registry.get('channels.wakePreview').risk === 'read' && registry.get('channels.wakePreview').surfaces.ui);

    // ---- 実行
    let clock = 5000;
    const events = [];
    const channels = createChannelService({ places: memoryPlaces(), emit: event => events.push(event), dir: path.join(tmp, 'channels'), now: () => (clock += 10), listBots: async () => [{ id: 'b_owl', name: 'Owl' }, { id: 'b_lynx', name: 'Lynx' }] });
    await channels.start();
    const bound = { s_bot: { botId: 'b_owl', kind: 'thread' } };
    const modes = { s_ro: { scope: 'readonly', autonomy: 'ask' }, s_plan: { scope: 'readonly', autonomy: 'ask' } };
    const deps = { locale: 'ja', channels, botOfSession: async (id) => bound[id] ?? null, modeOf: async (id) => modes[id] ?? { scope: 'workspace', autonomy: 'ask' }, audit: () => {} };
    const run = (p, id, args) => registry.invoke(p, id, args, deps);
    const made = await run(HUMAN, 'channels.create', { name: '#ops', purpose: 'テスト' });
    t.ok('create: 画面（人）から作れる', made.ok && made.result.name === 'ops', JSON.stringify(made));
    const cid = made.result.id;
    const groupChannel = await run(HUMAN, 'channels.create', { name: 'group', members: ['b_owl', 'b_lynx'] });
    const gid = groupChannel.result.id;
    const root = await run(HUMAN, 'channels.post', { channelId: gid, text: '集団宛てのスレッド', waitId: 'n_question' });
    t.ok('質問の ID は追加の通知まで渡し、保存する投稿には載せない', events.some(e => e.type === 'channelPost'
      && e.op === 'add' && e.post.id === root.result.id && e.waitId === 'n_question') && !root.result.waitId);
    const emptyHere = await run(HUMAN, 'channels.wakePreview', { channelId: gid, threadId: root.result.id, text: '@here まだ誰もいない' });
    t.ok('まだ bot が話していないスレッドの @here は 0 体。起こす bot がいないので確認も要らない', emptyHere.ok && !emptyHere.result.required && emptyHere.result.botIds.length === 0);
    t.ok('0 体の @here は確認なしで投稿できる', (await run(HUMAN, 'channels.post', { channelId: gid, threadId: root.result.id, text: '@here まだ誰もいない' })).ok);
    await run(agent('s_bot'), 'channels.post', { channelId: gid, threadId: root.result.id, text: 'Owl の返事' });
    const hereArgs = { channelId: gid, threadId: root.result.id, text: '@here 続けて' };
    let scans = 0;
    const preview = await registry.invoke({ by: 'agent', via: 'mcp' }, 'channels.wakePreview', hereArgs,
      { ...deps, channels: { ...channels, peopleWhoWrote: async () => { scans++; return []; } } });
    t.ok('会話に結び付かないプレビューでも人の投稿を探さず発言した bot を返す',
      preview.ok && preview.result.botIds.join() === 'b_owl' && scans === 0, JSON.stringify(preview));
    const here = await run(HUMAN, 'channels.wakePreview', hereArgs);
    t.ok('@here はそのスレッドで話した bot だけを数える', here.ok && here.result.required && here.result.botIds.join() === 'b_owl', JSON.stringify(here));
    t.ok('確認なし・宛先が違う投稿は保存しない', (await run(HUMAN, 'channels.post', hereArgs)).code === 'INVALID'
      && (await run(HUMAN, 'channels.post', { ...hereArgs, confirmedWake: ['b_lynx'] })).code === 'INVALID');
    const confirmedHere = await run(HUMAN, 'channels.post', { ...hereArgs, confirmedWake: here.result.botIds });
    t.ok('確認した @here はその botId を投稿へ保存する', confirmedHere.ok && confirmedHere.result.mentions.join() === 'here,b_owl');
    const everyoneArgs = { channelId: gid, text: '@everyone 集まって' };
    const everyone = await run(HUMAN, 'channels.wakePreview', everyoneArgs);
    const confirmedEveryone = await run(HUMAN, 'channels.post', { ...everyoneArgs, confirmedWake: everyone.result.botIds });
    t.ok('@everyone はチャンネルの bot 全員。確認してから投稿する', everyone.result.botIds.join() === 'b_owl,b_lynx' && confirmedEveryone.result.mentions.join() === 'everyone,b_owl,b_lynx');
    const botGroup = await run(agent('s_bot'), 'channels.post', { channelId: gid, threadId: root.result.id, text: '@everyone 起きて' });
    t.ok('bot が書いた集団宛ては誰も起こさない', botGroup.ok && botGroup.result.mentions.length === 0);
    const aiMade = await run(agent('s_chat'), 'channels.create', { name: 'ai-made' });
    t.ok('create: 会話の AI も作れる（write。人と同じ）', aiMade.ok);
    const nameOnly = (await run(HUMAN, 'channels.list', { channelId: cid, metadataOnly: true })).result;
    t.ok('名前の取得では未読を集計しない', nameOnly.channels.length === 1 && nameOnly.channels[0].name === 'ops'
      && !('unread' in nameOnly.channels[0]) && !nameOnly.attention);
    const expired = (await run(HUMAN, 'channels.list', { after: 'missing', limit: 1 })).result;
    t.ok('消えた境界で先頭へ戻らない', expired.channels.length === 0 && expired.next === null);
    const compact = (await run(HUMAN, 'channels.list', { sidebar: true, summaryOnly: true })).result;
    t.ok('一覧を閉じても未読の返信があるスレッドを数える', compact.channels.length === 0 && compact.attention.unreadThreads > 0);
    const matches = (await run(HUMAN, 'channels.list', { query: 'AI-MADE', choices: true, limit: 1 })).result;
    t.ok('一覧の外の名前も検索できる', matches.channels.length === 1 && matches.channels[0].id === aiMade.result.id);
    t.ok('一覧の外の行を指定できる', (await run(HUMAN, 'channels.list', { channelId: cid })).result.channels[0].id === cid);
    t.ok('索引の全件指定を受け付けない', (await run(HUMAN, 'channels.threads', { all: true })).code === 'INVALID');
    t.ok('list・get: 画面と AI のどちらにも返る', (await run(HUMAN, 'channels.list', {})).result.channels.length === 3 && (await run(agent('s_chat', 'cli'), 'channels.get', { channelId: cid })).result.name === 'ops');

    // 発言者
    const byHuman = await run(HUMAN, 'channels.post', { channelId: cid, text: '人の投稿 @Owl' });
    t.ok('post: 画面の人は human', byHuman.ok && byHuman.result.author.kind === 'human' && byHuman.result.mentions.join() === 'b_owl', JSON.stringify(byHuman.result));
    t.ok('post: メンバーでない bot を @ で選ぶと、メンバーに足して知らせを返す', byHuman.result.addedMembers?.join() === 'b_owl' && (await run(HUMAN, 'channels.get', { channelId: cid })).result.members.join() === 'b_owl', JSON.stringify(byHuman.result));
    const again = await run(HUMAN, 'channels.post', { channelId: cid, text: '二度目 @Owl' });
    t.ok('post: すでにメンバーなら足さない・知らせも出さない', again.ok && !again.result.addedMembers);
    const byBot = await run(agent('s_bot'), 'channels.post', { channelId: cid, text: 'bot の返事', threadId: byHuman.result.id });
    t.ok('post: bot の会話に束縛された AI は bot として書く', byBot.ok && byBot.result.author.kind === 'bot' && byBot.result.author.botId === 'b_owl' && byBot.result.threadId === byHuman.result.id, JSON.stringify(byBot));
    const byAgent = await run(agent('s_chat'), 'channels.post', { channelId: cid, text: 'AI の投稿' });
    t.ok('post: bot でない会話の AI は agent（会話の id つき）', byAgent.ok && byAgent.result.author.kind === 'agent' && byAgent.result.author.sessionId === 's_chat');
    const unbound = await run({ by: 'agent', via: 'cli' }, 'channels.post', { channelId: cid, text: '束縛なしの CLI' });
    t.ok('post: 会話に束縛されない CLI は人として書かせず NEEDS_UI（画面へ誘導する文）', !unbound.ok && unbound.code === 'NEEDS_UI' && /画面/.test(unbound.error), unbound.error);
    t.ok('post: 束縛されない CLI の react・stopThread・edit・delete・create・markRead も、発言者が要るものは NEEDS_UI', (await run({ by: 'agent', via: 'cli' }, 'channels.react', { channelId: cid, postId: byHuman.result.id, emoji: '👍' })).code === 'NEEDS_UI'
      && (await run({ by: 'agent', via: 'cli' }, 'channels.stopThread', { channelId: cid, threadId: byHuman.result.id })).code === 'NEEDS_UI');
    t.ok('read・search・markRead は発言者が要らないので束縛なしの CLI でも通る', (await run({ by: 'agent', via: 'cli' }, 'channels.read', { channelId: cid })).ok && (await run({ by: 'agent', via: 'cli' }, 'channels.search', { query: 'AI' })).ok
      && (await run({ by: 'agent', via: 'cli' }, 'channels.markRead', { channelId: cid, at: 1 })).ok);
    const sneaky = await run(agent('s_chat'), 'channels.post', { channelId: cid, text: 'x', state: 'checking' });
    t.ok('post: state: checking は bot だけが付けられる（AI の agent の投稿には付かない）', sneaky.ok && sneaky.result.state === undefined
      && (await run(agent('s_bot'), 'channels.post', { channelId: cid, text: '要確認', state: 'checking', new: true })).result.state === 'checking');

    // 添付: 実物の確かめは server.mjs の describeAttachments（ここでは偽）。読めないものがあれば全体を INVALID で断る
    const described = [];
    const attDeps = { ...deps, describeAttachments: async (list) => {
      described.push(list.map((a) => a.path));
      const ok = list.filter((a) => !/missing/.test(a.path));
      return { files: ok.map((a) => ({ path: a.path, name: a.name ?? 'f', kind: 'file', mime: a.mime ?? '', size: 3, origin: 'host' })), rejected: list.filter((a) => /missing/.test(a.path)).map((a) => a.path) };
    } };
    const runAtt = (p, args) => registry.invoke(p, 'channels.post', { channelId: cid, ...args }, attDeps);
    const withAttach = await runAtt(HUMAN, { text: '見て\n[添付] /tmp/a.txt', attachments: [{ path: '/tmp/a.txt', name: 'a.txt' }] });
    t.ok('post: attachments は実物を確かめた形で保存される（本文の印と対）', withAttach.ok && withAttach.result.attachments?.[0]?.path === '/tmp/a.txt' && withAttach.result.attachments[0].origin === 'host'
      && (await channels.getPost({ channelId: cid, postId: withAttach.result.id })).attachments.length === 1, JSON.stringify(withAttach));
    const missing = await runAtt(HUMAN, { text: '読めない添付', attachments: [{ path: '/tmp/a.txt' }, { path: '/tmp/missing.txt' }] });
    t.ok('post: 読めない添付が 1 つでもあれば INVALID（投稿は残らない）', !missing.ok && missing.code === 'INVALID' && /missing\.txt/.test(missing.error)
      && !(await channels.read({ channelId: cid })).posts.some((p) => p.text === '読めない添付'), JSON.stringify(missing));
    const noCheck = await run(HUMAN, 'channels.post', { channelId: cid, text: 'y', attachments: [{ path: '/tmp/a.txt' }] });
    t.ok('post: 確かめる口の無い所（deps に describeAttachments が無い）では添付を断る', !noCheck.ok && noCheck.code === 'INVALID');
    const agentAtt = await runAtt(agent('s_chat'), { text: '資料', attachments: [{ path: '/tmp/a.txt' }] });
    t.ok('post: 会話の AI も添付を付けられる（同じ確かめを通る）', agentAtt.ok && agentAtt.result.attachments.length === 1 && described.length === 3);
    t.ok('post: 添付の件数の上限（50）を超えると断る', !(await runAtt(HUMAN, { text: 'z', attachments: Array.from({ length: 51 }, (_, i) => ({ path: `/tmp/${i}` })) })).ok);

    // modeGate
    const ro = agent('s_ro');
    const roPost = await run(ro, 'channels.post', { channelId: cid, text: '読み取り専用の AI の投稿' });
    const roReact = await run(ro, 'channels.react', { channelId: cid, postId: byHuman.result.id, emoji: '👀' });
    t.ok('読み取り専用の会話の AI（bot でない会話）は、post・react とも READ_ONLY_MODE で断られる（居場所を持たないので、どこにも書けない）',
      roPost.code === 'READ_ONLY_MODE' && roReact.code === 'READ_ONLY_MODE' && /自分のスレッドの外/.test(roPost.error), JSON.stringify([roPost, roReact]));
    t.ok('断られた投稿・リアクションは残らない', !(await channels.read({ channelId: cid })).posts.some((p) => p.text === '読み取り専用の AI の投稿')
      && !(await channels.getPost({ channelId: cid, postId: byHuman.result.id })).reactions?.['👀']);
    t.ok('読み取り専用でない会話の AI は、これまでどおり post・react が通る', (await run(agent('s_chat'), 'channels.post', { channelId: cid, text: '作業できる会話の投稿' })).ok);
    t.ok('読み取り専用の会話の AI は、stopThread も通る', (await run(ro, 'channels.stopThread', { channelId: cid, threadId: byHuman.result.id })).ok);
    const roDenied = await Promise.all([run(ro, 'channels.create', { name: 'zz' }), run(ro, 'channels.update', { channelId: cid, name: 'zz' }), run(ro, 'channels.archive', { channelId: cid, on: true })]);
    t.ok('読み取り専用の会話の AI は、チャンネルの定義を変えられない（READ_ONLY_MODE）。読むのは通る', roDenied.every((r) => !r.ok && r.code === 'READ_ONLY_MODE') && (await run(ro, 'channels.list', {})).ok);
    t.ok('読み取り専用の会話の AI は、投稿を直す・消すこともできない', (await run(ro, 'channels.edit', { channelId: cid, postId: byAgent.result.id, text: 'x' })).code === 'READ_ONLY_MODE');

    // 自分の投稿だけ
    const edit = await run(HUMAN, 'channels.edit', { channelId: cid, postId: byHuman.result.id, text: '直した' });
    t.ok('edit: 人は自分の投稿を直せる', edit.ok && edit.result.text === '直した' && edit.result.editedAt > 0);
    const notMine = await run(HUMAN, 'channels.edit', { channelId: cid, postId: byBot.result.id, text: '他人の投稿' });
    t.ok('edit: 人は bot の投稿を直せない（NOT_YOUR_POST）', !notMine.ok && notMine.code === 'NOT_YOUR_POST' && /自分の投稿/.test(notMine.error), notMine.error);
    t.ok('edit: bot は自分の投稿は直せて、人の投稿・別の会話の AI の投稿は直せない', (await run(agent('s_bot'), 'channels.edit', { channelId: cid, postId: byBot.result.id, text: '直し' })).ok
      && (await run(agent('s_bot'), 'channels.edit', { channelId: cid, postId: byHuman.result.id, text: 'x' })).code === 'NOT_YOUR_POST' && (await run(agent('s_bot'), 'channels.edit', { channelId: cid, postId: byAgent.result.id, text: 'x' })).code === 'NOT_YOUR_POST');
    t.ok('edit: agent は自分の会話の投稿だけ（別の会話の AI は不可）', (await run(agent('s_chat'), 'channels.edit', { channelId: cid, postId: byAgent.result.id, text: 'AI の直し' })).ok && (await run(agent('s_other'), 'channels.edit', { channelId: cid, postId: byAgent.result.id, text: 'x' })).code === 'NOT_YOUR_POST');
    t.ok('delete: 自分の投稿は消せる（本文は空で形が残る）・AI は他人の投稿を消せない（NOT_YOUR_POST）・消した投稿は POST_NOT_FOUND', (await run(HUMAN, 'channels.delete', { channelId: cid, postId: byHuman.result.id })).result.deleted === true
      && (await run(agent('s_chat'), 'channels.delete', { channelId: cid, postId: byBot.result.id })).code === 'NOT_YOUR_POST' && (await run(agent('s_bot'), 'channels.delete', { channelId: cid, postId: byAgent.result.id })).code === 'NOT_YOUR_POST'
      && (await run(HUMAN, 'channels.delete', { channelId: cid, postId: byHuman.result.id })).code === 'POST_NOT_FOUND');
    // 人は bot の投稿を消せる（直せない）。消した本文は記録（.jsonl）に残る。組織のチャンネルでは「誰が書いたか」が載るまで断る
    const botDoomed = await run(agent('s_bot'), 'channels.post', { channelId: cid, text: 'bot の消される返事' });
    const botDeleted = await run(HUMAN, 'channels.delete', { channelId: cid, postId: botDoomed.result.id });
    const logs = await Promise.all((await fs.readdir(path.join(tmp, 'channels'), { recursive: true })).filter((f) => f.endsWith('.jsonl')).map((f) => fs.readFile(path.join(tmp, 'channels', f), 'utf8')));
    t.ok('delete: 人は bot の投稿を消せる。画面からは消えて（本文は空）、記録には本文が残る', botDeleted.ok && botDeleted.result.deleted === true
      && (await channels.getPost({ channelId: cid, postId: botDoomed.result.id })).deletedAt > 0 && (await channels.getPost({ channelId: cid, postId: botDoomed.result.id })).text === ''
      && logs.some((s) => s.includes('bot の消される返事')), JSON.stringify(botDeleted));
    const orgChannel = await channels.create({ name: 'org-ops', workspaceId: 'ws_org' }, { kind: 'human', uid: 'u_owner' });
    const orgBotPost = await channels.post({ channelId: orgChannel.id, text: '組織の bot の投稿' }, { kind: 'bot', botId: 'b_owl' });
    const orgDenied = await run(HUMAN, 'channels.delete', { channelId: orgChannel.id, postId: orgBotPost.id });
    t.ok('delete: 組織のチャンネルでは、人も bot の投稿を消せない（NOT_YOUR_POST。投稿は残る）', !orgDenied.ok && orgDenied.code === 'NOT_YOUR_POST'
      && !(await channels.getPost({ channelId: orgChannel.id, postId: orgBotPost.id })).deletedAt, JSON.stringify(orgDenied));

    // 人が直しただけでは起こさない。直して @ を足したら、足した bot だけ起こす（メンバーでなければ足す）
    const woken = [];
    const wakeDeps = { ...deps, wake: async (a) => { woken.push(a); return { woken: true }; } };
    const runW = (p, id, args) => registry.invoke(p, id, args, wakeDeps);
    const asked = await runW(HUMAN, 'channels.post', { channelId: cid, text: '直す前 @Owl' });
    const plainEdit = await runW(HUMAN, 'channels.edit', { channelId: cid, postId: asked.result.id, text: '直した後 @Owl' });
    t.ok('edit: @ を変えずに直しても、誰も起こさない（wake の欄も無い）', plainEdit.ok && woken.length === 0 && plainEdit.result.wake === undefined && plainEdit.result.editedAt > 0, JSON.stringify(plainEdit.result));
    const addEdit = await runW(HUMAN, 'channels.edit', { channelId: cid, postId: asked.result.id, text: '直した後 @Owl @Lynx も見て' });
    t.ok('edit: 直して @ を足したら、足した bot（Lynx）だけ起こす。前からいた Owl は起こさない', addEdit.ok && woken.length === 1 && woken[0].botId === 'b_lynx' && woken[0].postId === asked.result.id
      && addEdit.result.wake?.[0]?.status === 'woken' && addEdit.result.mentions.includes('b_lynx'), JSON.stringify({ woken, wake: addEdit.result.wake }));
    t.ok('edit: 足した bot がメンバーでなければ、メンバーに足して知らせを返す', addEdit.result.addedMembers?.join() === 'b_lynx'
      && (await run(HUMAN, 'channels.get', { channelId: cid })).result.members.includes('b_lynx'), JSON.stringify(addEdit.result.addedMembers));
    const botOwn = await runW(agent('s_bot'), 'channels.post', { channelId: cid, text: 'bot の直す投稿' });
    const botEdit = await runW(agent('s_bot'), 'channels.edit', { channelId: cid, postId: botOwn.result.id, text: 'bot が直した @Lynx' });
    t.ok('edit: bot が自分の投稿を直して @ を足しても起こさない（起こすのは人の直しだけ）', botEdit.ok && woken.length === 1, JSON.stringify(woken));

    // 画面の「編集」は添付も差し替える（残す添付のすべてを渡す。[] で外す。省くと今のまま）。本文は添付が残るときだけ空にできる
    const runEA = (p, args) => registry.invoke(p, 'channels.edit', { channelId: cid, ...args }, attDeps);
    const attPost = await runAtt(HUMAN, { text: '添付つき', attachments: [{ path: '/tmp/a.txt', name: 'a.txt' }, { path: '/tmp/b.txt', name: 'b.txt' }] });
    const keepOne = await runEA(HUMAN, { postId: attPost.result.id, text: '', attachments: [{ path: '/tmp/b.txt', name: 'b.txt' }] });
    t.ok('edit: 人は添付を差し替えられる（確かめた形で保存）。添付が残れば本文は空でよい', keepOne.ok && keepOne.result.text === '' && keepOne.result.attachments?.map((a) => a.path).join() === '/tmp/b.txt'
      && keepOne.result.attachments[0].origin === 'host', JSON.stringify(keepOne));
    const textOnly = await runEA(HUMAN, { postId: attPost.result.id, text: '本文だけ直す' });
    t.ok('edit: attachments を省くと添付は今のまま', textOnly.ok && textOnly.result.attachments?.length === 1, JSON.stringify(textOnly.result.attachments));
    const emptyAll = await runEA(HUMAN, { postId: attPost.result.id, text: '  ', attachments: [] });
    t.ok('edit: 本文も添付も空にはできない（INVALID。投稿は今のまま）', !emptyAll.ok && emptyAll.code === 'INVALID'
      && (await channels.getPost({ channelId: cid, postId: attPost.result.id })).text === '本文だけ直す', JSON.stringify(emptyAll));
    const dropAll = await runEA(HUMAN, { postId: attPost.result.id, text: '添付を外した', attachments: [] });
    t.ok('edit: [] を渡すと添付を外す', dropAll.ok && (dropAll.result.attachments ?? []).length === 0, JSON.stringify(dropAll.result.attachments));
    t.ok('edit: 読めない添付があれば INVALID', (await runEA(HUMAN, { postId: attPost.result.id, text: 'x', attachments: [{ path: '/tmp/missing.txt' }] })).code === 'INVALID');
    t.ok('edit: 添付を差し替えられるのは人だけ（AI は本文だけ）', (await runEA(agent('s_chat'), { postId: agentAtt.result.id, text: 'AI', attachments: [] })).code === 'INVALID');
    t.ok('edit: 添付の無い投稿の本文を空にはできない', (await run(HUMAN, 'channels.edit', { channelId: cid, postId: asked.result.id, text: '' })).code === 'INVALID');

    // react・既読・止める
    const target = byBot.result.id;
    const on = await run(HUMAN, 'channels.react', { channelId: cid, postId: target, emoji: '👍' });
    t.ok('react: on の既定は true（付ける）。人も bot も同じ操作', on.ok && on.result.reactions['👍'].length === 1 && (await run(agent('s_bot'), 'channels.react', { channelId: cid, postId: target, emoji: '👍', on: true })).result.reactions['👍'].length === 2);
    t.ok('react: on: false で外す。絵文字でないものは INVALID', (await run(HUMAN, 'channels.react', { channelId: cid, postId: target, emoji: '👍', on: false })).result.reactions['👍'].length === 1
      && (await run(HUMAN, 'channels.react', { channelId: cid, postId: target, emoji: 'いいね' })).code === 'INVALID' && (await run(HUMAN, 'channels.react', { channelId: cid, postId: target, emoji: '👍👍' })).code === 'INVALID');
    const mr = await run(HUMAN, 'channels.markRead', { channelId: cid, at: 123456 });
    t.ok('markRead: 画面から。進める向きだけ・at を省けば今', mr.ok && mr.result.readAt === 123456 && (await run(HUMAN, 'channels.markRead', { channelId: cid, at: 5 })).result.readAt === 123456 && (await run(HUMAN, 'channels.markRead', { channelId: cid })).result.readAt > 123456);
    const stop = await run(HUMAN, 'channels.stopThread', { channelId: cid, threadId: byHuman.result.id });
    t.ok('stopThread: 止めた主体（human）が stopped.by に残る', stop.ok && stop.result.stopped.by.kind === 'human');
    t.ok('stopThread: turns（確かめを開いた時の bot → 開始時刻 ms）を受け取り、数でない・負の値は INVALID',
      (await run(HUMAN, 'channels.stopThread', { channelId: cid, threadId: byHuman.result.id, turns: { b_owl: 1000 } })).ok
      && (await run(HUMAN, 'channels.stopThread', { channelId: cid, threadId: byHuman.result.id, turns: { b_owl: 'いつか' } })).code === 'INVALID'
      && (await run(HUMAN, 'channels.stopThread', { channelId: cid, threadId: byHuman.result.id, turns: { b_owl: -1 } })).code === 'INVALID');
    const stopBot = await run(agent('s_bot'), 'channels.stopThread', { channelId: cid, threadId: byHuman.result.id });
    t.ok('stopThread: bot が止めると bot が残る', stopBot.ok && stopBot.result.stopped.by.botId === 'b_owl');

    // 読む・探す
    const rd = await run(HUMAN, 'channels.read', { channelId: cid, limit: 2 });
    t.ok('read: posts・threads・summaries・nextBefore を返す。limit は 100 まで', rd.ok && Array.isArray(rd.result.posts) && 'nextBefore' in rd.result && 'summaries' in rd.result && (await run(HUMAN, 'channels.read', { channelId: cid, limit: 101 })).code === 'INVALID');
    t.ok('read(threadId): 根と返信・スレッドの状態（止めた印つき）', (await run(HUMAN, 'channels.read', { channelId: cid, threadId: byHuman.result.id })).result.threads[0].stopped.by.botId === 'b_owl');
    t.ok('search: 本文で探す（チャンネルの名前つき）', (await run(HUMAN, 'channels.search', { query: '作業できる会話の投稿' })).result.hits[0].channelName === 'ops' && (await run(HUMAN, 'channels.search', { query: '' })).code === 'INVALID');

    // 失敗の文
    const nf = await run(HUMAN, 'channels.get', { channelId: 'c_nope0000' });
    t.ok('失敗は辞書の文（CHANNEL_NOT_FOUND・POST_NOT_FOUND・CHANNEL_NAME_TAKEN・CHANNEL_ARCHIVED）', !nf.ok && nf.code === 'CHANNEL_NOT_FOUND' && /c_nope0000/.test(nf.error) && /channels\.list/.test(nf.error)
      && (await run(HUMAN, 'channels.react', { channelId: cid, postId: 'p_nope0000', emoji: '👍' })).code === 'POST_NOT_FOUND'
      && (await run(HUMAN, 'channels.create', { name: 'OPS' })).code === 'CHANNEL_NAME_TAKEN');
    await run(HUMAN, 'channels.archive', { channelId: cid, on: true });
    const arch = await run(HUMAN, 'channels.post', { channelId: cid, text: 'x' });
    t.ok('アーカイブしたチャンネルへの投稿は CHANNEL_ARCHIVED（書き込めない理由を示す）', !arch.ok && arch.code === 'CHANNEL_ARCHIVED' && arch.error.includes('アーカイブされているため、新規の書き込みができません'), arch.error);
    t.ok('未知の引数・空の本文は INVALID', (await run(HUMAN, 'channels.post', { channelId: cid, text: '' })).code === 'INVALID' && (await run(HUMAN, 'channels.post', { channelId: cid, text: 'x', bogus: 1 })).code === 'INVALID');
    t.ok('英語の文でも出る', (await registry.invoke(HUMAN, 'channels.get', { channelId: 'c_nope0000' }, { ...deps, locale: 'en' })).error.includes('was not found'));
    const activeDelete = await run(HUMAN, 'channels.deleteChannel', { channelId: gid });
    t.ok('アーカイブ前のチャンネルは削除できない', !activeDelete.ok && activeDelete.code === 'CHANNEL_DELETE_REQUIRES_ARCHIVE', activeDelete.error);
    const removed = await run(HUMAN, 'channels.deleteChannel', { channelId: cid });
    const { reads } = JSON.parse(await fs.readFile(path.join(tmp, 'channels', 'host.json'), 'utf8'));
    const removedLog = await fs.stat(path.join(tmp, 'channels', `${cid}.jsonl`)).then(() => false, err => err.code === 'ENOENT');
    t.ok('完全な削除で定義・既読・投稿ファイル・スレッドが消え、別のチャンネルとその投稿は残る', removed.ok && removed.result.deleted
      && !(await channels.list()).some(row => row.id === cid) && !Object.hasOwn(reads, cid) && removedLog
      && (await channels.threads.list(cid)).length === 0
      && (await channels.read({ channelId: gid })).posts.some(row => row.id === root.result.id), JSON.stringify(removed));
    await channels.close();   // DB の接続（スレッドの状態）を離す

    // ================================================================ 独立レビューの指摘（S-2・S-3・S-4）: 強い bot を起こす確認・スレッドの落ち・作業場所の変更
    {
      const posted = [];
      let tick = 70_000;
      const BOTS = [{ id: 'b_owl', name: 'Owl', icon: '🦉' }, { id: 'b_fox', name: 'Fox', icon: '🦊' }, { id: 'b_lynx', name: 'Lynx', icon: '🐺' }];
      const botModes = { b_owl: 'default', b_fox: 'auto', b_lynx: 'bypass' };            // Owl は都度確認・Fox は聞かずに進む（範囲は同じで自律が上）・Lynx は全部自動
      const MODE_ENTRY = { default: { scope: 'workspace', autonomy: 'ask', label: '都度確認' }, auto: { scope: 'workspace', autonomy: 'judge', label: '自動判断' }, bypass: { scope: 'full', autonomy: 'never', label: '全部自動' }, plan: { scope: 'readonly', autonomy: 'ask', label: '計画' } };
      const reviewChannels = createChannelService({ places: memoryPlaces(), dir: path.join(tmp, 'review'), now: () => (tick += 10), listBots: async () => BOTS,
        hooks: { posted: async (post, channel, extra) => { posted.push({ post, channel, extra }); } } });
      await reviewChannels.start();
      const made = await reviewChannels.create({ name: 'review' }, { kind: 'human' });
      const root = (await reviewChannels.post({ channelId: made.id, text: '最初の投稿' }, { kind: 'human' }));
      const otherRoot = (await reviewChannels.post({ channelId: made.id, text: '別の話' }, { kind: 'human' }));
      const dm = await reviewChannels.createDm({ bot: { id: 'b_lynx', name: 'Lynx', dmChannelId: '' } });
      const dmRoot = await reviewChannels.post({ channelId: dm.id, text: 'DM の最初の投稿' }, { kind: 'human' });
      const sidecars = {
        s_owl: { botId: 'b_owl', kind: 'thread', channelId: made.id, threadId: root.id },
        s_owl_dm: { botId: 'b_owl', kind: 'thread', channelId: dm.id, threadId: dmRoot.id },
        s_fox: { botId: 'b_fox', kind: 'thread', channelId: made.id, threadId: root.id },
        s_lynx: { botId: 'b_lynx', kind: 'thread', channelId: made.id, threadId: root.id },
        s_plan: { botId: 'b_fox', kind: 'thread', channelId: made.id, threadId: root.id },
        s_plan_dm: { botId: 'b_lynx', kind: 'thread', channelId: dm.id, threadId: dmRoot.id },
      };
      const sessionMode = { s_chat: 'default', s_chat_auto: 'auto', s_owl: 'default', s_owl_dm: 'default', s_fox: 'auto', s_lynx: 'bypass', s_plan: 'plan', s_plan_dm: 'plan' };
      const sessionHosts = {};
      const bots = {
        approvalOf: async ({ botId }) => { const b = BOTS.find((x) => x.id === botId); if (!b) return null; const mode = botModes[botId]; return { ...b, mode, label: MODE_ENTRY[mode].label, entry: MODE_ENTRY[mode] }; },
        get: async ({ botId }) => BOTS.find((b) => b.id === botId) ?? null,
      };
      const asked = [], woke = [];
      const rdeps = { locale: 'ja', channels: reviewChannels, bots, botOfSession: async (id) => sidecars[id] ?? null, modeOf: async (id) => MODE_ENTRY[sessionMode[id]] ?? MODE_ENTRY.default,
        effectiveChildHostsOf: async (id) => (Object.hasOwn(sessionHosts, id) ? sessionHosts[id] : null), audit: () => {},
        wake: async (a) => { woke.push(a); return { woken: true }; }, approve: async (req) => { asked.push(req); return { pending: true, requestId: `r${asked.length}` }; } };
      const call = (p, id, args, d = rdeps) => registry.invoke(p, id, args, d);
      const lastHook = () => posted.at(-1);
      const settle = () => new Promise((r) => setTimeout(r, 30));

      // S-3(a): bot の会話では threadId を省いたらその会話のスレッド。流れへの新しい投稿は threadId: null と new: true を明示したときだけ
      const dropped = await call(agent('s_owl'), 'channels.post', { channelId: made.id, text: 'threadId を落とした投稿' });
      t.ok('S-3(a): bot の会話が threadId を省くと、その会話のスレッドに書く（新しいスレッドを作らない）', dropped.ok && dropped.result.threadId === root.id, JSON.stringify(dropped.result ?? dropped));
      const explicitNull = await call(agent('s_owl'), 'channels.post', { channelId: made.id, threadId: null, text: 'null だけ' });
      t.ok('S-3(a): threadId: null だけ（new なし）は INVALID（流れへ書くつもりなら new: true も要る、と文で言う）', explicitNull.ok === false && explicitNull.code === 'INVALID' && /new: true/.test(explicitNull.error), explicitNull.error);
      const flow = await call(agent('s_owl'), 'channels.post', { channelId: made.id, threadId: null, new: true, text: '流れへの新しい投稿' });
      await settle();
      t.ok('S-3(a): threadId: null と new: true を明示すればチャンネルの流れへ書ける。起こした元のスレッド（origin）が posted に渡る', flow.ok && flow.result.threadId === null
        && lastHook().extra.origin.threadId === root.id && lastHook().extra.origin.channelId === made.id, JSON.stringify(lastHook()?.extra));
      const other = await call(agent('s_owl'), 'channels.post', { channelId: made.id, threadId: otherRoot.id, text: '別のスレッドへ' });
      t.ok('S-3(a): 明示した別のスレッドにはそのまま書ける', other.ok && other.result.threadId === otherRoot.id);
      const elsewhere = await call(agent('s_owl'), 'channels.post', { channelId: dm.id, text: '会話のチャンネルでない所へ' });
      t.ok('S-3(a): 会話のチャンネルとは別のチャンネルへは既定を補わない（流れ）', elsewhere.ok && elsewhere.result.threadId === null);
      t.ok('S-3(a): DM のスレッドの会話も、省けばその会話のスレッド', (await call(agent('s_owl_dm'), 'channels.post', { channelId: dm.id, text: 'DM の返事' })).result.threadId === dmRoot.id);
      t.ok('S-3(a): bot でない AI・人は、省けば流れ（既定を補わない）', true
        && (await call(agent('s_chat'), 'channels.post', { channelId: made.id, text: 'Chats の AI' })).result.threadId === null
        && (await call(HUMAN, 'channels.post', { channelId: made.id, text: '人' })).result.threadId === null);

      // S-2: 動く承認モードが主体の会話より強い bot を @ すると、投稿は残るが起こさず、承認（channels.wake）を出す
      const mark = asked.length;
      const strong = await call(agent('s_chat'), 'channels.post', { channelId: made.id, text: '@Lynx これを書き換えて' });
      await settle();
      t.ok('S-2: 会話の AI（都度確認）が全部自動の bot を @ すると、投稿は保存されるが posted へは hold 付きで渡る（起こさない・確認済み）', strong.ok && strong.result.text === '@Lynx これを書き換えて'
        && JSON.stringify(lastHook().extra.hold) === '["b_lynx"]' && lastHook().extra.checked === true, JSON.stringify(lastHook()?.extra));
      t.ok('S-2: 承認カード「<bot> は <モード> で動きます。起こしますか」（loosens・モードの行）が出て、起こすのは許可のあと', asked.length === mark + 1 && asked.at(-1).op === 'channels.wake'
        && asked.at(-1).change.note === '🐺 Lynx は 全部自動 で動きます。起こしますか。' && asked.at(-1).change.loosens === true && asked.at(-1).change.rows.some((r) => r.path === 'mode' && r.after === '全部自動') && woke.length === 0);
      t.ok('S-2: 返り値に、承認待ちの bot が分かる wake の欄（status: pending・requestId）が付く', strong.result.wake?.length === 1 && strong.result.wake[0].botId === 'b_lynx' && strong.result.wake[0].status === 'pending' && /r\d+/.test(strong.result.wake[0].requestId), JSON.stringify(strong.result.wake));
      await asked.at(-1).proceed();
      t.ok('S-2: 人が許可すると、その投稿の @ で起こす（postId・botId を渡す）', woke.length === 1 && woke[0].botId === 'b_lynx' && woke[0].postId === strong.result.id && woke[0].channelId === made.id, JSON.stringify(woke));

      const sameMark = asked.length;
      const same = await call(agent('s_chat'), 'channels.post', { channelId: made.id, text: '@Owl 同じ強さ' });
      await settle();
      t.ok('S-2: 同じモードの bot への @ は確認なし（hold は空）。回数の上限も置かない', same.ok && same.result.wake === undefined && asked.length === sameMark && JSON.stringify(lastHook().extra.hold) === '[]');
      const autoOnly = await call(agent('s_chat'), 'channels.post', { channelId: made.id, text: '@Fox 自律だけ強い' });
      t.ok('S-2: 範囲は同じで自律だけ強い bot（Fox）も確認が要る（どちらかの軸が上なら強い）', autoOnly.result.wake?.[0].status === 'pending');
      const weaker = await call(agent('s_chat_auto'), 'channels.post', { channelId: made.id, text: '@Owl 弱い方へ' });
      t.ok('S-2: 自分より弱い bot への @ は確認なし', weaker.ok && weaker.result.wake === undefined);
      const equalFull = await call(agent('s_lynx'), 'channels.post', { channelId: made.id, text: '@Fox 同じか弱い' });
      t.ok('S-2: 全部自動の bot が、同じか弱い bot を @ するのは確認なし', equalFull.ok && equalFull.result.wake === undefined);
      const fromBot = await call(agent('s_owl'), 'channels.post', { channelId: made.id, text: '@Lynx 強い bot へ（bot から）', new: true });
      t.ok('S-2: bot から強い bot への @ も同じ確認（投稿の主体が agent・bot のどちらでも）', fromBot.result.wake?.[0].status === 'pending' && fromBot.result.wake[0].botId === 'b_lynx');
      const humanPost = await call(HUMAN, 'channels.post', { channelId: made.id, text: '@Lynx 人が書く' });
      await settle();
      t.ok('S-2: 人の投稿は確認なし（hold も checked も付けない）', humanPost.result.wake === undefined && lastHook().extra.hold === undefined && lastHook().extra.checked === undefined);
      const roStrong = await call(agent('s_plan'), 'channels.post', { channelId: made.id, text: '@Owl 計画モードから' });
      t.ok('S-2: 読み取りの bot（計画）は、動くモードが上の bot を起こせない。投稿は残り、wake は READ_ONLY_MODE で断られる', roStrong.ok && roStrong.result.wake[0].status === 'denied' && roStrong.result.wake[0].code === 'READ_ONLY_MODE', JSON.stringify(roStrong.result.wake));
      // 読み取り・計画のモードの bot は、自分のスレッド（DM のスレッドも同じ）にだけ書ける・リアクションできる
      {
        const plan = agent('s_plan');
        const inside = await call(plan, 'channels.post', { channelId: made.id, threadId: root.id, text: '計画の bot の自分のスレッドへの返事' });
        t.ok('読み取りの bot は、自分のスレッドへは書ける（threadId を明示しても省いても）', inside.ok && inside.result.threadId === root.id);
        const otherThread = await call(plan, 'channels.post', { channelId: made.id, threadId: otherRoot.id, text: '別のスレッドへ' });
        const flowPost = await call(plan, 'channels.post', { channelId: made.id, threadId: null, new: true, text: '流れへ' });
        const otherChannel = await call(plan, 'channels.post', { channelId: dm.id, text: '別のチャンネルへ' });
        t.ok('読み取りの bot は、別のスレッド・チャンネルの流れ・別のチャンネルへは書けない（READ_ONLY_MODE。文は居場所の外と言う）',
          [otherThread, flowPost, otherChannel].every((r) => !r.ok && r.code === 'READ_ONLY_MODE') && /自分のスレッドの外/.test(otherThread.error), JSON.stringify([otherThread, flowPost, otherChannel]));
        t.ok('断られた投稿は残らない', !(await reviewChannels.read({ channelId: made.id })).posts.some((p) => ['別のスレッドへ', '流れへ'].includes(p.text)));
        const dmPlan = agent('s_plan_dm');
        t.ok('DM のスレッドの読み取りの bot も、自分のスレッドへだけ書ける。DM の流れ・ほかのチャンネルへは書けない',
          (await call(dmPlan, 'channels.post', { channelId: dm.id, text: 'DM の返事' })).result?.threadId === dmRoot.id
          && (await call(dmPlan, 'channels.post', { channelId: dm.id, threadId: null, new: true, text: '流れへ' })).code === 'READ_ONLY_MODE'
          && (await call(dmPlan, 'channels.post', { channelId: made.id, text: '外へ' })).code === 'READ_ONLY_MODE');
        t.ok('別の bot の DM には書けない（DM の持ち主が違う）', (await call(agent('s_plan'), 'channels.post', { channelId: dm.id, text: 'Lynx の DM へ' })).code === 'READ_ONLY_MODE');
        const inThreadPost = (await reviewChannels.read({ channelId: made.id, threadId: root.id })).posts.find((p) => p.id === inside.result.id);
        t.ok('react も同じ。自分のスレッドの根・中の投稿には付けられ、別のスレッドの投稿・流れの投稿には付けられない',
          (await call(plan, 'channels.react', { channelId: made.id, postId: root.id, emoji: '👀' })).ok && (await call(plan, 'channels.react', { channelId: made.id, postId: inThreadPost.id, emoji: '👀' })).ok
          && (await call(plan, 'channels.react', { channelId: made.id, postId: otherRoot.id, emoji: '👀' })).code === 'READ_ONLY_MODE');
        t.ok('DM の自分のスレッドの投稿にも付けられる', (await call(dmPlan, 'channels.react', { channelId: dm.id, postId: dmRoot.id, emoji: '👀' })).ok);
        t.ok('stopThread は狭める向きなので、読み取りの bot も通る（modeGate: false のまま）', (await call(plan, 'channels.stopThread', { channelId: made.id, threadId: otherRoot.id })).ok);
        t.ok('読み取りでないモードの bot は居場所の外にも書ける（今までどおり）。人は常に書ける', (await call(agent('s_owl'), 'channels.post', { channelId: made.id, threadId: otherRoot.id, text: '別のスレッドへ' })).ok
          && (await call(HUMAN, 'channels.post', { channelId: made.id, text: '人の投稿' })).ok);
      }
      const noCard = await call(agent('s_chat'), 'channels.post', { channelId: made.id, text: '@Lynx 承認の口なし' }, { ...rdeps, approve: undefined });
      t.ok('S-2: 承認の口が無い呼び出しは NEEDS_APPROVAL（起こさない）', noCard.result.wake[0].status === 'denied' && noCard.result.wake[0].code === 'NEEDS_APPROVAL');
      const dmPost = await call(agent('s_chat'), 'channels.post', { channelId: dm.id, text: '@Lynx DM の bot（全部自動）へ' });
      t.ok('S-2: DM でも、AI が @ した bot が強ければ確認が要る', dmPost.result.wake?.[0].status === 'pending' && dmPost.result.wake[0].botId === 'b_lynx');
      // ターンの投稿に入った返事も、新しい投稿と同じく強い bot への @ は確認を出す（書いたときに @ を解く）
      const turnPost = await reviewChannels.post({ channelId: made.id, threadId: root.id, text: '…', state: 'working', turn: { botId: 'b_owl', sessionId: 's_owl' }, new: true }, { kind: 'bot', botId: 'b_owl' });
      const progressMark = asked.length;
      const progress = await call(agent('s_owl'), 'channels.post', { channelId: made.id, text: '@Lynx あとで頼む' });
      t.ok('S-2: bot がターンの中で書いた返事がターンの投稿に入っても、強い bot への @ は確認を出す', progress.ok && progress.result.id === turnPost.id && progress.result.wake?.[0]?.status === 'pending' && asked.length === progressMark + 1, JSON.stringify(progress.result.wake));

      // channels.wake そのもの
      const wakeMark = asked.length;
      const direct = await call(agent('s_chat'), 'channels.wake', { channelId: made.id, postId: strong.result.id, botId: 'b_lynx' });
      t.ok('channels.wake: AI が呼ぶと承認（guarded）。人が呼べば確認なしで起こす', direct.pending === true && asked.length === wakeMark + 1
        && (await call(HUMAN, 'channels.wake', { channelId: made.id, postId: strong.result.id, botId: 'b_lynx' })).result.woken === true);
      t.ok('channels.wake: 無い bot は BOT_NOT_FOUND', (await call(agent('s_chat'), 'channels.wake', { channelId: made.id, postId: strong.result.id, botId: 'b_nope' })).code === 'BOT_NOT_FOUND');
      const reask = asked.length;
      const first = asked.at(-1);
      botModes.b_lynx = 'auto';                                           // 許可を待つ間に、bot のモードが変わった
      await first.proceed();
      botModes.b_lynx = 'bypass';
      t.ok('channels.wake: 許可のあとに bot のモードが変わっていたら、起こさずに聞き直す（受領証の照合）', asked.length === reask + 1 && woke.length === 2, `${asked.length} ${reask} ${woke.length}`);

      // U-3-3b fix10 & 後でよいもの 5: AI 投稿の bySession と、同じモードでも「子にも許可」が広い相手への @ は channels.wake 承認カードが出る
      {
        sessionHosts.s_chat = ['host-a'];
        sessionHosts.s_chat_bypass = [];
        sessionHosts.s_owl_wide = ['host-a', 'host-b'];
        sessionHosts.s_owl_sub = ['host-a'];
        const chThread = await reviewChannels.post({ channelId: made.id, text: '子ホスト比較のスレッド' }, { kind: 'human' });
        await reviewChannels.threads.update(made.id, chThread.id, { sessions: { b_owl: 's_owl_wide' } });
        const chSubThread = await reviewChannels.post({ channelId: made.id, text: '部分集合のスレッド' }, { kind: 'human' });
        await reviewChannels.threads.update(made.id, chSubThread.id, { sessions: { b_owl: 's_owl_sub' } });

        const markCh = asked.length;
        const widePost = await call(agent('s_chat'), 'channels.post', { channelId: made.id, threadId: chThread.id, text: '@Owl 広い会話へ' });
        await settle();
        t.ok('U-3-3b 後続 5（ops/channels.mjs）: AI の投稿で extra.bySession が渡る', lastHook().extra.bySession === 's_chat', JSON.stringify(lastHook()?.extra));
        t.ok('U-3-3b fix10: 同じモードでも相手の既存会話の childHosts が広ければ（["host-a","host-b"] vs ["host-a"]）、hold に入り channels.wake 承認が出る',
          widePost.ok && JSON.stringify(lastHook().extra.hold) === '["b_owl"]' && widePost.result.wake?.[0]?.status === 'pending' && asked.length === markCh + 1,
          JSON.stringify({ hold: lastHook()?.extra?.hold, wake: widePost.result.wake }));
        const wokeBefore = woke.length;
        await asked.at(-1).proceed();
        t.ok('U-3-3b fix10: 承認カードで許可すると起きる', woke.length === wokeBefore + 1 && woke.at(-1).postId === widePost.result.id && woke.at(-1).botId === 'b_owl');

        const subPost = await call(agent('s_chat'), 'channels.post', { channelId: made.id, threadId: chSubThread.id, text: '@Owl 部分集合へ' });
        await settle();
        t.ok('U-3-3b fix10: 相手の既存会話が部分集合（["host-a"]）なら承認なしで起きる',
          subPost.ok && subPost.result.wake === undefined && JSON.stringify(lastHook().extra.hold) === '[]',
          JSON.stringify({ wake: subPost.result.wake, hold: lastHook()?.extra?.hold }));

        const dmOwl = await reviewChannels.createDm({ bot: { id: 'b_owl', name: 'Owl', dmChannelId: '' } });
        const dmOwlRoot = await reviewChannels.post({ channelId: dmOwl.id, text: 'DM の最初の投稿' }, { kind: 'human' });
        await reviewChannels.threads.update(dmOwl.id, dmOwlRoot.id, { sessions: { b_owl: 's_owl_dm_wide' } });
        sessionHosts.s_chat = [];
        const dmMark = asked.length;
        const dmWide = await call(agent('s_chat'), 'channels.post', { channelId: dmOwl.id, threadId: dmOwlRoot.id, text: '@Owl DM の広い会話へ' });
        await settle();
        t.ok('U-3-3b fix10: 同じモードでも [] の AI が制限なしの DM のスレッドで @ すると、hold に入り channels.wake 承認が出る',
          dmWide.ok && JSON.stringify(lastHook().extra.hold) === '["b_owl"]' && dmWide.result.wake?.[0]?.status === 'pending' && asked.length === dmMark + 1,
          JSON.stringify({ hold: lastHook()?.extra?.hold, wake: dmWide.result.wake }));
        const wokeDmBefore = woke.length;
        await asked.at(-1).proceed();
        t.ok('U-3-3b fix10: DM の承認カードを許可すると起きる', woke.length === wokeDmBefore + 1 && woke.at(-1).postId === dmWide.result.id && woke.at(-1).botId === 'b_owl');

        delete sessionHosts.s_chat;
        const dmFree = await call(agent('s_chat'), 'channels.post', { channelId: dmOwl.id, threadId: dmOwlRoot.id, text: '@Owl 制限なし AI から DM' });
        await settle();
        t.ok('U-3-3b fix10: 対照: 制限なし（null）の AI が同じモードの DM のスレッドで @ するときは承認なしで起きる',
          dmFree.ok && dmFree.result.wake === undefined && JSON.stringify(lastHook().extra.hold) === '[]');

        // U-3-3b fix11: PC 違いの承認カード文・rows・before（受領証の照合）、モードのみ・両方のカード、呼び出し元への @ 返事
        {
          // PC のみ（['host-a'] vs ['host-a', 'host-b']、同じモード）
          sessionHosts.s_chat = ['host-a'];
          const mPc = asked.length;
          await call(agent('s_chat'), 'channels.post', { channelId: made.id, threadId: chThread.id, text: '@Owl PC だけの違い' });
          const pcCard = asked.at(-1);
          t.ok('U-3-3b fix11: PC だけの違いで出た承認カードに相手・呼び出し元の PC が出て、モードの文が出ない（before に両方の childHosts）',
            asked.length === mPc + 1 && pcCard.change.note.includes('host-b') && pcCard.change.note.includes('host-a')
            && !pcCard.change.note.includes('都度確認') && !pcCard.change.note.includes('で動きます') && !pcCard.change.note.includes('childHosts')
            && pcCard.change.rows.some((r) => r.path === 'hosts' && r.before === 'host-a' && r.after === 'host-a, host-b')
            && !pcCard.change.rows.some((r) => r.path === 'mode')
            && JSON.stringify(pcCard.change.before?.targetChildHosts) === '["host-a","host-b"]'
            && JSON.stringify(pcCard.change.before?.callerChildHosts) === '["host-a"]',
            JSON.stringify(pcCard?.change));

          // 許可を待つ間に相手の childHosts が広がったら聞き直す（受領証の照合）
          const reaskHosts = asked.length;
          const wokeBeforeReask = woke.length;
          sessionHosts.s_owl_wide = null;
          await pcCard.proceed();
          sessionHosts.s_owl_wide = ['host-a', 'host-b'];
          t.ok('U-3-3b fix11: 許可のあとに相手の childHosts が変わっていたら、起こさずに聞き直す（受領証の照合）',
            asked.length === reaskHosts + 1 && woke.length === wokeBeforeReask
            && asked.at(-1).change.note.includes('すべての PC') && asked.at(-1).change.before?.targetChildHosts === null,
            JSON.stringify({ asked: asked.length, reaskHosts, woke: woke.length, nextNote: asked.at(-1)?.change?.note }));

          // PC 無制限（[] vs null、DM）
          sessionHosts.s_chat = [];
          const mNull = asked.length;
          await call(agent('s_chat'), 'channels.post', { channelId: dmOwl.id, threadId: dmOwlRoot.id, text: '@Owl DM 無制限のカード確認' });
          const nullCard = asked.at(-1);
          t.ok('U-3-3b fix11: 相手が null の PC 違いの承認カードに「すべての PC」と「なし」が出て、モードの文が出ない',
            asked.length === mNull + 1 && nullCard.change.note.includes('すべての PC') && nullCard.change.note.includes('なし')
            && !nullCard.change.note.includes('都度確認') && !nullCard.change.note.includes('で動きます') && !nullCard.change.note.includes('childHosts')
            && nullCard.change.rows.some((r) => r.path === 'hosts' && r.before === 'なし' && r.after === 'すべての PC')
            && !nullCard.change.rows.some((r) => r.path === 'mode')
            && nullCard.change.before?.targetChildHosts === null && JSON.stringify(nullCard.change.before?.callerChildHosts) === '[]',
            JSON.stringify(nullCard?.change));

          // モードのみ（default vs bypass、childHosts 制限なし）
          delete sessionHosts.s_chat;
          const mModeOnly = asked.length;
          await call(agent('s_chat'), 'channels.post', { channelId: made.id, text: '@Lynx モードだけの違い' });
          const modeCard = asked.at(-1);
          t.ok('U-3-3b fix11: モードだけの違いの承認カードは今の文のまま（hosts の行なし）',
            asked.length === mModeOnly + 1 && modeCard.change.note === '🐺 Lynx は 全部自動 で動きます。起こしますか。'
            && modeCard.change.rows.some((r) => r.path === 'mode' && r.after === '全部自動')
            && !modeCard.change.rows.some((r) => r.path === 'hosts'),
            JSON.stringify(modeCard?.change));

          // 両方（default + ['host-a'] vs bypass + ['host-a', 'host-b']）
          sessionHosts.s_chat = ['host-a'];
          sessionHosts.s_lynx_wide = ['host-a', 'host-b'];
          await reviewChannels.threads.update(made.id, chThread.id, { sessions: { b_lynx: 's_lynx_wide' } });
          const mBoth = asked.length;
          await call(agent('s_chat'), 'channels.post', { channelId: made.id, threadId: chThread.id, text: '@Lynx 両方の違い' });
          const bothCard = asked.at(-1);
          t.ok('U-3-3b fix11: モードと PC の両方の違いで出た承認カードにモードと PC の両方が出る',
            asked.length === mBoth + 1 && bothCard.change.note.includes('全部自動') && bothCard.change.note.includes('host-b') && bothCard.change.note.includes('host-a')
            && !bothCard.change.note.includes('childHosts')
            && bothCard.change.rows.some((r) => r.path === 'mode' && r.after === '全部自動')
            && bothCard.change.rows.some((r) => r.path === 'hosts' && r.before === 'host-a' && r.after === 'host-a, host-b')
            && bothCard.change.before?.mode === 'bypass' && JSON.stringify(bothCard.change.before?.targetChildHosts) === '["host-a","host-b"]',
            JSON.stringify(bothCard?.change));

          // 呼び出し元への @ 返事（channels.post）: 同じスレッドの呼び出し元なら承認カードが出ず、呼び出し元でない広い bot や別スレッドでは出る
          const replyThread = await reviewChannels.post({ channelId: made.id, text: '呼び出し元返事のスレッド' }, { kind: 'human' });
          sidecars.s_b_narrow = { botId: 'b_fox', kind: 'thread', channelId: made.id, threadId: replyThread.id };
          sessionMode.s_b_narrow = 'default';
          botModes.b_fox = 'default';
          sessionHosts.s_b_narrow = [];
          sessionHosts.s_a_host = ['host-a'];
          sessionHosts.s_a_null = null;
          sessionHosts.s_c_wide = ['host-b'];
          await reviewChannels.threads.update(made.id, replyThread.id, { sessions: { b_owl: 's_a_host', b_fox: 's_b_narrow', b_lynx: 's_c_wide' } });
          const callerDeps = {
            ...rdeps,
            turnCallersOf: (sid, { channelId, threadId }) => (sid === 's_b_narrow' && channelId === made.id && threadId === replyThread.id ? ['b_owl'] : []),
          };
          const mCaller = asked.length;
          // 1 行目（A ['host-a'] / B [] / @Owl）
          const rRow1 = await call(agent('s_b_narrow'), 'channels.post', { channelId: made.id, threadId: replyThread.id, text: '@Owl 結果です' }, callerDeps);
          await settle();
          t.ok('U-3-3b fix11（channels.post）: 1 行目（A [host-a] / B [] / @Owl）で呼び出し元 A には承認カードが出ない',
            rRow1.ok && rRow1.result.wake === undefined && asked.length === mCaller,
            JSON.stringify({ wake: rRow1.result?.wake, hold: lastHook()?.extra?.hold }));
          // 4 行目（A null / B [] / @Owl）
          await reviewChannels.threads.update(made.id, replyThread.id, { sessions: { b_owl: 's_a_null' } });
          const rRow4 = await call(agent('s_b_narrow'), 'channels.post', { channelId: made.id, threadId: replyThread.id, text: '@Owl 結果です 4 行目' }, callerDeps);
          await settle();
          t.ok('U-3-3b fix11（channels.post）: 4 行目（A null / B [] / @Owl）で呼び出し元 A には承認カードが出ない',
            rRow4.ok && rRow4.result.wake === undefined && asked.length === mCaller,
            JSON.stringify({ wake: rRow4.result?.wake, hold: lastHook()?.extra?.hold }));
          // 対照: 呼び出し元でない広い C（Lynx）を同時に @ すると C にだけ承認カードが出る
          const rMixed = await call(agent('s_b_narrow'), 'channels.post', { channelId: made.id, threadId: replyThread.id, text: '@Owl @Lynx 結果と依頼' }, callerDeps);
          await settle();
          t.ok('U-3-3b fix11（channels.post）: 呼び出し元 A と非呼び出し元 C を同時に @ すると、C にだけ承認カードが出る',
            rMixed.ok && rMixed.result.wake?.length === 1 && rMixed.result.wake[0].botId === 'b_lynx' && asked.length === mCaller + 1,
            JSON.stringify({ wake: rMixed.result?.wake, hold: lastHook()?.extra?.hold }));
          // 対照: 呼び出し元 A でも別のスレッドへ @Owl したときは承認カードが出る（抜け道を開かない）
          await reviewChannels.threads.update(made.id, otherRoot.id, { sessions: { b_owl: 's_a_null' } });
          const rOther = await call(agent('s_b_narrow'), 'channels.post', { channelId: made.id, threadId: otherRoot.id, text: '@Owl 別スレッドへ' }, callerDeps);
          await settle();
          t.ok('U-3-3b fix11（channels.post）: 呼び出し元 A でも別スレッドへの @Owl は承認カードが出る',
            rOther.ok && rOther.result.wake?.length === 1 && rOther.result.wake[0].botId === 'b_owl' && asked.length === mCaller + 2,
            JSON.stringify({ wake: rOther.result?.wake }));
          botModes.b_fox = 'auto';
          delete sessionHosts.s_chat;
        }
      }

      // markRead の at は今を超えない（未来の時刻を入れて、そのチャンネルの未読の印を殺せない）
      const future = await call(agent('s_chat'), 'channels.markRead', { channelId: made.id, at: 9_000_000_000_000_000 });
      t.ok('markRead: at に未来の時刻を入れても、既読の位置は今で頭打ち（AI・CLI も呼べる write なので）', future.ok && future.result.readAt <= Date.now() && future.result.readAt > 0, JSON.stringify(future.result));

      // S-4: AI が作業場所（cwd）を決める・変えるのは承認
      const cwdMark = asked.length;
      const cwdAsk = await call(agent('s_chat'), 'channels.update', { channelId: made.id, cwd: path.join(tmp, 'work') });
      t.ok('S-4: AI が channels.update で cwd を変えるのは承認（before・after の行・loosens）。許可前は変わらない', cwdAsk.pending === true && asked.length === cwdMark + 1 && asked.at(-1).change.rows[0].path === 'cwd'
        && asked.at(-1).change.rows[0].after === path.join(tmp, 'work') && asked.at(-1).change.loosens === true && (await reviewChannels.get({ channelId: made.id })).cwd === null);
      await asked.at(-1).proceed();
      t.ok('S-4: 許可されたら変わる。同じ値・外す（null）・cwd 以外の変更は承認なし', (await reviewChannels.get({ channelId: made.id })).cwd === path.join(tmp, 'work')
        && (await call(agent('s_chat'), 'channels.update', { channelId: made.id, cwd: path.join(tmp, 'work') })).ok === true && (await call(agent('s_chat'), 'channels.update', { channelId: made.id, purpose: '目的だけ' })).ok === true && asked.length === cwdMark + 1
        && (await call(agent('s_chat'), 'channels.update', { channelId: made.id, cwd: null })).ok === true && asked.length === cwdMark + 1);
      t.ok('S-4: 人は cwd を承認なしで変えられる。AI が cwd つきで作るのも承認、cwd なしの作成は承認なし', (await call(HUMAN, 'channels.update', { channelId: made.id, cwd: path.join(tmp, 'work') })).ok === true
        && (await call(agent('s_chat'), 'channels.create', { name: 'with-cwd', cwd: path.join(tmp, 'work') })).pending === true
        && (await call(agent('s_chat'), 'channels.create', { name: 'without-cwd' })).ok === true);

      // ここでの決まり（memo）は人も AI も同じく承認なしで書ける。bot のターンへは書いた者に依らず同じに包んで渡る
      const memoMark = asked.length;
      const memoWrite = await call(agent('s_chat'), 'channels.update', { channelId: made.id, memo: '返事は 3 行まで' });
      t.ok('memo: AI が channels.update で決まりを書いても承認なしで変わる', memoWrite.ok === true && memoWrite.pending !== true && asked.length === memoMark
        && (await reviewChannels.get({ channelId: made.id })).memo === '返事は 3 行まで');
      t.ok('memo: 書き換え・空にする・人が書くのも承認なし', (await call(agent('s_chat'), 'channels.update', { channelId: made.id, memo: '別の決まり' })).ok === true
        && (await reviewChannels.get({ channelId: made.id })).memo === '別の決まり'
        && (await call(HUMAN, 'channels.update', { channelId: made.id, memo: '人が書いた決まり' })).ok === true
        && (await call(agent('s_chat'), 'channels.update', { channelId: made.id, memo: '' })).ok === true && asked.length === memoMark);

      // 通知（notify）: 人はどちらの向きも承認なし。AI が切る（静かな向き）のだけ承認。入れる向き・同じ値は承認なし
      const notifyMark = asked.length;
      t.ok('notify: 既定（未設定）は通知する扱い。人が切る・入れるのは承認なし', (await reviewChannels.get({ channelId: made.id })).notify === undefined
        && (await call(HUMAN, 'channels.update', { channelId: made.id, notify: false })).ok === true && (await reviewChannels.get({ channelId: made.id })).notify === false
        && (await call(HUMAN, 'channels.update', { channelId: made.id, notify: true })).ok === true && (await reviewChannels.get({ channelId: made.id })).notify === true && asked.length === notifyMark);
      const notifyAsk = await call(agent('s_chat'), 'channels.update', { channelId: made.id, notify: false });
      t.ok('notify: AI が通知を切るのは承認（notify の before・after の行）。許可前は変わらない', notifyAsk.pending === true && asked.length === notifyMark + 1
        && asked.at(-1).change.rows.some((r) => r.path === 'notify' && r.before === true && r.after === false) && (await reviewChannels.get({ channelId: made.id })).notify === true);
      await asked.at(-1).proceed();
      t.ok('notify: 許可されたら切れる。切れたままの false・入れる向き（true）は AI でも承認なし', (await reviewChannels.get({ channelId: made.id })).notify === false
        && (await call(agent('s_chat'), 'channels.update', { channelId: made.id, notify: false })).ok === true && asked.length === notifyMark + 1
        && (await call(agent('s_chat'), 'channels.update', { channelId: made.id, notify: true })).ok === true && asked.length === notifyMark + 1
        && (await reviewChannels.get({ channelId: made.id })).notify === true);
      const badNotify = await call(HUMAN, 'channels.update', { channelId: made.id, notify: 'off' });
      t.ok('notify: 真偽値でなければ INVALID', badNotify.ok === false && badNotify.code === 'INVALID', JSON.stringify(badNotify));
      let serviceRefused = false;
      try { await reviewChannels.update({ channelId: made.id, notify: 0 }, { kind: 'human' }); } catch { serviceRefused = true; }
      t.ok('notify: サービスも真偽値でなければ断る', serviceRefused && (await reviewChannels.get({ channelId: made.id })).notify === true);

      // bot 専用の使用量の仕組み（予算）は無い。channels.get は予算も今日の使用も返さず、update に渡すと知らない引数として INVALID（承認も求めず、何も変えない）
      const noBudget = await reviewChannels.get({ channelId: made.id });
      t.ok('予算は無い: channels.get は budget も spentToday も返さない', noBudget.budget === undefined && noBudget.spentToday === undefined, JSON.stringify(noBudget));
      const budgetMark = asked.length;
      const ignored = await call(agent('s_chat'), 'channels.update', { channelId: made.id, budget: { daily: null } });
      const humanIgnored = await call(HUMAN, 'channels.update', { channelId: made.id, budget: { daily: 10, perThread: 80 } });
      t.ok('予算は無い: update に budget を渡すと INVALID（承認は出ず、何も変わらない・返りにも載らない）', ignored.ok === false && ignored.code === 'INVALID'
        && humanIgnored.ok === false && humanIgnored.code === 'INVALID' && asked.length === budgetMark
        && (await reviewChannels.get({ channelId: made.id })).budget === undefined, JSON.stringify({ ignored, humanIgnored, asked: asked.length, budgetMark }));
      await reviewChannels.close();
    }

    // ---- サーバー越し（fake）: 画面（WS の invoke）の出来事と、CLI（束縛なし・会話に束縛）
    const dataDir = path.join(tmp, 'data');
    const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake' }, dataDir, timeoutMs: 60_000 });
    const c = await open({ port: server.port, token: server.token });
    try {
      const call = (op, args) => c.cmd('invoke', { op, args });
      const m0 = c.mark();
      await call('settings.set', { key: 'botEnabled', value: true });
      const ch = await call('channels.create', { name: 'e2e', purpose: 'サーバー越し' });
      t.ok('画面の invoke: チャンネルを作ると channelsChanged が全接続へ（sessionId なし）', ch.name === 'e2e'
        && c.since(m0).some((e) => e.type === 'channelsChanged' && e.channel?.id === ch.id && !e.sessionId));
      const m1 = c.mark();
      const p1 = await call('channels.post', { channelId: ch.id, text: 'こんにちは' });
      t.ok('画面の投稿は human で、channelPost(add) が出る', p1.author.kind === 'human' && c.since(m1).some((e) => e.type === 'channelPost' && e.op === 'add' && e.post.id === p1.id && !e.sessionId));
      const m2 = c.mark();
      await call('channels.react', { channelId: ch.id, postId: p1.id, emoji: '👍' });
      t.ok('リアクションで channelReaction が出る', c.since(m2).some((e) => e.type === 'channelReaction' && e.postId === p1.id && e.reactions['👍'].length === 1));
      const m4 = c.mark();
      await call('channels.markRead', { channelId: ch.id, at: 7 });
      t.ok('既読で channelRead が出る（別の端末・窓へ）', c.since(m4).some((e) => e.type === 'channelRead' && e.channelId === ch.id && e.readAt === 7));
      t.ok('既読は <data>/channels/host.json、投稿は <id>.jsonl に追記される', JSON.parse(await fs.readFile(path.join(dataDir, 'channels', 'host.json'), 'utf8')).reads[ch.id].readAt === 7
        && (await fs.readFile(path.join(dataDir, 'channels', `${ch.id}.jsonl`), 'utf8')).split('\n').filter(Boolean).length === 2);

      // 添付つきの投稿: 置き場に送ったファイル（device）と読んでよいホストのファイル（host）が載り、データ置き場の中・無いファイルは断る
      const sent = await c.cmd('attachFile', { sessionId: ch.id, name: 'shot.png', mime: 'image/png', data: Buffer.from('png-bytes').toString('base64') });
      const hostFile = path.join(tmp, 'host-note.txt');
      await fs.writeFile(hostFile, 'host file');
      const m6 = c.mark();
      const withFiles = await call('channels.post', { channelId: ch.id, text: `見て\n[添付] ${sent.path}\n[添付] ${hostFile}`, attachments: [{ path: sent.path, mime: 'image/png' }, { path: hostFile }] });
      const [a1, a2] = withFiles.attachments ?? [];
      t.ok('画面の投稿に添付を載せられる: 置き場のファイルは device・画像、ホストのファイルは host（パスのまま）。名前・大きさも入る', a1?.origin === 'device' && a1.kind === 'image' && a1.name === 'shot.png' && a1.size === 9
        && a2?.origin === 'host' && a2.kind === 'file' && a2.path === hostFile && a2.name === 'host-note.txt' && a2.size === 9, JSON.stringify(withFiles.attachments));
      t.ok('添付つきの投稿が channelPost で全接続へ届く（中身は載せない）', c.since(m6).some((e) => e.type === 'channelPost' && e.post.id === withFiles.id && e.post.attachments?.length === 2 && !JSON.stringify(e.post).includes('png-bytes')));
      const secret = await call('channels.post', { channelId: ch.id, text: 'x', attachments: [{ path: path.join(dataDir, 'channels', 'host.json') }] }).then(() => null, (e) => e.message);
      const gone = await call('channels.post', { channelId: ch.id, text: 'x', attachments: [{ path: path.join(tmp, 'no-such-file.txt') }] }).then(() => null, (e) => e.message);
      t.ok('データ置き場の中のファイル・無いファイルは添付できない（INVALID。会話の添付と同じ読み取りの検査）', /cannot attach/.test(secret ?? '') && /cannot attach/.test(gone ?? ''), `${secret} / ${gone}`);

      const env = (extra = {}) => {
        const e = { ...process.env, PLEIAD_DATA: dataDir, PLEIAD_LOCALE: 'ja', ...extra };
        for (const k of ['PLEIAD_CONTROL_URL', 'PLEIAD_CONTROL_TOKEN']) if (!(k in extra)) delete e[k];
        return e;
      };
      const cli = (args, e) => { const r = spawnSync(process.execPath, [BIN, ...args], { env: e, encoding: 'utf8', timeout: 60_000 }); return { code: r.status, out: r.stdout, err: r.stderr }; };
      const unboundEnv = env();
      const listed = cli(['channels', 'list', '--json'], unboundEnv);
      t.ok('CLI: pleiad channels list（束縛なしでも読める）', listed.code === 0 && JSON.parse(listed.out).channels.some((x) => x.id === ch.id && x.name === 'e2e'), listed.out + listed.err);
      t.ok('CLI: pleiad channels read / search / get', JSON.parse(cli(['channels', 'read', ch.id, '--json'], unboundEnv).out).posts[0].text === 'こんにちは'
        && JSON.parse(cli(['channels', 'search', 'こんにちは', '--json'], unboundEnv).out).hits.length === 1 && JSON.parse(cli(['channels', 'get', ch.id, '--json'], unboundEnv).out).name === 'e2e');
      const noChannel = cli(['channels', 'get', 'c_nope0000'], unboundEnv);
      t.ok('CLI: 無いチャンネルは終了コード 2（文は辞書から）', noChannel.code === 2 && /見つかりません/.test(noChannel.err), `${noChannel.code} ${noChannel.err}`);
      const unboundPost = cli(['call', 'channels.post', '--args', JSON.stringify({ channelId: ch.id, text: '束縛なし' })], unboundEnv);
      t.ok('CLI: 束縛されない pleiad call channels.post は 4（人として書かせない。画面へ誘導）', unboundPost.code === 4 && /画面/.test(unboundPost.err), `${unboundPost.code} ${unboundPost.err}`);

      const turn = await c.runTurn({ prompt: 'control-info', sessionId: null, cwd: ROOT, backend: 'fake', mode: 'default' }, { ms: 30_000 });
      const info = JSON.parse((await c.cmd('loadSession', { sessionId: turn.sessionId })).messages.at(-1).text);
      // 取り違えた会話（裏の会話の返事）で束縛なしの CLI を作ると、NEEDS_UI の別の顔で落ちる。ここで止める
      t.ok('control-info: この会話のシェルへ渡す url・token が取れた（CLI を会話に束縛できる）', typeof info.envUrl === 'string' && typeof info.token === 'string' && info.token.length === 64, JSON.stringify(Object.keys(info)));
      const bound = env({ PLEIAD_CONTROL_URL: info.envUrl, PLEIAD_CONTROL_TOKEN: info.token });
      const m5 = c.mark();
      const posted = cli(['call', 'channels.post', '--args', JSON.stringify({ channelId: ch.id, threadId: p1.id, text: 'CLI から返信' }), '--json'], bound);
      const post = posted.code === 0 ? JSON.parse(posted.out) : null;
      t.ok('CLI: 会話に束縛された pleiad call channels.post は agent として書く（会話の id つき）。channelPost が出る', post?.author.kind === 'agent' && post.author.sessionId === turn.sessionId && post.threadId === p1.id
        && await c.waitFor((e) => e.type === 'channelPost' && e.post.id === post?.id, { from: m5, ms: 5000 }).then(() => true, () => false), posted.out + posted.err);
      const posted2 = cli(['channels', 'post', ch.id, 'もう 1 つ', '--json'], bound);
      t.ok('CLI: 位置引数で pleiad channels post <channelId> <text>', posted2.code === 0 && JSON.parse(posted2.out).text === 'もう 1 つ', posted2.out + posted2.err);
      const reacted = cli(['channels', 'react', ch.id, p1.id, '🎉', '--json'], bound);
      t.ok('CLI: pleiad channels react', reacted.code === 0 && JSON.parse(reacted.out).reactions['🎉'].length === 1, reacted.out + reacted.err);
      const marked = cli(['channels', 'mark-read', ch.id, '--json'], bound);
      t.ok('CLI: 既読も AI・CLI から（pleiad channels mark-read <channelId>）', marked.code === 0 && JSON.parse(marked.out).readAt > 0, marked.out + marked.err);
      const edited = cli(['call', 'channels.edit', '--args', JSON.stringify({ channelId: ch.id, postId: p1.id, text: '人の投稿を直す' })], bound);
      t.ok('CLI: 会話の AI は人の投稿を直せない（終了コード 5・NOT_YOUR_POST の文）', edited.code !== 0 && /自分の投稿/.test(edited.err), `${edited.code} ${edited.err}`);
    } finally {
      c.close();
      await server.stop();
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
