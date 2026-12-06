// 会話の「エージェントとモデルを自動で選ぶ」（autoPick）をサーバー全体で確かめる。
// 委譲先は偽の agy（tests/lib/fake-agy.mjs。使用量とモデル一覧を返す）と手元の偽物（fake）。本物の自動選択のサービス・LLM へは送らない。
//   - 入れると手で選んでいた値（agent・model・effort・account・endpoint）を控え、次のターンから委譲の設定の順で選ぶ（承認モードは選ばない）
//   - 切ると控えた値を次のターンの予約として戻す（入れる→切るで元の値）
//   - 上限で止まった候補は、次のターンで飛ばして次の候補へ替える。使える間は選んだものをそのまま使う
//   - 新しい会話を autoPick で始められる（AI は入れられない。それは tests/unit/ops-conversations.mjs）
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { modePosition, scopeRank, autonomyRank } from '../../core/modes.mjs';
import { backend as antigravity } from '../../core/backends/antigravity.mjs';
import { backend as fakeBackend } from '../../core/backends/fake.mjs';

export const name = 'server-auto-pick';
export const title = '会話の自動選択（autoPick）: 入れる・切って元に戻す・上限で次の候補へ・承認モードは選ばない・新しい会話';

const FLASH = 'antigravity:gemini-3.8-flash-high';

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-autopick-'));
  const server = await startServer({ dataDir: scratch, env: {
    PLEIAD_BACKENDS: 'fake,antigravity', PLEIAD_AGY_BIN: `node "${path.join(ROOT, 'tests/lib/fake-agy.mjs')}"`,
    FAKE_AGY_EXTRA_MODELS: 'gemini-4-neon-high,claude-opus-5-5-high,gemini-3.8-flash-high,gemini-3.8-pro-high,gemini-3.8-mini-high,gemini-3.8-nano-high',
    PLEIAD_ROUTING_USAGE: 'on' } });
  const c = await open({ port: server.port, token: server.token, onEvent: async (ev, api) => {
    if (ev.type === 'permission') await api.cmd('resolvePermission', { id: ev.id, allow: true }).catch(() => {});
  } });
  const row = async id => (await c.cmd('listSessions')).find(x => x.id === id);
  const send = async (sessionId, text) => {
    for (let i = 0; ; i++) {
      try { return await c.runTurn({ sessionId, prompt: text }, { ms: 60_000 }); }
      catch (e) { if (i > 200 || !/切り替え中|実行中|running/.test(e.message)) throw e; await sleep(50); }
    }
  };
  try {
    let state;
    for (let i = 0; i < 200; i++) {
      state = await c.cmd('delegationRouting');
      if (state.candidates.find(x => x.candidate === FLASH)?.usable) break;
      await sleep(100);
    }
    // implement の行は難しさによらず t1 を使い、t1 は agy の flash → fake:fast の順にする
    await c.cmd('setDelegationRouting', { settings: { table: { implement: ['t1', 't1', 't1'] }, tiers: { t1: [FLASH, 'fake:fast'] } } });

    // ---- 入れる: 手で選んでいた値を控え、次のターンから委譲の設定の順で選ぶ。承認モードは選ばない
    const sid = (await c.cmd('newSession', { backend: 'fake', cwd: ROOT, mode: 'default' })).sessionId;
    const before = await row(sid);
    t.ok('（準備）手で選んだ会話は autoPick を持たない', before?.backend === 'fake' && !before.autoPick, JSON.stringify(before?.autoPick));
    const on = await c.cmd('setTurnSettings', { sessionId: sid, autoPick: true });
    const onRow = await row(sid);
    t.ok('入れると、手で選んでいた値を控える（エージェント・モデル・エフォート・アカウント・接続先。承認モードは入れない）',
      onRow?.autoPick?.on === true && onRow.autoPick.manual?.backend === 'fake' && !('mode' in onRow.autoPick.manual) && onRow.autoPick.result == null, JSON.stringify({ on, autoPick: onRow?.autoPick }));
    const manualModel = onRow?.autoPick?.manual?.model;
    const auto1 = await send(sid, 'echo:1');
    const autoRow = await row(sid);
    t.ok('次のターンは委譲の設定の先頭の候補（agy の flash）で走り、選んだ結果（candidate・target・at）を残す',
      autoRow?.backend === 'antigravity' && autoRow.model === 'gemini-3.8-flash-high' && autoRow.autoPick?.result?.candidate === FLASH
      && autoRow.autoPick.result.target?.backend === 'antigravity' && typeof autoRow.autoPick.result.at === 'number', JSON.stringify({ outcome: auto1.outcome, backend: autoRow?.backend, model: autoRow?.model, autoPick: autoRow?.autoPick }));
    // 承認モードは選ばないが、agent が替わると新しい agent の語彙に合わせて、前の強さを超えない最も近いものにする（fake の default は workspace・毎回聞く。agy は plan 以外が全範囲なので、収まる plan になる）
    const agyModes = antigravity.modes();
    const rankOf = (modes, id) => { const p = modePosition(modes[id]); return [scopeRank(p.scope), autonomyRank(p.autonomy)]; };
    const [fs0, fa0] = rankOf(fakeBackend.modes(), before.mode);
    const [fs1, fa1] = autoRow?.mode in agyModes ? rankOf(agyModes, autoRow.mode) : [99, 99];
    t.ok('agent が替わっても承認モードは強くならない（新しい agent の語彙のうち、前の強さを超えない近いもの）', autoRow?.mode === 'plan' && fs1 <= fs0 && fa1 <= fa0, JSON.stringify({ before: before.mode, after: autoRow?.mode }));
    // 自動選択が入っているあいだは、送信に付けた mode を無視する
    await c.runTurn({ sessionId: sid, prompt: 'echo:mode-ignored', mode: 'bypass' }, { ms: 60_000 });
    t.ok('自動選択が入っているあいだは、手で付けた mode を受けない（承認モードを強くできない）', (await row(sid))?.mode === 'plan', JSON.stringify((await row(sid))?.mode));

    // ---- 使える間は、選んだものをそのまま使う（選び直しで揺れない）
    await send(sid, 'echo:2');
    const kept = await row(sid);
    t.ok('使える間は同じ候補のまま使う（結果は作り直さない）', kept?.autoPick?.result?.candidate === FLASH && kept.autoPick.result.at === autoRow.autoPick.result.at && kept.model === 'gemini-3.8-flash-high');

    // ---- 上限で止まったら、次のターンで次の候補へ替える
    await send(sid, 'limit-no-reply');
    await send(sid, 'echo:3');
    const switched = await row(sid);
    // 偽の agy は Claude 系の枠も持つので、次の候補はそちらになりうる。大事なのは、止まった flash を飛ばして同じ設定の次の候補へ替わること
    t.ok('上限で止まった候補は飛ばし、次の候補へ替える', switched?.autoPick?.result?.candidate && switched.autoPick.result.candidate !== FLASH
      && `${switched.backend}:${switched.model}` === switched.autoPick.result.candidate,
      JSON.stringify({ backend: switched?.backend, model: switched?.model, result: switched?.autoPick?.result }));
    t.ok('同じ agent の別の候補へ替わっても承認モードは変わらない', switched?.mode === autoRow?.mode, JSON.stringify({ was: autoRow?.mode, now: switched?.mode, backend: switched?.backend }));

    // ---- 切る: 控えた値を次のターンの予約として戻す
    const off = await c.cmd('setTurnSettings', { sessionId: sid, autoPick: false });
    const offRow = await row(sid);
    t.ok('切ると autoPick は無くなり、控えた値が次のターンの予約になる', !offRow?.autoPick && offRow?.nextSettings?.backend === 'fake' && (manualModel == null || offRow.nextSettings.model === manualModel),
      JSON.stringify({ off, nextSettings: offRow?.nextSettings, autoPick: offRow?.autoPick }));
    await send(sid, 'echo:4');
    const restored = await row(sid);
    t.ok('次のターンは入れる前に手で選んでいた値（fake）で走る。予約は消える',
      restored?.backend === 'fake' && !restored.nextSettings && (manualModel == null || restored.model === manualModel) && !restored.autoPick, JSON.stringify({ backend: restored?.backend, model: restored?.model }));
    // 切ったあとも承認モードは広がらない（plan のまま切ると、fake の始まりのモード default（書ける）へ戻さず plan）
    t.ok('切って agent が戻っても、承認モードは今のもの（plan）を超えない近いもの。始まりのモードへ広げない',
      offRow?.nextSettings?.mode === 'plan' && restored?.mode === 'plan', JSON.stringify({ reserved: offRow?.nextSettings?.mode, now: restored?.mode }));
    // 同じ agent のまま切る（agent が替わっていない）なら、保存したモードのまま
    const same = (await c.cmd('newSession', { backend: 'fake', cwd: ROOT, mode: 'plan' })).sessionId;
    await c.cmd('setTurnSettings', { sessionId: same, autoPick: true });
    await c.cmd('setTurnSettings', { sessionId: same, autoPick: false });
    await send(same, 'echo:same');
    t.ok('agent が替わらないまま切っても承認モードは保たれる（plan のまま）', (await row(same))?.mode === 'plan', JSON.stringify((await row(same))?.mode));

    // ---- 新しい会話を自動選択で始める
    const created = await c.cmd('newSession', { backend: 'fake', cwd: ROOT, autoPick: true });
    const createdRow = await row(created.sessionId);
    t.ok('newSession に autoPick: true を渡すと、自動選択の会話として始まる（手で選んだ値を控える）',
      createdRow?.autoPick?.on === true && createdRow.autoPick.manual?.backend === 'fake', JSON.stringify(createdRow?.autoPick));
    const again = await c.cmd('setTurnSettings', { sessionId: created.sessionId, autoPick: true });
    t.ok('すでに入っているときに入れ直しても、控えた値は上書きしない', (await row(created.sessionId))?.autoPick?.manual?.backend === 'fake', JSON.stringify(again));

    // ---- 値の検査と AI の扱い
    const bad = await c.cmd('setTurnSettings', { sessionId: sid, autoPick: 'yes' }).then(() => null).catch(e => e);
    t.ok('真偽値でないものは断る', bad instanceof Error, String(bad));
  } finally {
    c?.close?.();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
