// Claude の会話一覧（backend.listSessions の strict = ホストが 10 秒ごとに引き直す経路）の使い回し。
// SDK の listSessions は呼ぶたびに上位 limit 件の jsonl の先頭・末尾を読み直して解析する（500 件で約 0.3 秒、主スレッドが止まる）。
// 会話の置き場（projects 以下の uuid.jsonl）の (名前, 更新時刻, サイズ) が前回と同じなら SDK を呼ばず、違えば呼び直す。
// SDK は身代わりに差し替え（setClaudeSdkForTest の listSessions）、呼ばれた回数を数える。置き場は一時フォルダー（CLAUDE_CONFIG_DIR）
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import { backend as claude, setClaudeSdkForTest } from '../../core/backends/claude.mjs';
import { createNativeListMemo, detachString, listInPages, projectsStamp } from '../../core/claude-native-list.mjs';

export const name = 'claude-native-list';
export const title = 'Claude の会話一覧: 置き場が変わっていなければ SDK を引き直さず、変わったら引き直す（回数で確かめる）';

const uuid = () => crypto.randomUUID();
const jsonl = (dir, id) => path.join(dir, `${id}.jsonl`);

async function makeConfig(root, label, files) {
  const config = path.join(root, label);
  const project = path.join(config, 'projects', '-work-project');
  await fs.mkdir(project, { recursive: true });
  const ids = [];
  for (let i = 0; i < files; i++) {
    const id = uuid();
    ids.push(id);
    await fs.writeFile(jsonl(project, id), `{"type":"user","n":${i}}\n`);
  }
  return { config, project, ids };
}

