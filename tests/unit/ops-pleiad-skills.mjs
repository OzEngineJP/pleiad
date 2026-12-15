// Pleiad の Skills・指示の層の操作（core/ops/context.mjs の context.pleiadSkills / savePleiadSkill / setPleiadSkill / deletePleiadSkill と
// context.setPlyInstructions の scope・places）を、本物の保存口（一時フォルダー）と身代わりの承認で確かめる（サーバーは立てない）。
//   - AI（agent）が作る・直す・入れる・消す・層を書き換えるときは承認カード（待たずに承認待ち）。許可の後に一度だけ書く。人の画面はカードを通らない
//   - 切るだけ（場所を変えない）は承認なし（write）。入れる・場所を変える・指定を外すは承認（riskOf）
//   - 承認なしの会話（bypass）は通って記録が残る・束縛なしは NEEDS_UI・読み取りの会話は READ_ONLY_MODE
//   - 読む操作: agent には本文を切って秘密の形を伏せる。人には全文
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { registry } from '../../core/ops/index.mjs';
import { createPleiadSkills, MAX_BODY, MAX_DESCRIPTION } from '../../core/pleiad-skills.mjs';

export const name = 'ops-pleiad-skills';
export const title = 'Pleiad の Skills・指示の層の操作: AI は承認カード・人は通る・riskOf・承認後に一度だけ書く・読む本文を切って伏せる';

const SECRET = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const human = { by: 'human', via: 'ui', local: true };
const ask = { by: 'agent', via: 'mcp', sessionId: 's1', _mode: 'ask' };
const bypass = { by: 'agent', via: 'mcp', sessionId: 's1', _mode: 'bypass' };
const plan = { by: 'agent', via: 'mcp', sessionId: 's1', _mode: 'plan' };
const MODES = { bypass: { scope: 'full', autonomy: 'never' }, ask: { scope: 'workspace', autonomy: 'ask' }, plan: { scope: 'readonly', autonomy: 'ask' } };

function fakeDeps(dataDir) {
  const store = createPleiadSkills(dataDir);
  const log = { approvals: [], audits: [], writes: [], itemScopes: [] };
  const deps = {
    locale: 'ja', log, store, mode: null,
    modeOf: async () => deps.mode,
    audit: async (e) => log.audits.push([e.op, e.risk]),
    approve: async (req) => { log.approvals.push(req); return { pending: true, requestId: `setting-${log.approvals.length}` }; },
    context: {
      pleiadSkills: async ({ name } = {}) => (name ? store.get(name) : { skills: await store.list() }),
      savePleiadSkill: async (args) => { log.writes.push(['save', args.name]); return store.save(args); },
      setPleiadSkill: async (args) => { log.writes.push(['set', args.name]); return store.setState(args); },
      deletePleiadSkill: async ({ name }) => { log.writes.push(['delete', name]); return store.remove(name); },
      plyInstructionItems: async (scope) => { log.itemScopes.push(scope ?? null); return [{ id: 'u-team', on: true }]; },
      previewPlyInstructions: () => [{ id: 'u-team', on: false }],
      setPlyInstructions: async (action) => { log.writes.push(['instructions', action.scope ?? 'host', action.action]); return {}; },
    },
  };
  return deps;
}
const call = async (who, id, args, deps) => {
  if (who._mode) deps.mode = MODES[who._mode];
  const { _mode, ...principal } = who;
  return registry.invoke(principal, id, args, deps);
};

