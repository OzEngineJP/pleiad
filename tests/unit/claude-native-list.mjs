// Claude の会話一覧（backend.listSessions の strict = ホストが 10 秒ごとに引き直す経路）の使い回し。
// SDK の listSessions は呼ぶたびに上位 limit 件の jsonl の先頭・末尾を読み直して解析する（500 件で約 0.3 秒、主スレッドが止まる）。
// 会話の置き場（projects 以下の uuid.jsonl）の (名前, 更新時刻, サイズ) が前回と同じなら SDK を呼ばず、違えば呼び直す。
// SDK は身代わりに差し替え（setClaudeSdkForTest の listSessions）、呼ばれた回数を数える。置き場は一時フォルダー（CLAUDE_CONFIG_DIR）
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { backend as claude, setClaudeSdkForTest } from '../../core/backends/claude.mjs';
import { createNativeListMemo, projectsStamp } from '../../core/claude-native-list.mjs';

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

// 使い回しの部品そのもの: 期限・SDK の差し替え・印が取れないとき・覚える数の上限・印の作り方
async function memoCases(t, root) {
  let clock = 1_000;
  let stamp = 's1';
  let loads = 0;
  const memo = createNativeListMemo({ stamp: () => (stamp instanceof Error ? Promise.reject(stamp) : stamp), maxAgeMs: 60_000, maxKeys: 2, now: () => clock });
  const sdkA = {};
  const sdkB = {};
  const load = async () => ({ n: ++loads });

  const v1 = await memo.get(500, sdkA, load);
  const v2 = await memo.get(500, sdkA, load);
  t.ok('部品: 印が同じ間は同じ結果（load は 1 回）', loads === 1 && v1 === v2);

  clock += 59_999;
  await memo.get(500, sdkA, load);
  t.ok('部品: 期限（maxAgeMs）の手前までは使い回す', loads === 1);
  clock += 1;
  const aged = await memo.get(500, sdkA, load);
  t.ok('部品: 期限が来たら、印が同じでも引き直す（印に入れていない入力の遅れの上限）', loads === 2 && aged.n === 2);
  clock += 59_999;
  await memo.get(500, sdkA, load);
  t.ok('部品: 期限は「覚えた時」から数え直す（引き直しの直後は使い回す）', loads === 2);

  const swapped = await memo.get(500, sdkB, load);
  t.ok('部品: SDK が別のモジュールに変われば（読み直し・差し替え）引き直す', loads === 3 && swapped.n === 3);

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

  stamp = 's4';
  const before = loads;
  await memo.get(1, sdkB, load);
  await memo.get(2, sdkB, load);
  await memo.get(3, sdkB, load);
  t.ok('部品: key ごとに覚える', loads === before + 3);
  await memo.get(3, sdkB, load);
  await memo.get(2, sdkB, load);
  t.ok('部品: 覚える数（maxKeys）以内の新しい key は使い回す', loads === before + 3);
  await memo.get(1, sdkB, load);
  t.ok('部品: maxKeys を超えて古い key は捨てる（引き直す）', loads === before + 4);
  memo.clear();
  await memo.get(3, sdkB, load);
  t.ok('部品: clear で全部忘れる', loads === before + 5);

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

    // 5. limit が違えば別の一覧。SDK の結果は limit で変わるので、別の limit の結果を返さない
    const beforeLimit = calls.length;
    await strict(100);
    t.ok('limit が違えば引き直す', calls.length === beforeLimit + 1 && calls.at(-1) === 100);
    await strict(100);
    await strict(500);
    t.ok('limit ごとに覚える（100 と 500 を行き来しても引き直さない）', calls.length === beforeLimit + 1, `calls=${calls.length}`);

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
  } finally {
    restoreSdk();
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
    await fs.rm(root, { recursive: true, force: true });
  }
}