// 使い回しの部品そのもの: 期限・SDK の差し替え・印が取れないとき・1 世代だけ覚えること・期限で手放すこと・印の作り方
async function memoCases(t, root) {
  let clock = 1_000;
  let stamp = 's1';
  let loads = 0;
  const memo = createNativeListMemo({ stamp: () => (stamp instanceof Error ? Promise.reject(stamp) : stamp), maxAgeMs: 60_000, now: () => clock });
  const sdkA = {};
  const sdkB = {};
  // 500 件ちょうどの一覧（まだ続きがある）。行の n で、何回目の load かを見分ける
  const load = async () => { loads++; return Array.from({ length: 500 }, (_, i) => ({ sessionId: `s${i}`, n: loads })); };

  const v1 = await memo.get(500, sdkA, load);
  const v2 = await memo.get(500, sdkA, load);
  t.ok('部品: 印が同じ間は同じ結果（load は 1 回）', loads === 1 && v1[0] === v2[0] && v2.length === 500);

  clock += 59_999;
  await memo.get(500, sdkA, load);
  t.ok('部品: 期限（maxAgeMs）の手前までは使い回す', loads === 1);
  clock += 1;
  const aged = await memo.get(500, sdkA, load);
  t.ok('部品: 期限が来たら、印が同じでも引き直す（印に入れていない入力の遅れの上限）', loads === 2 && aged[0].n === 2);
  clock += 59_999;
  await memo.get(500, sdkA, load);
  t.ok('部品: 期限は「覚えた時」から数え直す（引き直しの直後は使い回す）', loads === 2);

  const swapped = await memo.get(500, sdkB, load);
  t.ok('部品: SDK が別のモジュールに変われば（読み直し・差し替え）引き直す', loads === 3 && swapped[0].n === 3);

  stamp = 's2';
  await memo.get(500, sdkB, load);
  t.ok('部品: 印が変われば引き直す', loads === 4);

  stamp = null;
  await memo.get(500, sdkB, load);
  await memo.get(500, sdkB, load);
  t.ok('部品: 印が取れない（null）間は毎回引き直し、覚えない', loads === 6);
  stamp = new Error('stat failed');
  await memo.get(500, sdkB, load);
  t.ok('部品: 印を取る処理が投げても、一覧は止めず引き直す', loads === 7);
  stamp = 's2';
  await memo.get(500, sdkB, load);
  t.ok('部品: 印が取れなかった間の結果は覚えていない（取れた最初の呼び出しで引き直す）', loads === 8);
  await memo.get(500, sdkB, load);
  t.ok('部品: そのあとはまた使い回す', loads === 8);

  let failures = 0;
  const flaky = async () => { failures++; throw new Error('boom'); };
  stamp = 's3';
  let thrown = null;
  try { await memo.get(500, sdkB, flaky); } catch (error) { thrown = error; }
  t.ok('部品: load が投げたら、そのまま投げる', thrown?.message === 'boom' && failures === 1);
  await memo.get(500, sdkB, load);
  t.ok('部品: 投げた結果は覚えない（次は引き直す）', loads === 9);

  // 覚えるのは 1 世代だけ。狭い limit は先頭を切り出し、広い limit は覚えた行の続きだけを読ませる
  stamp = 's4';
  const helds = [];
  const upTo = total => (limit) => async (held) => { helds.push(held.length); return Array.from({ length: Math.min(limit, total) }, (_, i) => ({ sessionId: `s${i}` })); };
  const of1200 = upTo(1200);
  await memo.get(500, sdkB, of1200(500));
  t.ok('部品: 印が変わった後の load には、覚えた行を渡さない（最初から読む）', helds.join() === '0', helds.join());
  const narrow = await memo.get(100, sdkB, of1200(100));
  t.ok('部品: 狭い limit は、覚えた一覧の先頭を返す（引き直さない）', narrow.length === 100 && helds.length === 1);
  const wide = await memo.get(1000, sdkB, of1200(1000));
  t.ok('部品: 広い limit は、覚えた行を load に渡して続きだけを読ませる', helds.join() === '0,500' && wide.length === 1000, helds.join());
  t.ok('部品: 覚えるのは最後の 1 世代だけ（件数ごとに重ねて持たない）', memo.size === 1000, String(memo.size));
  await memo.get(2000, sdkB, of1200(2000));
  await memo.get(8000, sdkB, of1200(8000));
  t.ok('部品: 読み切った一覧は、もっと広い limit でも引き直さない', helds.join() === '0,500,1000' && memo.size === 1200, helds.join());
  wide.length = 0;
  t.ok('部品: 返した配列を呼んだ側が変えても、覚えた一覧は変わらない', (await memo.get(1000, sdkB, of1200(1000))).length === 1000 && memo.size === 1200);
  clock += 59_000;
  stamp = 's5';
  await memo.get(500, sdkB, of1200(500));
  clock += 40_000;
  await memo.get(1000, sdkB, of1200(1000));
  clock += 20_000;
  helds.length = 0;
  await memo.get(1000, sdkB, of1200(1000));
  t.ok('部品: 続きを読み足しても期限は延びない（先頭を読んだ時から数える）', helds.join() === '0', helds.join());
  memo.clear();
  t.ok('部品: clear で全部忘れる', memo.size === 0);

  // 期限が来たら、その後に一度も呼ばれなくても手放す
  const brief = createNativeListMemo({ stamp: () => 'same', maxAgeMs: 30 });
  await brief.get(500, sdkB, load);
  const heldAtFirst = brief.size;
  for (let i = 0; i < 100 && brief.size; i++) await new Promise(resolve => setTimeout(resolve, 20));
  t.ok('部品: 期限が来たら、次に呼ばれなくても覚えた一覧を手放す', heldAtFirst === 500 && brief.size === 0, `${heldAtFirst} -> ${brief.size}`);

  // 印の作り方
  const config = path.join(root, 'stamp-config');
  const projects = path.join(config, 'projects');
  const project = path.join(projects, '-p');
  await fs.mkdir(project, { recursive: true });
  const id = uuid();
  await fs.writeFile(jsonl(project, id), 'one\n');
  const s0 = await projectsStamp(projects);
  t.ok('印: 何も変えなければ同じ', typeof s0 === 'string' && s0 === await projectsStamp(projects));
  await fs.appendFile(jsonl(project, id), 'two\n');
  const s1 = await projectsStamp(projects);
  t.ok('印: 追記で変わる', s1 !== s0);
  const other = path.join(projects, '-q');
  await fs.mkdir(other, { recursive: true });
  await fs.writeFile(jsonl(other, uuid()), 'x\n');
  t.ok('印: 別のプロジェクトのフォルダーに会話が増えても変わる', await projectsStamp(projects) !== s1);
  const none1 = await projectsStamp(path.join(root, 'no-such-a', 'projects'));
  const none2 = await projectsStamp(path.join(root, 'no-such-b', 'projects'));
  t.ok('印: 置き場が無いときは（置き場ごとに別の）決まった印で、置き場ができれば変わる', typeof none1 === 'string' && none1 === await projectsStamp(path.join(root, 'no-such-a', 'projects')) && none1 !== none2 && none1 !== s0);
  // 置き場の途中が読めない（projects の中がフォルダーでなくファイル）: ENOTDIR は「無い」と同じ扱い
  await fs.writeFile(path.join(projects, 'stray-file'), 'x');
  t.ok('印: projects の中にファイルがあっても落ちない（ENOTDIR は無いものとして扱う）', typeof await projectsStamp(projects) === 'string');
}

