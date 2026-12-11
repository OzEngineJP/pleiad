// 共有ホストのメンバーの画面へ流すチャンネルの出来事（第 2 段 B1-5 の残り。docs/specs/remote-relay.md「共有ホストのメンバーのチャンネル・顔・知らせ・通話の合図」）:
// メンバーの接続には、people に居るチャンネルの出来事だけを流す。入っていないチャンネル・DM・ほかの組織のチャンネルの出来事は
// 名前も中身も id も届かない。people から外れたら、前に見えていたチャンネルの中身の無い removed だけが 1 回届き、その後は何も届かない。
// core が出すチャンネルの出来事の種類は、ソースから機械で集め、全部が「絞って流す」か「流さない」のどちらかに分けてあることを確かめる
// （新しい種類が増えたら、ここで落ちて分け直しを求める）。
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MEMBER_CHANNEL_EVENTS, MEMBER_WITHHELD_CHANNEL_EVENTS, createMemberChannelFeed, eventChannelId,
} from '../../core/remote/member-channel-events.mjs';

export const name = 'member-channel-events';
export const title = '共有ホストのメンバーへ流すチャンネルの出来事: people に居るチャンネルだけ・外れたら removed だけ・出来事の種類は全部分けてある';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORG = 'org_a';
const OTHER_ORG = 'org_b';
const MEM = 'u_mem';

const base = () => ({
  'c-in': { workspaceId: ORG, kind: 'channel', people: [{ uid: MEM }] },
  'c-out': { workspaceId: ORG, kind: 'channel', people: [{ uid: 'u_other' }] },
  'c-nopeople': { workspaceId: ORG, kind: 'channel' },
  'c-dm': { workspaceId: ORG, kind: 'dm', people: [{ uid: MEM }] },
  'c-otherorg': { workspaceId: OTHER_ORG, kind: 'channel', people: [{ uid: MEM }] },
  home: { workspaceId: null, home: true },
});
const HIDDEN = ['c-out', 'c-nopeople', 'c-dm', 'c-otherorg', 'home'];

const memberScope = (o = {}) => ({ owner: false, uid: MEM, tenantId: ORG, workspaceKind: 'org', ...o });

/** 出来事の種類ごとの、チャンネルを名指した例（中身に名前・本文を持たせ、漏れを見つけやすくする） */
const eventsFor = (id) => [
  { type: 'channelPost', channelId: id, op: 'add', post: { id: 'p1', text: `secret-text-${id}` } },
  { type: 'channelThread', channelId: id, threadId: 't1' },
  { type: 'channelReaction', channelId: id, postId: 'p1', emoji: 'x' },
  { type: 'channelsChanged', channel: { id, name: `secret-name-${id}` } },
  { type: 'botNextActionsChanged', channelId: id, threadId: 't1' },
  { type: 'channelRead', channelId: id },
];

/** core の .mjs を全部集める */
async function coreFiles(dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...await coreFiles(p)); } else if (e.name.endsWith('.mjs')) out.push(p);
  }
  return out;
}

