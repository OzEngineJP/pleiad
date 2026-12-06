// フォルダーの層の委譲の設定が、委譲を実行する側に効くことを確かめる。
// そのフォルダーを作業場所にした委譲だけに効き、ほかのフォルダー・フォルダーの無い委譲には効かない。値は項目ごとに、この PC → フォルダーの順に重ねる。
// 委譲先は偽の agy（tests/lib/fake-agy.mjs。使用量とモデル一覧を返す）。外へは送らない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';

export const name = 'server-delegation-routing-folder';
export const title = '委譲の設定のフォルダーの層: 作業場所のフォルダーの委譲だけに効く・項目ごとに重ねる・外すと戻る・変更の数に数える';
const prompt = (name, args) => 'ply:' + JSON.stringify({ name, arguments: args });

export default async function (t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-routing-folder-')));
  const a = path.join(tmp, 'a'), b = path.join(tmp, 'b'), off = path.join(tmp, 'off');
  for (const dir of [a, b, off]) await fs.mkdir(dir);
  const server = await startServer({ dataDir: path.join(tmp, 'data'), env: {
    PLEIAD_BACKENDS: 'fake,antigravity', PLEIAD_AGY_BIN: `node "${path.join(ROOT, 'tests/lib/fake-agy.mjs')}"`,
    FAKE_AGY_EXTRA_MODELS: 'gemini-4-neon-high,claude-opus-5-5-high,gemini-3.8-pro-high,gemini-3.8-mini-high,gemini-3.8-nano-high,gemini-3.8-lite-high', PLEIAD_ROUTING_USAGE: 'on' } });
  const c = await open({ port: server.port, token: server.token, onEvent: async (ev, api) => {
    if (ev.type === 'permission') await api.cmd('resolvePermission', { id: ev.id, allow: true }).catch(() => {});
  } });
  const invoke = (op, args) => c.cmd('invoke', { op, args });
  const setAt = (folder, value) => invoke('settings.set', { key: 'delegationRouting', value, scope: 'folder', folder });
  // 子の完了通知が依頼元の会話で走っている間は、その会話で次のターンを始められない。空くまで待って頼み直す
  const turnOn = async (sessionId, text) => {
    for (let i = 0; ; i++) {
      try { return sessionId ? await c.runTurn({ sessionId, prompt: text }) : await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: text }); }
      catch (e) { if (i > 200 || !/切り替え中|実行中|running/.test(e.message)) throw e; await sleep(50); }
    }
  };
  const call = async (sessionId, args) => {
    const from = c.mark();
    const turn = await turnOn(sessionId, prompt('pleiad_delegate', args));
    const id = sessionId ?? turn.sessionId;
    const ev = await c.waitFor(e => e.type === 'tool.result' && e.sessionId === id, { from, ms: 60000 });
    let data = null;
    try { data = JSON.parse(ev.text); } catch { /* エラーは文 */ }
    return { sessionId: id, isError: ev.isError, text: ev.text, data };
  };
  /** 使用量の見回りが、その候補を読んで使えると返すまで待つ（フォルダーの層だけの候補も読む） */
  const settle = async () => { await c.cmd('delegationRouting', { refresh: true }); await sleep(300); };
  try {
    await c.cmd('authStatus', { backend: 'antigravity', probe: true });
    await settle();
    const first = await call(null, { kind: 'trivial', task: 'agy-folder-first' });
    const sid = first.sessionId;
    const model = r => r.data?.routing?.target?.model;
    t.ok('土台: フォルダーの層が無ければ、この PC の設定で選ぶ（t1 の先頭の gemini）', !first.isError && model(first) === 'gemini-4-neon-high', first.text.slice(0, 200));

    // ---- フォルダー a の層: t1 の候補だけを変える
    await setAt(a, { tiers: { t1: ['antigravity:gemini-3.8-lite-high'] } });
    await settle();
    const inA = await call(sid, { kind: 'trivial', task: 'agy-folder-a', cwd: a });
    t.ok('そのフォルダーを作業場所にした委譲には、フォルダーの層の候補が効く', !inA.isError && model(inA) === 'gemini-3.8-lite-high', inA.text.slice(0, 300));
    const inB = await call(sid, { kind: 'trivial', task: 'agy-folder-b', cwd: b });
    t.ok('層を持たないほかのフォルダーの委譲には効かない', !inB.isError && model(inB) === 'gemini-4-neon-high', inB.text.slice(0, 300));
    const none = await call(sid, { kind: 'trivial', task: 'agy-folder-none' });
    t.ok('フォルダーを書かない委譲（依頼元の作業場所）にも効かない', !none.isError && model(none) === 'gemini-4-neon-high', none.text.slice(0, 300));

    // ---- 項目ごとに重ねる: この PC で変えた項目と、フォルダーの層の項目は別々に効く
    await invoke('settings.set', { key: 'delegationRouting', value: { tiers: { t1: ['antigravity:gemini-3.8-mini-high'] }, avoidPercent: 40 } });
    await settle();
    const pc = await call(sid, { kind: 'trivial', task: 'agy-folder-pc', cwd: b });
    t.ok('この PC の変更は、層を持たないフォルダーに効く', !pc.isError && model(pc) === 'gemini-3.8-mini-high', pc.text.slice(0, 300));
    const stillA = await call(sid, { kind: 'trivial', task: 'agy-folder-a2', cwd: a });
    t.ok('フォルダーの層が持つ項目（t1 の候補）はこの PC の変更より狭い層が勝つ', !stillA.isError && model(stillA) === 'gemini-3.8-lite-high', stillA.text.slice(0, 300));
    const layers = (await c.cmd('prefs')).scopes;
    t.ok('層には変えた項目だけが入り、この PC の項目は写らない', JSON.stringify(Object.keys(layers.folders[a]?.delegationRouting ?? {})) === '["tiers"]'
      && layers.host.delegationRouting?.avoidPercent === 40, JSON.stringify(layers));

    // ---- 帯のフォルダー一覧の「変更 n 件」に数える
    const defaults = (await invoke('settings.get', { key: 'repoDefaults' })).value;
    t.ok('フォルダーの層の委譲の設定を、フォルダーの変更として数える（repoDefaults の行に 1 件）', Object.keys(defaults[a] ?? {}).length === 1 && Object.hasOwn(defaults[a], 'delegationRouting'), JSON.stringify(defaults));

    // ---- 自動の選択をそのフォルダーだけ切る
    await setAt(off, { enabled: false });
    const noAuto = await call(sid, { kind: 'trivial', task: 'agy-folder-off', cwd: off });
    t.ok('層で自動の選択を切ったフォルダーでは、backend を書くよう断る', noAuto.isError && noAuto.text.includes('backend'), noAuto.text.slice(0, 200));
    const otherOn = await call(sid, { kind: 'trivial', task: 'agy-folder-on', cwd: b });
    t.ok('ほかのフォルダーでは自動の選択が続く', !otherOn.isError && model(otherOn) === 'gemini-3.8-mini-high', otherOn.text.slice(0, 200));
    const pinnedOff = await call(sid, { kind: 'trivial', backend: 'fake', task: 'echo:PINNED', cwd: off });
    t.ok('固定の委譲（backend を書く）は、切ったフォルダーでも通る', !pinnedOff.isError && pinnedOff.data?.routing?.mode === 'pinned', pinnedOff.text.slice(0, 200));

    // ---- 層から外すと、この PC の設定へ戻る
    await invoke('settings.reset', { key: 'delegationRouting', scope: 'folder', folder: a });
    await invoke('settings.reset', { key: 'delegationRouting', scope: 'folder', folder: off });
    const back = await call(sid, { kind: 'trivial', task: 'agy-folder-back', cwd: a });
    t.ok('層から外すと、そのフォルダーの委譲もこの PC の設定に戻る', !back.isError && model(back) === 'gemini-3.8-mini-high', back.text.slice(0, 300));
    const afterReset = (await invoke('settings.get', { key: 'repoDefaults' })).value;
    t.ok('外した層は変更の数からも消える', !Object.hasOwn(afterReset[a] ?? {}, 'delegationRouting') && !Object.hasOwn(afterReset[off] ?? {}, 'delegationRouting'), JSON.stringify(afterReset));
    // 後片付け: 走っている子を止める
    for (const task of await c.cmd('agentTasks')) if (['queued', 'running'].includes(task.status)) await c.cmd('cancelAgentTask', { taskId: task.taskId }).catch(() => {});
  } finally {
    c.close(); await server.stop();
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});   // 子が掴んでいても試験は落とさない
  }
}
