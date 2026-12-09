import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { recordBackendShapeMismatch } from '../../core/backend-shape-diagnostics.mjs';
import { promptShape, observePromptShape, resetPromptShapes } from '../../core/backends/claude-prompt-shape.mjs';
import { readTurnRejections } from '../../core/backends/codex-rejections.mjs';
import { invalidSubagentTranscript, invalidQueuedCommandTranscript } from '../../core/backends/claude-normalize.mjs';

export const name = 'backend-shape-diagnostics';
export const title = '外部エージェントの非公開形式の不一致を一度だけ安全に記録する';

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-backend-shape-'));
  const log = path.join(dir, 'backend-shape-errors.log');
  const turn = 'turn-1';
  const meta = JSON.stringify({ type: 'session_meta', payload: { cli_version: '0.156.1', cwd: 'C:/SECRET-PATH' } });
  const row = JSON.stringify({ type: 'response_item', payload: { type: 'message', internal_chat_message_metadata_passthrough: { turn_id: turn }, content: [] } });
  try {
    const file = path.join(dir, 'rollout.jsonl');
    await fs.writeFile(file, meta + '\n' + row + '\n');
    t.ok('正常な rollout は記録しない', (await readTurnRejections({ file, from: 0, turnId: turn, dataDir: dir, waits: [] })).length === 0 && !(await fs.stat(log).catch(() => null)));

    await fs.writeFile(file, row + '\n');
    await readTurnRejections({ file, from: 0, turnId: turn, dataDir: dir, waits: [] });
    await readTurnRejections({ file, from: 0, turnId: turn, dataDir: dir, waits: [] });
    let records = (await fs.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    t.ok('session_meta 欠落は同じ版・種類につき一度', records.length === 1 && records[0].kind === 'rollout-session-meta');

    await fs.writeFile(file, meta + '\n' + JSON.stringify({ type: 'response_item', payload: { type: 'message', content: [] } }) + '\n');
    await readTurnRejections({ file, from: 0, turnId: turn, dataDir: dir, waits: [] });
    records = (await fs.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    t.ok('このターンの turn_id が無ければ検知した版とともに記録', records.length === 2 && records[1].kind === 'rollout-turn-id' && records[1].detectedVersion === '0.156.1');

    await recordBackendShapeMismatch({ dataDir: dir, backend: 'claude', kind: 'subagent-shape', detectedVersion: 'SECRET C:/PRIVATE' });
    await recordBackendShapeMismatch({ dataDir: dir, backend: 'claude', kind: 'subagent-shape', detectedVersion: 'SECRET C:/PRIVATE' });
    const text = await fs.readFile(log, 'utf8');
    records = text.trim().split('\n').map(JSON.parse);
    t.ok('秘密とパスは記録されず版は検証される', records.length === 3 && records[2].detectedVersion === 'unknown' && !text.includes('SECRET') && !text.includes('PRIVATE') && !text.includes('C:/'));
    t.ok('記録項目は限定される', records.every(r => Object.keys(r).sort().join() === 'at,backend,detectedVersion,kind,verifiedVersion'));

    const goodSub = JSON.stringify({ type: 'user', uuid: 'u1', parentUuid: null, message: { role: 'user', content: 'secret' }, version: '2.1.282' }) + '\n';
    const goodQueued = JSON.stringify({ type: 'attachment', uuid: 'q1', attachment: { type: 'queued_command', prompt: 'secret' }, version: '2.1.282' }) + '\n';
    t.ok('Claude の正常な transcript の形は通す', !invalidSubagentTranscript(goodSub) && !invalidQueuedCommandTranscript(goodQueued));
    t.ok('Claude の壊れた transcript の形を検知する', invalidSubagentTranscript('{"type":"user","message":{}}\n') && invalidQueuedCommandTranscript('{"type":"attachment","attachment":{"type":"queued_command"}}\n'));

    // bot のターンの system prompt の append・ツールの一覧が前のターンから変わったら、変わった部分のハッシュだけを 1 行残す
    resetPromptShapes();
    const dir2 = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-prompt-shape-'));
    try {
      const rec = (row) => recordBackendShapeMismatch({ dataDir: dir2, backend: 'claude', detectedVersion: null, ...row });
      const shape = (bot, tools) => promptShape({ parts: { bot, control: 'CONTROL-SECRET-TEXT' }, tools });
      const file2 = path.join(dir2, 'backend-shape-errors.log');
      const lines = async () => (await fs.readFile(file2, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(JSON.parse);
      t.ok('prompt の形: 最初のターン（基準が無い）は残さない', (await observePromptShape({ sessionId: 's1', shape: shape('A', ['Bash', 'Read']), record: rec })).length === 0 && (await lines()).length === 0);
      t.ok('prompt の形: 同じ内容・ツール名の順違いは残さない', (await observePromptShape({ sessionId: 's1', shape: shape('A', ['Read', 'Bash']), record: rec })).length === 0 && (await lines()).length === 0);
      t.ok('prompt の形: append が変わったら、その部分の名前だけを返す', (await observePromptShape({ sessionId: 's1', shape: shape('B', ['Read', 'Bash']), record: rec })).join() === 'bot');
      t.ok('prompt の形: ツールの一覧が変わったら tools を返す', (await observePromptShape({ sessionId: 's1', shape: shape('B', ['Read', 'Bash', 'Grep']), record: rec })).join() === 'tools');
      const rows = await lines();
      const raw = await fs.readFile(file2, 'utf8');
      t.ok('prompt の形: 変わったときだけ 1 行ずつ残り、部分の名前と 12 桁のハッシュだけで、本文を含まない',
        rows.length === 2 && rows.every((r) => r.kind === 'bot-prompt-shape' && r.detail.changed.length === 1 && Object.values({ ...r.detail.now, ...r.detail.was }).every((h) => /^[0-9a-f]{12}$/.test(h)))
        && rows[0].detail.changed[0] === 'bot' && rows[1].detail.changed[0] === 'tools' && !raw.includes('CONTROL-SECRET-TEXT') && !raw.includes('Grep'));
      await recordBackendShapeMismatch({ dataDir: dir2, backend: 'claude', kind: 'bot-prompt-shape', detail: { changed: ['bot'], now: { bot: 'C:/SECRET-PATH' } } });
      await recordBackendShapeMismatch({ dataDir: dir2, backend: 'claude', kind: 'bot-prompt-shape' });
      t.ok('prompt の形: ハッシュの形でない値・detail の無い行は残さない', (await lines()).length === 2 && !(await fs.readFile(file2, 'utf8')).includes('SECRET-PATH'));
    } finally { await fs.rm(dir2, { recursive: true, force: true }); }
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
