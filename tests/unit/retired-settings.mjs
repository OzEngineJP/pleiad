// 撤去した設定（自動圧縮の数・常駐の続ける設定・更新の自動確認とダウンロード・指示の目安・子の会話の描き方・Chrome の自動許可・コンピューター操作の初回の印）と、
// プラグインの外部の自動検出を設定にした移行の確かめ。
//   (a) 前の版が書いた古い値が置き場に残っていても、サーバーは起動して固定の値で動く。値は読まず、消さず、書き込みの後も残る
//   (b) 外部の検出を使っていた利用者は、更新で黙って外れない（前の版の探し方が設定として書き残される）。新しい利用者は外れたまま。1 回きり。
//       新しい人の最初の起動が途中で落ちても、次の起動で今までの利用者と取り違えない（置き場の印）
//   (c) 自動圧縮の入切を既定に戻す・壊れた値を直すとき、隠れた古い数（閾値・待ち分・委譲の余裕）を消さない
//   (d) 前の版で Chrome の自動許可を明示して切っていた人は、更新後も確認する
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { createContextSettings, defaultKind, offKind } from '../../core/context-settings.mjs';
import { pluginSourcesOnce, PLUGIN_SOURCES, PLUGIN_SOURCES_PINNED } from '../../core/prefs-migrations.mjs';
import { usedBeforeOf, FRESH_MARK } from '../../core/data-schema.mjs';
import { hasHiddenCompaction } from '../../core/compaction-settings.mjs';
import { autoAllowOf } from '../../core/chrome/connection.mjs';

export const name = 'retired-settings';
export const title = '撤去した設定の古い値が残っていても固定の値で動き、外部の自動検出を使っていた人は更新で外れない';