export default async function (t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ops-skills-')));
  const exists = (p) => fs.stat(p).then(() => true, () => false);
  try {
    const IDS = ['context.pleiadSkills', 'context.savePleiadSkill', 'context.setPleiadSkill', 'context.deletePleiadSkill'];
    t.ok('危険度: 読むのは read・作る/直す/消すは guarded・入れる切るは write（riskOf で guarded に上がる）',
      registry.get(IDS[0]).risk === 'read' && registry.get(IDS[1]).risk === 'guarded' && registry.get(IDS[3]).risk === 'guarded'
      && registry.get(IDS[2]).risk === 'write' && typeof registry.get(IDS[2]).riskOf === 'function' && Boolean(registry.get(IDS[2]).riskReason));
    t.ok('どの操作も agent の一覧に出る（human-only は無い）', IDS.every((id) => registry.list({ by: 'agent', via: 'mcp' }).some((o) => o.id === id)));
    t.ok('承認の言葉は context（指示・Skills と同じ）', IDS.slice(1).every((id) => registry.get(id).approvalWords === 'context'));

    // ---- 人の画面: カードを通らない
    const d1 = fakeDeps(path.join(tmp, 'd1'));
    const humanSave = await call(human, 'context.savePleiadSkill', { name: 'notes', description: 'メモの取り方', body: '本文' }, d1);
    t.ok('人: 作るのは承認なしで書く（カードは出ない）', humanSave.ok && !humanSave.pending && d1.log.approvals.length === 0 && await exists(path.join(tmp, 'd1', 'skills-host', 'notes', 'SKILL.md')), JSON.stringify(humanSave));
    const humanDel = await call(human, 'context.deletePleiadSkill', { name: 'notes' }, d1);
    t.ok('人: 消すのも承認なし', humanDel.ok && d1.log.approvals.length === 0 && !(await exists(path.join(tmp, 'd1', 'skills-host', 'notes'))));

    // ---- AI: 作る・直す・消す・入れる は承認カード
    const d2 = fakeDeps(path.join(tmp, 'd2'));
    const save = await call(ask, 'context.savePleiadSkill', { name: 'notes', description: 'メモの取り方', body: '本文の中身', reason: '手順を残すため' }, d2);
    t.ok('AI が作る: 待たずに承認待ちを返し、まだ書かない', save.pending === true && save.result.code === 'PENDING_APPROVAL' && d2.log.writes.length === 0 && !(await exists(path.join(tmp, 'd2', 'skills-host', 'notes'))), JSON.stringify(save));
    const card = d2.log.approvals[0];
    t.ok('承認カード: 作る Skill の名前・説明・本文・層・入れる状態を行で見せ、緩める向きと承認の言葉を付ける',
      card.op === 'context.savePleiadSkill' && card.change.loosens === true && card.change.words === 'context'
      && JSON.stringify(card.change.rows).includes('メモの取り方') && JSON.stringify(card.change.rows).includes('本文の中身') && JSON.stringify(card.change.rows).includes('host'), JSON.stringify(card.change));
    const proceeded = await card.proceed();
    t.ok('許可すると一度だけ書く', proceeded.ok === true && d2.log.writes.filter(([k]) => k === 'save').length === 1 && await exists(path.join(tmp, 'd2', 'skills-host', 'notes', 'SKILL.md')), JSON.stringify(proceeded));

    const edit = await call(ask, 'context.savePleiadSkill', { name: 'notes', description: 'メモの取り方', body: '直した本文' }, d2);
    const editCard = d2.log.approvals[1];
    t.ok('AI が直す: 前後の差が行に出る（前は今の本文・後は直した本文）', edit.pending === true && JSON.stringify(editCard.change.rows).includes('本文の中身') && JSON.stringify(editCard.change.rows).includes('直した本文'), JSON.stringify(editCard.change.rows));

    const del = await call(ask, 'context.deletePleiadSkill', { name: 'notes' }, d2);
    const delCard = d2.log.approvals[2];
    t.ok('AI が消す: 承認待ち・カードに今の中身・緩める向きではない（loosens: false）', del.pending === true && delCard.change.loosens === false && JSON.stringify(delCard.change.rows).includes('本文の中身'));
    t.ok('承認の前は 3 件とも何も変わらない', (await d2.store.get('notes')).body.trim() === '本文の中身' && d2.log.writes.length === 1);

    // ---- 入れる・切る: riskOf
    const d3 = fakeDeps(path.join(tmp, 'd3'));
    await d3.store.save({ name: 'rule', description: 'd', body: 'b', on: true });
    const turnOff = await call(ask, 'context.setPleiadSkill', { name: 'rule', on: false }, d3);
    t.ok('切るだけは承認なし（write）で書く', turnOff.ok && !turnOff.pending && d3.log.approvals.length === 0 && (await d3.store.get('rule')).on === false, JSON.stringify(turnOff));
    const turnOn = await call(ask, 'context.setPleiadSkill', { name: 'rule', on: true }, d3);
    t.ok('入れるのは承認が要る（緩める向き）', turnOn.pending === true && d3.log.approvals.at(-1).change.loosens === true && (await d3.store.get('rule')).on === false);
    const widen = await call(ask, 'context.setPleiadSkill', { name: 'rule', places: 'all' }, d3);
    t.ok('場所を変えるのは承認が要る', widen.pending === true && d3.log.approvals.length === 2);
    const offWithPlaces = await call(ask, 'context.setPleiadSkill', { name: 'rule', on: false, places: 'all' }, d3);
    t.ok('切りながら場所も変えるのは承認が要る（切るだけではない）', offWithPlaces.pending === true && d3.log.approvals.length === 3);
    const release = await call(ask, 'context.setPleiadSkill', { name: 'rule', on: null }, d3);
    t.ok('指定を外す（null: 上の層を継ぐ）は承認が要る・カードは「継ぐ」と出す', release.pending === true && JSON.stringify(d3.log.approvals.at(-1).change.rows).includes('inherit'));
    t.ok('承認の前の入れる・場所・外すは書いていない', d3.log.writes.filter(([k]) => k === 'set').length === 1);
    await d3.log.approvals[0].proceed();
    t.ok('許可すると入れる', (await d3.store.get('rule')).on === true && d3.log.writes.filter(([k]) => k === 'set').length === 2);
    const humanOn = await call(human, 'context.setPleiadSkill', { name: 'rule', on: false, places: { folders: [tmp] } }, d3);
    t.ok('人は場所を変えても承認なし', humanOn.ok && !humanOn.pending && d3.log.approvals.length === 4 && (await d3.store.get('rule')).places.folders.length === 1);

    // ---- 主体ごとの判定
    const d4 = fakeDeps(path.join(tmp, 'd4'));
    const args = { name: 'x1', description: 'd', body: 'b' };
    const bp = await call(bypass, 'context.savePleiadSkill', args, d4);
    t.ok('承認なしの会話（bypass）は通って記録（audit）が残る', bp.ok && !bp.pending && d4.log.approvals.length === 0 && d4.log.audits.some(([op, risk]) => op === 'context.savePleiadSkill' && risk === 'guarded'), JSON.stringify(bp));
    const unbound = await registry.invoke({ by: 'agent', via: 'cli' }, 'context.savePleiadSkill', { ...args, name: 'x2' }, d4);
    t.ok('束縛されない呼び出しは NEEDS_UI（書かない）', unbound.code === 'NEEDS_UI' && !(await exists(path.join(tmp, 'd4', 'skills-host', 'x2'))), JSON.stringify(unbound));
    const ro = await call(plan, 'context.savePleiadSkill', { ...args, name: 'x3' }, d4);
    t.ok('読み取りの会話は READ_ONLY_MODE（書かない）', ro.code === 'READ_ONLY_MODE' && !(await exists(path.join(tmp, 'd4', 'skills-host', 'x3'))), JSON.stringify(ro));
    const roOff = await call(plan, 'context.setPleiadSkill', { name: 'x1', on: false }, d4);
    t.ok('読み取りの会話は切るのも書けない（write は読み取りでは不可）', roOff.code === 'READ_ONLY_MODE');

    // ---- 検査は承認の前に通る / 検査に落ちる値は書かない
    // 人にはモジュールの例外のまま（画面の外側が今までの文と code で返す）、AI には code つきの失敗
    const invalidHuman = await call(human, 'context.savePleiadSkill', { name: 'Bad Name', description: 'd', body: 'b' }, d4).then(() => null, (e) => e);
    t.ok('不正な名前は断る: 人には例外（INVALID）で、書かない', invalidHuman?.code === 'INVALID' && !(await exists(path.join(tmp, 'd4', 'skills-host', 'Bad Name'))), invalidHuman?.message);
    const invalidAgent = await call(bypass, 'context.savePleiadSkill', { name: 'Bad Name', description: 'd', body: 'b' }, d4);
    t.ok('不正な名前は断る: AI には INVALID の失敗', invalidAgent.ok === false && invalidAgent.code === 'INVALID', JSON.stringify(invalidAgent));
    const missing = await call(bypass, 'context.deletePleiadSkill', { name: 'never-made' }, d4);
    t.ok('無い Skill を消すと NOT_FOUND', missing.ok === false && missing.code === 'NOT_FOUND', JSON.stringify(missing));
    const badScope = await call(human, 'context.setPleiadSkill', { name: 'x1', scope: 'cloud', on: true }, d4);
    t.ok('層の名前が違えば入力の検査で断る', badScope.ok === false);
    // 本文・説明の上限は入力の検査（承認カードを出す前）で断る。保存の側と同じ値
    const dc = fakeDeps(path.join(tmp, 'dc'));
    const tooLongBody = await call(ask, 'context.savePleiadSkill', { name: 'big', description: 'd', body: 'あ'.repeat(MAX_BODY + 1) }, dc);
    const tooLongDesc = await call(ask, 'context.savePleiadSkill', { name: 'big', description: 'あ'.repeat(MAX_DESCRIPTION + 1), body: 'b' }, dc);
    t.ok('本文・説明が保存の上限を超えると、承認カードを出す前に断る（承認を待たせて保存で落とさない）', tooLongBody.ok === false && tooLongDesc.ok === false && !tooLongBody.pending && !tooLongDesc.pending && dc.log.approvals.length === 0,
      JSON.stringify([tooLongBody, tooLongDesc]).slice(0, 300));

    // ---- アカウントの層に書く承認カードには、ほかの PC にも届くことを 1 文足す
    const accSave = await call(ask, 'context.savePleiadSkill', { name: 'shared', description: '共有', body: '本文', scope: 'account' }, dc);
    const hostSave = await call(ask, 'context.savePleiadSkill', { name: 'mine', description: '自分だけ', body: '本文' }, dc);
    const accNote = dc.log.approvals[0]?.change?.note ?? '', hostNote = dc.log.approvals[1]?.change?.note ?? '';
    t.ok('アカウントの層の Skill を作る承認カード: 「ほかの PC のエージェントにも届く」の 1 文がある・この PC の層のカードには無い',
      accSave.pending === true && hostSave.pending === true && accNote.includes('Plus の同期でほかの PC') && !hostNote.includes('Plus の同期でほかの PC'), `${accNote} / ${hostNote}`);
    await dc.log.approvals[0].proceed();
    const accDel = await call(ask, 'context.deletePleiadSkill', { name: 'shared' }, dc);
    t.ok('アカウントの層の Skill を消す・切り替える承認カードにも同じ 1 文がある', accDel.pending === true && (dc.log.approvals.at(-1).change.note ?? '').includes('Plus の同期でほかの PC'));
    const accOn = await call(ask, 'context.setPleiadSkill', { name: 'shared', on: true }, dc);
    t.ok('アカウントの層の Skill を入れる承認カードにも同じ 1 文がある', accOn.pending === true && (dc.log.approvals.at(-1).change.note ?? '').includes('Plus の同期でほかの PC'));
    const accIns = await call(ask, 'context.setPlyInstructions', { action: 'toggle', id: 'u-team', on: false, scope: 'account' }, dc);
    const hostIns = await call(ask, 'context.setPlyInstructions', { action: 'toggle', id: 'u-team', on: false }, dc);
    const insNotes = dc.log.approvals.slice(-2).map((a) => a.change.note ?? '');
    t.ok('Pleiad の指示をアカウントの層に書く承認カードにも同じ 1 文がある（この PC の層のカードには無い）', accIns.pending === true && hostIns.pending === true && insNotes[0].includes('Plus の同期でほかの PC') && !insNotes[1].includes('Plus の同期でほかの PC'), insNotes.join(' / '));
    // 作れない理由に、層の内部名（account・host）をそのまま出さない
    const dup = await dc.store.save({ name: 'dup', description: 'd', body: 'b', scope: 'account' }).then(() => dc.store.save({ name: 'dup', description: 'd', body: 'b', scope: 'host' })).then(() => null, (e) => e);
    t.ok('同じ名前が別の層にあって断るときの文は、層を「アカウントの層」と言う（account と出さない）', Boolean(dup) && dup.message.includes('アカウントの層') && !/account|host/.test(dup.message), dup?.message);

    // ---- 読む: AI には本文を切って秘密を伏せる・人には全文
    const d5 = fakeDeps(path.join(tmp, 'd5'));
    const longBody = `${'あ'.repeat(3000)}\nKEY=${SECRET}`;
    await d5.store.save({ name: 'keys-note', description: 'd', body: longBody });
    const agentRead = await call(ask, 'context.pleiadSkills', { name: 'keys-note', maxChars: 500 }, d5);
    t.ok('AI が読む: 本文は maxChars で切り、切ったら truncated', agentRead.ok && agentRead.result.body.length <= 520 && agentRead.result.truncated === true, JSON.stringify(agentRead).slice(0, 300));
    const agentFull = await call(ask, 'context.pleiadSkills', { name: 'keys-note', maxChars: 20000 }, d5);
    t.ok('AI が読む: 秘密の形は伏せる', !JSON.stringify(agentFull).includes(SECRET), JSON.stringify(agentFull).slice(-200));
    const humanRead = await call(human, 'context.pleiadSkills', { name: 'keys-note' }, d5);
    t.ok('人が読む: 切らない全文（画面の編集欄に要る）', humanRead.result.body.startsWith('あ'.repeat(3000)) && humanRead.result.truncated === undefined);
    const list = await call(plan, 'context.pleiadSkills', {}, d5);
    t.ok('読み取りの会話も一覧は読める・一覧は本文を返さない', list.ok && list.result.skills.length === 1 && list.result.skills[0].body === undefined);

    // ---- 指示の層（scope）
    const d6 = fakeDeps(path.join(tmp, 'd6'));
    const insAccount = await call(ask, 'context.setPlyInstructions', { action: 'toggle', id: 'u-team', on: false, scope: 'account' }, d6);
    t.ok('AI がアカウントの層の指示を変える: 承認カード・前の値はアカウントの層の姿で取る・まだ書かない', insAccount.pending === true && d6.log.itemScopes.includes('account') && d6.log.writes.length === 0, JSON.stringify(insAccount));
    await d6.log.approvals[0].proceed();
    t.ok('許可すると scope を付けたまま書く', d6.log.writes.some(([k, scope, action]) => k === 'instructions' && scope === 'account' && action === 'toggle'));
    const insPlaces = await call(ask, 'context.setPlyInstructions', { action: 'places', id: 'u-team', places: { folders: [tmp] }, scope: 'host' }, d6);
    t.ok('渡す場所の変更（places）も承認が要る', insPlaces.pending === true);
    const insHuman = await call(human, 'context.setPlyInstructions', { action: 'places', id: 'u-team', places: 'all' }, d6);
    t.ok('人は承認なし（scope は省けば この PC）', insHuman.ok && d6.log.writes.at(-1)[1] === 'host');
    const insBad = await call(human, 'context.setPlyInstructions', { action: 'toggle', id: 'u-team', on: true, scope: 'cloud' }, d6);
    t.ok('層の名前が違えば断る', insBad.ok === false);
    // 層のあいだで移す（move）は人の画面だけ。AI からは承認の札も出さずに断る
    const moveAi = await call(ask, 'context.setPlyInstructions', { action: 'move', id: 'u-abc123', to: 'account', scope: 'host' }, d6);
    const writesBefore = d6.log.writes.length;
    t.ok('指示の移動は AI からは断る（承認の札を出さない・書かない）', moveAi.ok === false && !moveAi.pending && d6.log.writes.length === writesBefore, JSON.stringify(moveAi));
    const moveHuman = await call(human, 'context.setPlyInstructions', { action: 'move', id: 'u-abc123', to: 'account', scope: 'host' }, d6);
    t.ok('指示の移動は人なら承認なしで書く（action move のまま渡る）', moveHuman.ok === true && d6.log.writes.at(-1)[2] === 'move', JSON.stringify(moveHuman));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
