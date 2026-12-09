// 設定（prefs.json）の一度きりの移行（core/prefs-migrations.mjs）。
// 委譲の段の Devin の候補だけを外す・廃止した既定の指示を外す・ほかは残す・印が立つ・2 回目は何もしない・版を戻して上げ直しても印で何もしない・書き込みに失敗したらやり直せる。
// 委譲の設定のアカウント層（delegationRouting はこの PC → フォルダーの 2 層になった）は、この PC の層へ移す（値がある・無い・両方ある=この PC が優先、null の墓標は戻さない・起動の順）。
// 移行そのものは設定を受け取って返すだけの純粋な関数（ここで直接試す）。書き込みは core/store.mjs の migratePrefs（setPref と同じ口）を通るので、
// store が使い捨ての置き場を読み込み時に決める都合で、子プロセスで起動 1 回分ずつ試す（server.mjs と同じ呼び方）。
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { removeDevinCandidatesOnce, removeRetiredDefaultInstructionsOnce, moveRoutingAccountToHostOnce, DEVIN_ACP_CANDIDATES, DELEGATION_ROUTING_HOST } from '../../core/prefs-migrations.mjs';
import { SETTING_SCOPES, composeTop, effectiveTop, importTop } from '../../core/settings-scope.mjs';
import { ROOT } from '../lib/server.mjs';

export const name = 'prefs-migrations';
export const title = '設定の一度きりの移行: 委譲の段の Devin の候補を印で 1 回だけ外す（形式番号は上げない・書き込みは store の設定の口）';

const canon = value => JSON.stringify(value, (key, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v));
const sameJson = (a, b) => canon(a) === canon(b);
const routing = () => ({
  avoidPercent: 70,
  tiers: {
    t1: ['devin:swe-1-6', 'claude:haiku'],
    t2: ['codex:gpt-6-luna', 'devin@acct-x:glm-5', 'antigravity:gemini-3.8-flash-high'],
    t3: ['devin:swe-2-high'],
    t4: ['claude:opus'],
  },
  efforts: { t1: { '*': 'low', 'devin:swe-1-6': 'high', 'claude:haiku': '' }, t3: { '*': 'medium', 'devin:swe-2-high': 'max' } },
});
const WITHOUT_DEVIN = {
  tiers: { t1: ['claude:haiku'], t2: ['codex:gpt-6-luna', 'antigravity:gemini-3.8-flash-high'], t3: [], t4: ['claude:opus'] },
  efforts: { t1: { '*': 'low', 'claude:haiku': '' }, t3: { '*': 'medium' } },
};