// 小分けに読む部品: ページの境目・読んでいる間の変化・読み切りの判定
async function pageCases(t) {
  const list = Array.from({ length: 95 }, (_, i) => ({ sessionId: `p${i}`, log: 'big' }));
  const compact = row => (row.sessionId ? { sessionId: row.sessionId } : null);
  const ids = rows => rows.map(row => row.sessionId).join();
  const reader = (rows, onPage = () => {}) => {
    const asked = [];
    return { asked, fetchPage: async ({ limit, offset = 0 }) => { asked.push([offset, limit]); const page = rows.slice(offset, offset + limit); onPage(asked.length, rows); return page; } };
  };
  const whole = reader(list);
  const all = await listInPages(whole.fetchPage, { limit: Number.MAX_SAFE_INTEGER, compact, pageSize: 40 });
  t.ok('小分け: 1 回に頼むのは pageSize まで。重なりを除いて、順番どおり全部そろう',
    ids(all) === ids(list) && whole.asked.length > 1 && whole.asked.every(([, limit]) => limit <= 40) && all.every(row => !row.log), JSON.stringify(whole.asked));
  const some = await listInPages(reader(list).fetchPage, { limit: 70, compact, pageSize: 40 });
  t.ok('小分け: limit ちょうどで止まる', ids(some) === ids(list.slice(0, 70)), String(some.length));
  const rest = reader(list);
  const extended = await listInPages(rest.fetchPage, { limit: 80, compact, pageSize: 40, held: some });
  t.ok('小分け: 読んである行（held）があれば、その続きから読む', ids(extended) === ids(list.slice(0, 80)) && rest.asked[0][0] >= 50, JSON.stringify(rest.asked));
  const bumped = await listInPages(reader([...list], (n, rows) => { if (n === 1) rows.unshift(...rows.splice(90, 1), { sessionId: 'new1' }, { sessionId: 'new2' }); }).fetchPage, { limit: 60, compact, pageSize: 40 });
  t.ok('小分け: 読んでいる間に会話が先頭へ動いても、同じ会話を重ねず、limit まで読む（読み切りと取り違えない）',
    bumped.length === 60 && new Set(bumped.map(row => row.sessionId)).size === 60, String(bumped.length));
  const removed = await listInPages(reader([...list], (n, rows) => { if (n === 1) rows.splice(0, 10); }).fetchPage, { limit: Infinity, compact, pageSize: 40 });
  t.ok('小分け: 読んでいる間に会話が消えても、境目の会話を落とさない', ids(removed) === ids(list), String(removed.length));
  let ignoring = 0;
  const same = await listInPages(async ({ limit }) => { ignoring++; return list.slice(0, limit); }, { limit: 90, compact, pageSize: 40 });
  t.ok('小分け: offset を見ない SDK でも回り続けない', same.length === 40 && ignoring < 10, String(ignoring));
}

