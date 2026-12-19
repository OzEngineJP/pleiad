// Pleiad 自身の Skills と、指示・Skills のアカウントの層（core/pleiad-skills.mjs・core/pleiad-account.mjs・core/pleiad-instructions.mjs）。
//   - 作る・読む・直す・消す・入れる/切る（一時フォルダーの <data>/skills と <data>/skills-host）。不正な名前・説明・本文・大きすぎるファイル・壊れた状態ファイル
//   - 渡す場所（places）: 全部 / フォルダーの中だけ。cwd が分からない会話には絞った物を渡さない
//   - 層: アカウント → この PC を項目ごと・欄ごとに重ねる。アカウントの層が空なら前の版の値のまま。変えた欄だけを持つ
//   - エージェントへの渡し方: 能力の印（plyInstructions）を持つ全エージェントに、入れた Skill の名前・説明・場所が同じ口で渡る
//   - 同期: アカウントの層（.account の状態ファイルを含む）は運ぶ。この PC の層（skills-host）は運ばない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPleiadSkills, parseSkill, serializeSkill, normalizeState, skillsItem, SKILLS_ID, MAX_SKILLS, MAX_BODY, FILE_LIMIT_BYTES } from '../../core/pleiad-skills.mjs';
import { createLayerFiles, createStateFiles, placesMatch, STATE_LIMIT_BYTES } from '../../core/pleiad-account.mjs';
import {
  AGENTS, normalizePleiadInstructions, normalizeAccountInstructions, layerInstructions, changeHostInstructions, changeAccountInstructions,
  resolvePleiadInstructions, turnInstructions, withAdded, migrateRetiredDefaultInstructionsFile, moveInstruction,
} from '../../core/pleiad-instructions.mjs';
import { normalizeScope } from '../../core/secrets.mjs';
import { createSyncTargets } from '../../core/plus/sync/targets.mjs';
import { CAPABILITY_STATES } from '../../core/backends/agent-marks.mjs';

export const name = 'pleiad-skills';
export const title = 'Pleiad の Skills と指示のアカウントの層: 作る・直す・消す・入れる/切る・渡す場所・層の重ね・全エージェントへの渡し方・同期';

const fails = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };

export default async function (t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-skills-')));
  const exists = (p) => fs.stat(p).then(() => true, () => false);
  try {
    // ---- SKILL.md の読み書き
    const text = serializeSkill({ name: 'a-b', description: '説明: コロンと # を含む "引用"', body: '本文\r\n2 行目' });
    const parsed = parseSkill(text);
    t.ok('SKILL.md: 書いた見出しと本文をそのまま読み戻す（: や # や引用を含んでも）', parsed.name === 'a-b' && parsed.description === '説明: コロンと # を含む "引用"' && parsed.body === '本文\n2 行目\n', JSON.stringify(parsed));
    t.ok('SKILL.md: 見出しが無ければ全部が本文・BOM と CRLF は読める', parseSkill('hello').body === 'hello' && parseSkill('\uFEFF---\r\nname: x\r\ndescription: d\r\n---\r\n本文\r\n').description === 'd');

    // ---- 作る・読む・直す・消す
    const data = path.join(tmp, 'data');
    const skills = createPleiadSkills(data);
    t.ok('置き場は <data>/skills（アカウント）と <data>/skills-host（この PC）', skills.roots.account === path.join(data, 'skills') && skills.roots.host === path.join(data, 'skills-host'));
    t.ok('何も無い置き場の一覧は空（フォルダーが無くても投げない）', (await skills.list()).length === 0);

    const made = await skills.save({ name: 'review-notes', description: 'レビューの手順', body: '1. 差分を読む\n2. 指摘する' });
    t.ok('作る: 既定はこの PC の層・入れた状態・全部の場所', made.source === 'host' && made.on === true && made.places === 'all' && made.body.includes('差分を読む') && made.from.on === 'host', JSON.stringify(made));
    t.ok('作る: SKILL.md は <data>/skills-host/<名前>/ に書かれ、アカウントの置き場には何も書かない', await exists(path.join(data, 'skills-host', 'review-notes', 'SKILL.md')) && !(await exists(path.join(data, 'skills', 'review-notes'))));
    t.ok('一覧は本文とファイルの場所を返さない・get は本文を返す', (await skills.list()).every((s) => s.body === undefined && s.file === undefined) && (await skills.get('review-notes')).body.includes('指摘する'));

    const edited = await skills.save({ name: 'review-notes', description: '直した説明', body: '新しい本文' });
    t.ok('直す: 層と状態（入れた・場所）はそのまま、本文だけ変わる', edited.source === 'host' && edited.on === true && edited.description === '直した説明' && edited.body.trim() === '新しい本文');
    const wrongLayer = await fails(() => skills.save({ name: 'review-notes', description: 'd', body: 'b', scope: 'account' }));
    t.ok('直す: 今ある層と別の層へは書かない（二重にしない）', wrongLayer?.code === 'INVALID' && !(await exists(path.join(data, 'skills', 'review-notes'))));

    const off = await skills.setState({ name: 'review-notes', on: false });
    t.ok('切る: on が false・ファイルは残る', off.on === false && off.from.on === 'host' && await exists(path.join(data, 'skills-host', 'review-notes', 'SKILL.md')));
    t.ok('切った Skill は渡す一覧に入らない', (await skills.catalog('C:/work')).length === 0);
    await skills.setState({ name: 'review-notes', on: true });
    t.ok('入れる: 渡す一覧に入る', (await skills.catalog('C:/work')).map((s) => s.name).join() === 'review-notes');
    const cleared = await skills.setState({ name: 'review-notes', on: null });
    t.ok('指定を外す（null）: この PC の層の欄が無くなり、何も入れていない既定（渡さない）に戻る', cleared.on === false && cleared.from.on === 'default' && cleared.layers.host === null);

    const missing = await fails(() => skills.setState({ name: 'nothing', on: true }));
    const missingGet = await fails(() => skills.get('nothing'));
    const missingRm = await fails(() => skills.remove('nothing'));
    t.ok('無い Skill は NOT_FOUND', missing?.code === 'NOT_FOUND' && missingGet?.code === 'NOT_FOUND' && missingRm?.code === 'NOT_FOUND');

    const removed = await skills.remove('review-notes');
    t.ok('消す: フォルダーと、その名前の状態を消す', removed.removed === true && !(await exists(path.join(data, 'skills-host', 'review-notes'))) && (await skills.list()).length === 0
      && !JSON.stringify(await createLayerFiles(data).host.read('skills')).includes('review-notes'));

    // ---- 検査
    const bad = [
      ['名前の大文字・記号', { name: 'Bad Name', description: 'd', body: 'b' }],
      ['名前の ..', { name: '../x', description: 'd', body: 'b' }],
      ['運ばない名前（secret を含む）', { name: 'my-secret', description: 'd', body: 'b' }],
      ['説明が空', { name: 'ok', description: '  ', body: 'b' }],
      ['説明が長すぎる', { name: 'ok', description: 'あ'.repeat(501), body: 'b' }],
      ['本文が空', { name: 'ok', description: 'd', body: '' }],
      ['層が違う', { name: 'ok', description: 'd', body: 'b', scope: 'cloud' }],
      ['場所の形が違う', { name: 'ok', description: 'd', body: 'b', places: { folders: [] } }],
    ];
    for (const [label, args] of bad) {
      const e = await fails(() => skills.save(args));
      t.ok(`作れない: ${label}`, e?.code === 'INVALID' && !(await exists(path.join(data, 'skills-host', args.name ?? 'x'))), e?.message);
    }

    // ---- 書く先の守り（リンク・機器の名前・大きさ・新しい版の状態ファイル）
    for (const dev of ['con', 'prn', 'aux', 'nul', 'com1', 'com9', 'lpt1', 'lpt9']) {
      const e = await fails(() => skills.save({ name: dev, description: 'd', body: 'b' }));
      t.ok(`作れない: Windows の機器の名前「${dev}」`, e?.code === 'INVALID', e?.message);
    }
    const okNames = await Promise.all(['console', 'com10', 'null-pointer', 'aux1'].map((n) => skills.save({ name: n, description: 'd', body: 'b' }).then(() => true, () => false)));
    t.ok('機器の名前に似ただけの名前（console・com10・null-pointer・aux1）は作れる', okNames.every(Boolean));
    for (const n of ['console', 'com10', 'null-pointer', 'aux1']) await skills.remove(n);

    const linkData = path.join(tmp, 'linked'), linkTarget = path.join(tmp, 'link-target');
    await fs.mkdir(path.join(linkData, 'skills-host'), { recursive: true });
    await fs.mkdir(linkTarget, { recursive: true });
    await fs.writeFile(path.join(linkTarget, 'SKILL.md'), '---\nname: "orig"\ndescription: "元"\n---\n\n元の本文\n');
    await fs.symlink(linkTarget, path.join(linkData, 'skills-host', 'via-link'), 'junction');
    const linked = createPleiadSkills(linkData);
    const viaLink = await fails(() => linked.save({ name: 'via-link', description: '上書き', body: '書き換え' }));
    t.ok('Skill のフォルダーがリンク（ジャンクション・シンボリックリンク）なら書かない（リンク先を書き換えない）', viaLink?.code === 'INVALID'
      && (await fs.readFile(path.join(linkTarget, 'SKILL.md'), 'utf8')).includes('元の本文'), viaLink?.message);
    const rootTarget = path.join(tmp, 'root-target');
    await fs.mkdir(rootTarget, { recursive: true });
    const linkData2 = path.join(tmp, 'linked2');
    await fs.mkdir(linkData2, { recursive: true });
    await fs.symlink(rootTarget, path.join(linkData2, 'skills-host'), 'junction');
    const viaRoot = await fails(() => createPleiadSkills(linkData2).save({ name: 'fresh', description: 'd', body: 'b' }));
    t.ok('層の置き場そのものがリンクでも書かない（リンク先に作らない）', viaRoot?.code === 'INVALID' && (await fs.readdir(rootTarget)).length === 0, viaRoot?.message);
    const hugeBody = 'あ'.repeat(MAX_BODY), hugeDesc = 'い'.repeat(500);
    const maxed = createPleiadSkills(path.join(tmp, 'maxed'));
    const savedMax = await maxed.save({ name: 'max-size', description: hugeDesc, body: hugeBody });
    t.ok('文字数の上限いっぱいの本文・説明を書いても、読むときの上限（バイト）を超えず、そのまま読み戻せる（書けたのに読めない、が無い）',
      savedMax.body.trim() === hugeBody && (await fs.stat(path.join(tmp, 'maxed', 'skills-host', 'max-size', 'SKILL.md'))).size <= FILE_LIMIT_BYTES && (await maxed.list()).some((s) => s.name === 'max-size'));
    const tooMany = await fails(() => maxed.save({ name: 'too-long', description: 'd', body: 'あ'.repeat(MAX_BODY + 1) }));
    t.ok('本文が文字数の上限を超えれば断る', tooMany?.code === 'INVALID');
    // 新しい版（version が 1 でない）の状態ファイルは、読むだけで上書きしない
    const newer = path.join(tmp, 'newer');
    await fs.mkdir(path.join(newer, 'skills-host', '.state'), { recursive: true });
    const newerFile = path.join(newer, 'skills-host', '.state', 'skills.json');
    const newerText = JSON.stringify({ version: 2, skills: { keep: { on: true } }, future: 'x' });
    await fs.writeFile(newerFile, newerText);
    const newerSkills = createPleiadSkills(newer);
    await fs.mkdir(path.join(newer, 'skills-host', 'keep'), { recursive: true });
    await fs.writeFile(path.join(newer, 'skills-host', 'keep', 'SKILL.md'), 'x');
    t.ok('新しい版の状態ファイルは読まない（無いものとして扱う）', (await newerSkills.list()).find((s) => s.name === 'keep')?.on === false);
    const overNewer = await fails(() => newerSkills.setState({ name: 'keep', on: true, scope: 'host' }));
    t.ok('新しい版の状態ファイルへは書かない（断って、ファイルは 1 バイトも変えない）', overNewer?.code === 'INVALID' && (await fs.readFile(newerFile, 'utf8')) === newerText, overNewer?.message);
    const saveOverNewer = await fails(() => newerSkills.save({ name: 'second', description: 'd', body: 'b', on: true }));
    t.ok('新しい版の状態ファイルがあるとき、Skill を作って状態を書く操作も同じく断り、状態ファイルは変わらない', saveOverNewer?.code === 'INVALID' && (await fs.readFile(newerFile, 'utf8')) === newerText, saveOverNewer?.message);
    const instrFile = createStateFiles(path.join(tmp, 'newer-instr'));
    await fs.mkdir(path.join(tmp, 'newer-instr'), { recursive: true });
    await fs.writeFile(path.join(tmp, 'newer-instr', 'instructions.json'), JSON.stringify({ version: 3, items: [{ id: 'todos', on: false }] }));
    const instrWrite = await fails(() => instrFile.update('instructions', () => ({ items: [] })));
    t.ok('指示の状態ファイルも同じ（新しい版は上書きしない）', instrWrite?.code === 'INVALID' && JSON.parse(await fs.readFile(path.join(tmp, 'newer-instr', 'instructions.json'), 'utf8')).version === 3);

    // ---- 数の上限
    const many =createPleiadSkills(path.join(tmp, 'many'));
    for (let i = 0; i < MAX_SKILLS; i++) await many.save({ name: `s${i}`, description: 'd', body: 'b' });
    const over = await fails(() => many.save({ name: 'one-more', description: 'd', body: 'b' }));
    t.ok(`上限（${MAX_SKILLS} 件）を超える新規は断る・直すのは通る`, over?.code === 'INVALID' && (await many.save({ name: 's0', description: 'd2', body: 'b' })).description === 'd2');

    // ---- アカウントの層とこの PC の層の重ね（Skill の状態）
    const acc = await skills.save({ name: 'team-rules', description: 'チームの決まり', body: '決まり', scope: 'account' });
    t.ok('アカウントの層に作る: <data>/skills/<名前>/ に書かれる（同期が運ぶ置き場）・状態は .account/skills.json', acc.source === 'account' && acc.on === true
      && await exists(path.join(data, 'skills', 'team-rules', 'SKILL.md')) && await exists(path.join(data, 'skills', '.account', 'skills.json')));
    t.ok('この PC の層の状態ファイルは同期の置き場の外（skills-host/.state）', !(await exists(path.join(data, 'skills', '.state'))));
    const hostOff = await skills.setState({ name: 'team-rules', scope: 'host', on: false });
    t.ok('この PC の層で切る: アカウントで入れていても、この PC では渡らない（欄ごとに この PC が勝つ）', hostOff.on === false && hostOff.from.on === 'host' && hostOff.layers.account.on === true && (await skills.catalog(null)).length === 0);
    const hostOnly = await skills.setState({ name: 'team-rules', scope: 'host', on: null });
    t.ok('この PC の指定を外す: アカウントの値を継ぐ（入る）', hostOnly.on === true && hostOnly.from.on === 'account');
    const places = await skills.setState({ name: 'team-rules', scope: 'host', places: { folders: [path.join(tmp, 'proj')] } });
    t.ok('場所だけこの PC で絞る: on はアカウントのまま・places はこの PC の値（欄ごとの重ね）', places.on === true && places.from.on === 'account' && places.from.places === 'host' && places.places.folders.length === 1);
    const hostSkill = await skills.save({ name: 'pc-only', description: 'この PC だけ', body: 'b' });
    const accountScopeOnHost = await fails(() => skills.setState({ name: hostSkill.name, scope: 'account', on: false }));
    t.ok('この PC の Skill の状態は、アカウントの層に書けない（ほかの PC に無い Skill の状態を運ばない）', accountScopeOnHost?.code === 'INVALID');
    t.ok('アカウントの Skill を消すと、この PC の状態の行も消える', (await skills.remove('team-rules')).removed && !JSON.stringify(await createLayerFiles(data).host.read('skills')).includes('team-rules'));

    // 同期で届いただけのファイル（状態なし）は、利用者が入れるまで渡らない
    await fs.mkdir(path.join(data, 'skills', 'arrived'), { recursive: true });
    await fs.writeFile(path.join(data, 'skills', 'arrived', 'SKILL.md'), '---\nname: arrived\ndescription: 他の PC から届いた\n---\n\n本文\n');
    const arrived = (await skills.list()).find((s) => s.name === 'arrived');
    t.ok('同期で届いただけの Skill は読めるが、状態が無いので渡らない', arrived?.source === 'account' && arrived.on === false && arrived.from.on === 'default' && !(await skills.catalog(null)).some((s) => s.name === 'arrived'));
    await fs.mkdir(path.join(data, 'skills-host', 'arrived'), { recursive: true });
    await fs.writeFile(path.join(data, 'skills-host', 'arrived', 'SKILL.md'), '---\nname: arrived\ndescription: この PC の版\n---\n\n本文\n');
    const shadowed = (await skills.list()).find((s) => s.name === 'arrived');
    t.ok('同じ名前はこの PC の版が勝ち、勝ったことを示す（shadows）', shadowed.source === 'host' && shadowed.shadows === true && shadowed.description === 'この PC の版');
    await skills.remove('arrived');

    // ---- 壊れたファイル・前の版の残り・大きすぎるファイル
    const broken = createPleiadSkills(path.join(tmp, 'broken'));
    await fs.mkdir(path.join(tmp, 'broken', 'skills', '.account'), { recursive: true });
    await fs.writeFile(path.join(tmp, 'broken', 'skills', '.account', 'skills.json'), '{ not json');
    await fs.mkdir(path.join(tmp, 'broken', 'skills-host', '.state'), { recursive: true });
    await fs.writeFile(path.join(tmp, 'broken', 'skills-host', '.state', 'skills.json'), JSON.stringify({ version: 99, skills: { a: { on: true } } }));
    await fs.mkdir(path.join(tmp, 'broken', 'skills', 'ok'), { recursive: true });
    await fs.writeFile(path.join(tmp, 'broken', 'skills', 'ok', 'SKILL.md'), 'ただの本文');
    await fs.mkdir(path.join(tmp, 'broken', 'skills', 'huge'), { recursive: true });
    await fs.writeFile(path.join(tmp, 'broken', 'skills', 'huge', 'SKILL.md'), 'x'.repeat(FILE_LIMIT_BYTES + 1));
    await fs.mkdir(path.join(tmp, 'broken', 'skills', 'Not Valid'), { recursive: true });
    await fs.writeFile(path.join(tmp, 'broken', 'skills', 'Not Valid', 'SKILL.md'), 'x');
    const brokenList = await broken.list();
    t.ok('壊れた・版の違う状態ファイルは「無い」として読む（投げない）。見出しの無い SKILL.md は読める。大きすぎる物・名前の形が違う物は読まない',
      brokenList.map((s) => s.name).join() === 'ok' && brokenList[0].on === false && brokenList[0].description === '');
    await broken.setState({ name: 'ok', on: true });
    t.ok('壊れた状態ファイルは次の保存で直る（上書きするのはその時だけ）', JSON.parse(await fs.readFile(path.join(tmp, 'broken', 'skills', '.account', 'skills.json'), 'utf8')).version === 1);
    const stateDir = path.join(tmp, 'state');
    const sf = createStateFiles(stateDir);
    await sf.update('skills', () => ({ skills: {} }));
    await fs.writeFile(path.join(stateDir, 'skills.json'), JSON.stringify({ version: 1, pad: 'x'.repeat(STATE_LIMIT_BYTES) }));
    t.ok('大きすぎる状態ファイルは読まない', (await sf.read('skills')) === null);
    t.ok('状態の正規化: 名前の形が違う行・形の違う欄・場所の形が違う欄は落とす', JSON.stringify(normalizeState({ skills: { 'A b': { on: true }, ok: { on: 'yes', places: { folders: [] } }, fine: { on: false, places: 'all' } } })) === '{"fine":{"on":false,"places":"all"}}');
    const badName = await fails(() => createStateFiles(stateDir).read('../x'));
    t.ok('状態ファイルの名前に ../ は使えない', badName !== null);

    // ---- 渡す場所
    const proj = path.join(tmp, 'proj'), other = path.join(tmp, 'other');
    t.ok('placesMatch: 全部・未指定は常に当たる', placesMatch('all', null) && placesMatch(undefined, other) && placesMatch(null, null));
    const inProj = normalizeScope({ folders: [proj] });
    t.ok('placesMatch: フォルダーの中（下も）だけ当たる・外と cwd 不明は当たらない', placesMatch(inProj, path.join(proj, 'src')) && placesMatch(inProj, proj)
      && !placesMatch(inProj, other) && !placesMatch(inProj, null) && !placesMatch(inProj, proj + '-sibling'));
    // 作業場所の候補（cwd と git の本体のフォルダー。worktree の会話は、本体のフォルダーに絞った項目に当たる）
    const worktreeDir = path.join(tmp, 'wt', 'tree');
    t.ok('placesMatch: 候補の並びのどれかがフォルダーの中なら当たる（worktree の cwd + 本体のフォルダー）', placesMatch(inProj, [worktreeDir, proj]) && placesMatch(inProj, [proj, worktreeDir])
      && !placesMatch(inProj, [worktreeDir]) && !placesMatch(inProj, [worktreeDir, other]) && !placesMatch(inProj, []) && !placesMatch(inProj, [null, undefined]) && placesMatch('all', []));
    const placed = createPleiadSkills(path.join(tmp, 'placed'));
    await placed.save({ name: 'everywhere', description: '全部', body: 'b' });
    await placed.save({ name: 'proj-only', description: 'proj だけ', body: 'b', places: { folders: [proj] } });
    t.ok('catalog: cwd がフォルダーの中なら絞った Skill も入る', (await placed.catalog(path.join(proj, 'a'))).map((s) => s.name).join() === 'everywhere,proj-only');
    t.ok('catalog: worktree の cwd でも、本体のフォルダーを候補に渡せば絞った Skill が入る（渡さなければ入らない）', (await placed.catalog([worktreeDir, proj])).map((s) => s.name).join() === 'everywhere,proj-only'
      && (await placed.catalog(worktreeDir)).map((s) => s.name).join() === 'everywhere');
    t.ok('catalog: cwd が外・不明なら全部の場所の Skill だけ',(await placed.catalog(other)).map((s) => s.name).join() === 'everywhere' && (await placed.catalog(null)).map((s) => s.name).join() === 'everywhere');
    await placed.setState({ name: 'proj-only', places: 'all' });
    t.ok('場所を all に戻すと、どの会話にも渡る', (await placed.catalog(other)).length === 2);

    // ---- エージェントへの渡し方
    const item = skillsItem({ skills: await placed.catalog(null), locale: 'ja' });
    t.ok('渡す項目: 名前・説明・SKILL.md の場所を持ち、全部のエージェントに・全部の会話に入れる形（本文は渡さない）',
      item.id === SKILLS_ID && item.inserted === true && item.target === 'all' && JSON.stringify(item.agents) === JSON.stringify(AGENTS)
      && item.text.includes('everywhere') && item.text.includes('proj だけ') && item.text.includes(path.join(tmp, 'placed', 'skills-host', 'everywhere', 'SKILL.md')) && !item.text.includes('\nb\n'), item.text);
    t.ok('入れた Skill が無ければ渡す項目も無い（指示の文を増やさない）', skillsItem({ skills: [], locale: 'ja' }) === null && skillsItem({ skills: null, locale: 'ja' }) === null);
    t.ok('指示の後ろに足す口（withAdded）で、元の指示 + Skills の文になる', withAdded('元の指示', [item]) === `元の指示\n\n${item.text}` && withAdded('元の指示', []) === '元の指示');
    const longDesc = skillsItem({ skills: [{ name: 'x', description: 'あ'.repeat(400), file: '/f' }], locale: 'ja' });
    t.ok('一覧の説明は 200 字で切る（渡す文を短く保つ）', !longDesc.text.includes('あ'.repeat(201)) && longDesc.text.includes('…'));
    const en = skillsItem({ skills: [{ name: 'x', description: 'd', file: '/f' }], locale: 'en' });
    t.ok('画面の言語で見出しが変わる', en.text !== item.text && en.text.includes('x'));

    // 受け取れるエージェント: plyInstructions の能力の印を持つものに、同じ口（contextRecord.added → pleiad_agents の instructions の後ろ）で渡る
    const ids = Object.keys(CAPABILITY_STATES);
    const receivers = ids.filter((id) => CAPABILITY_STATES[id].plyInstructions === true);
    t.ok('渡せるエージェント: 本番の 8 つ（Claude・Codex・Antigravity・OpenCode・Devin・Copilot CLI・Grok・Pleiad Agent）が全部 plyInstructions を持つ', ids.length === 8 && receivers.length === 8, `${ids.join()} / ${receivers.join()}`);
    t.ok('渡せないエージェントは無い（能力の印が無いエージェントには、指示と同じ判定で渡さない）', ids.every((id) => CAPABILITY_STATES[id].plyInstructions === true));
    const noCap = turnInstructions({ list: normalizePleiadInstructions(null), locale: 'ja', supported: false, child: false, cwd: null });
    t.ok('能力の印の無いエージェントは、指示も渡さない（子のコマンド指示だけ）', noCap === null);

    // ---- 指示の渡す場所（turnInstructions の cwd）
    const anywhere = { id: 'u-anywhere', name: 'どこでも', body: '本文', target: 'all', agents: [...AGENTS], on: true };
    const hostList = normalizePleiadInstructions({ items: [{ ...anywhere, id: 'u-local', on: true, places: { folders: [proj] } }, anywhere] }, 'ja', { keepStubs: true });
    const turn = (cwd) => turnInstructions({ list: layerInstructions(hostList, []), locale: 'ja', routing: true, supported: true, canDelegate: true, bridge: true, child: false, agent: 'claude', cwd });
    t.ok('指示: 場所の中の会話には入る', turn(path.join(proj, 'x')).find((i) => i.id === 'u-local').inserted === true);
    const outside = turn(other).find((i) => i.id === 'u-local');
    t.ok('指示: 場所の外の会話には入れず、理由は place', outside.inserted === false && outside.reason === 'place');
    t.ok('指示: cwd を渡さない呼び出しは場所を見ない（前の呼び出しのまま）', turn(undefined).find((i) => i.id === 'u-local').inserted === true);
    t.ok('指示: 場所を持たない項目は、どこでも入る', turn(other).find((i) => i.id === 'u-anywhere').inserted === true);

    // ---- 廃止した既定の指示（child・codexPolicy・ask）の移行
    const retiredFile = { version: 1, items: [
      { id: 'child', on: false }, { id: 'codexPolicy', body: '編集した本文' }, { id: 'ask', on: false },
      { id: 'u-team', name: 'チームの指示', body: 'チームの本文', target: 'all', agents: [...AGENTS] }, { id: 'todos', on: false },
    ], other: true };
    const migrated = migrateRetiredDefaultInstructionsFile(retiredFile);
    t.ok('移行: アカウントの層から廃止した既定を編集の有無にかかわらず外し、自分の項目と todos・ほかの欄は残す',
      migrated.count === 3 && migrated.value.items.map((i) => i.id).join() === 'u-team,todos' && migrated.value.other === true
      && migrated.value.migrations.includes('retired-default-instructions'), JSON.stringify(migrated.value));
    t.ok('移行: 済んだ印があればもう書かない。ファイルが無ければ作らない', migrateRetiredDefaultInstructionsFile(migrated.value) === undefined && migrateRetiredDefaultInstructionsFile(null) === undefined);

    // ---- 指示の層: アカウント → この PC
    const hostIds = (list) => list.map((i) => `${i.id}:${i.on}`).join();
    const editedTodos = { items: [{ id: 'todos', body: '独自の本文', on: false }] };
    for (const read of [normalizePleiadInstructions, normalizeAccountInstructions]) {
      const [item] = read(editedTodos);
      t.ok(read.name + ' は編集した ToDo を再保存しても残す', item?.id === 'u-todos' && !item.on
        && read({ items: [item] })[0]?.body === '独自の本文');
    }
    function roundTripTodos(local, shared) {
      const readHost = items => normalizePleiadInstructions({ items }, 'ja', { keepStubs: true });
      const host = readHost([{ id: 'todos', ...local }]);
      const acc = normalizeAccountInstructions({ items: [{ id: 'todos', ...shared }] });
      const order = { action: 'order', ids: ['u-todos'] };
      const savedHost = changeHostInstructions(host, acc, order, 'ja');
      const savedAccount = changeAccountInstructions(acc, order, 'ja');
      return [[host, acc], [readHost(savedHost), normalizeAccountInstructions({ items: savedAccount })]];
    }
    for (const [local, shared] of roundTripTodos({ on: false }, { body: '共有の本文' })) {
      const rows = layerInstructions(local, shared);
      t.ok('共有の ToDo をこの PC だけ切ったまま保つ', rows.length === 1 && rows[0].body === '共有の本文' && rows[0].on === false);
      t.ok('アカウントに ToDo の本文があれば戻せる', rows[0]?.layer.changed.host === true);
    }
    for (const [local, shared] of roundTripTodos({ body: 'この PC の本文' }, { target: 'parent', agents: ['codex'] })) {
      const rows = layerInstructions(local, shared);
      t.ok('この PC の ToDo の本文にはアカウントの対象を引き継ぐ', rows.length === 1 && rows[0].body === 'この PC の本文'
        && rows[0].target === 'parent' && rows[0].agents.join() === 'codex');
      t.ok('この PC にだけ ToDo の本文があれば「アカウントの値に戻す」を出さない', rows[0]?.layer.changed.host === false);
      t.ok('共有元を消した後もこの PC の ToDo 本文を消す reset を断る',
        Boolean(await fails(async () => changeHostInstructions(local, [], { action: 'reset', id: 'u-todos' }, 'ja'))));
      for (const action of ['revert', 'reset']) {
        t.ok('この PC にしかない ToDo の本文を消す ' + action + ' を断る',
          Boolean(await fails(async () => changeHostInstructions(local, shared, { action, id: 'u-todos' }, 'ja'))));
      }
    }
    const oldPrefs = { items: [{ id: 'child', on: false }, { id: 'u-a1b2c3', name: '前の自分の指示', body: '本文', target: 'all', agents: ['claude', 'codex'], on: true }, { id: 'todos', on: true }] };
    const oldHost = normalizePleiadInstructions(oldPrefs, 'ja', { keepStubs: true });
    t.ok('前の版の prefs.plyInstructions: 廃止した既定は読まず、自分で足した項目だけ はこの PC の層として読める',
      !oldHost.some((i) => ['child', 'codexPolicy', 'ask'].includes(i.id)) && oldHost.find((i) => i.id === 'u-a1b2c3').name === '前の自分の指示' && oldHost.length === 1, JSON.stringify(oldHost));
    const same = layerInstructions(oldHost, []);
    t.ok('アカウントの層が空なら、重ねた結果はこの PC の層そのまま（並びも on も変わらない）・出どころは host', hostIds(same) === hostIds(oldHost) && same.every((i) => i.layer.account === false));
    const resolvedOld = resolvePleiadInstructions(same, 'ja');
    t.ok('自分で足した項目は custom の札を持つ（画面がアカウントの範囲に出せる）・重ねても本文は変わらない',
      resolvedOld.find((i) => i.id === 'u-a1b2c3').tag === 'custom' && resolvedOld.find((i) => i.id === 'u-a1b2c3').body === '本文');

    const accountRaw = { version: 1, items: [
      { id: 'u-report', on: false, body: 'アカウントで直した本文', name: '報告のしかた', target: 'all', agents: [...AGENTS] },
      { id: 'u-team', name: 'チームの指示', body: 'チームの本文', target: 'all', agents: [...AGENTS] },
      { id: 'u-bad001', name: '本文なし' },
    ] };
    const account = normalizeAccountInstructions(accountRaw);
    t.ok('アカウントの層の読み込み: 変えた項目だけ持つ・自分で足した物は全欄がそろわなければ落とす・既定の項目は足さない', account.map((i) => i.id).join() === 'u-report,u-team');
    t.ok('アカウントの層の読み込み: 形が違う中身は空の層', normalizeAccountInstructions(null).length === 0 && normalizeAccountInstructions({ items: 'x' }).length === 0);
    const effective = layerInstructions(oldHost, account);
    const eff = (id) => effective.find((i) => i.id === id);
    t.ok('層を重ねる: この PC が選んでいない項目の on・本文はアカウントの値', eff('u-report').on === false && eff('u-report').body === 'アカウントで直した本文' && eff('u-report').layer.from.on === 'account' && eff('u-report').layer.from.body === 'account');
    t.ok('層を重ねる: アカウントで足した項目が入り、この PC の自分の項目は残る', Boolean(eff('u-team')) && Boolean(eff('u-a1b2c3')) && eff('u-team').layer.account === true && eff('u-a1b2c3').layer.host === true);
    t.ok('並び: この PC の指示の後にアカウントの指示が並ぶ', effective.map(i => i.id).join() === 'u-a1b2c3,u-report,u-team');

    const pinned = changeHostInstructions(oldHost, account, { action: 'toggle', id: 'u-report', on: true }, 'ja');
    t.ok('この PC で入れ直す: pin（選んだ印）が付き、アカウントの切る指定に勝つ', pinned.find((i) => i.id === 'u-report').pin === true && layerInstructions(pinned, account).find((i) => i.id === 'u-report').on === true
      && layerInstructions(pinned, account).find((i) => i.id === 'u-report').layer.from.on === 'host');
    const accountOnOf = (host, acc, id) => layerInstructions(host, normalizeAccountInstructions({ items: acc })).find((i) => i.id === id).layer;
    t.ok('layer.accountOn: アカウント切・この PC 切 → accountOn も切（上書きの逆ではない）', accountOnOf([{ id: 'u-report', on: false }], account, 'u-report').accountOn === false);
    t.ok('layer.accountOn: アカウント入・この PC 切 → accountOn は入。アカウントに行が無ければ null', accountOnOf([{ id: 'u-report', on: false }], [{ ...account[0], on: true }], 'u-report').accountOn === true
      && accountOnOf(oldHost, [], 'u-a1b2c3').accountOn === null);

    // アカウントの項目を、この PC だけ切る（札）
    const stubbed = changeHostInstructions(oldHost, account, { action: 'toggle', id: 'u-team', on: false }, 'ja');
    const stub = stubbed.find((i) => i.id === 'u-team');
    t.ok('アカウントの項目をこの PC だけ切る: この PC には「入れる・切る」だけの札を置く（本文は写さない）', stub && stub.on === false && stub.body === undefined && stub.name === undefined);
    const afterStub = layerInstructions(stubbed, account).find((i) => i.id === 'u-team');
    t.ok('札を重ねると、本文はアカウントのまま・on だけこの PC の値', afterStub.on === false && afterStub.body === 'チームの本文' && afterStub.layer.from.on === 'host' && afterStub.layer.from.body === 'account');
    t.ok('札はこの PC の層の保存を通っても残る（keepStubs）・通常の読み込みでは本文の無い項目として落ちる', normalizePleiadInstructions({ items: stubbed }, 'ja', { keepStubs: true }).some((i) => i.id === 'u-team')
      && !normalizePleiadInstructions({ items: stubbed }, 'ja').some((i) => i.id === 'u-team'));
    const delAccountItem = await fails(async () => changeHostInstructions(oldHost, account, { action: 'delete', id: 'u-team' }, 'ja'));
    t.ok('アカウントの項目は、この PC からは消せない（アカウントの層で消す）', Boolean(delAccountItem));
    const resetStub = changeHostInstructions(stubbed, account, { action: 'reset', id: 'u-team' }, 'ja');
    t.ok('札の reset は札を外す（アカウントの値に戻る）', !resetStub.some((i) => i.id === 'u-team'));
    const resetOrphan = changeHostInstructions(stubbed, [], { action: 'reset', id: 'u-team' }, 'ja');
    t.ok('共有元を消した後もこの PC だけ切った設定は reset で外せる', hostIds(resetOrphan) === hostIds(oldHost));

    // 自分で足した指示を、この PC の層とアカウントの層のあいだで移す（moveInstruction）
    const toAccount = moveInstruction(oldHost, account, { id: 'u-a1b2c3', to: 'account' });
    const movedItem = toAccount.account.find((i) => i.id === 'u-a1b2c3');
    t.ok('アカウントに移す: アカウントの層へ全欄が入り、この PC の層から消える（受け手が先・元の並びは保つ）',
      movedItem && movedItem.name === '前の自分の指示' && movedItem.body === '本文' && movedItem.on === true
      && !toAccount.host.some((i) => i.id === 'u-a1b2c3') && toAccount.account.map((i) => i.id).join() === 'u-report,u-team,u-a1b2c3'
      && toAccount.host.map((i) => i.id).join() === oldHost.filter((i) => i.id !== 'u-a1b2c3').map((i) => i.id).join());
    t.ok('アカウントに移す: 切っていた指示は切のまま移る', moveInstruction([{ ...oldHost.find((i) => i.id === 'u-a1b2c3'), on: false }], [], { id: 'u-a1b2c3', to: 'account' }).account[0].on === false);
    const leaveWithout = await fails(async () => moveInstruction(toAccount.host, toAccount.account, { id: 'u-a1b2c3', to: 'host' }));
    const leaveWithoutHost = moveInstruction(oldHost.filter((i) => i.id !== 'u-a1b2c3'), [...account, movedItem], { id: 'u-a1b2c3', to: 'host', leaveAccount: true });
    t.ok('この PC だけにする: leaveAccount が無ければ LEAVES_ACCOUNT で止まり何も変えない', Boolean(leaveWithout) && leaveWithout.code === 'LEAVES_ACCOUNT');
    t.ok('この PC だけにする: leaveAccount が true ならこの PC の層へ全欄が入り、アカウントの層から消える',
      leaveWithoutHost.host.some((i) => i.id === 'u-a1b2c3' && i.body === '本文') && !leaveWithoutHost.account.some((i) => i.id === 'u-a1b2c3')
      && leaveWithoutHost.account.length === account.length);
    // この PC に「入れる・切る」だけの札があるアカウントの項目は、札を全欄の項目で置き換える（札が残って二重にならない）
    const leaveStub = moveInstruction(stubbed, account, { id: 'u-team', to: 'host', leaveAccount: true });
    t.ok('この PC だけにする: この PC の札は全欄の項目に置き換わり、重複しない・札の on を引き継ぐ',
      leaveStub.host.filter((i) => i.id === 'u-team').length === 1 && leaveStub.host.find((i) => i.id === 'u-team').body === 'チームの本文'
      && leaveStub.host.find((i) => i.id === 'u-team').on === false && !leaveStub.account.some((i) => i.id === 'u-team'));
    t.ok('移せない: 既定の項目・存在しない id・すでにアカウントにある項目をアカウントへ・この PC だけの項目を PC へ',
      Boolean(await fails(async () => moveInstruction(oldHost, account, { id: 'todos', to: 'account' })))
      && Boolean(await fails(async () => moveInstruction(oldHost, account, { id: 'u-none01', to: 'account' })))
      && Boolean(await fails(async () => moveInstruction(oldHost, account, { id: 'u-team', to: 'account' })))
      && Boolean(await fails(async () => moveInstruction(oldHost, account, { id: 'u-a1b2c3', to: 'host', leaveAccount: true })))
      && Boolean(await fails(async () => moveInstruction(oldHost, account, { id: 'u-a1b2c3', to: 'elsewhere' }))));

    // 渡す場所の重ね
    const placeHost = changeHostInstructions(oldHost, account, { action: 'places', id: 'u-team', places: { folders: [proj] } }, 'ja');
    const placed2 = layerInstructions(placeHost, account).find((i) => i.id === 'u-team');
    t.ok('場所をこの PC で絞る: places はこの PC の値・本文はアカウント', JSON.stringify(placed2.places) === JSON.stringify(inProj) && placed2.layer.from.places === 'host' && placed2.body === 'チームの本文');
    const placeBack = changeHostInstructions(placeHost, account, { action: 'places', id: 'u-team', places: 'all' }, 'ja');
    t.ok('場所を all に戻す: アカウントに絞りが無ければ欄ごと外れる（持たない）', placeBack.find((i) => i.id === 'u-team')?.places === undefined);

    // この PC の層には、重ねた値と違う欄だけを書く（アカウントのあとの変更に付いて行く）
    const accountLater = normalizeAccountInstructions({ version: 1, items: [
      { id: 'u-report', on: false, body: 'アカウントがあとで直した本文', name: '報告のしかた（改）', target: 'all', agents: [...AGENTS] },
      { id: 'u-team', name: 'チームの指示', body: 'チームの本文（改）', target: 'all', agents: [...AGENTS] },
    ] });
    const effOf = (host, acc, id) => layerInstructions(host, acc).find((i) => i.id === id);
    const layeredReport = effOf(oldHost, account, 'u-report');
    const savedSame = changeHostInstructions(oldHost, account, { action: 'save', id: 'u-report', name: layeredReport.name, body: layeredReport.body, target: layeredReport.target, agents: layeredReport.agents }, 'ja');
    const sameRow = savedSame.find((i) => i.id === 'u-report');
    t.ok('この PC の保存: 重ねた値のままなら、本文・名前・渡す先をこの PC に書かない', !sameRow || (sameRow.body === undefined && sameRow.name === undefined && sameRow.target === undefined && sameRow.agents === undefined), JSON.stringify(sameRow));
    const followed = effOf(savedSame, accountLater, 'u-report');
    t.ok('アカウントが本文を変えると、重ねた値はアカウントの新しい本文・名前に付いて行く', followed.body === 'アカウントがあとで直した本文' && followed.name === '報告のしかた（改）' && followed.layer.from.body === 'account', JSON.stringify(followed.layer));
    const savedBody = changeHostInstructions(oldHost, account, { action: 'save', id: 'u-report', name: layeredReport.name, body: 'この PC の本文', target: layeredReport.target, agents: layeredReport.agents }, 'ja');
    const bodyRow = savedBody.find((i) => i.id === 'u-report');
    t.ok('この PC で本文だけ変える: 書くのは本文だけ（名前・渡す先は書かない）', bodyRow.body === 'この PC の本文' && bodyRow.name === undefined && bodyRow.target === undefined && bodyRow.agents === undefined, JSON.stringify(bodyRow));
    const accountEnabled = account.map((i) => (i.id === 'u-report' ? { ...i, on: true } : i));
    const toggled = changeHostInstructions(oldHost, accountEnabled, { action: 'toggleAgent', id: 'u-report', agent: 'claude', on: false }, 'ja');
    const togRow = toggled.find((i) => i.id === 'u-report');
    t.ok('この PC でエージェントを 1 つ切る: 書くのは渡す先（agents）だけ（本文・名前・target は書かない）', togRow.body === undefined && togRow.name === undefined && togRow.target === undefined
      && Array.isArray(togRow.agents) && !togRow.agents.includes('claude') && togRow.agents.includes('codex'), JSON.stringify(togRow));
    const toggledTeam = changeHostInstructions(oldHost, account, { action: 'toggleAgent', id: 'u-team', agent: 'codex', on: false }, 'ja');
    const teamRow = toggledTeam.find((i) => i.id === 'u-team');
    t.ok('アカウントの項目のエージェントを切る: 書くのは渡す先だけ・本文はアカウントのあとの変更に付いて行く', teamRow.body === undefined && teamRow.name === undefined && effOf(toggledTeam, accountLater, 'u-team').body === 'チームの本文（改）' && !effOf(toggledTeam, accountLater, 'u-team').agents.includes('codex'), JSON.stringify(teamRow));

    // アカウントの層の変更: 変えた欄だけ。自分で足した項目は全部の欄を保ったまま入り切りできる
    const acc3 = changeAccountInstructions([], { action: 'save', name: '共有の指示', body: '本文', target: 'all', agents: ['claude', 'codex'] }, 'ja');
    t.ok('アカウントの層に足す: 全部の欄を持つ自分の項目', acc3.length === 1 && acc3[0].id.startsWith('u-') && acc3[0].name === '共有の指示' && acc3[0].on === true);
    const acc3off = changeAccountInstructions(acc3, { action: 'toggle', id: acc3[0].id, on: false }, 'ja');
    t.ok('アカウントの層で自分の項目を切る: id だけの行に潰れず、全部の欄を持ったまま on だけ変わる（画面のトグルが効く）',
      acc3off.length === 1 && acc3off[0].id === acc3[0].id && acc3off[0].on === false && acc3off[0].name === '共有の指示' && acc3off[0].body === '本文' && acc3off[0].agents.join() === 'claude,codex', JSON.stringify(acc3off));
    const acc3on = changeAccountInstructions(acc3off, { action: 'toggle', id: acc3[0].id, on: true }, 'ja');
    t.ok('アカウントの層で自分の項目を入れ直す: 同じ項目が on で残る', acc3on.length === 1 && acc3on[0].on === true && acc3on[0].name === '共有の指示');
    const acc4 = changeAccountInstructions(acc3, { action: 'places', id: acc3[0].id, places: { folders: [proj] } }, 'ja');
    t.ok('アカウントの層で場所を絞る', JSON.stringify(acc4[0].places) === JSON.stringify(inProj));
    const acc5 = changeAccountInstructions(acc4, { action: 'delete', id: acc4[0].id }, 'ja');
    t.ok('アカウントの層で足した項目を消す', acc5.length === 0);
    for (const action of ['reset', 'revert']) {
      t.ok('独自の指示を消す操作を断る ' + action,
        Boolean(await fails(async () => changeAccountInstructions(account, { action, id: 'u-report' }, 'ja'))));
    }
    t.ok('渡す場所の形が違えば断る', Boolean(await fails(async () => changeAccountInstructions(acc3, { action: 'places', id: acc3[0].id, places: { folders: [] } }, 'ja'))));

    // 戻す（revert）: その層の上書きを外して上の層を受け継ぐ。画面の ↺ を出すかは layer.changed（その層で上から変えたか）
    const changedOf = (host, acc, id) => layerInstructions(host, acc).find((i) => i.id === id).layer.changed;
    t.ok('layer.changed: 自分で足した項目は既定からの変更に数えない',
      changedOf(oldHost, account, 'u-report').account === false && changedOf(oldHost, account, 'u-team').account === false && changedOf(oldHost, [], 'u-a1b2c3').account === false);
    t.ok('layer.changed: この PC の札・本文・入れ直し（pin）は変更・何も選んでいなければ変更ではない',
      changedOf(stubbed, account, 'u-team').host === true && changedOf(savedBody, account, 'u-report').host === true
      && changedOf(pinned, account, 'u-report').host === true && changedOf(oldHost, account, 'u-report').host === false && changedOf(oldHost, account, 'u-team').host === false);
    const revBody = changeHostInstructions(savedBody, account, { action: 'revert', id: 'u-report' }, 'ja');
    const revBodyEff = effOf(revBody, account, 'u-report');
    t.ok('この PC の revert（共有の指示）: 上書きを外し、本文・入り切りはアカウントの値になる',
      revBodyEff.body === 'アカウントで直した本文' && revBodyEff.on === false && revBodyEff.layer.changed.host === false && revBodyEff.layer.from.body === 'account', JSON.stringify(revBodyEff.layer));
    const revStub = changeHostInstructions(stubbed, account, { action: 'revert', id: 'u-team' }, 'ja');
    t.ok('この PC の revert（アカウントの項目）: 札を外してアカウントの値を受け継ぐ', !revStub.some((i) => i.id === 'u-team') && effOf(revStub, account, 'u-team').on === true);
    t.ok('この PC の revert: 存在しない項目は断る', Boolean(await fails(async () => changeHostInstructions(oldHost, account, { action: 'revert', id: 'u-none01' }, 'ja'))));

    // ---- 同期: アカウントの層だけ運ぶ
    const syncData = path.join(tmp, 'sync');
    const sk = createPleiadSkills(syncData);
    await sk.save({ name: 'shared', description: '共有', body: '本文', scope: 'account' });
    await sk.save({ name: 'private', description: 'この PC だけ', body: '本文' });
    await createLayerFiles(syncData).account.update('instructions', () => ({ items: acc3 }));
    const targets = createSyncTargets({ dataDir: syncData });
    const seen = [...(await targets.scan()).keys()].sort();
    t.ok('同期が運ぶ: アカウントの Skill・状態ファイル（skills.json・instructions.json）', ['skills/pleiad/shared/SKILL.md', 'skills/pleiad/.account/skills.json', 'skills/pleiad/.account/instructions.json'].every((k) => seen.includes(k)), seen.join());
    t.ok('同期が運ばない: この PC の層（skills-host）', !seen.some((k) => k.includes('private') || k.includes('skills-host')), seen.join());
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