// 起動 1 回分: 新しい store（データ置き場は読み込み時に決まる）に、server.mjs と同じく migratePrefs(removeDevinCandidatesOnce) を呼ぶ。
// 結果は最後の 1 行の JSON
const script = `
import fs from 'node:fs/promises';
import path from 'node:path';
const routing = JSON.parse(process.env.ROUTING);
let n = 0;
const place = async prefs => {
  const dir = path.join(process.env.TEST_ROOT, 'd' + n++);
  await fs.mkdir(dir, { recursive: true });
  if (prefs !== undefined) await fs.writeFile(path.join(dir, 'prefs.json'), typeof prefs === 'string' ? prefs : JSON.stringify(prefs, null, 2));
  return dir;
};
const text = dir => fs.readFile(path.join(dir, 'prefs.json'), 'utf8').catch(() => null);
const parsed = async dir => JSON.parse(await text(dir));
const boot = async dir => {
  process.env.AGENT_HOST_DATA = dir;
  const store = await import(process.env.STORE_URL + '?boot=' + n++);
  const mig = await import(process.env.MIG_URL);
  let result = null, error = null;
  try { result = await store.migratePrefs(mig.removeDevinCandidatesOnce); } catch (e) { error = String(e && e.message || e); }
  return { store, result: result && { count: result.count }, error };
};
const out = {};

// 1 回目: 外れる・印が立つ・ほかは残る。メモリの設定（getPrefs）もファイルと同じ
const original = { locale: 'ja', delegationRouting: routing, backends: { devin: { model: 'swe-1-6' } } };
const dir = await place(original);
const schemaFile = path.join(dir, 'data-schema.json');
const schemaMarker = '{"schema":1}\\n';
await fs.writeFile(schemaFile, schemaMarker);
const first = await boot(dir);
out.first = { result: first.result, error: first.error, file: await parsed(dir), memory: await first.store.getPrefs(), files: await fs.readdir(dir) };
out.schemaUnchanged = await fs.readFile(schemaFile, 'utf8').catch(() => null) === schemaMarker;

// 利用者が新しい一覧から選び直した Devin の候補は、次の起動で消さない
const chosen = await parsed(dir);
chosen.delegationRouting.tiers.t3 = ['devin:swe-2-high'];
await fs.writeFile(path.join(dir, 'prefs.json'), JSON.stringify(chosen, null, 2));
const chosenText = await text(dir);
const second = await boot(dir);
out.second = { result: second.result, error: second.error, same: (await text(dir)) === chosenText };

// 前の版（印を知らない）は prefs.json の全体を読んで書き戻す。そこで Devin の候補を選んでから版を上げ直す
const downgraded = await parsed(dir);
downgraded.locale = 'en';
downgraded.delegationRouting.tiers.t1 = ['devin:swe-2-high', 'claude:haiku'];
await fs.writeFile(path.join(dir, 'prefs.json'), JSON.stringify(downgraded, null, 2));
const downgradedText = await text(dir);
const third = await boot(dir);
out.third = { result: third.result, error: third.error, same: (await text(dir)) === downgradedText };

// 前の版で済ませた別の移行の名前があれば、残して後ろに足す。Devin の候補が無ければ候補は変えない
const other = await place({ migrations: ['someday'], delegationRouting: { tiers: { t1: ['claude:haiku'] } } });
const otherBoot = await boot(other);
out.other = { result: otherBoot.result, error: otherBoot.error, file: await parsed(other), files: await fs.readdir(other) };

// prefs.json が無い置き場は印だけの prefs.json を作る。2 回目は何もしない
const fresh = await place(undefined);
const freshBoot = await boot(fresh);
const freshFile = await parsed(fresh);
const freshAgain = await boot(fresh);
out.fresh = { result: freshBoot.result, error: freshBoot.error, file: freshFile, againResult: freshAgain.result };

// 壊れた prefs.json は同じフォルダーの prefs.broken-<時刻>.json へ移して残し、空の設定から移行する。2 回目は何もしない
const brokenText = '{"delegationRouting":';
const broken = await place(brokenText);
const brokenBoot = await boot(broken);
const brokenFiles = (await fs.readdir(broken)).sort();
const brokenBackup = brokenFiles.find(f => f.startsWith('prefs.broken-'));
const brokenAgain = await boot(broken);
out.broken = { result: brokenBoot.result, error: brokenBoot.error, file: await parsed(broken), files: brokenFiles, backup: brokenBackup ?? null,
  backupText: brokenBackup ? await fs.readFile(path.join(broken, brokenBackup), 'utf8') : null, againResult: brokenAgain.result, againFiles: (await fs.readdir(broken)).sort() };

// I/O で読めない prefs.json（ここではフォルダー）には触れずに失敗を返す（控えも作らない）
const unreadable = await place(undefined);
await fs.mkdir(path.join(unreadable, 'prefs.json'));
const unreadableBoot = await boot(unreadable);
out.unreadable = { result: unreadableBoot.result, error: unreadableBoot.error, isDir: (await fs.stat(path.join(unreadable, 'prefs.json'))).isDirectory(), files: await fs.readdir(unreadable) };

// 壊れた控えは 5 個まで（古い物から消す）。読めた設定の上の書き込みは控えを作らない
const many = await place(undefined);
for (let i = 0; i < 6; i++) {
  await fs.writeFile(path.join(many, 'prefs.json'), '{"x":' + i);
  await boot(many);
}
const manyFiles = (await fs.readdir(many)).filter(f => f.startsWith('prefs.broken-')).sort();
const manyTexts = await Promise.all(manyFiles.map(f => fs.readFile(path.join(many, f), 'utf8')));
out.many = { count: manyFiles.length, texts: manyTexts.sort() };

// 委譲の設定のアカウント層の移行も store の口（migratePrefs）を通る。層のあるファイルでは、アカウントの項目がこの PC の層へ移り、アカウントの層からは外れる。2 回目は何もしない
const accountRouting = { enabled: false, paceLimit: 2 };
const moving = await place({ migrations: ['settings-scopes'], scopes: { account: { delegationRouting: accountRouting }, host: {}, folders: {} }, delegationRouting: accountRouting });
const movingBoot = async () => {
  process.env.AGENT_HOST_DATA = moving;
  const store = await import(process.env.STORE_URL + '?boot=' + n++);
  const mig = await import(process.env.MIG_URL);
  return { store, result: await store.migratePrefs(mig.moveRoutingAccountToHostOnce) };
};
const movingFirst = await movingBoot();
const movingFile = await parsed(moving);
const movingText = await text(moving);
const movingSecond = await movingBoot();
out.moving = { moved: movingFirst.result?.moved ?? null, file: movingFile, memory: await movingFirst.store.getPrefs(), againResult: movingSecond.result, againSame: (await text(moving)) === movingText };

// 書き込みの途中（置き換え）で失敗したら、prefs.json は元のまま・メモリも元のまま・印は立たず、次の起動でやり直せる
const failing = await place({ delegationRouting: routing });
const failingText = await text(failing);
const fsp = (await import('node:fs/promises')).default;
const realRename = fsp.rename;
fsp.rename = async () => { throw new Error('injected'); };
const failed = await boot(failing);
fsp.rename = realRename;
const failedMemory = await failed.store.getPrefs();
const failedSame = (await text(failing)) === failingText;
const retried = await boot(failing);
out.failing = { error: failed.error, same: failedSame, memory: failedMemory, retry: retried.result, retryFile: await parsed(failing) };

console.log(JSON.stringify(out));
`;