const readJson = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const exists = file => fs.access(file).then(() => true, () => false);
const sourcesOf = scans => Object.fromEntries(Object.entries(scans.defaults.kinds).map(([kind, v]) => [kind, v.user?.sources ?? []]));

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-retired-'));
  const start = (dataDir, env = {}) => startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake', ...env }, timeoutMs: 30_000 });

  // ---- (a) 古い値が残っている置き場
  const oldData = path.join(scratch, 'old');
  await fs.mkdir(path.join(oldData, 'remote'), { recursive: true });
  const oldPrefs = {
    autoCompaction: { enabled: true, minTokens: 60_000, delegatedHeadroom: 45_000, claude: { enabled: true, delayMinutes: 5 }, codex: { enabled: true, delayMinutes: 7 } },
    childThreadRenderer: 'reread',
    instructionBudget: 1234,
    chromeAutoAllow: false,
    billingPreview: true,
    computerUse: { enabled: false, introduced: true },
  };
  await fs.mkdir(oldData, { recursive: true });
  await fs.writeFile(path.join(oldData, 'prefs.json'), JSON.stringify(oldPrefs));
  await fs.writeFile(path.join(oldData, 'remote', 'resident.json'), JSON.stringify({ keepRunning: false, sleep: 'always' }));
  const server = await start(oldData);
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  try {
    const prefs = await c.cmd('prefs');
    t.ok('古い自動圧縮の数が残っていても、数は固定の値で動く（入切だけ読む）', prefs.autoCompaction.enabled === true && prefs.autoCompaction.minTokens === 150_000
      && prefs.autoCompaction.claude.delayMinutes === 50 && prefs.autoCompaction.codex.delayMinutes === 25 && prefs.autoCompaction.delegatedHeadroom === 100_000, JSON.stringify(prefs.autoCompaction));
    const status = await c.cmd('remoteStatus');
    t.ok('古い「続けない」が残っていても、常駐の続ける設定は常にオン。古い「いつも防ぐ」は「作業中だけ防ぐ」に読む', status.resident.keepRunning === true && status.resident.sleep === 'working', JSON.stringify(status.resident));
    // 書き込みの後も、古い値は読まずに残る（前の版へ戻しても値が生きる）
    await c.cmd('setAutoCompaction', { settings: { enabled: false } });
    await c.cmd('setRemoteResident', { sleep: 'off' });
    const afterPrefs = await readJson(path.join(oldData, 'prefs.json'));
    t.ok('設定を書き換えても、撤去した設定の古い値は消えない', afterPrefs.childThreadRenderer === 'reread' && afterPrefs.instructionBudget === 1234 && afterPrefs.chromeAutoAllow === false
      && afterPrefs.billingPreview === true && afterPrefs.computerUse?.introduced === true && afterPrefs.autoCompaction.minTokens === 60_000
      && afterPrefs.autoCompaction.claude?.delayMinutes === 5 && afterPrefs.autoCompaction.enabled === false, JSON.stringify(afterPrefs));
    const afterResident = await readJson(path.join(oldData, 'remote', 'resident.json'));
    t.ok('常駐の古い続ける設定もファイルに残り、新しい値（防ぐ）だけが変わる', afterResident.keepRunning === false && afterResident.sleep === 'off', JSON.stringify(afterResident));
    const turn = await c.runTurn({ prompt: 'echo:retired', sessionId: null, cwd: ROOT, backend: 'fake', mode: 'default' }, { ms: 20_000 });
    t.ok('古い値が残っていても、会話は普通に動く', Boolean(turn.sessionId));
  } finally { c.close(); await server.stop(); }

  // ---- (b) プラグインの外部の検出
  // 今までの利用者（置き場に前の版の跡があり、設定ファイルが無い）: 前の版の探し方が書き残され、印が立つ
  const usedData = path.join(scratch, 'used');
  await fs.mkdir(usedData, { recursive: true });
  await fs.writeFile(path.join(usedData, 'prefs.json'), JSON.stringify({ locale: 'ja' }));
  const scansFile = path.join(usedData, 'context-scans.json');
  const s1 = await start(usedData);
  try { await new Promise(r => setTimeout(r, 200)); } finally { await s1.stop(); }
  const pinned = await readJson(scansFile).catch(() => null);
  const migrations1 = (await readJson(path.join(usedData, 'prefs.json'))).migrations ?? [];
  t.ok('今までの利用者には、前の版が探していた読み込み元が設定として書き残される（指示・Skills・MCP のどれも）',
    pinned !== null && Object.values(sourcesOf(pinned)).every(list => ['common', 'claude', 'codex'].every(s => list.includes(s))), JSON.stringify(pinned && sourcesOf(pinned)));
  t.ok('移行の印と、「今までの利用者を書き残した」印（案内を 1 回出す画面が読む）が prefs.json に立つ', migrations1.includes(PLUGIN_SOURCES) && migrations1.includes(PLUGIN_SOURCES_PINNED), JSON.stringify(migrations1));
  const bytes1 = await fs.readFile(scansFile, 'utf8');
  // 利用者が設定で外した後に再起動しても、書き戻さない（1 回きり）
  const edited = JSON.parse(bytes1);
  for (const kind of Object.keys(edited.defaults.kinds)) { edited.defaults.kinds[kind].user.sources = []; edited.defaults.kinds[kind].directory.sources = []; }
  await fs.writeFile(scansFile, JSON.stringify(edited));
  const s2 = await start(usedData);
  try { await new Promise(r => setTimeout(r, 200)); } finally { await s2.stop(); }
  t.ok('2 回目の起動は何もしない。利用者が設定で外した探し方を書き戻さない', Object.values(sourcesOf(await readJson(scansFile))).every(list => list.length === 0)
    && ((await readJson(path.join(usedData, 'prefs.json'))).migrations ?? []).filter(m => m === PLUGIN_SOURCES).length === 1);

  // 設定ファイルが既にある利用者: 明示した値をそのまま使い、触らない（書き残した印も立てない）
  const explicitData = path.join(scratch, 'explicit');
  await fs.mkdir(explicitData, { recursive: true });
  await fs.writeFile(path.join(explicitData, 'prefs.json'), JSON.stringify({ locale: 'ja' }));
  const custom = createContextSettings(explicitData, path.join(scratch, 'home'));
  await custom.set({ place: null, kind: 'skill', value: { ...offKind(), owner: 'ply' } });
  const explicitBefore = await fs.readFile(path.join(explicitData, 'context-scans.json'), 'utf8');
  const s3 = await start(explicitData);
  try { await new Promise(r => setTimeout(r, 200)); } finally { await s3.stop(); }
  const migrations3 = (await readJson(path.join(explicitData, 'prefs.json'))).migrations ?? [];
  t.ok('設定ファイルが既にある利用者のファイルは変えない。書き残した印も立てない', await fs.readFile(path.join(explicitData, 'context-scans.json'), 'utf8') === explicitBefore
    && migrations3.includes(PLUGIN_SOURCES) && !migrations3.includes(PLUGIN_SOURCES_PINNED), JSON.stringify(migrations3));

  // 新しく入れた人（置き場が空）: 外部の自動検出は切れたまま。何も書き残さない
  const freshData = path.join(scratch, 'fresh');
  await fs.mkdir(freshData, { recursive: true });
  const s4 = await start(undefined, { AGENT_HOST_DATA: freshData });
  try { await new Promise(r => setTimeout(r, 200)); } finally { await s4.stop(); }
  const freshPrefs = await readJson(path.join(freshData, 'prefs.json')).catch(() => ({}));
  t.ok('新しく入れた人は設定ファイルを書かず、書き残した印も立たない（外部の自動検出は切れている）', !(await exists(path.join(freshData, 'context-scans.json')))
    && !(freshPrefs.migrations ?? []).includes(PLUGIN_SOURCES_PINNED), JSON.stringify(freshPrefs.migrations));
  const freshView = createContextSettings(freshData, path.join(scratch, 'home'));
  t.ok('その人の既定は、どの種類も読み込み元が空', Object.values(sourcesOf(await freshView.read())).every(list => list.length === 0));

  // 新しい人の最初の起動が、データの形を作った後・移行の印を書く前に落ちた: 次の起動で、今までの利用者と取り違えない
  await fs.writeFile(path.join(freshData, 'prefs.json'), JSON.stringify({ ...freshPrefs, migrations: undefined }));
  t.ok('新しい置き場には、最初の起動が印を書く', await exists(path.join(freshData, FRESH_MARK)));
  const s5 = await start(undefined, { AGENT_HOST_DATA: freshData });
  try { await new Promise(r => setTimeout(r, 200)); } finally { await s5.stop(); }
  t.ok('途中で落ちた後の 2 回目の起動も、新しい人のまま（外部の探し方を書き残さない）', !(await exists(path.join(freshData, 'context-scans.json')))
    && !((await readJson(path.join(freshData, 'prefs.json'))).migrations ?? []).includes(PLUGIN_SOURCES_PINNED));
  // 置き場の判定の関数そのもの
  const probe = path.join(scratch, 'probe');
  t.ok('置き場が無ければ新しい人。印を書く', usedBeforeOf(probe) === false && await exists(path.join(probe, FRESH_MARK)));
  await fs.writeFile(path.join(probe, 'prefs.json'), '{}');
  await fs.writeFile(path.join(probe, 'data-schema.json'), '{}');
  await fs.writeFile(path.join(probe, 'pleiad.db'), '');
  t.ok('印のある置き場は、設定・形式番号・DB が増えても新しい人のまま（2 回呼んでも同じ）', usedBeforeOf(probe) === false && usedBeforeOf(probe) === false);
  const old = path.join(scratch, 'probe-old');
  await fs.mkdir(old, { recursive: true });
  await fs.writeFile(path.join(old, 'prefs.json'), '{}');
  t.ok('前の版の跡があり印が無い置き場は、今までの利用者。印を書かない', usedBeforeOf(old) === true && !(await exists(path.join(old, FRESH_MARK))));

  // ---- (c) 自動圧縮の入切を戻す・壊れた値を直すとき、隠れた古い数を消さない
  t.ok('隠れた古い数の有無を見分ける', hasHiddenCompaction(oldPrefs.autoCompaction) && hasHiddenCompaction({ claude: { delayMinutes: 5 } })
    && !hasHiddenCompaction({ enabled: true, claude: { enabled: true } }) && !hasHiddenCompaction(undefined) && !hasHiddenCompaction([]));
  const resetData = path.join(scratch, 'reset');
  await fs.mkdir(resetData, { recursive: true });
  await fs.writeFile(path.join(resetData, 'prefs.json'), JSON.stringify({ autoCompaction: oldPrefs.autoCompaction }));
  const s6 = await start(resetData);
  const c6 = await open({ port: s6.port, token: s6.token, autoAllow: true });
  const noNumbers = layer => layer === undefined || (!('minTokens' in layer) && !('delegatedHeadroom' in layer) && !layer.claude?.delayMinutes && !layer.codex?.delayMinutes);
  const numbersKept = top => top?.minTokens === 60_000 && top?.delegatedHeadroom === 45_000 && top?.claude?.delayMinutes === 5 && top?.codex?.delayMinutes === 7;
  const setAt = (value, scope) => c6.cmd('invoke', { op: 'settings.set', args: { key: 'compaction.auto', value, scope } });
  try {
    await c6.cmd('setAutoCompaction', { settings: { enabled: true } });   // この PC が自分の値として入れる
    await setAt({ enabled: false }, 'account');
    const own = await readJson(path.join(resetData, 'prefs.json'));
    t.ok('この PC が自分の値を持つ間は、アカウントの入切に従わない（古い数は頂に残る）', own.autoCompaction?.enabled === true && numbersKept(own.autoCompaction), JSON.stringify(own.autoCompaction));
    const reset = await c6.cmd('invoke', { op: 'settings.reset', args: { key: 'compaction.auto', scope: 'host' } });
    const after = await readJson(path.join(resetData, 'prefs.json'));
    t.ok('入切を既定に戻すと、この PC の層には何も残らず、アカウントの入切に従う', after.scopes?.host?.autoCompaction === undefined && after.autoCompaction?.enabled === false
      && (await c6.cmd('prefs')).autoCompaction.enabled === false, JSON.stringify([reset, after.scopes]));
    await setAt({ enabled: true }, 'account');
    const followed = await readJson(path.join(resetData, 'prefs.json'));
    t.ok('戻した後にアカウント側の入切を変えると、この PC にも効く', followed.scopes?.host?.autoCompaction === undefined && followed.autoCompaction?.enabled === true
      && (await c6.cmd('prefs')).autoCompaction.enabled === true, JSON.stringify(followed.scopes));
    t.ok('古い数（閾値・待ち分・委譲の余裕）は、戻した後も前の版が読む頂の値に残る', numbersKept(after.autoCompaction) && numbersKept(followed.autoCompaction), JSON.stringify([after.autoCompaction, followed.autoCompaction]));
    t.ok('範囲の層（アカウント・この PC）は入切だけを持ち、古い数を置かない', noNumbers(followed.scopes?.account?.autoCompaction) && noNumbers(followed.scopes?.host?.autoCompaction)
      && noNumbers(after.scopes?.account?.autoCompaction), JSON.stringify(followed.scopes));
    // アカウントの入切も戻すと既定（オン）。古い数はやはり頂に残る
    await c6.cmd('invoke', { op: 'settings.reset', args: { key: 'compaction.auto', scope: 'account' } });
    const bare = await readJson(path.join(resetData, 'prefs.json'));
    t.ok('アカウントの入切も戻すと既定（オン）になり、古い数は残る', bare.autoCompaction?.enabled === undefined && (await c6.cmd('prefs')).autoCompaction.enabled === true && numbersKept(bare.autoCompaction)
      && bare.scopes?.account?.autoCompaction === undefined, JSON.stringify(bare.autoCompaction));
  } finally { c6.close(); await s6.stop(); }
  const brokenData = path.join(scratch, 'broken');
  await fs.mkdir(brokenData, { recursive: true });
  await fs.writeFile(path.join(brokenData, 'prefs.json'), JSON.stringify({ autoCompaction: { ...oldPrefs.autoCompaction, enabled: 'x' } }));
  const s7 = await start(brokenData);
  try { await new Promise(r => setTimeout(r, 200)); } finally { await s7.stop(); }
  const repaired = (await readJson(path.join(brokenData, 'prefs.json'))).autoCompaction;
  t.ok('壊れた入切を既定へ直しても、隠れた古い数は消えない', repaired?.enabled === true && repaired?.minTokens === 60_000 && repaired?.delegatedHeadroom === 45_000
    && repaired?.claude?.delayMinutes === 5 && repaired?.codex?.delayMinutes === 7, JSON.stringify(repaired));

  // ---- (d) Chrome の確認: 前の版で明示して切っていた人は、更新後も確認する
  t.ok('明示して切っていた（false）人は確認を続け、それ以外（既定・オン・値なし）は自動で答える',
    autoAllowOf({ chromeAutoAllow: false }) === false && autoAllowOf({ chromeAutoAllow: true }) === true && autoAllowOf({}) === true && autoAllowOf(undefined) === true);

  // 移行の関数そのもの
  const first = pluginSourcesOnce({ migrations: ['x'] }, { pinned: true });
  t.ok('移行は印を足し（ほかの移行の名前は残す）、書き残したときだけ 2 つ目の印も立てる', JSON.stringify(first.prefs.migrations) === JSON.stringify(['x', PLUGIN_SOURCES, PLUGIN_SOURCES_PINNED]));
  t.ok('書き残さなかったときは 1 つ目の印だけ', JSON.stringify(pluginSourcesOnce({}, { pinned: false }).prefs.migrations) === JSON.stringify([PLUGIN_SOURCES]));
  t.ok('印があれば何もしない（null）', pluginSourcesOnce(first.prefs) === null);
  t.ok('書き残す既定は前の版の探し方（common・claude・codex）と同じ', JSON.stringify(defaultKind().user.sources) === JSON.stringify(['common', 'claude', 'codex']));
}
