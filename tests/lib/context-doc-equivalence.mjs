// 試験 context-doc-main-equivalence と context-doc-main-touch-<組> の中身。
// 指示・Skills の名前 × エージェントの表が、旧い保存（context-scans.json）の動きを変えていないかを、
// main の実装で採った記録（tests/fixtures/context-doc-main-plans.json。tests/lib/record-main-doc-plans.mjs で作る）と突き合わせる。
//
// A. 触っていない人: 旧い保存の組み合わせ × 作業場所 × 6 エージェントの計画（起動の設定・Pleiad が渡す物）が main と同じ
// B. 表の初期のマス: 設定（全体）と右の欄（作業場所）のマスのオン／オフが、main でそのエージェントが実際に見ていた物と同じ
// C/D. 押せるマスを 1 つずつ押す: 押したマスの物だけ、そのエージェントの見え方が変わり（ほかのエージェント・ほかの物は変わらない）、
//      押した後の表とエージェントの見え方がそろう。押し戻すと、main と同じ見え方に戻る。
//      さらに (a) 押していないエージェントは計画（起動の設定・Pleiad が渡す物・pleiad_context を開くか）が main と同じ、
//      (b) 押したエージェントは、押した物を渡す・止める仕組みの設定（launchRest で除く欄）以外の起動の設定が main と同じ
//      （旧「Pleiad がそろえる」の場所で 1 マス押すと、Claude の自動メモリ・表に無い入れ子の指示の止め方が消えていた。レビュー M2）
//
// 「見え方」は tests/lib/context-doc-fixture.mjs の sees（起動の設定からエージェントが見る物を出す見立て）で、
// 新しいコードの判定（core/backends/context-capabilities.mjs）とは別に書いてある。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  AGENT_IDS, COMBOS, CWDS, DOC_KINDS, keyOf, loadTree, makeFixture, planTurn, recordPlans, sees, tokenizer, writeCombo,
} from './context-doc-fixture.mjs';
import { loadRegistry } from './runner-plan.mjs';
import { ROOT } from './server.mjs';

const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'context-doc-main-plans.json');
// 押して確かめる組み合わせ（旧「任せる」・旧「Pleiad がそろえる」・場所ごとの上書き・除外・追加の場所）。
// 1 組で 1 本の試験（context-doc-main-touch-<組>）にする（1 組を押し切るのに、ほかの試験と並べて 20〜50 秒かかる。まとめると 1 本の上限に収まらない）。
// 組み合わせを足すときは tests/unit に context-doc-main-touch-<組>.mjs を作る
export const TOUCH_COMBOS = ['default', 'instPly', 'skillPly', 'bothPly', 'placePly', 'instPlyExclude', 'skillPlyExclude', 'bothPlyRoots'];
const MAX_DETAIL = 12;

// (a) で main と比べる計画の欄。owners は旧い保存の担当をそのまま写した物で、表に触れた種類は表が決める（起動には効かない）ので比べない。
// fallback（Pleiad が探してから、エージェント任せと同じなので pleiad_context を開かなかった印）も比べない。表に触れた後は探してから決めるので立つが、
// 起動の設定・渡す物・pleiad_context を開くかは main と同じ（それを plyContext・outputs・delivered で比べる）
const planCore = plan => ({ plyContext: plan.plyContext, outputs: plan.outputs, delivered: plan.delivered });
/**
 * (b) 押したエージェントの起動の設定から、押した種類の物を渡す・止める仕組みの欄を除いた残り。残りは main と同じでなければならない。
 * null は、起動の設定がまるごと仕組みの欄（Antigravity・OpenCode・Grok）で比べる物が無いこと
 */
function launchRest(agent, kind, outputs) {
  const o = structuredClone(outputs?.[agent] ?? null);
  if (!o) return o;
  if (agent === 'claude') {
    delete o.systemPrompt;
    if (kind === 'instruction' && o.settings) delete o.settings.claudeMdExcludes;
    if (kind === 'skill') { delete o.skills; delete o.disallowedTools; delete o.extraArgs; }
    if (o.settings && !Object.keys(o.settings).length) delete o.settings;
    return orNull(o);
  }
  if (agent === 'codex') {
    if (kind === 'instruction') delete o.project_doc_max_bytes;
    if (kind === 'skill') { delete o['skills.config']; delete o['features.plugins']; }
    return orNull(o);
  }
  if (agent === 'devin') return o;
  return null;
}
// 空の起動の設定（{}）と、設定を作らない起動（無し）は同じ起動
const orNull = o => (o && typeof o === 'object' && !Object.keys(o).length ? null : o);