export default async function (t) {
  // ---- 移行そのもの（純粋）
  const original = { locale: 'ja', delegationRouting: routing(), backends: { devin: { model: 'swe-1-6' } } };
  const snapshot = JSON.parse(JSON.stringify(original));
  const pure = removeDevinCandidatesOnce(original);
  t.ok('委譲の段から Devin の候補（アカウント付きも）だけを外し、ほかのエージェントの候補は順のまま残す',
    sameJson(pure?.prefs.delegationRouting.tiers, WITHOUT_DEVIN.tiers), JSON.stringify(pure?.prefs.delegationRouting.tiers));
  t.ok('外した候補の強さの上書きも外し、段の既定（*）・ほかの候補の上書き・ほかの設定は変えない',
    sameJson(pure?.prefs.delegationRouting.efforts, WITHOUT_DEVIN.efforts) && pure.prefs.delegationRouting.avoidPercent === 70
      && pure.prefs.locale === 'ja' && pure.prefs.backends.devin.model === 'swe-1-6', JSON.stringify(pure?.prefs));
  t.ok('印（migrations に devin-acp-candidates）が立ち、外した数を返す・渡した設定は書き換えない',
    sameJson(pure?.prefs.migrations, [DEVIN_ACP_CANDIDATES]) && pure.count === 3 && sameJson(original, snapshot), JSON.stringify(pure));
  t.ok('印があれば何もしない（null。選び直した Devin の候補も残す）',
    removeDevinCandidatesOnce(pure.prefs) === null && removeDevinCandidatesOnce({ migrations: [DEVIN_ACP_CANDIDATES], delegationRouting: { tiers: { t1: ['devin:swe-2-high'] } } }) === null);
  const someday = removeDevinCandidatesOnce({ migrations: ['someday'], delegationRouting: { tiers: { t1: ['claude:haiku'] } } });
  t.ok('Devin の候補が無ければ候補は変えずに印だけ立てる（ほかの移行の名前は残して後ろに足す）',
    someday?.count === 0 && sameJson(someday.prefs, { migrations: ['someday', DEVIN_ACP_CANDIDATES], delegationRouting: { tiers: { t1: ['claude:haiku'] } } }), JSON.stringify(someday));
  t.ok('設定が空でも印だけ立てる（後で選んだ Devin の候補を次の起動で外さない）',
    sameJson(removeDevinCandidatesOnce({})?.prefs, { migrations: [DEVIN_ACP_CANDIDATES] }));

  // 廃止した既定の指示（child・codexPolicy・ask）を外す移行。本文を編集していても外し、todos と自分で足した項目は残す
  const beforeInstructions = { items: [
    { id: 'child', on: false }, { id: 'codexPolicy', on: true, body: '編集した本文' }, { id: 'todos', on: false }, { id: 'ask', on: true },
    { id: 'u-mine001', name: '自分の指示', body: '本文', target: 'all', agents: ['claude'], on: true },
  ], agentsMigrated: true };
  const retired = removeRetiredDefaultInstructionsOnce({ locale: 'ja', plyInstructions: beforeInstructions });
  t.ok('廃止した既定の指示の移行: 編集の有無にかかわらず child・codexPolicy・ask だけ外し、todos・自分の項目・ほかの設定は残す',
    retired?.count === 3 && sameJson(retired.prefs.plyInstructions, { items: [beforeInstructions.items[2], beforeInstructions.items[4]], agentsMigrated: true })
      && retired.prefs.locale === 'ja' && sameJson(retired.prefs.migrations, ['retired-default-instructions']), JSON.stringify(retired));
  t.ok('廃止した既定の指示の移行: 印があれば何もしない。対象が無ければ印だけ立てる',
    removeRetiredDefaultInstructionsOnce(retired.prefs) === null && removeRetiredDefaultInstructionsOnce({})?.count === 0
      && sameJson(removeRetiredDefaultInstructionsOnce({})?.prefs, { migrations: ['retired-default-instructions'] }));

  // 委譲の設定のアカウント層を、この PC の層へ移す移行（delegationRouting はこの PC → フォルダーの 2 層になった）
  const layered = (account, host, top) => ({
    locale: 'ja', migrations: [SETTING_SCOPES], delegationRouting: top,
    scopes: { account, host, folders: { 'D:/repo': { delegationRouting: { enabled: true } } } },
  });
  const routingOf = (prefs, layer) => prefs?.scopes?.[layer]?.delegationRouting;
  // (1) アカウントに値があり、この PC に無い: 項目ごとこの PC の層へ移り、アカウントの層の delegationRouting は外れる。効く値（頂）は変わらない
  const accountOnly = layered({ delegationRouting: { enabled: false, avoidPercent: 60, paceLimit: 2 }, autoCompaction: { enabled: true } }, {}, { enabled: false, avoidPercent: 60, paceLimit: 2 });
  const accountOnlySnapshot = JSON.parse(JSON.stringify(accountOnly));
  const movedA = moveRoutingAccountToHostOnce(accountOnly);
  t.ok('委譲の設定のアカウント層の移行（値がある）: アカウントの項目がこの PC の層へ移り、アカウントの層の delegationRouting は外れる（ほかのキー・フォルダーの層は残す）',
    sameJson(routingOf(movedA?.prefs, 'host'), { enabled: false, avoidPercent: 60, paceLimit: 2 }) && !Object.hasOwn(movedA.prefs.scopes.account, 'delegationRouting')
      && sameJson(movedA.prefs.scopes.account.autoCompaction, { enabled: true }) && sameJson(movedA.prefs.scopes.folders, accountOnly.scopes.folders)
      && sameJson([...movedA.moved].sort(), ['avoidPercent', 'enabled', 'paceLimit']), JSON.stringify(movedA));
  t.ok('委譲の設定のアカウント層の移行（値がある）: 効く値は変わらない（頂は書き換えず、層から組んだ値も頂と同じ）・印が立つ・渡した設定は書き換えない',
    sameJson(movedA.prefs.delegationRouting, accountOnly.delegationRouting) && sameJson(composeTop(movedA.prefs).delegationRouting, effectiveTop(accountOnly).delegationRouting)
      && sameJson(effectiveTop(movedA.prefs), effectiveTop(accountOnly)) && sameJson(movedA.prefs.migrations, [SETTING_SCOPES, DELEGATION_ROUTING_HOST])
      && sameJson(accountOnly, accountOnlySnapshot), JSON.stringify(movedA.prefs));
  t.ok('委譲の設定のアカウント層の移行: 印があれば何もしない（null。移した後に残ったアカウントの値も触らない）',
    moveRoutingAccountToHostOnce(movedA.prefs) === null
      && moveRoutingAccountToHostOnce({ ...accountOnly, migrations: [SETTING_SCOPES, DELEGATION_ROUTING_HOST] }) === null);
  // (2) アカウントに値が無い: 何も移さず（この PC の層は変えない）、印だけ立てる
  const hostOnly = layered({ autoCompaction: { enabled: true } }, { delegationRouting: { paceLimit: 3 } }, { paceLimit: 3 });
  const movedB = moveRoutingAccountToHostOnce(hostOnly);
  t.ok('委譲の設定のアカウント層の移行（値が無い）: 何も移さず、この PC の層・アカウントの層は変えずに印だけ立てる',
    movedB?.moved.length === 0 && sameJson(movedB.prefs.scopes, hostOnly.scopes) && sameJson(movedB.prefs.delegationRouting, { paceLimit: 3 })
      && sameJson(movedB.prefs.migrations, [SETTING_SCOPES, DELEGATION_ROUTING_HOST]), JSON.stringify(movedB));
  t.ok('委譲の設定のアカウント層の移行（値が無い）: どの層にも委譲の設定が無くても印だけ立てる（2 回目は何もしない）',
    sameJson(moveRoutingAccountToHostOnce(layered({}, {}, undefined))?.prefs.migrations, [SETTING_SCOPES, DELEGATION_ROUTING_HOST])
      && moveRoutingAccountToHostOnce(movedB.prefs) === null);
  // (3) この PC にも同じ項目がある: この PC が優先で上書きしない。この PC の null の項目（アカウントの値を外す印）も「ある」と数え、アカウントの値で戻さない
  const bothTop = { avoidPercent: 80, enabled: false };   // avoidPercent はこの PC の値・enabled はアカウントから継ぐ・paceLimit はこの PC が外した
  const both = layered({ delegationRouting: { enabled: false, avoidPercent: 60, paceLimit: 2 } }, { delegationRouting: { avoidPercent: 80, paceLimit: null } }, bothTop);
  const movedC = moveRoutingAccountToHostOnce(both);
  t.ok('委譲の設定のアカウント層の移行（両方ある）: この PC の項目が優先（avoidPercent は上書きしない）・この PC の null の項目（paceLimit）はアカウントの値で戻さない・この PC に無い項目（enabled）だけ移る',
    sameJson(routingOf(movedC?.prefs, 'host'), { avoidPercent: 80, paceLimit: null, enabled: false }) && sameJson(movedC.moved, ['enabled'])
      && !Object.hasOwn(movedC.prefs.scopes.account, 'delegationRouting'), JSON.stringify(movedC));
  t.ok('委譲の設定のアカウント層の移行（両方ある）: 効く値は変わらない（層から組んだ値が頂と同じ・paceLimit が戻らない）',
    sameJson(composeTop(movedC.prefs).delegationRouting, bothTop) && sameJson(effectiveTop(movedC.prefs).delegationRouting, bothTop), JSON.stringify(composeTop(movedC.prefs)));
  const wholeNull = moveRoutingAccountToHostOnce(layered({ delegationRouting: { enabled: false } }, { delegationRouting: null }, undefined));
  t.ok('委譲の設定のアカウント層の移行（両方ある）: この PC がキー全体の null（外した）なら、アカウントの値は何も戻さず、アカウントの層からだけ外す',
    wholeNull?.moved.length === 0 && routingOf(wholeNull.prefs, 'host') === null && !Object.hasOwn(wholeNull.prefs.scopes.account, 'delegationRouting'), JSON.stringify(wholeNull));
  // 起動の順: 移行 → importTop。importTop（頂に揃える）の後に移行すると、この PC の墓標が先に消えて、外した項目をアカウントの値が戻す
  const tombOnly = layered({ delegationRouting: { enabled: false, paceLimit: 2 } }, { delegationRouting: { paceLimit: null } }, { enabled: false });
  const ordered = moveRoutingAccountToHostOnce(tombOnly).prefs;
  const orderedAfter = importTop(ordered)?.prefs ?? ordered;
  const reversedFirst = importTop(tombOnly)?.prefs ?? tombOnly;
  const reversed = moveRoutingAccountToHostOnce(reversedFirst).prefs;
  t.ok('起動の順: 移行のあとで importTop を通すと、この PC の層は頂と同じになる（墓標は継ぐ層が無いので消える）・外した項目（paceLimit）はアカウントの値で戻らず、層から組んだ値も頂のまま',
    sameJson(routingOf(orderedAfter, 'host'), { enabled: false }) && sameJson(composeTop(orderedAfter).delegationRouting, { enabled: false })
      && sameJson(effectiveTop(orderedAfter), effectiveTop(tombOnly)), JSON.stringify(routingOf(orderedAfter, 'host')));
  t.ok('起動の順: importTop を先にすると墓標が消えて、アカウントの値（paceLimit: 2）が戻ってしまう（移行を importTop の前に置く理由）',
    routingOf(reversed, 'host')?.paceLimit === 2, JSON.stringify(routingOf(reversed, 'host')));
  // 層が無い前の形（settings-scopes が済んでいない）は何もせず印も立てない（次の起動でやり直す）
  t.ok('委譲の設定のアカウント層の移行: settings-scopes が済んでいない設定は何もしない（null・印も立てない）',
    moveRoutingAccountToHostOnce({ delegationRouting: { enabled: false } }) === null && moveRoutingAccountToHostOnce({ migrations: ['someday'], scopes: { account: { delegationRouting: { enabled: false } } } }) === null
      && moveRoutingAccountToHostOnce({}) === null);

  // ---- 書き込みは store の設定の口（子プロセスで起動 1 回分ずつ）
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-prefs-migrations-'));
  try {
    const url = file => pathToFileURL(path.join(ROOT, file)).href;
    const stdout = await new Promise((res, rej) => execFile(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, TEST_ROOT: root, ROUTING: JSON.stringify(routing()), STORE_URL: url('core/store.mjs'), MIG_URL: url('core/prefs-migrations.mjs') },
    }, (err, out, errOut) => err ? rej(new Error(`${err.message}\n${errOut}`)) : res(out)));
    const r = JSON.parse(stdout.trim().split(/\r?\n/).pop());

    t.ok('設定の移行を行ってもデータの形式番号は元のまま', r.schemaUnchanged === true);
    t.ok('1 回目の起動: prefs.json から Devin の候補だけが外れ、印が立ち、ほかの設定は残る（写しの置き場は作らない）',
      !r.first.error && r.first.result?.count === 3 && sameJson(r.first.file.delegationRouting.tiers, WITHOUT_DEVIN.tiers)
        && sameJson(r.first.file.delegationRouting.efforts, WITHOUT_DEVIN.efforts) && sameJson(r.first.file.migrations, [DEVIN_ACP_CANDIDATES])
        && r.first.file.locale === 'ja' && r.first.file.backends.devin.model === 'swe-1-6'
        && sameJson(r.first.files.sort(), ['data-schema.json', 'prefs.json']), JSON.stringify(r.first));
    t.ok('起動のあとの store の設定（getPrefs）は、書いたファイルと同じ', sameJson(r.first.memory, r.first.file), JSON.stringify(r.first.memory));
    t.ok('2 回目の起動は何もしない（選び直した Devin の候補が残る・ファイルは 1 バイトも変わらない）',
      !r.second.error && r.second.result === null && r.second.same === true, JSON.stringify(r.second));
    t.ok('前の版に戻して上げ直しても、印が残っていれば何もしない', !r.third.error && r.third.result === null && r.third.same === true, JSON.stringify(r.third));
    t.ok('Devin の候補が無ければ候補は変えず、印だけ立てる（ほかの移行の名前は残す・余分なファイルを作らない）',
      !r.other.error && r.other.result?.count === 0 && r.other.files.length === 1
        && sameJson(r.other.file, { migrations: ['someday', DEVIN_ACP_CANDIDATES], delegationRouting: { tiers: { t1: ['claude:haiku'] } } }), JSON.stringify(r.other));
    t.ok('prefs.json が無い置き場は印だけの prefs.json を作り、次の起動は何もしない',
      !r.fresh.error && r.fresh.result?.count === 0 && sameJson(r.fresh.file, { migrations: [DEVIN_ACP_CANDIDATES] }) && r.fresh.againResult === null, JSON.stringify(r.fresh));
    t.ok('壊れた prefs.json は同じフォルダーの prefs.broken-<時刻>.json へ 1 バイトも変えずに移して残し、空の設定から移行する（印が立つ）',
      !r.broken.error && r.broken.result?.count === 0 && sameJson(r.broken.file, { migrations: [DEVIN_ACP_CANDIDATES] })
        && /^prefs\.broken-[0-9TZ-]+\.json$/.test(r.broken.backup ?? '') && r.broken.backupText === '{"delegationRouting":'
        && sameJson(r.broken.files, [r.broken.backup, 'prefs.json'].sort()), JSON.stringify(r.broken));
    t.ok('壊れた prefs.json を直した後の起動は何もしない（控えも増えない）',
      r.broken.againResult === null && sameJson(r.broken.againFiles, r.broken.files), JSON.stringify(r.broken));
    t.ok('I/O で読めない prefs.json には触れずに失敗を返す（印も立たない・控えも作らない）',
      !!r.unreadable.error && r.unreadable.result === null && r.unreadable.isDir === true && sameJson(r.unreadable.files, ['prefs.json']), JSON.stringify(r.unreadable));
    t.ok('壊れた prefs.json の控えは新しい 5 個まで（古い物から消す）',
      r.many.count === 5 && sameJson(r.many.texts, ['{"x":1', '{"x":2', '{"x":3', '{"x":4', '{"x":5']), JSON.stringify(r.many));
    t.ok('委譲の設定のアカウント層の移行は store の設定の口で書く: ファイルの この PC の層へ移り、アカウントの層から外れ、頂・メモリはそのまま（2 回目は何もしない）',
      sameJson(r.moving.moved?.sort(), ['enabled', 'paceLimit']) && sameJson(r.moving.file.scopes.host.delegationRouting, { enabled: false, paceLimit: 2 })
        && !Object.hasOwn(r.moving.file.scopes.account, 'delegationRouting') && sameJson(r.moving.file.delegationRouting, { enabled: false, paceLimit: 2 })
        && sameJson(r.moving.file.migrations, [SETTING_SCOPES, DELEGATION_ROUTING_HOST]) && sameJson(r.moving.memory, r.moving.file)
        && r.moving.againResult === null && r.moving.againSame === true, JSON.stringify(r.moving));
    t.ok('書き込みの途中で失敗したら投げ、prefs.json もメモリの設定も元のまま（印も立たない）',
      r.failing.error === 'injected' && r.failing.same === true && sameJson(r.failing.memory, { delegationRouting: routing() }), JSON.stringify(r.failing));
    t.ok('原因が無くなれば次の起動でやり直せる（結果は同じ・印が立つ）',
      r.failing.retry?.count === 3 && sameJson(r.failing.retryFile.delegationRouting.tiers.t1, ['claude:haiku'])
        && sameJson(r.failing.retryFile.migrations, [DEVIN_ACP_CANDIDATES]), JSON.stringify(r.failing.retryFile));
  } finally {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
