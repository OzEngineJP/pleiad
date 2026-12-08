// Pleiad の Skills と指示の層を、サーバー全体で確かめる（fake と Codex の身代わり。LLM は呼ばない）。
//   - 入れた Skill の名前・説明・SKILL.md の場所が、会話の指示（fake は渡った instructions をそのまま返す・Codex は developerInstructions）に届く
//   - 渡す場所: 作業場所がフォルダーの中の会話にだけ。外の会話・切った Skill は届かない
//   - 層: この PC の層の切る指定がアカウントの入れる指定に勝つ。同期で届いたアカウントの指示の項目もターンごとに読み直して入る
//   - 前の版の prefs.plyInstructions から、廃止した既定の指示だけを起動の移行で外す
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

export const name = 'server-pleiad-skills';
export const title = 'Pleiad の Skills と指示の層（サーバー全体）: 全エージェントの会話へ届く・渡す場所・この PC が勝つ・廃止した既定の指示を移行で外す';

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-skills-server-')));
  const elsewhere = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-skills-cwd-')));
  const write = async (file, text) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, text); };
  const skill = (name, description) => `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n\n本文 ${name}\n`;
  const stateJson = (skills) => JSON.stringify({ version: 1, skills });
  const accountDir = path.join(scratch, 'skills'), hostDir = path.join(scratch, 'skills-host');
  // 前の版の保存（Pleiad の指示はこの PC の層としてそのまま残る）
  const oldPrefs = { plyInstructions: { items: [{ id: 'child', on: true }, { id: 'codexPolicy', on: true }, { id: 'todos', on: true }, { id: 'ask', on: true },
    { id: 'u-old001', name: '前の版の自分の指示', body: 'OLD-VERSION-BODY', target: 'all', agents: ['claude', 'codex'], on: true }], agentsMigrated: true } };
  await write(path.join(scratch, 'prefs.json'), JSON.stringify(oldPrefs));
  const prefsBefore = await fs.readFile(path.join(scratch, 'prefs.json'), 'utf8');
  // アカウントの層（同期で届いた形）
  await write(path.join(accountDir, 'team-docs', 'SKILL.md'), skill('team-docs', 'チームの文書の決まり'));
  await write(path.join(accountDir, '.account', 'skills.json'), stateJson({ 'team-docs': { on: true } }));
  await write(path.join(accountDir, '.account', 'instructions.json'), JSON.stringify({ version: 1, items: [{ id: 'u-team01', name: 'チームの指示', body: 'ACCOUNT-INSTRUCTION-BODY', target: 'all', agents: ['claude', 'codex'] }] }));
  // この PC の層
  await write(path.join(hostDir, 'here-only', 'SKILL.md'), skill('here-only', 'ここだけの手順'));
  await write(path.join(hostDir, 'there-only', 'SKILL.md'), skill('there-only', '別の場所だけの手順'));
  await write(path.join(hostDir, 'not-on', 'SKILL.md'), skill('not-on', '入れていない手順'));
  // 渡す場所を「git の本体のフォルダー」に絞った Skill・指示は、その worktree の会話にも届く（秘密情報の渡す場所と同じ。本体のフォルダー × worktree）
  const repoMain = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-skills-repo-')));
  const repoTree = path.join(await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-skills-wt-'))), 'tree');
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe' });
  git(repoMain, 'init', '-q');
  await fs.writeFile(path.join(repoMain, 'a.txt'), 'a');
  git(repoMain, 'add', '.');
  git(repoMain, 'commit', '-q', '-m', 'init');
  git(repoMain, 'worktree', 'add', '-q', '-b', 'wt-branch', repoTree);
  await write(path.join(hostDir, 'wt-only', 'SKILL.md'), skill('wt-only', '本体のフォルダーに絞った手順'));
  const hostState = (extra = {}) => stateJson({ 'here-only': { on: true, places: { folders: [ROOT] } }, 'there-only': { on: true, places: { folders: [path.join(scratch, 'nowhere')] } }, 'wt-only': { on: true, places: { folders: [repoMain] } }, ...extra });
  await write(path.join(hostDir, '.state', 'skills.json'), hostState());

  const log = path.join(scratch, 'fake-codex.log');
  const server = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: 'fake,codex', PLEIAD_CODEX_BIN: `node "${path.join(ROOT, 'tests/lib/fake-codex.mjs')}"`, FAKE_CODEX_LOG: log } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const lastAnswer = async (sessionId) => (await c.cmd('loadSession', { sessionId })).messages.findLast((m) => m.role === 'assistant')?.text ?? '';
  const ask = async (cwd) => { const r = await c.runTurn({ backend: 'fake', cwd, prompt: 'instructions' }); return { text: await lastAnswer(r.sessionId), sessionId: r.sessionId }; };
  const entries = async () => (await fs.readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  try {
    const inRoot = await ask(ROOT);
    t.ok('fake: 入れた Skill（アカウントの層・この PC の層）の名前・説明・SKILL.md の場所が会話の指示に届く', inRoot.text.includes('team-docs') && inRoot.text.includes('チームの文書の決まり')
      && inRoot.text.includes(path.join(accountDir, 'team-docs', 'SKILL.md')) && inRoot.text.includes('here-only') && inRoot.text.includes(path.join(hostDir, 'here-only', 'SKILL.md')), inRoot.text.slice(-500));
    t.ok('fake: 入れていない Skill・場所の外の Skill は届かず、本文は渡さない', !inRoot.text.includes('not-on') && !inRoot.text.includes('there-only') && !inRoot.text.includes('本文 team-docs'));
    t.ok('fake: アカウントの層の指示（同期で届いた形）も入り、この PC の前の版の指示もそのまま入る', inRoot.text.includes('ACCOUNT-INSTRUCTION-BODY') && inRoot.text.includes('OLD-VERSION-BODY'),
      `account=${inRoot.text.includes('ACCOUNT-INSTRUCTION-BODY')} old=${inRoot.text.includes('OLD-VERSION-BODY')} 先頭=${inRoot.text.slice(0, 300)}`);
    const rec = (await c.cmd('sessionContext', { sessionId: inRoot.sessionId }))?.added ?? [];
    t.ok('会話の記録に Skills の項目が入る', rec.some((r) => r.id === 'plySkills' && r.inserted === true), JSON.stringify(rec.map((r) => r.id)));

    const outside = await ask(elsewhere);
    t.ok('fake: 作業場所がフォルダーの外の会話には、そのフォルダー限定の Skill は届かず、全部の場所の Skill だけ届く', outside.text.includes('team-docs') && !outside.text.includes('here-only'));

    const inMain = await ask(repoMain), inTree = await ask(repoTree);
    t.ok('本体のフォルダーに絞った Skill: 本体の会話にも、その worktree の会話にも届き、外の会話には届かない',
      inMain.text.includes('wt-only') && inTree.text.includes('wt-only') && !outside.text.includes('wt-only') && !inRoot.text.includes('wt-only'), `main=${inMain.text.includes('wt-only')} tree=${inTree.text.includes('wt-only')}`);

    // Codex（別のエージェント）にも、同じ口（developerInstructions）で届く
    const { sessionId: cx } = await c.cmd('newSession', { backend: 'codex', cwd: ROOT });
    await c.runTurn({ sessionId: cx, prompt: 'hello' });
    const turn = (await entries()).filter((e) => e.method === 'turn/start').at(-1);
    t.ok('Codex の developerInstructions にも Skill の一覧とアカウントの指示が入る', turn?.developerInstructions?.includes('team-docs') && turn.developerInstructions.includes('here-only')
      && turn.developerInstructions.includes('ACCOUNT-INSTRUCTION-BODY'), String(turn?.developerInstructions).slice(-300));

    // この PC の層の切る指定はアカウントの入れる指定に勝つ（次のターンから）。同期で届く変更もターンごとに読み直す
    await write(path.join(hostDir, '.state', 'skills.json'), hostState({ 'team-docs': { on: false } }));
    const off = await ask(ROOT);
    t.ok('この PC で切ると次のターンから届かない（アカウントでは入れたまま）', !off.text.includes('team-docs') && off.text.includes('here-only'));
    await write(path.join(hostDir, '.state', 'skills.json'), hostState());
    await write(path.join(accountDir, '.account', 'skills.json'), stateJson({ 'team-docs': { on: false } }));
    const accountOff = await ask(ROOT);
    t.ok('アカウントの層の変更（同期で届いた形）も次のターンから効く', !accountOff.text.includes('team-docs'));
    await write(path.join(accountDir, '.account', 'instructions.json'), JSON.stringify({ version: 1, items: [] }));
    t.ok('アカウントの指示を空にすると、アカウントの指示は届かず、この PC の前の版の指示は変わらず届く', await (async () => { const a = await ask(ROOT); return !a.text.includes('ACCOUNT-INSTRUCTION-BODY') && a.text.includes('OLD-VERSION-BODY'); })());

    // 前の版の保存は書き換えない
    // 起動の移行は、廃止した既定の指示（child・codexPolicy・ask）だけを外す。todos と自分で足した項目は残る
    const prefsAfter = JSON.parse(await fs.readFile(path.join(scratch, 'prefs.json'), 'utf8'));
    const beforeItems = JSON.parse(prefsBefore).plyInstructions.items;
    const keptItems = beforeItems.filter((i) => !['child', 'codexPolicy', 'ask'].includes(i.id));
    t.ok('前の版の prefs.plyInstructions は、起動の移行で廃止した既定だけ外れる（編集していても。todos と自分で足した項目は残る）',
      JSON.stringify(prefsAfter.plyInstructions.items) === JSON.stringify(keptItems) && keptItems.some((i) => i.id === 'todos') && keptItems.some((i) => i.id === 'u-old001')
      && prefsAfter.migrations.includes('retired-default-instructions'), JSON.stringify(prefsAfter.plyInstructions));
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
    await fs.rm(elsewhere, { recursive: true, force: true }).catch(() => {});
    await fs.rm(path.dirname(repoTree), { recursive: true, force: true }).catch(() => {});
    await fs.rm(repoMain, { recursive: true, force: true }).catch(() => {});
  }
}