// 行の文字列が、読んだログ（親の文字列）を残さないこと。GC の後のヒープで測る
async function heapCases(t, strict) {
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc');
  const used = () => { gc(); gc(); return v8.getHeapStatistics().used_heap_size / 1048576; };
  const COUNT = 100;   // 512 KiB のログ 100 件 = 50 MiB
  const slices = () => Array.from({ length: COUNT }, (_, i) => {
    const log = Buffer.alloc(512 * 1024, 97 + (i % 26)).toString('latin1');
    return { sessionId: uuid(), customTitle: log.slice(100, 160), cwd: log.slice(200, 260), tag: log.slice(300, 330), lastModified: 1_700_000_000_000 - i };
  });
  let base = used();
  let raw = slices();
  const rawMB = used() - base;
  t.ok('ヒープ: 部分文字列を覚えるとログが丸ごと残る（測り方の確かめ）', rawMB > 40, `${rawMB.toFixed(1)} MiB`);
  raw = raw.map(row => detachString(row.customTitle));
  const cutMB = used() - base;
  t.ok('ヒープ: detachString の写しはログを残さない', raw.length === COUNT && raw[0].length === 60 && cutMB < 5, `${cutMB.toFixed(1)} MiB`);
  raw = null;
  base = used();
  const rows = await strict(slices);
  const listMB = used() - base;
  t.ok('ヒープ: strict の一覧（返した行と使い回しの両方）はログを残さない', rows.length === COUNT && rows[0].title.length === 60 && listMB < 5, `${listMB.toFixed(1)} MiB`);
  t.ok('detachString は文字列の中身を変えず、文字列でないものはそのまま返す',
    detachString('会話の題 🎉 abc') === '会話の題 🎉 abc' && detachString(null) === null && detachString(undefined) === undefined);
}

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-native-list-'));
  const saved = process.env.CLAUDE_CONFIG_DIR;
  const calls = [];
  let sdkRows = [];
  const restoreSdk = setClaudeSdkForTest({
    listSessions: async ({ limit }) => { calls.push(limit); return sdkRows.map(row => ({ ...row })); },
  });
  const row = (sessionId, summary) => ({ sessionId, summary, lastModified: 1_700_000_000_000, cwd: '/work/project' });
  const strict = (limit = 500) => claude.listSessions({ limit, strict: true });
  try {
    const a = await makeConfig(root, 'a', 3);
    process.env.CLAUDE_CONFIG_DIR = a.config;
    sdkRows = a.ids.map((id, i) => row(id, `title ${i}`));

    // 1. 置き場が同じなら、何度引いても SDK は 1 回だけ。返す行は毎回新しい物（呼んだ側が書き換えても次に漏れない）
    const first = await strict();
    const second = await strict();
    const third = await strict();
    t.ok('置き場が変わらない間は、strict の一覧を何度引いても SDK は 1 回しか呼ばない', calls.length === 1, `calls=${calls.length}`);
    t.ok('SDK には引いた limit をそのまま渡す', calls[0] === 500);
    t.ok('使い回しても行は同じ（title・cwd・lastModified）',
      JSON.stringify(first) === JSON.stringify(second) && JSON.stringify(second) === JSON.stringify(third) && first.length === 3 && first[0].title === 'title 0');
    first[0].title = 'edited by caller';
    t.ok('呼んだ側が行を書き換えても、次の一覧には漏れない（毎回組み立て直す）', (await strict())[0].title === 'title 0' && calls.length === 1);

    // 2. 置き場の変化はどれも引き直す: 追記（サイズ）・更新時刻だけ・新しい会話・消えた会話
    sdkRows = a.ids.map((id, i) => row(id, i === 1 ? 'title 1 renamed' : `title ${i}`));
    await fs.appendFile(jsonl(a.project, a.ids[1]), '{"type":"custom-title"}\n');
    const afterAppend = await strict();
    t.ok('jsonl に追記があれば引き直し、新しい行を返す', calls.length === 2 && afterAppend[1].title === 'title 1 renamed', `calls=${calls.length}`);
    await strict();
    t.ok('引き直したあとは、また使い回す', calls.length === 2);

    const future = new Date(Date.now() + 60_000);
    await fs.utimes(jsonl(a.project, a.ids[2]), future, future);
    await strict();
    t.ok('サイズが同じでも更新時刻が変われば引き直す', calls.length === 3, `calls=${calls.length}`);

    const added = uuid();
    await fs.writeFile(jsonl(a.project, added), '{"type":"user"}\n');
    sdkRows = [...sdkRows, row(added, 'brand new')];
    const afterAdd = await strict();
    t.ok('新しい会話のファイルが増えたら引き直す', calls.length === 4 && afterAdd.some(r => r.sessionId === added), `calls=${calls.length}`);

    await fs.rm(jsonl(a.project, added));
    sdkRows = sdkRows.filter(r => r.sessionId !== added);
    const afterRemove = await strict();
    t.ok('会話のファイルが消えたら引き直し、その行は出ない', calls.length === 5 && !afterRemove.some(r => r.sessionId === added), `calls=${calls.length}`);

    // 3. 一覧の中身に関わらないファイル（uuid でない名前・jsonl でないもの・サブエージェントの置き場）の変化では引き直さない
    await fs.writeFile(path.join(a.project, 'notes.txt'), 'x');
    await fs.writeFile(path.join(a.project, 'not-a-uuid.jsonl'), '{"type":"user"}\n');
    await fs.mkdir(path.join(a.project, a.ids[0], 'subagents'), { recursive: true });
    await fs.writeFile(path.join(a.project, a.ids[0], 'subagents', 'agent-1.jsonl'), '{"type":"user"}\n');
    await strict();
    t.ok('SDK が一覧にしないファイル（uuid でない名前・jsonl でない物・サブエージェント）の変化では引き直さない', calls.length === 5, `calls=${calls.length}`);

    // 4. 使い回すのは strict だけ。strict でない呼び方（欠けても黙る一覧）は毎回 SDK へ
    const before = calls.length;
    await claude.listSessions({ limit: 500 });
    await claude.listSessions({ limit: 500 });
    t.ok('strict でない一覧は使い回さない（毎回 SDK を呼ぶ）', calls.length === before + 2);
    t.ok('strict でない呼び出しが strict の使い回しを壊さない', (await strict()).length === 3 && calls.length === before + 2);

    // 5. limit が違っても、覚えた範囲に収まれば引き直さない（SDK の一覧は新しい順なので、狭い limit は先頭の切り出しと同じ）
    const beforeLimit = calls.length;
    await strict(100);
    t.ok('狭い limit は、覚えた一覧の先頭で足りる（引き直さない）', calls.length === beforeLimit, `calls=${calls.length}`);
    await strict(100);
    await strict(500);
    t.ok('100 と 500 を行き来しても引き直さない', calls.length === beforeLimit, `calls=${calls.length}`);

    // 6. 不完全な一覧（sessionId の無い行）は strict で落とし、覚えない
    const beforeBad = calls.length;
    const original = sdkRows;
    sdkRows = [...original, { summary: 'no id' }];
    await fs.appendFile(jsonl(a.project, a.ids[0]), '\n');
    let failed = null;
    try { await strict(); } catch (error) { failed = error; }
    t.ok('不完全な一覧は strict で落とす（Incomplete Claude session list）', /Incomplete Claude session list/.test(failed?.message ?? ''));
    sdkRows = original;
    const recovered = await strict();
    t.ok('落ちた結果は覚えない（直れば次の呼び出しで引き直して返す）', calls.length === beforeBad + 2 && recovered.length === 3, `calls=${calls.length - beforeBad}`);

    // 7. 設定フォルダー（CLAUDE_CONFIG_DIR）が変われば、置き場が違うので引き直す
    const b = await makeConfig(root, 'b', 2);
    sdkRows = b.ids.map((id, i) => row(id, `b title ${i}`));
    const beforeDir = calls.length;
    process.env.CLAUDE_CONFIG_DIR = b.config;
    const inB = await strict();
    t.ok('設定フォルダーが変われば引き直し、そちらの行を返す', calls.length === beforeDir + 1 && inB.length === 2 && inB[0].title === 'b title 0');
    await strict();
    t.ok('変えた先でもまた使い回す', calls.length === beforeDir + 1);

    // 8. 置き場が無い（projects が無い）ときも壊れない。SDK の答え（空）をそのまま返し、あるものが増えたら引き直す
    process.env.CLAUDE_CONFIG_DIR = path.join(root, 'nothing-here');
    sdkRows = [];
    const beforeNone = calls.length;
    t.ok('projects が無ければ SDK の答え（空）を返す', (await strict()).length === 0 && calls.length === beforeNone + 1);
    await strict();
    t.ok('projects が無い間も使い回す', calls.length === beforeNone + 1);
    const c = await makeConfig(root, 'nothing-here', 1);
    sdkRows = c.ids.map(id => row(id, 'appeared'));
    t.ok('あとから置き場ができたら引き直す', (await strict()).length === 1 && calls.length === beforeNone + 2);

    await memoCases(t, root);
    await pageCases(t);
    process.env.CLAUDE_CONFIG_DIR = path.join(root, 'heap');
    await heapCases(t, async (make) => { sdkRows = make(); const rows = await strict(); sdkRows = []; return rows; });
  } finally {
    restoreSdk();
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
    await fs.rm(root, { recursive: true, force: true });
  }
}
