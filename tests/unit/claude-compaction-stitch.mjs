import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import { stitchCompactions, hydrateSlim } from '../../core/backends/claude-transcript.mjs';
import { backend } from '../../core/backends/claude.mjs';
import { mergeMessages } from '../../core/conversations.mjs';

export const name = 'claude-compaction-stitch';
export const title = 'Claude 履歴: 圧縮の前の返答も読む（区切りをまたいだ親のつなぎ直し）・記録への取り込みの順';
const ID = '00000000-2222-4222-8222-000000000001';
const REWOUND = '00000000-2222-4222-8222-000000000002';
const user = (uuid, parentUuid, text, extra = {}) => ({ type: 'user', uuid, parentUuid, timestamp: '2026-10-01T00:00:00Z', message: { role: 'user', content: text }, ...extra });
const assistant = (uuid, parentUuid, text) => ({ type: 'assistant', uuid, parentUuid, timestamp: '2026-10-01T00:00:01Z', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const boundary = (uuid, logicalParentUuid, extra = {}) => ({ type: 'system', subtype: 'compact_boundary', uuid, parentUuid: null, logicalParentUuid, timestamp: '2026-10-01T00:00:02Z',
  compactMetadata: { trigger: 'auto', preTokens: 900, postTokens: 100, ...extra } });
const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
const texts = messages => messages.filter(m => m.role === 'assistant').map(m => m.text);
const select = (id, entries) => getSessionMessages(id, { sessionStore: { load: async () => entries, append: async () => { throw Error('read only'); } } });

export default async function (t) {
  // 1 ターンの途中で 2 回圧縮した transcript（区切りの親は null、直前の行は logicalParentUuid）
  const chain = [
    user('u1', null, 'start'),
    assistant('a1', 'u1', 'reply before first compaction'),
    boundary('b1', 'a1'),
    user('s1', 'b1', 'summary one', { isCompactSummary: true }),
    assistant('a2', 's1', 'reply between compactions'),
    boundary('b2', 'a2', { preservedSegment: { headUuid: 'a2', anchorUuid: 's1', tailUuid: 'a2' } }),
    user('s2', 'b2', 'summary two', { isCompactSummary: true }),
    assistant('a3', 's2', 'reply after last compaction'),
  ];
  const plain = await select(ID, chain.slice());
  t.ok('今の SDK は最後の圧縮より前を返さない（つなぎ直さない読み）', !texts(plain.map(m => ({ role: m.type, text: JSON.stringify(m.message) }))).join().includes('before first'));
  const stitched = stitchCompactions(chain);
  const whole = await select(ID, stitched);
  const wholeText = JSON.stringify(whole);
  t.ok('つなぎ直すと、圧縮の前の返答と要約が元の順に全部返る',
    ['start', 'reply before first compaction', 'summary one', 'reply between compactions', 'summary two', 'reply after last compaction']
      .map(s => wholeText.indexOf(s)).every((at, i, all) => at >= 0 && (i === 0 || at > all[i - 1])));
  t.ok('つなぎ直しは元の行を書き換えない（キャッシュの行を共有しても安全）',
    chain[2].parentUuid === null && chain[5].compactMetadata.preservedSegment && stitched[2].parentUuid === 'a1' && !('preservedSegment' in stitched[5].compactMetadata));
  t.ok('区切りの親が transcript に無い・区切りより後ろの行なら触らない',
    stitchCompactions([boundary('x', 'missing')])[0].parentUuid === null
    && stitchCompactions([boundary('x', 'y'), assistant('y', null, 'later')])[0].parentUuid === null
    && stitchCompactions([user('u', null, 'q'), { ...boundary('w', 'u'), logicalParentUuid: undefined }])[1].parentUuid === null);
  t.ok('配列でない入力はそのまま返す', stitchCompactions(null) === null);

  // 巻き戻して捨てた枝は、つなぎ直しても戻らない
  const rewound = [
    user('u1', null, 'first'),
    assistant('a1', 'u1', 'kept reply'),
    user('u2', 'a1', 'abandoned question'),
    assistant('a2', 'u2', 'abandoned reply'),
    user('u2b', 'a1', 'retried question'),
    assistant('a2b', 'u2b', 'retried reply'),
    boundary('b1', 'a2b'),
    user('s1', 'b1', 'summary', { isCompactSummary: true }),
    assistant('a3', 's1', 'after'),
  ];
  const rewoundText = JSON.stringify(await select(REWOUND, stitchCompactions(rewound)));
  t.ok('巻き戻しで捨てた枝は、圧縮をまたいでも戻らない',
    rewoundText.includes('kept reply') && rewoundText.includes('retried reply') && !rewoundText.includes('abandoned'));

  // バックエンドの読み口（画面・検索・取り込み）が、圧縮の前の返答を返す
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-stitch-'));
  const previous = process.env.CLAUDE_CONFIG_DIR;
  try {
    process.env.CLAUDE_CONFIG_DIR = dir;
    await fs.mkdir(path.join(dir, 'projects', 'test'), { recursive: true });
    await fs.writeFile(path.join(dir, 'projects', 'test', `${ID}.jsonl`), jsonl(chain));
    const read = await backend.getMessages(ID);
    t.ok('バックエンドの読みは、圧縮の前の返答も返す（圧縮ごとの要約の行を含む）',
      texts(read).join('|') === 'reply before first compaction|reply between compactions|reply after last compaction'
      && read.filter(m => m.kind === 'compactSummary').length === 2);
    const marks = await backend.getCompactions(ID);
    t.ok('圧縮の一覧は区切りごとに 1 件（増えも減りもしない）', marks.length === 2);
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }

  // 記録への取り込み: 記録に無かった古い行は元の位置へ入り、末尾の新しい行は今までどおり足す
  const row = (uuid, role = 'assistant') => ({ uuid, role, text: `text ${uuid}`, at: '2026-10-01T00:00:00Z' });
  const prefixed = (uuid, extra = {}) => ({ ...row(uuid), uuid: `claude:n1:${uuid}`, backend: 'claude', ...extra });
  const order = record => record.messages.map(m => m.uuid.replace('claude:n1:', '')).join();
  const old = { nativeId: 'n1', base: 0, messages: [prefixed('c'), prefixed('d')] };
  mergeMessages(old, [row('a', 'user'), row('b'), row('c'), row('d'), row('e')], 'claude');
  t.ok('後から読めた古い行を元の位置へ差し込み、末尾の新しい行は後ろへ足す', order(old) === 'a,b,c,d,e' && old._dirty === true);
  const gap = { nativeId: 'n1', base: 0, messages: [prefixed('a'), prefixed('d')] };
  mergeMessages(gap, [row('a'), row('b'), row('c'), row('d')], 'claude');
  t.ok('間が抜けていた行は、前の行の直後（読んだ順）に入る', order(gap) === 'a,b,c,d');
  const tail = { nativeId: 'n1', base: 0, messages: [prefixed('a'), { ...row('pending', 'user') }] };
  mergeMessages(tail, [row('a'), row('b')], 'claude');
  t.ok('ネイティブにまだ無い記録の行（送ったばかりの発言）は動かさず、新しい行はこれまでどおり末尾に足す', order(tail) === 'a,pending,b');
  const same = { nativeId: 'n1', base: 0, messages: [prefixed('a'), prefixed('b')] };
  mergeMessages(same, [row('a'), row('b')], 'claude');
  t.ok('変わらなければ保存の印を付けない', !same._dirty && order(same) === 'a,b');
  const based = { nativeId: 'n2', base: 1, messages: [{ uuid: 'host', role: 'user', text: 'kept' }, { ...prefixed('c'), uuid: 'claude:n2:c' }] };
  mergeMessages(based, [row('b'), row('c')], 'claude');
  t.ok('引き継ぎの前の区間（base）は動かさない', based.messages[0].uuid === 'host' && based.messages.map(m => m.uuid).join() === 'host,claude:n2:b,claude:n2:c');

  // 蒸留した行の読み直し: まとめて読み、選び直しでは覚えた行を読み直さない
  const hdir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-hydrate-'));
  try {
    const file = path.join(hdir, 'h.jsonl');
    const lines = Array.from({ length: 40 }, (_, i) => JSON.stringify({ uuid: `r${i}`, type: 'assistant', message: { role: 'assistant', content: `body ${i}` } }));
    await fs.writeFile(file, lines.join('\n') + '\n');
    const index = new Map();
    let offset = 0;
    const slimRows = lines.map((line, i) => {
      const slim = { role: 'assistant', content: 'slim' };
      index.set(slim, { offset, len: Buffer.byteLength(line) });
      offset += Buffer.byteLength(line) + 1;
      return { uuid: `r${i}`, message: slim };
    });
    let opens = 0, reads = 0;
    const io = { open: async (f, mode) => { opens++; const h = await fs.open(f, mode); return { read: (...a) => { reads++; return h.read(...a); }, close: () => h.close() }; } };
    const done = new WeakMap();
    const first = await hydrateSlim(io, file, slimRows, index, done);
    t.ok('蒸留した行を本物の message に戻す（まとめて読んでも順と中身は同じ）', first > 0 && reads === 40 && slimRows.every((m, i) => m.message.content === `body ${i}`));
    const again = slimRows.map(m => ({ uuid: m.uuid, message: [...index.keys()][+m.uuid.slice(1)] }));
    const second = await hydrateSlim(io, file, again, index, done);
    t.ok('選び直しでは覚えた行を読み直さない（ファイルを開きもしない）', second === first && reads === 40 && opens === 1 && again.every((m, i) => m.message.content === `body ${i}`));
    const swapped = [{ uuid: 'other', message: [...index.keys()][0] }];
    t.ok('別の行に差し替わっていたら -1（呼び出し側は読み直す）', await hydrateSlim(io, file, swapped, index, new WeakMap()) === -1);
  } finally {
    await fs.rm(hdir, { recursive: true, force: true });
  }
}