export default async function (t) {
  // --- 出来事の種類の分け（ソースから機械で集める） ---
  const emitted = new Map(); // type -> [file:line]
  const re = /\bemit\w*\(\{\s*type:\s*'([A-Za-z]+)'([\s\S]{0,400}?)\}\)/g;
  for (const file of await coreFiles(path.join(ROOT, 'core'))) {
    const src = await fs.readFile(file, 'utf8');
    for (const m of src.matchAll(re)) {
      const [, type, body] = m;
      if (!/channel/i.test(type) && !/\bchannelId\b/.test(body)) continue;
      const line = src.slice(0, m.index).split('\n').length;
      if (!emitted.has(type)) emitted.set(type, []);
      emitted.get(type).push(`${path.relative(ROOT, file).replace(/\\/g, '/')}:${line}`);
    }
  }
  const classified = new Set([...MEMBER_CHANNEL_EVENTS, ...Object.keys(MEMBER_WITHHELD_CHANNEL_EVENTS)]);
  const unclassified = [...emitted.keys()].filter((type) => !classified.has(type));
  t.ok('core が出すチャンネルの出来事を、ソースから 5 種類以上集めた', emitted.size >= 5, [...emitted.keys()].join(', '));
  t.ok('core が出すチャンネルの出来事は、全部「絞って流す」か「流さない」に分けてある', unclassified.length === 0,
    unclassified.map((type) => `${type} (${emitted.get(type).join(', ')})`).join('; '));
  const stale = [...classified].filter((type) => !emitted.has(type));
  t.ok('分けた種類は、全部 core が今も出している（古い名前が残っていない）', stale.length === 0, stale.join(', '));
  t.ok('絞って流す種類と流さない種類は重ならない', MEMBER_CHANNEL_EVENTS.every((type) => !(type in MEMBER_WITHHELD_CHANNEL_EVENTS)));

  // --- 配る部品 ---
  let channels = base();
  let lookups = 0;
  const feed = createMemberChannelFeed({ lookup: async (id) => { lookups += 1; return channels[id] ?? null; } });
  const conn = (scope = memberScope(), open = () => true) => {
    const got = [];
    return { got, target: { key: {}, scope, send: (e) => got.push(e), current: open } };
  };

  // 入っているチャンネルは届く・オーナーの既読は届かない
  {
    const c = conn();
    for (const e of eventsFor('c-in')) await feed.deliver(e, [c.target]);
    const types = c.got.map((e) => e.type);
    t.ok('入っているチャンネルの投稿・スレッド・リアクション・変更・次の手は届く',
      MEMBER_CHANNEL_EVENTS.every((type) => types.includes(type)), types.join(', '));
    t.ok('入っているチャンネルの出来事は中身ごとそのまま届く', c.got.some((e) => e.type === 'channelPost' && e.post?.text === 'secret-text-c-in'));
    t.ok('オーナーの既読（channelRead）は届かない', !types.includes('channelRead'));
  }

  // 入っていないチャンネル・DM・ほかの組織・一時チャット・無いチャンネルは何も届かない（removed も）
  {
    const c = conn();
    for (const id of [...HIDDEN, 'c-missing']) {
      for (const e of eventsFor(id)) await feed.deliver(e, [c.target]);
      await feed.deliver({ type: 'channelsChanged', removed: id }, [c.target]);
    }
    t.ok('入っていないチャンネル・DM・ほかの組織・一時チャット・無いチャンネルの出来事は 1 件も届かない', c.got.length === 0, JSON.stringify(c.got));
  }

  // 組織の違う接続・uid の分からない接続・個人のワークスペースの接続には届かない
  {
    const other = conn(memberScope({ tenantId: OTHER_ORG }));
    const noUid = conn(memberScope({ uid: undefined }));
    const personal = conn(memberScope({ workspaceKind: 'personal' }));
    for (const e of eventsFor('c-in')) await feed.deliver(e, [other.target, noUid.target, personal.target]);
    t.ok('ほかの組織を開いているメンバーには、この組織のチャンネルの出来事は届かない', other.got.length === 0, JSON.stringify(other.got));
    t.ok('uid の分からないメンバーには何も届かない', noUid.got.length === 0, JSON.stringify(noUid.got));
    t.ok('個人のワークスペースの範囲のメンバーには届かない', personal.got.length === 0, JSON.stringify(personal.got));
  }

  // 同じ出来事を複数の接続へ: 引くのは 1 回・見える人にだけ届く
  {
    const a = conn();
    const b = conn(memberScope({ uid: 'u_other' }));
    const before = lookups;
    await feed.deliver({ type: 'channelPost', channelId: 'c-in', op: 'add', post: { id: 'p2' } }, [a.target, b.target]);
    t.ok('出来事 1 件につきチャンネルを引くのは 1 回', lookups - before === 1, String(lookups - before));
    t.ok('people に居る人にだけ届き、居ない人には届かない', a.got.length === 1 && b.got.length === 0);
  }

  // people から外れたら、removed だけが 1 回届き、その後は何も届かない
  {
    channels = base();
    const c = conn();
    await feed.deliver({ type: 'channelPost', channelId: 'c-in', op: 'add', post: { id: 'p3' } }, [c.target]);
    channels['c-in'] = { ...channels['c-in'], people: [{ uid: 'u_other' }] };
    await feed.deliver({ type: 'channelsChanged', channel: { id: 'c-in', name: 'secret-name-after' } }, [c.target]);
    await feed.deliver({ type: 'channelPost', channelId: 'c-in', op: 'add', post: { id: 'p4', text: 'secret-after' } }, [c.target]);
    await feed.deliver({ type: 'channelThread', channelId: 'c-in', threadId: 't9' }, [c.target]);
    const after = c.got.slice(1);
    t.ok('people から外れた後は、中身の無い removed が 1 回だけ届く',
      after.length === 1 && after[0].type === 'channelsChanged' && after[0].removed === 'c-in' && Object.keys(after[0]).length === 2, JSON.stringify(after));
    t.ok('外れた後の名前・本文は届かない', !JSON.stringify(after).includes('secret'));
    channels = base();
  }

  // チャンネルが消えたら removed が届く（見えていたものだけ）
  {
    const c = conn();
    await feed.deliver({ type: 'channelThread', channelId: 'c-in', threadId: 't1' }, [c.target]);
    delete channels['c-in'];
    await feed.deliver({ type: 'channelsChanged', removed: 'c-in' }, [c.target]);
    t.ok('見えていたチャンネルが消えたら removed が届く', c.got.length === 2 && c.got[1].removed === 'c-in', JSON.stringify(c.got));
    channels = base();
  }

  // 画面が命令で読んだチャンネルを覚え、外れたら removed を送れる（出来事を受け取る前でも）
  {
    const c = conn();
    feed.remember(c.target.key, 'channels.list', {}, { channels: [{ id: 'c-in', name: 'x' }, { id: 'home' }] });
    channels['c-in'] = { ...channels['c-in'], people: [] };
    await feed.deliver({ type: 'channelsChanged', channel: { id: 'c-in', name: 'secret-name' } }, [c.target]);
    t.ok('一覧で読んだチャンネルから外れたら removed だけが届く',
      c.got.length === 1 && c.got[0].removed === 'c-in' && !JSON.stringify(c.got).includes('secret'), JSON.stringify(c.got));
    const d = conn();
    feed.remember(d.target.key, 'channels.get', { channelId: 'c-in' }, { id: 'c-in' });
    await feed.deliver({ type: 'channelPost', channelId: 'c-in', op: 'add', post: { id: 'p5' } }, [d.target]);
    t.ok('一つ読んだチャンネルから外れても removed が届く', d.got.length === 1 && d.got[0].removed === 'c-in', JSON.stringify(d.got));
    channels = base();
  }

  // 中身の無い取り直しの合図は、中身を落として届く
  {
    const c = conn();
    await feed.deliver({ type: 'channelsChanged', workspaceId: 'org_secret' }, [c.target]);
    t.ok('中身の無い channelsChanged は type だけで届く', c.got.length === 1 && Object.keys(c.got[0]).join() === 'type', JSON.stringify(c.got));
  }

  // 接続が閉じた・範囲が替わったら送らない
  {
    let open = true;
    const c = conn(memberScope(), () => open);
    open = false;
    await feed.deliver({ type: 'channelPost', channelId: 'c-in', op: 'add', post: { id: 'p6' } }, [c.target]);
    t.ok('送る直前に接続が閉じていたら送らない', c.got.length === 0);
  }

  // 順を保つ: 引くのが遅くても、前の出来事より先に後の出来事を送らない
  {
    const order = [];
    const slow = createMemberChannelFeed({
      lookup: (id) => new Promise((resolve) => setTimeout(() => resolve(base()[id] ?? null), id === 'c-in' ? 30 : 0)),
    });
    channels = base();
    const target = { key: {}, scope: memberScope(), send: (e) => order.push(e.post?.id ?? e.type), current: () => true };
    const all = [
      slow.deliver({ type: 'channelPost', channelId: 'c-in', op: 'add', post: { id: 'first' } }, [target]),
      slow.deliver({ type: 'channelsChanged' }, [target]),
    ];
    await Promise.all(all);
    t.ok('1 本の接続では、出来事を起きた順に送る', order.join() === 'first,channelsChanged', order.join());
  }

  // 引くのに失敗したら「見えない」
  {
    const broken = createMemberChannelFeed({ lookup: () => { throw new Error('boom'); } });
    const c = conn();
    await broken.deliver({ type: 'channelPost', channelId: 'c-in', op: 'add', post: { id: 'p7' } }, [c.target]);
    t.ok('チャンネルを引けなければ送らない', c.got.length === 0);
  }

  t.ok('出来事が名指すチャンネルの id を取り出す',
    eventChannelId({ type: 'channelPost', channelId: 'a' }) === 'a'
    && eventChannelId({ type: 'channelsChanged', channel: { id: 'b' } }) === 'b'
    && eventChannelId({ type: 'channelsChanged', removed: 'c' }) === 'c'
    && eventChannelId({ type: 'channelsChanged' }) === null);
}
