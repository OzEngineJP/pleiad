// 委譲の設定の保存: 画面が読んだ版を付けた保存は、その間に別の窓・AI が変えていれば断る。書いた・断ったことは dataDir の履歴に残す。
// fake だけのサーバー全体で通す（LLM・自動選択のサービスは呼ばない）
//   - 読んだ版（version）は保存のたびに変わる。同じ版からの 2 度目の保存は STALE_SETTINGS で断り、設定を変えない
//   - 版を付けない保存（AI の操作・古い画面）は従来どおり通る
//   - 履歴（routing-history.jsonl）: いつ・どの層に・どの項目を（前後）・誰が・どの口から。断った保存も残す。秘密の値は載らない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { ROUTING_HISTORY_FILENAME, STALE_SETTINGS, createRoutingHistory, routingChanges, routingAttempt } from '../../core/routing-history.mjs';

const HISTORY_POLL_MS = 50;
const HISTORY_POLLS = 200;

export const name = 'server-routing-history';
export const title = '委譲の設定の保存: 古い版の画面からの保存を断る・保存と断りを履歴に残す・履歴は上限で古い側を捨てる';

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-routing-history-'));
  const server = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_ROUTING_USAGE: 'on' } });
  const c = await open({ port: server.port, token: server.token });
  const historyFile = path.join(scratch, ROUTING_HISTORY_FILENAME);
  // 履歴は保存の返事のあとに裏の列で書かれる。読む側は、期待する行数（rows）になるまで待つ（遅い CI で書き込みの前に読まない）
  const readHistory = async (rows = 0) => {
    for (let poll = 0; ; poll += 1) {
      const list = (await fs.readFile(historyFile, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(row => JSON.parse(row));
      if (list.length >= rows || poll >= HISTORY_POLLS) return list;
      await sleep(HISTORY_POLL_MS);
    }
  };
  const rejection = promise => promise.then(() => null, error => error);
  try {
    const first = await c.cmd('delegationRouting');
    t.ok('読んだ設定に版（version）と、使用量を読めたか（usageRead）が付く', typeof first.version === 'string' && first.version.length > 0 && typeof first.usageRead === 'boolean',
      JSON.stringify({ version: first.version, usageRead: first.usageRead }));

    // ---- 版を付けた保存は通り、版が進む
    const saved = await c.cmd('setDelegationRouting', { settings: { avoidPercent: 61 }, version: first.version });
    t.ok('読んだ版を付けた保存は通る', saved.settings.avoidPercent === 61, String(saved.settings.avoidPercent));
    t.ok('保存すると版が変わる（返事に新しい版）', typeof saved.version === 'string' && saved.version !== first.version, `${first.version} → ${saved.version}`);

    // ---- 同じ古い版からの 2 度目は断る（別の窓が先に変えた場面）
    const stale = await rejection(c.cmd('setDelegationRouting', { settings: { avoidPercent: 62 }, version: first.version }));
    t.ok('古い版からの保存は STALE_SETTINGS で断る', stale?.code === STALE_SETTINGS, String(stale?.code ?? stale?.message));
    t.ok('断った理由は画面の言語の文（コードそのままではない）', Boolean(stale?.message) && stale.message !== STALE_SETTINGS && /画面|screen/i.test(stale.message), String(stale?.message));
    const afterStale = await c.cmd('delegationRouting');
    t.ok('断った保存は設定を変えず、版も進まない', afterStale.settings.avoidPercent === 61 && afterStale.version === saved.version, `${afterStale.settings.avoidPercent} ${afterStale.version}`);

    // ---- 最新の版で読み直せば通る
    const retried = await c.cmd('setDelegationRouting', { settings: { avoidPercent: 62 }, version: afterStale.version });
    t.ok('読み直した最新の版なら通る', retried.settings.avoidPercent === 62);

    // ---- 版を付けない保存（AI の操作・古い画面）は通り、履歴に残る
    const unversioned = await c.cmd('setDelegationRouting', { settings: { avoidPercent: 63 } });
    t.ok('版を付けない保存は従来どおり通る', unversioned.settings.avoidPercent === 63 && unversioned.version !== retried.version);
    // 版が空の文字・知らない形でも、付けない扱い（読めない値で全部断らない）
    const odd = await c.cmd('setDelegationRouting', { settings: { avoidPercent: 64 }, version: 12345 });
    t.ok('文字列でない版は付けない扱い', odd.settings.avoidPercent === 64);

    // ---- AI の操作（settings.set）も同じ口を通り、履歴に actor が残る
    await c.cmd('invoke', { op: 'settings.set', args: { key: 'delegationRouting', value: { paceLimit: 1.5 } } });
    const viaOp = await c.cmd('delegationRouting');
    t.ok('操作（settings.set）での変更も反映され、版が進む', viaOp.settings.paceLimit === 1.5 && viaOp.version !== odd.version, String(viaOp.settings.paceLimit));

    // ---- 履歴
    const history = await readHistory(6);
    const outcomes = history.map(row => row.outcome);
    t.ok('履歴は保存 5 件・断り 1 件（古い順）', outcomes.join() === 'saved,rejected,saved,saved,saved,saved', outcomes.join());
    const rejected = history.find(row => row.outcome === 'rejected');
    t.ok('断りの記録に、読んだ版・今の版・保存しようとした項目が残る', rejected?.baseVersion === first.version && rejected?.versionBefore === saved.version
      && rejected.changes?.avoidPercent?.after === 62, JSON.stringify(rejected));
    const firstSaved = history[0];
    t.ok('保存の記録に、いつ・どの層・どの項目の前後・版の前後が残る', typeof firstSaved.at === 'string' && !Number.isNaN(Date.parse(firstSaved.at)) && firstSaved.scope === 'host'
      && firstSaved.changes?.avoidPercent?.after === 61 && firstSaved.versionBefore === first.version && firstSaved.versionAfter === saved.version, JSON.stringify(firstSaved));
    t.ok('画面からの保存の記録は by: human', firstSaved.by === 'human', String(firstSaved.by));
    const last = history.at(-1);
    t.ok('操作（settings.set）の記録は paceLimit の前後と、どの口かが分かる', last.changes?.paceLimit?.after === 1.5 && Boolean(last.by), JSON.stringify(last));
    t.ok('履歴に秘密・トークンらしい値を載せない', !/sk-|token|secret|password/i.test(JSON.stringify(history)));

    // ---- 変わらない保存は履歴に積まない
    const before = (await readHistory(6)).length;
    const again = await c.cmd('delegationRouting');
    await c.cmd('setDelegationRouting', { settings: { avoidPercent: 64 }, version: again.version });
    t.ok('値が変わらない保存は履歴に積まない', (await readHistory()).length === before, `${before} → ${(await readHistory()).length}`);

    // ---- 設定の画面（範囲を選べる口）: settings.get が返した版を settings.set に付けて保存する。古ければ断り、履歴にも残す
    const layer = await c.cmd('invoke', { op: 'settings.get', args: { key: 'delegationRouting', scope: 'host' } });
    t.ok('settings.get（範囲つき）の返事に、その層の版が付く', typeof layer.version === 'string' && layer.version.length > 0, String(layer.version));
    const scopedSaved = await c.cmd('invoke', { op: 'settings.set', args: { key: 'delegationRouting', value: { avoidPercent: 66 }, scope: 'host', version: layer.version } });
    t.ok('範囲つきの保存も、読んだ版を付ければ通り、返事に新しい版が付く', scopedSaved.value?.avoidPercent === 66 && typeof scopedSaved.version === 'string' && scopedSaved.version !== layer.version,
      `${layer.version} → ${scopedSaved.version}`);
    const scopedStale = await rejection(c.cmd('invoke', { op: 'settings.set', args: { key: 'delegationRouting', value: { avoidPercent: 67 }, scope: 'host', version: layer.version } }));
    t.ok('範囲つきの保存でも、古い版からは STALE_SETTINGS で断る', scopedStale?.code === STALE_SETTINGS, String(scopedStale?.code ?? scopedStale?.message));
    const afterScopedStale = await c.cmd('invoke', { op: 'settings.get', args: { key: 'delegationRouting', scope: 'host' } });
    t.ok('断った保存は設定も版も変えない', afterScopedStale.value?.avoidPercent === 66 && afterScopedStale.version === scopedSaved.version, `${afterScopedStale.value?.avoidPercent} ${afterScopedStale.version}`);
    const scopedFresh = await c.cmd('invoke', { op: 'settings.set', args: { key: 'delegationRouting', value: { avoidPercent: 67 }, scope: 'host', version: afterScopedStale.version } });
    t.ok('読み直した版なら通る', scopedFresh.value?.avoidPercent === 67);
    const scopedHistory = (await readHistory(before + 3)).slice(before);
    t.ok('範囲つきの保存・断りも履歴に残る（保存 2・断り 1）', scopedHistory.map(row => row.outcome).join() === 'saved,rejected,saved', scopedHistory.map(row => row.outcome).join());
    // ---- settings.reset で delegationRouting の層の値を外したときも履歴に残す
    const resetRows = (await readHistory()).length;
    await c.cmd('invoke', { op: 'settings.reset', args: { key: 'delegationRouting' } });
    const resetHistory = await readHistory(resetRows + 1);
    const reset = resetHistory.at(-1);
    t.ok('settings.reset で外した delegationRouting も履歴に残る', reset?.outcome === 'saved' && reset?.scope === 'host'
      && Object.values(reset?.changes ?? {}).some(change => change.after === null), JSON.stringify(reset));

    // ---- bot の候補の保存も版を持ち、古い版を断って履歴に残す
    await c.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
    const bot = await c.cmd('invoke', { op: 'bots.create', args: { name: 'RouteBot', backend: 'fake', model: 'smart' } });
    const botView = await c.cmd('invoke', { op: 'bots.routing', args: { botId: bot.id } });
    t.ok('bot の委譲の状態に版が付く', typeof botView.version === 'string' && botView.version.length > 0, JSON.stringify({ version: botView.version }));
    const botSettings = { levels: [{ id: 't1', name: '' }], tiers: { t1: ['fake:smart'] }, efforts: {} };
    const botRows = (await readHistory()).length;
    const botSaved = await c.cmd('invoke', { op: 'bots.setRouting', args: { botId: bot.id, settings: botSettings, version: botView.version } });
    t.ok('bot の保存は新しい版を返し、続けて保存できる', typeof botSaved.routingVersion === 'string' && botSaved.routingVersion !== botView.version,
      `${botView.version} → ${botSaved.routingVersion}`);
    const botSecond = await c.cmd('invoke', { op: 'bots.setRouting', args: { botId: bot.id, settings: botSettings, version: botSaved.routingVersion } });
    t.ok('返ってきた版で 2 回目の保存が通る', typeof botSecond.routingVersion === 'string' && botSecond.routingVersion !== botSaved.routingVersion,
      `${botSaved.routingVersion} → ${botSecond.routingVersion}`);
    const botStale = await rejection(c.cmd('invoke', { op: 'bots.setRouting', args: { botId: bot.id, settings: botSettings, version: botView.version } }));
    t.ok('bot の古い版からの保存は STALE_SETTINGS で断る', botStale?.code === STALE_SETTINGS, String(botStale?.code ?? botStale?.message));
    const botUnversioned = await c.cmd('invoke', { op: 'bots.setRouting', args: { botId: bot.id, settings: botSettings } });
    t.ok('bot の版を付けない保存は従来どおり通る', typeof botUnversioned.routingVersion === 'string');
    const botHistory = await readHistory(botRows + 4);
    const botEntries = botHistory.slice(botRows);
    t.ok('bot の保存 3 件と断り 1 件が bot の identity つきで履歴に残る', botEntries.map(row => row.outcome).join() === 'saved,saved,rejected,saved'
      && botEntries.every(row => row.scope === 'bot' && row.folder === bot.id), JSON.stringify(botEntries));
  } finally { c.close(); await server.stop(); await fs.rm(scratch, { recursive: true, force: true }); }

  // ---- 履歴の部品: 上限で古い側を捨てる・長い値は切る・読めない行は飛ばす・書けなくても止めない
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-routing-history-unit-'));
  try {
    const history = createRoutingHistory({ dataDir: dir, maxBytes: 2048, now: () => 0 });
    for (let i = 0; i < 60; i++) history.record({ outcome: 'saved', layer: { scope: 'host' }, changes: { avoidPercent: { before: i, after: i + 1 } }, versionBefore: `v${i}`, versionAfter: `v${i + 1}` });
    await history.flush();
    const size = (await fs.stat(history.filePath)).size;
    const rows = await history.read(1000);
    t.ok('履歴は上限（バイト）を超えず、新しい側を残す', size <= 2048 && rows.length > 0 && rows.length < 60 && rows[0].versionAfter === 'v60', `${size} bytes ${rows.length} rows`);
    t.ok('読み出しは新しい順', rows.every((row, i) => i === 0 || Number(row.versionAfter.slice(1)) < Number(rows[i - 1].versionAfter.slice(1))));
    history.record({ outcome: 'unknown-outcome', layer: { scope: 'host' }, changes: {} });
    history.record({ outcome: 'saved', layer: { scope: 'host/../bad scope' }, actor: { by: 'a b', via: 'x'.repeat(200) }, changes: {} });
    await history.flush();
    const tail = (await history.read(1))[0];
    t.ok('知らない結果は載せず、安全でない文字の識別子は捨てる', tail.scope === 'host' && tail.by === 'human' && !('via' in tail), JSON.stringify(tail));
    history.record({ outcome: 'saved', layer: { scope: 'folder', folder: '/work/x' }, actor: { by: 'agent', via: 'mcp', sessionId: 'abc-123' }, changes: {} });
    await history.flush();
    const byAgent = (await history.read(1))[0];
    t.ok('AI の操作は by・via・会話の ID・層（フォルダー）が残る', byAgent.by === 'agent' && byAgent.via === 'mcp' && byAgent.sessionId === 'abc-123'
      && byAgent.scope === 'folder' && byAgent.folder === '/work/x', JSON.stringify(byAgent));
    await fs.appendFile(history.filePath, 'not json\n');
    t.ok('壊れた行は読み飛ばす', (await history.read(5)).length === 5 && (await history.read(1))[0].by === 'agent');
    const big = routingChanges({}, { tiers: { t1: ['x'.repeat(5000)] } });
    t.ok('長い値は切って載せる', big.tiers.after.clipped?.length > 0 && big.tiers.after.clipped.length < 2000);
    const secretDesc = '説明に書いた自由文';
    const kinds = routingChanges({}, { kinds: [{ id: 'implement', name: '', desc: secretDesc }] });
    t.ok('作業の種類の説明の本文は履歴に載せず、どの種類が変わったかだけ残る', !JSON.stringify(kinds).includes(secretDesc)
      && kinds.kinds.descChanged?.includes('implement'), JSON.stringify(kinds));
    const attempt = routingAttempt({ paceLimit: 1.4, unexpected: '説明に書いた自由文', nested: { text: '説明に書いた自由文' } });
    t.ok('断った保存の履歴は委譲の設定の項目だけに絞り、知らないキーは名前も残さない', Object.keys(attempt).join() === 'paceLimit'
      && !JSON.stringify(attempt).includes('説明に書いた自由文'), JSON.stringify(attempt));
    const multi = createRoutingHistory({ dataDir: path.join(dir, 'multi'), maxBytes: 2048, now: () => 0 });
    for (let i = 0; i < 20; i++) multi.record({ outcome: 'saved', layer: { scope: 'host' }, changes: { levels: { before: null, after: `あいうえお${i}`.repeat(30) } }, versionBefore: `v${i}`, versionAfter: `v${i + 1}` });
    await multi.flush();
    const multiBytes = await fs.readFile(multi.filePath);
    t.ok('履歴の上限は UTF-8 のバイト数で守る（日本語で超えない）', multiBytes.length <= 2048 && multiBytes.length > 0
      && multiBytes.every((byte, index) => index === 0 || byte !== 0xef || multiBytes[index - 1] !== 0xbf) && (await multi.read(100)).length > 0,
      `${multiBytes.length} bytes`);
    const broken = createRoutingHistory({ dataDir: path.join(dir, 'missing', 'deeper', 'x'.repeat(10)), maxBytes: 2048 });
    await fs.writeFile(path.join(dir, 'missing'), 'a file, not a directory');
    broken.record({ outcome: 'saved', layer: { scope: 'host' }, changes: {} });
    await broken.flush().then(() => t.ok('履歴を書けなくても例外にしない', true), () => t.ok('履歴を書けなくても例外にしない', false));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
