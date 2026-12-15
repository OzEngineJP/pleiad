// 外で作った会話の「作成元」の判定（core/external-origin.mjs）。見本の記録はすべて作り物で、本物の会話は使わない。
// 表（entrypoint・originator -> 作成元）・記録の先頭の読み・続きの印（Pleiad で続けた最初の発言）・足された分だけの読み直しを見る
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listThreads } from '../../core/backends/codex-list.mjs';
import {
  claudeOrigin, codexOrigin, claudeEntrypointOf, codexMetaOf, handoffUuidOf, readHead,
  createClaudeOrigins, createCodexOrigins,
} from '../../core/external-origin.mjs';

export const name = 'external-origin';
export const title = '外で作った会話の作成元: 入口の表・記録の先頭の読み・Pleiad で続けた印・足された分だけの読み直し';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const lines = (...entries) => `${entries.map(entry => JSON.stringify(entry)).join('\n')}\n`;
const typed = (uuid, entrypoint, text = 'こんにちは', extra = {}) => ({ type: 'user', uuid, entrypoint, message: { role: 'user', content: text }, ...extra });

export default async function (t) {
  // ---- Claude: entrypoint の表
  t.ok('cli はターミナル', same(claudeOrigin('cli'), { by: 'external', place: 'terminal' }));
  t.ok('claude-vscode は VS Code', same(claudeOrigin('claude-vscode'), { by: 'external', place: 'vscode' }));
  t.ok('claude-desktop はアプリ', same(claudeOrigin('claude-desktop'), { by: 'external', place: 'app' }));
  t.ok('sdk-ts は Pleiad（印を付けない）', claudeOrigin('sdk-ts').by === 'pleiad');
  t.ok('entrypoint の無い記録は Pleiad の外（場所は不明）', same(claudeOrigin(''), { by: 'external', place: 'unknown' }) && same(claudeOrigin(undefined), { by: 'external', place: 'unknown' }));
  t.ok('知らない入口も Pleiad の外（場所は不明）', same(claudeOrigin('something-new'), { by: 'external', place: 'unknown' }));
  t.ok('claude -p・sdk-cli・action は人が打たない会話', ['sdk-cli', 'claude-print', 'github-action', 'mcp'].every(ep => claudeOrigin(ep).by === 'automated'));
  t.ok('大文字でも同じ', claudeOrigin('CLI').place === 'terminal');

  // ---- Codex: originator・source の表
  t.ok('agent-host は Pleiad', codexOrigin({ originator: 'agent-host', source: 'appServer' }).by === 'pleiad');
  t.ok('codex_cli_rs はターミナル', same(codexOrigin({ originator: 'codex_cli_rs', source: 'cli' }), { by: 'external', place: 'terminal' }));
  t.ok('VS Code の拡張は VS Code', codexOrigin({ originator: 'codex_vscode', source: 'vscode' }).place === 'vscode');
  t.ok('Codex アプリはアプリ', codexOrigin({ originator: 'Codex Desktop', source: 'vscode' }).place === 'app');
  t.ok('codex exec は人が打たない会話', codexOrigin({ originator: 'codex_exec', source: 'exec' }).by === 'automated');
  t.ok('source がオブジェクト（サブエージェント）も人が打たない会話', codexOrigin({ originator: 'codex_cli_rs', source: { subagent: 'review' } }).by === 'automated');
  t.ok('originator が無くても source で分かる', codexOrigin({ source: 'cli' }).place === 'terminal' && codexOrigin({ source: 'vscode' }).place === 'vscode');
  t.ok('何も分からなければ Pleiad の外（場所は不明）', same(codexOrigin({}), { by: 'external', place: 'unknown' }) && same(codexOrigin(), { by: 'external', place: 'unknown' }));

  // ---- 記録の先頭の読み
  t.ok('先頭の発言の entrypoint を拾う', claudeEntrypointOf(lines({ type: 'summary' }, typed('u1', 'cli'))) === 'cli');
  t.ok('発言がまだ無い記録は null（あとで読み直す）', claudeEntrypointOf('') === null && claudeEntrypointOf(null) === null);
  t.ok('entrypoint の無い発言だけなら空（Pleiad の外）', claudeEntrypointOf(lines({ type: 'user', uuid: 'a', message: { content: 'x' } })) === '');
  t.ok('発言の行がまだ無い書きかけ（summary・file-history-snapshot だけ）は null（決めずにあとで読み直す）',
    claudeEntrypointOf(lines({ type: 'summary', summary: 's' }, { type: 'file-history-snapshot', messageId: 'm' })) === null);
  t.ok('発言の 1 行目が窓より長く entrypoint が見えなくても、発言があれば空（Pleiad の外）', claudeEntrypointOf(`{"type":"user","message":{"content":"${'x'.repeat(5000)}`) === '');
  t.ok('1 行目が先頭の窓より長くても字面から拾う', claudeEntrypointOf(`{"type":"user","entrypoint":"claude-vscode","message":{"content":"${'x'.repeat(5000)}`) === 'claude-vscode');
  t.ok('壊れた行は読み飛ばす', claudeEntrypointOf(`{broken\n${JSON.stringify(typed('u1', 'cli'))}\n`) === 'cli');
  t.ok('Codex の先頭 session_meta を読む', same(codexMetaOf(lines({ type: 'session_meta', payload: { originator: 'codex_cli_rs', source: 'cli' } })), { originator: 'codex_cli_rs', source: 'cli' }));
  t.ok('session_meta が無ければ null', codexMetaOf('') === null && codexMetaOf(lines({ type: 'event_msg' })) === null);

  // ---- 続きの印: Pleiad（入口 sdk-ts）から送った最初の人の発言
  t.ok('sdk-ts の人の発言は印の対象', handoffUuidOf(JSON.stringify(typed('h1', 'sdk-ts'))) === 'h1');
  t.ok('画像だけの発言も対象', handoffUuidOf(JSON.stringify({ type: 'user', uuid: 'h2', entrypoint: 'sdk-ts', message: { content: [{ type: 'image', source: {} }] } })) === 'h2');
  t.ok('cli の発言は対象外', handoffUuidOf(JSON.stringify(typed('c1', 'cli'))) === null);
  t.ok('空の発言・メタ行・サブエージェントの行・結果の行は対象外', [
    typed('e1', 'sdk-ts', '  '), typed('e2', 'sdk-ts', 'x', { isMeta: true }), typed('e3', 'sdk-ts', 'x', { isSidechain: true }),
    { type: 'user', uuid: 'e4', entrypoint: 'sdk-ts', message: { content: [{ type: 'tool_result', content: 'ok' }] } },
    { type: 'assistant', uuid: 'e5', entrypoint: 'sdk-ts', message: { content: 'x' } },
  ].every(entry => handoffUuidOf(JSON.stringify(entry)) === null));
  t.ok('uuid の無い行は対象外・壊れた行で落ちない', handoffUuidOf(JSON.stringify({ type: 'user', entrypoint: 'sdk-ts', message: { content: 'x' } })) === null && handoffUuidOf('{"sdk-ts" broken') === null);

  // ---- 記録の置き場から引く（作り物の記録）
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-ext-origin-'));
  try {
    const projects = path.join(root, 'projects');
    const put = async (dir, id, body) => { await fs.mkdir(path.join(projects, dir), { recursive: true }); await fs.writeFile(path.join(projects, dir, `${id}.jsonl`), body); };
    await put('proj-a', 'c-cli', lines({ type: 'summary' }, typed('u1', 'cli')));
    await put('proj-a', 'c-ide', lines(typed('u1', 'claude-vscode')));
    await put('proj-b', 'c-own', lines(typed('u1', 'sdk-ts')));
    await put('proj-b', 'c-old', lines({ type: 'user', uuid: 'u1', message: { content: '古い記録' } }));
    await put('proj-b', 'c-empty', '');
    await put('proj-b', 'c-summary-only', lines({ type: 'summary', summary: '書きかけ' }));
    await put('proj-b', 'c-ext-continued', lines(typed('u1', 'cli'), { type: 'assistant', uuid: 'a1', message: { content: 'はい' } }, typed('u2', 'sdk-ts', '続きです'), typed('u3', 'sdk-ts', 'もう一つ')));

    const claude = createClaudeOrigins({ projects: () => projects });
    const found = await claude.lookup(['c-cli', 'c-ide', 'c-own', 'c-old', 'c-empty', 'c-summary-only', 'c-missing']);
    t.ok('発言の行がまだ無い書きかけは答えない（外と決めて覚えない）', !found.has('c-summary-only'));
    t.ok('ターミナルの会話', found.get('c-cli')?.place === 'terminal');
    t.ok('VS Code の会話', found.get('c-ide')?.place === 'vscode');
    t.ok('Pleiad の会話は by: pleiad', found.get('c-own')?.by === 'pleiad');
    t.ok('入口が記録に無い古い会話は Pleiad の外（場所は不明）', found.get('c-old')?.place === 'unknown');
    t.ok('空の記録・記録が見つからない会話は答えない（あとで読み直す）', !found.has('c-empty') && !found.has('c-missing'));

    // 先頭は書き換わらないので覚える（記録が消えても同じ答え）
    await fs.rm(path.join(projects, 'proj-a', 'c-cli.jsonl'));
    t.ok('引いた会話は覚えて、もう読まない', (await claude.lookup(['c-cli'])).get('c-cli')?.place === 'terminal');
    await put('proj-b', 'c-empty', lines(typed('u1', 'claude-desktop')));
    t.ok('空だった記録は、発言が書かれたあとで引ける', (await claude.lookup(['c-empty'])).get('c-empty')?.place === 'app');
    await fs.appendFile(path.join(projects, 'proj-b', 'c-summary-only.jsonl'), lines(typed('u1', 'sdk-ts')));
    t.ok('書きかけだった Pleiad の会話は、発言が書かれたあとで Pleiad の会話と引ける', (await claude.lookup(['c-summary-only'])).get('c-summary-only')?.by === 'pleiad');

    // ---- 続きの印を差す位置
    t.ok('Pleiad で続けていない外の会話には印が無い', (await claude.handoff('c-ide')) === null);
    const continued = await claude.handoff('c-ext-continued');
    t.ok('続けた最初の発言の手前に印を差す', continued?.beforeMessageId === 'u2', JSON.stringify(continued));
    await fs.appendFile(path.join(projects, 'proj-b', 'c-ext-continued.jsonl'), lines(typed('u4', 'sdk-ts', 'さらに')));
    t.ok('見つけた印は動かない（後から足された発言に移らない）', (await claude.handoff('c-ext-continued'))?.beforeMessageId === 'u2');

    // 足された分だけを読む: 最初は無く、後から続けた会話
    await put('proj-b', 'c-later', lines(typed('u1', 'claude-vscode'), { type: 'assistant', uuid: 'a1', message: { content: 'はい' } }));
    t.ok('最初は印が無い', (await claude.handoff('c-later')) === null);
    // 行が途中で切れた状態で読まれても、書き終わった行から拾う
    const half = JSON.stringify(typed('u9', 'sdk-ts', '後から'));
    await fs.appendFile(path.join(projects, 'proj-b', 'c-later.jsonl'), half.slice(0, 20));
    t.ok('書きかけの行は読み飛ばす', (await claude.handoff('c-later')) === null);
    await fs.appendFile(path.join(projects, 'proj-b', 'c-later.jsonl'), `${half.slice(20)}\n`);
    t.ok('書き終わった行から印を拾う', (await claude.handoff('c-later'))?.beforeMessageId === 'u9');
    t.ok('記録が見つからない会話は印が無い', (await claude.handoff('c-nowhere')) === null);

    claude.forget();
    await fs.rm(path.join(projects, 'proj-b', 'c-own.jsonl'));
    t.ok('forget で覚えを捨てる（記録が無ければ答えない）', !(await claude.lookup(['c-own'])).has('c-own'));

    // ---- Codex: 行に originator が無い版は rollout の先頭から読む
    const rollout = path.join(root, 'rollout-1.jsonl');
    await fs.writeFile(rollout, lines({ type: 'session_meta', payload: { id: 'x1', originator: 'codex_vscode', source: 'vscode' } }, { type: 'event_msg' }));
    const codex = createCodexOrigins();
    t.ok('行の originator をそのまま使う', (await codex.one({ id: 'x0', originator: 'agent-host', source: 'appServer' })).by === 'pleiad');
    const rows = [];
    const cases = [
      ['pleiad', { by: 'pleiad' }],
      ['agent-host', { by: 'pleiad' }],
      ['pleiad-desktop', { by: 'external', place: 'app' }],
      ['agent-host-cli', { by: 'external', place: 'terminal' }],
      ['Pleiad', { by: 'pleiad' }],
      ['Agent-Host', { by: 'pleiad' }],
      ['AGENT-HOST', { by: 'pleiad' }],
      ['other', { by: 'external', place: 'unknown' }],
    ];
    for (const [originator] of cases) {
      const file = path.join(root, `session-${rows.length}.jsonl`);
      await fs.writeFile(file, lines({ type: 'session_meta', payload: { originator } }));
      rows.push({ id: originator, originator, path: rollout }, { id: `file-${originator}`, path: file });
    }
    const threads = await listThreads({ request: async method => {
      t.ok('Codex の一覧を取得する', method === 'thread/list');
      return { data: rows };
    } });
    const origins = await codex.lookup(threads);
    for (const [id, origin] of cases) {
      t.ok(`thread/list の ${id} を記録より優先する`, same(origins.get(id), origin));
      t.ok(`一覧に作成元がなければ記録の ${id} で判定する`, same(origins.get(`file-${id}`), origin));
    }
    t.ok('originator が無い行は rollout の先頭 session_meta から読む', (await codex.one({ id: 'x1', path: rollout })).place === 'vscode');
    await fs.rm(rollout);
    t.ok('読んだ rollout は覚える', (await codex.one({ id: 'x1', path: rollout })).place === 'vscode');
    t.ok('rollout が読めなければ source で決める', (await codex.one({ id: 'x2', path: path.join(root, 'missing.jsonl'), source: 'cli' })).place === 'terminal');
    const many = await codex.lookup([{ id: 'a', originator: 'codex_cli_rs' }, { id: 'b', originator: 'codex_exec', source: 'exec' }, { id: 'c', originator: 'agent-host' }]);
    t.ok('まとめて引くと id ごとの Map', many.get('a').place === 'terminal' && many.get('b').by === 'automated' && many.get('c').by === 'pleiad');
    t.ok('存在しないファイルの先頭は null', (await readHead(path.join(root, 'nope.jsonl'))) === null);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