/**
 * plans: A と B を確かめる。touch: C/D で押して確かめる組み合わせ（TOUCH_COMBOS の中の物）
 */
export async function runEquivalence(t, { plans = false, touch = [] } = {}) {
  const recorded = JSON.parse(await fs.readFile(FIXTURE, 'utf8'));
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-doc-eq-')));
  try {
    const fx = await makeFixture(root);
    const tree = await loadTree(ROOT);
    t.ok('記録は main で採ったもの（recordedFrom がある）', typeof recorded.recordedFrom === 'string' && recorded.recordedFrom.length >= 7, recorded.recordedFrom);

    if (plans) {
      // 押して確かめる組み合わせが、どれも 1 本の試験として登録されている（分けたせいで抜けた組み合わせが無い）
      const baseDir = path.join(ROOT, 'tests');
      const { entries } = loadRegistry({ baseDir, unitDir: path.join(baseDir, 'unit') });
      const suiteNames = new Set(entries.map(entry => entry.name));
      const missing = TOUCH_COMBOS.filter(c => !suiteNames.has(`context-doc-main-touch-${c}`));
      t.ok(`C/D の組み合わせ ${TOUCH_COMBOS.length} 組が、どれも試験に登録されている`, missing.length === 0, missing.join(', '));
    }

    const current = plans ? await recordPlans(ROOT, fx, { glue: 'tree' }) : null;
    // ---- A ----
    if (plans) {
      t.ok('A: エージェントが自分で読む物（native）の探索が main と同じ', isDeepStrictEqual(current.native, recorded.native));
      const diffs = [];
      for (const combo of Object.keys(COMBOS)) for (const cwd of Object.keys(CWDS)) for (const agent of AGENT_IDS) {
        const a = current.plans[combo][cwd][agent], b = recorded.plans[combo][cwd][agent];
        // #179 で意図して変えたのは、旧い「Pleiad がそろえる」での Grok の中継と配布物だけ。
        const expected = agent === 'grok' && !b.plyContext && (b.owners.instruction === 'ply' || b.owners.skill === 'ply');
        if (expected && !a.plyContext) diffs.push(`${combo}/${cwd}/${agent}: pleiad_context が無い`);
        // #183: MCP を Pleiad が担当する Codex は、codex_apps（features.apps が足す組み込みの MCP）も止める。足したのはこの 1 欄だけ
        let aa = a;
        if (agent === 'codex' && b.owners.mcp === 'ply') {
          const cx = a.outputs?.codex;
          if (cx?.['features.apps'] !== false) diffs.push(`${combo}/${cwd}/${agent}: features.apps=false が無い`);
          else { const { ['features.apps']: _, ...rest } = cx; aa = { ...a, outputs: { ...a.outputs, codex: rest } }; }
        }
        const changed = Object.keys({ ...a, ...b })
          .filter(k => !isDeepStrictEqual(aa[k], b[k]) && !(expected && ['plyContext', 'delivered'].includes(k)));
        if (changed.length) diffs.push(`${combo}/${cwd}/${agent}: ${changed.join(',')}`);
      }
      t.ok('A: 保存済み設定の計画に #179 で意図した変更だけが入る', diffs.length === 0, diffs.slice(0, MAX_DETAIL).join(' / '));
    }

    // Grok は #179 後の未編集設定を比較元にする。ほかのエージェントは main の記録を使う。
    const baselinePlan = (combo, untouched, cwd, agent) => agent === 'grok' ? untouched[cwd][agent] : recorded.plans[combo][cwd][agent];
    const baselineSees = (combo, untouched, cwd) => Object.fromEntries(AGENT_IDS.map(agent => [
      agent, sees(agent, recorded.native[cwd][agent], baselinePlan(combo, untouched, cwd, agent)),
    ]));
    const WS = tree.agentsMod.WORKSPACE_SUMMARY_KEY;
    // 固定の木 1 つ分の道具（C/D は組み合わせごとに別の木で並べて走らせる）
    const bind = (fx) => {
      const tok = tokenizer(fx);
      // Codex の app-server が返す Skills（native と同じ。記録は <R> なので今の根に戻す）
      const untok = p => path.normalize(p.replace('<R>', fx.root.replace(/\\/g, '/')));
      const nativeCodexPaths = Object.fromEntries(Object.keys(CWDS).map(c => [c, recorded.native[c].codex.skill.map(s => untok(s.path))]));
      const treePlan = async (cwd, agent) => {
        const plan = tok(await planTurn(tree, fx, { cwd: CWDS[cwd](fx), agent, codexSkillPaths: nativeCodexPaths[cwd], glue: 'tree' }));
        return { plan, sees: sees(agent, recorded.native[cwd][agent], plan) };
      };
      // 作業場所 2 × エージェント 6 の見え方（読むだけなので並べて採る）。withPlans なら計画も返す（{ sees, plans }）
      const allSees = async ({ withPlans = false } = {}) => {
        const pairs = Object.keys(CWDS).flatMap(c => AGENT_IDS.map(a => [c, a]));
        const got = await Promise.all(pairs.map(([c, a]) => treePlan(c, a)));
        const out = Object.fromEntries(Object.keys(CWDS).map(c => [c, {}]));
        const plans = Object.fromEntries(Object.keys(CWDS).map(c => [c, {}]));
        pairs.forEach(([c, a], i) => { out[c][a] = got[i].sees; plans[c][a] = got[i].plan; });
        return withPlans ? { sees: out, plans } : out;
      };
      const settings = tree.settings.createContextSettings(fx.dataDir, fx.home);
      const docAgents = tree.agentsMod.createContextAgents(fx.dataDir);
      // core/server.mjs の docScanContext と同じ手順で表を作る（view: 'default' = 設定の全体、'repo'/'sub' = その作業場所の右の欄）
      const docView = async (kind, view) => {
        const isDefault = view === 'default';
        const scanDir = isDefault ? fx.home : CWDS[view](fx);
        const effective = await settings.get(scanDir, isDefault ? { level: 'default' } : {});
        const plan = tree.matrixMod.docScanPlan(effective.plan, kind);
        const scan = await tree.scan.scanContext({ cwd: scanDir, plan }, { ...fx.scanOptions, plyServers: null, scopes: isDefault ? ['user'] : ['user', 'directory'] });
        const [raw, cfg] = await Promise.all([settings.read(), docAgents.read()]);
        const matrixCwd = isDefault ? null : scanDir;
        const matrix = tree.matrixMod.buildDocMatrix({ kind, entries: scan.entries, legacyConfig: raw, docAgentsConfig: cfg, cwd: matrixCwd, home: scan.home });
        return { scan, raw, matrix, scanDir, matrixCwd, isDefault };
      };
      // 1 回押す（core/server.mjs の setDocAgent / setDocRow と同じ: applyDocTouch → 場所を保存）。v は押す直前の表
      const press = async (kind, v, { key, agent, on }) => {
        const place = v.isDefault ? null : v.scanDir;
        await docAgents.mutate(async cfg => tree.matrixMod.applyDocTouch(cfg, {
          kind, entries: v.scan.entries, legacyConfig: await settings.read(), matrixCwd: v.matrixCwd, home: v.scan.home,
          place, placeKey: place ? tree.settings.pathKey(place) : null, agent: agent ?? null, keys: [key], on,
        }));
        if (place) {
          const cur = await settings.view(place);
          if (!cur.places.some(p => p.saved && tree.settings.pathKey(p.path) === tree.settings.pathKey(place))) await settings.set({ place, add: true, cwd: v.scanDir });
        }
      };
      // 行の名前（指示は同じ名前が多いので、置き場を添える）
      const rowLabel = (kind, row) => row.key === WS ? '作業場所の行' : kind === 'skill' ? `${row.name}(${row.scope})` : tok(row.chosen?.path ?? row.name);
      // 行が表す物の鍵（指示は実体のパス、Skills は名前）。同じ物の写しも含める
      const rowKeys = (kind, row) => kind === 'skill'
        ? [row.name]
        : [...new Set([row.chosen, ...(row.duplicates ?? [])].map(c => keyOf(tok(c.realPath ?? c.path))))];
      const seen = (kind, row, s) => rowKeys(kind, row).some(k => s[kind].includes(k));
      // 表（作業場所の欄）とエージェントの見え方がそろっているか
      const consistency = (kind, matrix, seesOf, label, out) => {
        for (const row of matrix.rows) for (const agent of AGENT_IDS) {
          const on = Boolean(row.cells[agent]?.on);
          if (on !== seen(kind, row, seesOf[agent])) out.push(`${label} ${rowLabel(kind, row)}/${agent}: 表=${on ? 'オン' : 'オフ'} 見え=${on ? 'なし' : 'あり'}`);
        }
      };
      return { tok, allSees, settings, docAgents, docView, press, rowLabel, rowKeys, consistency };
    };
    // 作業場所の物（右の欄では行、全体では「作業場所の指示・Skills」の 1 行にまとまる物）
    const workspaceKeys = (kind, cwd) => {
      const out = new Set();
      for (const agent of AGENT_IDS) for (const e of recorded.native[cwd][agent][kind]) {
        if (e.scope !== 'user') out.add(kind === 'skill' ? e.name : keyOf(e.realPath));
      }
      return out;
    };

    // ---- B ----
    if (plans) {
      const { docView, rowKeys, consistency } = bind(fx);
      for (const combo of Object.keys(COMBOS)) {
        await writeCombo(fx, combo);
        const diffs = [];
        for (const kind of DOC_KINDS) {
          // 作業場所の右の欄: 行のマス ⇔ その作業場所で main のエージェントが見ていた物
          for (const cwd of Object.keys(CWDS)) {
            const { matrix } = await docView(kind, cwd);
            const main = baselineSees(combo, current.plans[combo], cwd);
            consistency(kind, matrix, main, `${kind}@${cwd}`, diffs);
            // main で見ていたのに、表に行が無い物
            for (const agent of AGENT_IDS) for (const k of main[agent][kind]) {
              if (!matrix.rows.some(r => rowKeys(kind, r).includes(k))) diffs.push(`${kind}@${cwd} ${agent}: 表に無い ${k}`);
            }
          }
          // 設定の全体: ユーザーの段の行 ⇔ 作業場所 repo（場所の上書きが無い所）で main のエージェントが見ていた物
          const { matrix } = await docView(kind, 'default');
          const main = baselineSees(combo, current.plans[combo], 'repo');
          consistency(kind, matrix, main, `${kind}@全体`, diffs);
          // 「作業場所の指示・Skills」の行: オン ⇔ そのエージェントが作業場所の物を 1 つ以上見ていた
          const ws = workspaceKeys(kind, 'repo');
          for (const agent of AGENT_IDS) {
            const on = Boolean(matrix.summaryRow.cells[agent]?.on);
            const any = main[agent][kind].some(k => ws.has(k));
            if (on !== any) diffs.push(`${kind}@全体 作業場所の行/${agent}: 表=${on ? 'オン' : 'オフ'} 見え=${any ? 'あり' : 'なし'}`);
          }
        }
        t.ok(`B: ${combo}: 表の初期のマスが未編集時に見える物と同じ`, diffs.length === 0, `${diffs.length} 件: ${diffs.slice(0, MAX_DETAIL).join(' / ')}`);
      }
    }

    // ---- C/D ----（組み合わせごとに別の木を作り、並べて走らせる。1 つの組み合わせの中の押し方は順番どおり）
    const touchCombo = async (combo) => {
      const cfx = await makeFixture(path.join(root, `touch-${combo}`));
      const { allSees, docView, press, rowLabel, rowKeys, consistency } = bind(cfx);
      await writeCombo(cfx, combo);
      const { plans: untouched } = await allSees({ withPlans: true });
      const baseline = Object.fromEntries(Object.keys(CWDS).map(c => [c, baselineSees(combo, untouched, c)]));
      const fails = [];
      let presses = 0;
      for (const kind of DOC_KINDS) {
        for (const view of ['default', 'repo']) {
          await writeCombo(cfx, combo);
          // 押す前の表（毎回 writeCombo で同じ保存に戻すので、押す直前の表もこれと同じ）
          const start = await docView(kind, view);
          const targets = [...(view === 'default' ? [start.matrix.summaryRow] : []), ...start.matrix.rows];
          for (const row of targets) {
            // 設定の全体はマスごと、右の欄は行のスイッチ（全エージェント一括）
            const actions = view === 'default'
              ? AGENT_IDS.filter(a => !row.cells[a].locked).map(a => ({ agent: a }))
              : (row.rowLocked ? [] : [{ agent: null }]);
            for (const { agent } of actions) {
              await writeCombo(cfx, combo);
              const label = `${kind}@${view === 'default' ? '全体' : view} ${rowLabel(kind, row)}${agent ? `/${agent}` : '/行'}`;
              const nextOn = agent ? !row.cells[agent].on : !row.rowSwitchOn;
              presses++;
              await press(kind, start, { key: row.key, agent, on: nextOn });
              // 押したマス（行）が変わり、同じ表のほかの行は変わらない
              const after = await docView(kind, view);
              const rowAfter = row.key === WS ? after.matrix.summaryRow : after.matrix.byKey.get(row.key);
              const changedAgents = AGENT_IDS.filter(a => rowAfter.cells[a].on !== row.cells[a].on);
              if (agent ? !isDeepStrictEqual(changedAgents, [agent]) : !changedAgents.length) fails.push(`${label}: 押したのにマスが ${JSON.stringify(changedAgents)} だけ変わった`);
              for (const r of start.matrix.rows) {
                if (r.key === row.key) continue;
                const ra = after.matrix.byKey.get(r.key);
                const moved = AGENT_IDS.filter(a => ra?.cells[a].on !== r.cells[a].on);
                if (moved.length && !(row.key === WS && r.scope !== 'user')) fails.push(`${label}: ほかの行 ${rowLabel(kind, r)} も ${moved.join(',')} が変わった`);
              }
              // エージェントの見え方: 押した物だけ、押したエージェントだけ変わる。両方の種類・両方の作業場所の表とそろう
              const [{ sees: got, plans: gotPlans }, ...placeViews] = await Promise.all([
                allSees({ withPlans: true }),
                ...Object.keys(CWDS).flatMap(c => DOC_KINDS.map(k => docView(k, c).then(v => ({ c, k, v })))),
              ]);
              // (a) 押していないエージェント（表のマスが変わらなかったエージェント）は、どの作業場所でも計画が main と同じ
              // (b) 押したエージェントは、押した物を渡す・止める仕組み以外の起動の設定が main と同じで、見え方は押した物だけ変わる
              const pressedKeys = new Set(row.key === WS ? [...workspaceKeys(kind, 'repo'), ...workspaceKeys(kind, 'sub')] : rowKeys(kind, row));
              for (const c of Object.keys(CWDS)) for (const a of AGENT_IDS) {
                const main = baselinePlan(combo, untouched, c, a);
                if (!changedAgents.includes(a)) {
                  if (!isDeepStrictEqual(planCore(gotPlans[c][a]), planCore(main))) {
                    const diff = Object.keys(planCore(main)).filter(k => !isDeepStrictEqual(planCore(gotPlans[c][a])[k], planCore(main)[k]));
                    const brief = diff.map(k => `${k}=${JSON.stringify(planCore(gotPlans[c][a])[k]).slice(0, 160)} main=${JSON.stringify(planCore(main)[k]).slice(0, 160)}`).join(' ');
                    fails.push(`${label}: (a) 押していない ${a}@${c} の計画が main と違う（${diff.join(',')}） ${brief}`);
                  }
                  continue;
                }
                if (!isDeepStrictEqual(launchRest(a, kind, gotPlans[c][a].outputs), launchRest(a, kind, main.outputs))) fails.push(`${label}: (b) 押した ${a}@${c} の、押した物以外の起動の設定が main と違う ${JSON.stringify(launchRest(a, kind, gotPlans[c][a].outputs))}`);
                const before = new Set(baseline[c][a][kind]), now = new Set(got[c][a][kind]);
                const moved = [...before].filter(k => !now.has(k)).concat([...now].filter(k => !before.has(k))).filter(k => !pressedKeys.has(k));
                if (moved.length) fails.push(`${label}: (b) 押した ${a}@${c} で押していない物も見え方が変わった ${moved.slice(0, 3).join(',')}`);
              }
              for (const { c, k, v } of placeViews) consistency(k, v.matrix, got[c], `${label} → ${k}@${c}`, fails);
              for (const c of Object.keys(CWDS)) for (const a of AGENT_IDS) {
                const otherKind = kind === 'skill' ? 'instruction' : 'skill';
                if (!isDeepStrictEqual(got[c][a][otherKind], baseline[c][a][otherKind])) fails.push(`${label}: 別の種類 ${otherKind}@${c}/${a} も変わった`);
                if (agent && a !== agent && !isDeepStrictEqual(got[c][a][kind], baseline[c][a][kind])) fails.push(`${label}: ほかのエージェント ${a}@${c} の見え方も変わった`);
              }
              // 押したのに、どの作業場所でも誰の見え方も変わらない（押しても効かないマス）
              const changedAnywhere = Object.keys(CWDS).some(c => AGENT_IDS.some(a => !isDeepStrictEqual(got[c][a][kind], baseline[c][a][kind])));
              if (!changedAnywhere) fails.push(`${label}: 押しても見え方が変わらない`);
              // 押し戻すと main と同じ
              await press(kind, after, { key: row.key, agent, on: !nextOn });
              const back = await allSees();
              for (const c of Object.keys(CWDS)) for (const a of AGENT_IDS) {
                if (!isDeepStrictEqual(back[c][a], baseline[c][a])) fails.push(`${label}: 押し戻しても ${a}@${c} が main と違う`);
              }
            }
          }
        }
      }
      return { combo, fails, presses };
    };
    for (const { combo, fails, presses } of await Promise.all(touch.map(touchCombo))) {
      t.ok(`C/D: ${combo}: 押せるマス（${presses} 回）がそれぞれ効き、表と見え方がそろい、押し戻すと元に戻る`, fails.length === 0 && presses > 0, `${fails.length} 件: ${fails.slice(0, MAX_DETAIL).join(' / ')}`);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
