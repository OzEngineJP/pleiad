// pleiad_delegate の model の扱い（core/server.mjs の prepare）。fake でサーバー全体を通す。LLM は呼ばない
//   - 一覧の id はそのまま
//   - 正式な ID は一致する行へ読み替え、未掲載の名前はそのまま CLI に渡す
//   - model を書かなければ今までどおり既定
import fs from 'node:fs/promises';
import fss from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';

export const name = 'server-delegation-model-name';
export const title = 'pleiad_delegate の明示モデルは一覧で裁かず、文字列のまま渡す';
const prompt = (name, args) => 'ply:' + JSON.stringify({ name, arguments: args });

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-delegation-model-name-'));
  // 一覧をファイルから読ませ、models() の呼び出しを <file>.calls に記録させる
  // （正式な ID の読み替えで、取り直し（{ refresh }）が走らないことを確かめる）
  const modelsFile = path.join(scratch, 'fake-models.json');
  const same = { fast: {}, smart: {}, tiny: {} };
  fss.writeFileSync(modelsFile, JSON.stringify({ normal: same, refreshed: same }));
  const server = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_FAKE_MODELS: modelsFile } });
  const c = await open({ port: server.port, token: server.token });
  const call = async (sessionId, name, args) => {
    const from = c.mark();
    await c.runTurn({ sessionId, prompt: prompt(name, args) });
    const ev = await c.waitFor(e => e.type === 'tool.result' && e.sessionId === sessionId, { from, ms: 60000 });
    return ev.isError ? { error: ev.text } : JSON.parse(ev.text);
  };
  const tasks = async () => c.cmd('agentTasks');
  const taskOf = async taskId => {
    for (let i = 0; i < 200; i++) { const r = (await tasks()).find(x => x.taskId === taskId); if (r) return r; await sleep(50); }
    return null;
  };
  let parent;
  // 依頼元へ完了通知が届き、依頼元のターンが終わるまで待つ（その間に依頼元で次のターンを始めない）
  const settle = async taskId => {
    for (let i = 0; i < 1200; i++) {
      const r = (await tasks()).find(x => x.taskId === taskId);
      if (r && !['queued', 'running', 'cancelling'].includes(r.status) && !['none', 'pending', 'delivering'].includes(r.notification)) break;
      await sleep(50);
    }
    for (let i = 0; i < 200 && (await c.cmd('running')).turns.some(x => x.sessionId === parent); i++) await sleep(50);
  };
  try {
    const first = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: prompt('pleiad_delegate', { kind: 'mechanical', backend: 'fake', model: 'fast', task: 'echo:A' }) });
    parent = first.sessionId;
    const plain = JSON.parse(first.events.find(e => e.type === 'tool.result').text);
    t.ok('一覧の id はそのまま子のモデルになり、注意は出ない', (await taskOf(plain.taskId))?.model === 'fast' && !plain.modelWarning, JSON.stringify(plain.modelWarning ?? null));
    await settle(plain.taskId);

    const callsBefore = fss.existsSync(`${modelsFile}.calls`) ? fss.readFileSync(`${modelsFile}.calls`, 'utf8') : '';
    const official = await call(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'fake', model: 'fake-smart-3-5', task: 'echo:B' });
    const officialTask = official.taskId ? await taskOf(official.taskId) : null;
    t.ok('正式な ID は正確に一致する一覧の行へ読み替える', !official.error && officialTask?.model === 'smart', JSON.stringify(official).slice(0, 300));
    if (official.taskId) await settle(official.taskId);
    // 指定した名前の確認のために一覧を取り直さない
    const callsAfter = fss.existsSync(`${modelsFile}.calls`) ? fss.readFileSync(`${modelsFile}.calls`, 'utf8') : '';
    t.ok('正式な ID の確認で取り直し（{ refresh }）は走らない',
      !callsAfter.slice(callsBefore.length).includes('refresh'), callsAfter.slice(callsBefore.length).trim().split('\n').join(',') || '(無し)');

    const before = (await tasks()).length;
    const unknown = await call(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'fake', model: 'no-such-model', task: 'echo:C' });
    t.ok('未掲載モデルもそのまま子へ渡す', !unknown.error && (await taskOf(unknown.taskId))?.model === 'no-such-model', JSON.stringify(unknown));
    t.ok('未掲載モデルでは、断らずに注意と選べる名前が返る', unknown.modelWarning?.code === 'model_not_in_list'
      && unknown.modelWarning.model === 'no-such-model' && unknown.modelWarning.backend === 'fake'
      && Array.isArray(unknown.modelWarning.models) && unknown.modelWarning.models.includes('fast') && unknown.modelWarning.models.includes('smart')
      && typeof unknown.modelWarning.message === 'string' && unknown.modelWarning.message.length > 0, JSON.stringify(unknown.modelWarning ?? null));
    await settle(unknown.taskId);
    t.ok('未掲載モデルの子を 1 件だけ作る', (await tasks()).length === before + 1);
    const withEffort = await call(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'fake', model: 'future-model', effort: 'future-effort', task: 'echo:E' });
    const withEffortTask = await taskOf(withEffort.taskId);
    t.ok('未掲載モデルの明示した段を一覧で断らない', !withEffort.error && withEffortTask?.effort === 'future-effort', JSON.stringify(withEffort));
    await settle(withEffort.taskId);

    // 窓の指定つきの名前（'opus[1m]' の [1m]・'[200k]'）は、指定を除いた名前の行と同じものとして扱う。一覧に無い名前は指定があっても注意する
    const sized = await call(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'fake', model: 'smart[1m]', task: 'echo:G' });
    t.ok('一覧の行に [1m] を付けた名前は「一覧に無い」注意を出さない', !sized.error && !sized.modelWarning, JSON.stringify(sized.modelWarning ?? sized));
    await settle(sized.taskId);
    const sizedLower = await call(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'fake', model: 'fast[200k]', task: 'echo:H' });
    t.ok('[200k] の指定でも同じ', !sizedLower.error && !sizedLower.modelWarning, JSON.stringify(sizedLower.modelWarning ?? sizedLower));
    await settle(sizedLower.taskId);
    const sizedUnknown = await call(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'fake', model: 'no-such-model[1m]', task: 'echo:I' });
    t.ok('一覧に無い名前は [1m] を付けても注意する', sizedUnknown.modelWarning?.code === 'model_not_in_list', JSON.stringify(sizedUnknown.modelWarning ?? sizedUnknown));
    await settle(sizedUnknown.taskId);

    // 一覧そのものが読めていない（既定の行だけ）ときは、一覧に無いと決めつけず「確かめられなかった」という注意にする
    fss.writeFileSync(modelsFile, JSON.stringify({ normal: {}, refreshed: {} }));
    const unreadable = await call(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'fake', model: 'uncharted-model', task: 'echo:F' });
    t.ok('一覧を読めていないときも受け付け、注意は「確かめられなかった」になる', !unreadable.error
      && unreadable.modelWarning?.code === 'model_list_unverified' && unreadable.modelWarning.models === null
      && typeof unreadable.modelWarning.message === 'string' && unreadable.modelWarning.message.length > 0, JSON.stringify(unreadable.modelWarning ?? unreadable));
    await settle(unreadable.taskId);

    const unset = await call(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:D' });
    const unsetTask = await taskOf(unset.taskId);
    await settle(unset.taskId);
    t.ok('model を書かなければ今までどおり既定（空）', !unset.error && (unsetTask?.model ?? '') === '', JSON.stringify(unsetTask?.model));

    // 難しさ（difficulty）は委譲先を自動で選ばせるときだけ。backend を固定したなら断る（子は作らない）
    const countBefore = (await tasks()).length;
    const pinnedDifficulty = await call(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'fake', difficulty: 'high', task: 'echo:J' });
    t.ok('backend を固定したときの difficulty は断り、子を作らない', typeof pinnedDifficulty.error === 'string' && pinnedDifficulty.error.includes('difficulty')
      && (await tasks()).length === countBefore, JSON.stringify(pinnedDifficulty).slice(0, 300));
  } finally { c.close(); await server.stop(); await fs.rm(scratch, { recursive: true, force: true }); }
}
