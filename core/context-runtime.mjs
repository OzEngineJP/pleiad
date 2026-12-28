import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { inheritedEnv } from './host-shell.mjs';
import { ownPlace, readUnprotected } from './protected-path.mjs';
import { instructionBody, scanContext } from './context-scan.mjs';
import { DEFAULT_OWNERS, KINDS, SOURCES, containsPath, legacyPlan, matchesGlobs, normalizePlan, pathKey } from './context-settings.mjs';
import { t, agentT, agentLocaleOf, FALLBACK } from './i18n.mjs';
import { agentOf } from './backends/agents.mjs';
import { mcpOffBlockedByLinks, nativeMcpOffMode } from './backends/mcp-off-home.mjs';
import { DOC_AGENT_TRAITS, docToolRequirements } from './backends/context-capabilities.mjs';
import { resolveDocForAgent } from './context-doc-matrix.mjs';
import { resolveEffectiveDocSource as resolveDocSource } from './context-agents.mjs';
import { MCP_STARTUP_TIMEOUT_SEC } from './pleiad-mcp.mjs';

export const hash = value => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
export const managed = policy => Object.values(policy?.owners ?? {}).includes('ply')
  || Boolean(policy?.docSourceState?.instruction?.touched || policy?.docSourceState?.skill?.touched);
/**
 * このバックエンドが、この担当の組み合わせで Pleiad のコンテキスト（pleiad_context）を受け取れないなら、その理由。受け取れるなら null。
 * capabilities.plyContext が false なら常に受け取れない。backend.plyContextRefusal(owners) は組み合わせごとの制約
 * （antigravity は指示の担当がエージェントのままだと受けない。core/backends/antigravity-context.mjs）
 */
function pleiadContextRefusal(backend, policy) {
  if (backend?.capabilities?.plyContext === false) return t('context.runtime.refused', { backend: backend.label ?? backend.id });
  const owners = { ...(policy?.owners ?? {}) };
  // 表に触れた種類は表が決める。旧い「Pleiad がそろえる」の場所を触った後も、Pleiad の担当として扱う
  for (const k of ['instruction', 'skill']) {
    const st = policy?.docSourceState?.[k];
    if (st?.touched) owners[k] = st.legacyOwner === 'ply' ? 'ply' : 'native';
  }
  return backend?.plyContextRefusal?.(owners) ?? null;
}
export const acceptsPleiadContext = (backend, policy) => !pleiadContextRefusal(backend, policy);
/**
 * Pleiad がコンテキストを開かないターンの記録。担当が Pleiad でも受け取れないバックエンド（組み合わせ）だったときは、
 * エージェント任せ（native）として扱ったことと理由を残す
 */
export function nativeContextReport(policy, cwd, backend, at = new Date(), unstopped = []) {
  const reason = managed(policy) ? pleiadContextRefusal(backend, policy) : null;
  return { version: 1, cwd, owners: policy.owners, status: 'native', entries: [], at: at.toISOString(),
    ...(reason ? { guardedBackend: backend.id, reason } : {}), ...(unstopped.length ? { unstopped } : {}) };
}
/**
 * off にしたのにエージェント自身の側を止められなかった名前（行の nativeLock）を、名前ごとに 1 つ。
 * 中継も止める名前も無いのでエージェント任せの道にしたターンでも、記録（nativeContextReport の unstopped）に残し、
 * 右パネルのエージェント任せの一覧で、その名前に設定の一覧と同じ鍵を付ける
 */
export function unstoppedMcp(report) {
  const out = [];
  for (const e of report?.entries ?? []) {
    if (e.kind === 'mcp' && e.nativeLock && !out.some(x => x.name === e.name)) out.push({ name: e.name, nativeLock: e.nativeLock });
  }
  return out;
}
/**
 * 解いたコンテキストが、エージェント任せの道と同じ結果になるか（指示・Skills がエージェントそのまま、中継する MCP も止める名前も 0）。
 * true ならターンだけの口・中継を起こさず、エージェント任せの道で走らせる（core/server.mjs の runTurn。/ ）。
 * 名前ごとのモデルに触れていない種類は、旧い担当（owners）が 'ply' でない限りそのまま。試験（tests/unit/context-doc-old-config.mjs）も同じ関数を使う
 */
export function nativeEquivalentTurn(policy, resolvedContext) {
  if (!resolvedContext) return false;
  const mcpUntouched = resolvedContext.mcp?.named
    ? !resolvedContext.servers.length && !resolvedContext.mcp.suppress.length
    : policy.owners.mcp !== 'ply' && !resolvedContext.servers?.length;
  const instUntouched = resolvedContext.docs?.instruction
    ? resolvedContext.docs.instruction.untouchedNative
    : policy.owners.instruction !== 'ply';
  const skillUntouched = resolvedContext.docs?.skill
    ? resolvedContext.docs.skill.untouchedNative
    : policy.owners.skill !== 'ply';
  return Boolean(mcpUntouched && instUntouched && skillUntouched);
}
/**
 * 会話の方針。最初の送信で記録し、以後はターンごとに今の設定（と作業場所）で解き直す（followSettings。core/server.mjs の runTurn）。
 * 形式 2 は探索の計画（plan。core/context-settings.mjs）をそのまま持つ。形式 1（user / directory の探索設定）の記録も読める。
 * at は最初に方針を決めた時刻、removedMcp は「この会話では外す」とした外部 MCP の名前
 */
function slicePlacesForCwd(places, cwd) {
  if (!places || typeof places !== 'object') return {};
  if (!cwd) return {};
  const out = {};
  for (const [k, v] of Object.entries(places)) {
    if (containsPath(k, cwd) || containsPath(cwd, k)) out[k] = v;
  }
  return out;
}

export function attachDocPolicy(settings, rawConfig, docAgents) {
  if (!settings) return settings;
  const cwd = settings.cwd ?? null;
  const docSourceState = {
    instruction: resolveDocSource(rawConfig, docAgents, cwd, 'instruction'),
    skill: resolveDocSource(rawConfig, docAgents, cwd, 'skill'),
  };
  const scopedRaw = rawConfig ? { ...rawConfig, places: slicePlacesForCwd(rawConfig.places, cwd) } : rawConfig;
  const scopedDocAgents = docAgents ? { ...docAgents, places: slicePlacesForCwd(docAgents.places, cwd) } : docAgents;
  return { ...settings, rawConfig: scopedRaw, docAgents: scopedDocAgents, docSourceState };
}

export function contextPolicy(settings, at = new Date()) {
  return {
    version: 2,
    cwd: settings.cwd,
    at: at.toISOString(),
    owners: structuredClone(settings.owners ?? DEFAULT_OWNERS),
    plan: structuredClone(settings.plan),
    ...(settings.rawConfig ? { rawConfig: settings.rawConfig } : {}),
    ...(settings.docAgents ? { docAgents: settings.docAgents } : {}),
    ...(settings.docSourceState ? { docSourceState: settings.docSourceState } : {}),
  };
}
const textResult = text => ({ content: [{ type: 'text', text }] });
const properties = { type: 'object', properties: { id: { type: 'string' }, full: { type: 'boolean' } }, required: ['id'], additionalProperties: false };
/**
 * 同じ会話で同じ本文を二度渡さないための控え（探索の行の id → 渡した本文のハッシュ）。
 * runtime.delivered に載せ、ターンをまたいで contextSession.delivered へ持ち越す（core/server.mjs の runTurn）。
 * 本文が変わっていなければ短い一行だけを返し、変わっていれば本文を渡し直す。full: true で必ず本文を返す
 * （圧縮などで相手の手元から消えたとき用。Codex・antigravity では圧縮を host から見られない）。
 * **控えは指示欄のプロンプトに一切影響させない。** 影響させるとファイルが同じでもターンごとに前置きが変わり、
 * バックエンド側の prompt caching が毎ターン外れる。差を出してよいのは末尾に積まれるツールの返りだけ
 */
// エージェントに渡す文（前置き・ツールの説明・返り）は会話の言語で引く（agent 名前空間。runtime.locale）。en は以前の英語の固定文と同じ
const alreadyLine = (locale, label, scope) => agentT(locale, 'context.alreadyProvided', { label, scope });
/** 渡せなかったファイルの知らせに並べる行の上限（残りは件数だけ。100 件まで残る診断で指示欄を埋めない） */
const UNREADABLE_NOTICE_LINES = 20;
/** 会話の記録に残す診断の上限（instructions_for_path で足す分も含めて、探索 1 回の上限と同じ件数） */
const DIAGNOSTICS_KEPT = 100;
/**
 * 探索で読めなかった・扱えなかったファイル（report.diagnostics）の知らせ。無ければ空文字。
 * 同じファイルは 1 行にし、OS のコード（EBUSY など）のある行を残す（@参照先が読めないと、読めない・参照先を読めないの 2 件になる）
 */
function unreadableNotice(locale, diagnostics = []) {
  const rows = new Map();
  for (const d of diagnostics) {
    const key = pathKey(d.path), was = rows.get(key);
    if (!was || (!was.code && d.code)) rows.set(key, d);
  }
  if (!rows.size) return '';
  const lng = agentLocaleOf(locale) ?? FALLBACK;
  // i18n-dynamic: context.scan.
  const reasonOf = d => (d.reason ? t(`context.scan.${d.reason}`, { lng }) : d.message);
  const lines = [...rows.values()].slice(0, UNREADABLE_NOTICE_LINES).map(d => (d.code
    ? agentT(locale, 'context.prompt.unreadableLineCode', { path: d.path, reason: reasonOf(d), code: d.code })
    : agentT(locale, 'context.prompt.unreadableLine', { path: d.path, reason: reasonOf(d) })));
  if (rows.size > UNREADABLE_NOTICE_LINES) lines.push(agentT(locale, 'context.prompt.unreadableMore', { count: rows.size - UNREADABLE_NOTICE_LINES }));
  return agentT(locale, 'context.prompt.unreadable', { lines: lines.join('\n') });
}

/**
 * 前のターンの方針 previous を、今の設定 settings（contextSettings.get の結果）で解き直す。設定の変更を次のターンから効かせるため。
 * 会話ごとの決めごと（最初の時刻 at・読み込み直しの時刻 refreshedAt・「この会話では外す」removedMcp・keepNative）は引き継ぐ。
 * keepNative は、コンテキストの記録が無いまま送信済みだった会話（この機能より前の会話）。担当はエージェント任せのまま変えない。
 * 戻り: { policy, changed }。changed は設定の変更で実際に渡し方が変わった種類（担当か、Pleiad が探す範囲。作業場所の変更だけなら空）
 */
export function followSettings(previous, settings, { keepNative = false } = {}) {
  const policy = contextPolicy(settings);
  if (keepNative || previous?.keepNative) { policy.owners = { ...DEFAULT_OWNERS }; policy.keepNative = true; }
  if (!previous) return { policy, changed: [] };
  if (previous.at) policy.at = previous.at;
  if (previous.refreshedAt) policy.refreshedAt = previous.refreshedAt;
  if (previous.removedMcp?.length) policy.removedMcp = [...previous.removedMcp];
  // 作業場所が変わったときは、場所ごとの設定の違いを設定の変更とは数えない（探し直しの結果は pin の突き合わせで知らせる）
  if (pathKey(previous.cwd ?? '') !== pathKey(policy.cwd ?? '')) return { policy, changed: [] };
  const before = runtimeSettings(previous).plan, after = runtimeSettings(policy).plan;
  // 追加で探すフォルダーは種類ごと。Pleiad が探している種類でだけ数える
  const changed = KINDS.filter(k => {
    const prevTouched = !previous.keepNative && Boolean(previous.docSourceState?.[k]?.touched);
    const nextTouched = !policy.keepNative && Boolean(policy.docSourceState?.[k]?.touched);
    if (prevTouched || nextTouched) {
      return !isDeepStrictEqual(previous.docSourceState?.[k], policy.docSourceState?.[k])
        || (!prevTouched && (previous.owners?.[k] ?? 'native') !== policy.owners[k])
        || !isDeepStrictEqual(before.user.roots[k], after.user.roots[k])
        || !isDeepStrictEqual(before.directory.roots[k], after.directory.roots[k]);
    }
    return (previous.owners?.[k] ?? 'native') !== policy.owners[k]
      || !isDeepStrictEqual(before.user.kinds[k], after.user.kinds[k]) || !isDeepStrictEqual(before.directory.kinds[k], after.directory.kinds[k])
      || (k === 'mcp' && policy.owners.mcp === 'ply' && !isDeepStrictEqual(before.mcp, after.mcp))
      || (policy.owners[k] === 'ply' && (!isDeepStrictEqual(before.user.roots[k], after.user.roots[k]) || !isDeepStrictEqual(before.directory.roots[k], after.directory.roots[k])));
  });
  return { policy, changed };
}
/** 会話の方針から探索設定を作る。Pleiad が担当する種類（または Stage 2 で対象の種類）を探す */
/** 名前×エージェントの表で解く種類（表に触れた種類）。Devin の取り込みは表で止めないので、種類どうしは巻き込まない */
function docActiveKinds(policy) {
  return {
    instruction: !policy.keepNative && Boolean(policy.docSourceState?.instruction?.touched),
    skill: !policy.keepNative && Boolean(policy.docSourceState?.skill?.touched),
  };
}
export function runtimeSettings(policy, options = {}) {
  const plan = normalizePlan(structuredClone(policy.plan ?? legacyPlan(policy.user, policy.directory)));
  const docActive = docActiveKinds(policy);
  for (const scope of ['user', 'directory']) {
    for (const k of KINDS) {
      if (docActive[k]) {
        plan[scope].kinds[k] = { ...(plan[scope].kinds[k] ?? {}), sources: [...SOURCES], excludePaths: [] };
      } else if (policy.owners?.[k] !== 'ply') {
        plan[scope].kinds[k] = null;
      }
    }
  }
  // 名前ごとのモデルでは、広げる定義を探すため、MCP はすべてのエージェントの設定を探す（探索の設定には従わない）
  if (plan.mcp?.agents) for (const scope of ['user', 'directory']) {
    if (plan[scope].kinds.mcp) plan[scope].kinds.mcp = { ...plan[scope].kinds.mcp, sources: SOURCES.filter(s => s !== 'common') };
  }
  return { cwd: policy.cwd, plan };
}
/** 固定の対象は指示と Skills。MCP は接続先の設定なので本文の同一性を約束しない */
export const pinnable = entries => entries.filter(i => i.kind !== 'mcp');
// Skill は本文のハッシュを固定しない。渡しているのはカタログ（名前・説明・ID）だけで、本文は load_skill のたびに今の内容を読むため
export const contextPin = entries => hash(pinnable(entries).map(i => i.kind === 'skill' ? [i.id, i.name, i.description ?? '', i.status] : [i.id, i.hash, i.status]));

/**
 * 固定した指示・Skills の行を id で突き合わせ、変わったものを返す（消えたものは after が null）。
 * before / after はどちらも探索結果か記録の行。pin が動いた理由を名指しするのに使う。
 * own: 利用者自身の設定の決まった置き場のもの（core/protected-path.mjs の ownPlace）。今の本文を読む側（core/context-session.mjs の diff）が使う
 */
export function pinnedChanges(before, after) {
  const was = new Map(pinnable(before ?? []).map(e => [e.id, e]));
  const changed = [];
  for (const item of pinnable(after ?? [])) {
    const prev = was.get(item.id);
    if (!prev || prev.hash !== item.hash) changed.push({ id: item.id, kind: item.kind, name: item.name, path: item.path, before: prev?.hash ?? null, after: item.hash, ...(ownPlace(item) ? { own: true } : {}) });
    was.delete(item.id);
  }
  for (const item of was.values()) changed.push({ id: item.id, kind: item.kind, name: item.name, path: item.path, before: item.hash ?? null, after: null });
  return changed;
}

/**
 * 固定する指示・Skills の本文を、内容のハッシュを名前にして残す（「差分を見る」で開始時の内容と比べるため）。
 * 同じ内容は 1 つ。失敗しても会話は止めない
 */
export async function saveSnapshots(dir, entries) {
  if (!dir) return;
  try {
    await fs.mkdir(dir, { recursive: true });
    await Promise.all(pinnable(entries).filter(e => e.hash && typeof e.content === 'string' && /^[a-f0-9]{64}$/.test(e.hash))
      .map(e => fs.writeFile(path.join(dir, `${e.hash}.txt`), e.content, { encoding: 'utf8', mode: 0o600, flag: 'wx' }).catch(() => {})));
  } catch {}
}
export async function readSnapshot(dir, digest) {
  if (!dir || !/^[a-f0-9]{64}$/.test(String(digest ?? ''))) return null;
  return fs.readFile(path.join(dir, `${digest}.txt`), 'utf8').catch(() => null);
}

const sourceLabel = source => agentOf(source)?.shortLabel ?? ({ common: t('context.scan.fromCommon'), ply: 'Pleiad' })[source];
/** Skill の置き場所（…/skills）。home の下は ~ から書く（右パネルの行と同じ書き方） */
const skillsDir = (file, home) => {
  const d = path.dirname(path.dirname(String(file ?? '')));
  return home && containsPath(home, d) ? `~${path.sep}${path.relative(home, d)}` : d;
};
/**
 * 同じ名前の外部 MCP・Skill が複数あったとき（core/context-scan.mjs が 1 つを選び、残りを shadowedBy: 'choice' にする）、
 * どれを使ったかを記録に残す。使った行に choice（選び方と、使わなかった定義の数）、使わなかった行に理由。
 * 以前は実行時に「同名の MCP / Skill があります」で止めていたので、どちらが使われたかを右パネルで確かめられるようにする。
 * Skill の理由は、範囲（ユーザー／この場所）が違えば範囲で、同じなら置き場所で、使った方を示す
 */
function markChoices(rows, plan, home) {
  for (const kind of ['mcp', 'skill']) {
    const list = rows.filter(r => r.kind === kind);
    for (const row of list.filter(r => r.shadowedBy === 'choice')) {
      const used = list.find(r => r.name === row.name && r.shadowedBy !== 'choice' && !['shadowed', 'excluded', 'disabled', 'duplicate'].includes(r.status));
      if (!used) continue;
      const want = plan?.[kind]?.prefer?.[row.name];
      const by = want && used.origins?.some(o => pathKey(o.path) === pathKey(want)) ? 'prefer' : 'first';
      const source = used.origins?.[0]?.source;
      used.choice ??= { by, source, others: 0 };
      used.choice.others++;
      if (kind === 'skill') {
        // i18n-dynamic: context.runtime.place
        // i18n-dynamic: context.runtime.skillChoice
        const place = used.scope !== row.scope ? t(used.scope === 'user' ? 'context.runtime.placeUser' : 'context.runtime.placeHere') : skillsDir(used.path, home);
        row.reason = t(by === 'prefer' ? 'context.runtime.skillChoicePrefer' : 'context.runtime.skillChoiceFirst', { place });
        continue;
      }
      // i18n-dynamic: context.runtime.choice
      row.reason = t(by === 'prefer' ? 'context.runtime.choicePrefer' : 'context.runtime.choiceFirst', { source: sourceLabel(source) ?? source ?? t('context.runtime.otherSource') });
    }
  }
}

/**
 * 名前ごとのモデル（plan.mcp.agents）で、エージェント agent に中継する外部 MCP を決める。
 *   Pleiad の登録: そのエージェントで off にしていなければ渡す
 *   エージェントの設定の定義: そのエージェント自身のものは渡さない（自分で読む）。他のエージェントのものは、spread に agent があれば渡す
 * 戻り: { relay(item) → null | 渡さない理由の鍵, suppress: そのエージェント自身の MCP のうち、止める名前（off か、Pleiad が同じ名前で渡すもの） }
 */
export function agentMcpRules(plan, agent) {
  const rules = plan?.mcp?.agents;
  if (!rules || !agent) return null;
  const own = agentOf(agent)?.contextSources ?? [];
  const off = name => (rules.off?.[name] ?? []).includes(agent);
  const spread = name => (rules.spread?.[name] ?? []).includes(agent);
  // そのエージェント自身の設定にあり、有効な定義。自身の設定で無効（status: 'disabled'）の定義は、そのエージェントが持っていないものとして扱う（画面と同じ規則）
  const isOwn = item => item.status !== 'disabled' && item.origins.some(o => own.includes(o.source));
  // 止める手（能力の印 nativeMcpOff を、この PC で使えるかまで含めて読む）:
  //   true    どの定義も止められる。Pleiad が同じ名前を渡すときも、自分の側を止めて Pleiad の側を使う
  //   'user'  ユーザーの設定の定義だけ止められる（Devin。写しの置き場で止める）。止めるのは、利用者がそのエージェントで off にして保存した、
  //           自身のユーザーの設定にある名前だけ。この会話で外した（removedMcp）・名前が重なるだけ・Pleiad にだけある名前の off では止めず、今までと同じ起動にする
  //   null    止める手が無い（リンクを作れない PC の 'user' も）。自分の側が勝つ
  const mode = nativeMcpOffMode(agent);
  const full = mode === true;
  /** 自身のこの定義を起動のときに止められるか */
  const stoppable = item => full || (mode === 'user' && item.scope === 'user');
  return {
    // ownNames: このエージェント自身の設定にある名前（走査で先に集める）。fixedNames: そのうち止められない定義を含む名前（fixedNamesOf）。
    // 全部は止められないエージェントは、同じ名前の定義を Pleiad から渡さず、自分の側を使う（二重につながない）
    relay(item, ownNames = new Set(), fixedNames = new Set()) {
      const from = item.origins[0].source;
      // off にしても止められない自分の定義は、自分で読んで使い続ける（右パネルは「自分の側を使う」。画面の鍵と同じ）
      if (off(item.name)) return isOwn(item) && fixedNames.has(item.name) ? 'agentOwn' : 'agentOff';
      if (!full && ownNames.has(item.name) && !isOwn(item)) return 'agentOwn';
      if (from === 'ply') return null;
      if (isOwn(item)) return 'agentOwn';
      return spread(item.name) ? null : 'agentNotSpread';
    },
    mode,
    isOwn,
    stoppable,
    /** 走査の行 entries のうち、自身の設定にある名前（自身の設定で無効の定義は数えない。shadowed の行は数える） */
    ownNamesOf: entries => new Set(entries.filter(e => e.kind === 'mcp' && isOwn(e)).map(e => e.name)),
    /** そのうち、止められない定義を含む名前（会話の cwd の作業場所の設定にもある名前など） */
    fixedNamesOf: entries => new Set(entries.filter(e => e.kind === 'mcp' && isOwn(e) && !stoppable(e)).map(e => e.name)),
    off,
    offNames: () => Object.keys(rules.off ?? {}).filter(off),
  };
}

export async function resolveRuntime(policy, options = {}) {
  const owners = policy.owners;
  const kinds = Object.keys(owners).filter(k => owners[k] === 'ply');
  // locale は会話の言語（エージェントに渡す前置き・ツールの説明の言語）。探索の設定ではないので scanOptions に入れない
  // devinImportsStopped: Devin のターンで、Pleiad が Hook を渡すため Devin の取り込みが止まる（指示・Skills の表の Devin のマス。docCellLock）
  const { snapshots, locale, agent = policy.agent ?? null, forceInstructionCoarse = false, devinImportsStopped = false, ...scanOptions } = options;
  const settings = runtimeSettings(policy, { agent });
  const mcpRules = agentMcpRules(settings.plan, agent);
  // 名前ごとのモデルでは、外部 MCP の設定ファイルが 1 つ壊れていても会話を止めない（そのファイルの名前だけ渡さない）。
  // 指示・Skills のファイルが読めない・扱えない（ほかのプロセスが開いている・frontmatter が壊れている・探索の上限）ときも会話は止めない。
  // そのファイルを渡さずに続け、記録（report.diagnostics）とエージェントへの知らせ（contextTools）にパスと理由を残す。次のターンは読み直す
  const scan = await scanContext(settings, { ...scanOptions, runtime: true, softMcp: Boolean(mcpRules) });
  const removed = new Set(policy.removedMcp ?? []);

  const docActive = docActiveKinds(policy);
  const docInstActive = Boolean(docActive.instruction && agent && policy.rawConfig && policy.docAgents);
  const docSkillActive = Boolean(docActive.skill && agent && policy.rawConfig && policy.docAgents);
  const instrRes = docInstActive
    ? resolveDocForAgent({ kind: 'instruction', agent, entries: scan.entries, legacyConfig: policy.rawConfig, docAgentsConfig: policy.docAgents, cwd: policy.cwd, home: scan.home, forceCoarseDeliver: forceInstructionCoarse, devinImportsStopped })
    : null;
  const skillRes = docSkillActive
    ? resolveDocForAgent({ kind: 'skill', agent, entries: scan.entries, legacyConfig: policy.rawConfig, docAgentsConfig: policy.docAgents, cwd: policy.cwd, home: scan.home, devinImportsStopped })
    : null;
  const docs = (instrRes || skillRes) ? { instruction: instrRes, skill: skillRes } : null;
  const instrDoc = docs?.instruction ?? null;
  const skillDoc = docs?.skill ?? null;
  const instrDeliverPaths = instrDoc ? new Set(instrDoc.deliver.map((e) => pathKey(e.realPath))) : null;
  const instrActivePaths = instrDoc ? new Set(instrDoc.active.map((a) => pathKey(a.entry.realPath))) : null;
  const skillDeliverIds = skillDoc ? new Set(skillDoc.deliver.map((e) => e.id)) : null;
  const skillNativeIds = skillDoc ? new Set(skillDoc.nativeKeep.map((e) => e.id)) : null;

  const isNative = kinds.length < 3 && !(instrDoc && !instrDoc.untouchedNative) && !(skillDoc && !skillDoc.untouchedNative);
  const report = { version: 1, cwd: policy.cwd, owners, at: new Date().toISOString(), entries: [], native: isNative, status: 'resolved' };
  const instructions = [], conditional = [], skills = [], servers = [], seen = new Set(), names = new Map();
  const suppress = new Set(), nativeNames = new Set();
  if (scan.skipped?.length) report.skipped = scan.skipped.map(({ path: file, message }) => ({ path: file, message }));
  if (scan.diagnostics.length) report.diagnostics = scan.diagnostics.map(({ path: file, reason, message, code }) => ({ path: file, reason, message, ...(code ? { code } : {}) }));
  // このエージェント自身の設定にある名前と、そのうち止められない名前（shadowed の行も含む）。先に集める
  const ownNames = mcpRules ? mcpRules.ownNamesOf(scan.entries) : new Set();
  const fixedNames = mcpRules ? mcpRules.fixedNamesOf(scan.entries) : new Set();
  // ユーザーの設定の定義だけ止められるエージェントで、止められる自分の定義がある名前（'user' の止める名前の候補）
  const stoppableNames = new Set(mcpRules?.mode === 'user' ? scan.entries.filter(e => e.kind === 'mcp' && mcpRules.isOwn(e) && mcpRules.stoppable(e)).map(e => e.name) : []);
  for (const item of scan.entries) {
    // scope と root は会話の右パネルが出どころ（ユーザー／この場所と親フォルダー／追加した場所）で分けるのに使う
    const row = { id: item.id, kind: item.kind, name: item.name, path: item.path, scope: item.scope, appliesTo: item.appliesTo, status: item.status, hash: item.hash, origins: item.origins,
      ...(item.root ? { root: item.root } : {}), ...(item.paths ? { paths: item.paths } : {}),
      ...(item.kind === 'mcp' && item.auth ? { auth: item.auth } : {}), ...(item.shadowedBy ? { shadowedBy: item.shadowedBy } : {}) };
    report.entries.push(row);
    // paths 付きの rules は開始時に渡さない。instructions_for_path が当たるファイルのときだけ返す（行は conditional のまま）
    if (item.status === 'conditional') {
      if (instrDeliverPaths && !instrDeliverPaths.has(pathKey(item.realPath))) {
        row.status = instrActivePaths.has(pathKey(item.realPath)) ? 'native' : 'excluded';
        continue;
      }
      const key = `rule:${pathKey(item.realPath)}:${item.pathsBase ?? ''}`;
      if (seen.has(key)) row.status = 'duplicate';
      else { seen.add(key); conditional.push({ ...item, content: instructionBody(item) }); }
      continue;
    }
    if (mcpRules && item.kind === 'mcp' && mcpRules.isOwn(item)) nativeNames.add(item.name);
    if (item.status !== 'candidate') continue;
    // 名前ごとのモデル: このエージェントへ中継しない定義。接続せず、pleiad_context にもツールを出さない
    if (mcpRules && item.kind === 'mcp') {
      const why = mcpRules.relay(item, ownNames, fixedNames);
      if (why) {
        if (mcpRules.mode === true && mcpRules.off(item.name) && mcpRules.isOwn(item)) suppress.add(item.name);
        row.status = why === 'agentOff' ? 'removed' : 'excluded';
        // i18n-dynamic: context.runtime.agent
        row.reason = t(`context.runtime.${why}`);
        // off にしたのに止められない自分の定義（会話の cwd の作業場所の設定にもある名前・リンクを作れない PC）。画面の鍵の理由と同じ値（reason: 'workspace' / 'nolinks' / 'own'）
        if (mcpRules.off(item.name) && mcpRules.isOwn(item) && fixedNames.has(item.name)) row.nativeLock = mcpRules.mode === 'user' ? 'workspace' : mcpOffBlockedByLinks(agent) ? 'nolinks' : 'own';
        if (row.status === 'removed') row.tools = 0;
        continue;
      }
    }
    // 「この会話では外す」とした外部 MCP。接続せず、pleiad_context にもツールを出さない
    if (item.kind === 'mcp' && removed.has(item.name)) { row.status = 'removed'; row.reason = t('context.removedHere'); continue; }
    // Stage 2: 指示・Skills は名前×エージェントの結果に沿って、残すネイティブと抑止対象を分ける
    if (item.kind === 'instruction' && instrDeliverPaths) {
      const rp = pathKey(item.realPath);
      if (!instrDeliverPaths.has(rp)) {
        row.status = instrActivePaths.has(rp) ? 'native' : 'excluded';
        if (row.status === 'native') row.tokens = item.tokens;
        continue;
      }
    }
    if (item.kind === 'skill' && skillDeliverIds) {
      if (!skillDeliverIds.has(item.id)) {
        row.status = skillNativeIds.has(item.id) ? 'native' : 'excluded';
        continue;
      }
    }
    // 同じ実体は範囲を問わず一度だけ渡す。user が先なので、指示の広い適用範囲を残せる。
    const key = `${item.kind}:${pathKey(item.realPath)}:${item.kind === 'mcp' ? item.name : ''}`;
    if (seen.has(key)) { row.status = 'duplicate'; continue; }
    seen.add(key);
    if (item.kind === 'instruction') {
      row.status = 'supplied';
      // Imports are already resolved, scoped and deduplicated by the scanner.
      // 渡した本文の量（右パネルの行の「約 N」と「指示の量」。数えるのは探索: core/context-scan.mjs）
      row.tokens = item.tokens;
      instructions.push({ ...item, content: instructionBody(item) });
    } else {
      // 同じ名前は探索が 1 つに絞っている（core/context-scan.mjs）。ここで重なっても止めず、先の方だけを渡す
      const nameKey = `${item.kind}:${item.name}`;
      if (names.has(nameKey)) { row.status = 'duplicate'; continue; }
      names.set(nameKey, item);
      if (item.kind === 'skill') {
        const unsupported = Object.keys(item.metadata ?? {}).filter(k => !['name','description','license','compatibility','metadata','allowed-tools','user-invocable','disable-model-invocation','argument-hint'].includes(k));
        if (unsupported.length) { row.status = 'unsupported'; row.reason = t('context.runtime.skillUnsupported', { keys: unsupported.join(', ') }); continue; }
        if (item.metadata?.['disable-model-invocation']) { row.status = 'manual-only'; row.reason = t('context.runtime.manualOnly'); }
        else row.status = 'available';
        skills.push(item);
      } else { row.status = 'pending'; servers.push(item); }
    }
  }
  markChoices(report.entries, settings.plan, scan.home);
  // どの定義も止められるエージェント（mode が true）: 自分で持っている同じ名前は、Pleiad が渡す側を使うので止める（二重につながない）
  // 止められないエージェントは自分の側が勝つので、止める名前は無い
  if (mcpRules?.mode === true) {
    for (const item of servers) if (nativeNames.has(item.name)) suppress.add(item.name);
    // 重なって使われなかった行（shadowed）や、この会話で外した行でも、自分の同じ名前の MCP は止める（走査で隠れた行から漏らさない）
    for (const name of nativeNames) if (mcpRules.off(name) || removed.has(name)) suppress.add(name);
    // そのエージェントで off にした名前は、走査に出たか・どのファイルにあったか・ファイルを飛ばしたかに関わらず、常に止める。
    // 無い名前を止めても害は無い（Claude は名前の一致、Codex は設定に在る名前だけ、OpenCode は定義に在る名前だけに効く）
    for (const key of mcpRules.offNames()) suppress.add(key);
  }
  // ユーザーの設定の定義だけ止められるエージェント（mode が 'user'）: 利用者がそのエージェントで off にして保存した、自身のユーザーの設定にある名前だけ止める。
  // この会話で外した名前（removedMcp）は止めない（Pleiad の側を渡さないだけ。自分の側は今までどおり使う）。名前が重なるだけ（Pleiad の側は渡さず自分の側を使う）・
  // Pleiad にだけある名前の off でも止めない（今までと同じ起動）
  if (mcpRules?.mode === 'user') for (const key of mcpRules.offNames()) if (stoppableNames.has(key)) suppress.add(key);
  // 止められない定義を含む名前は止めない（作業場所の定義が勝つので、ユーザーの定義だけ止めても使われ続ける。画面は鍵）
  const mcp = mcpRules ? { named: true, suppress: [...suppress].filter(n => !fixedNames.has(n)).sort() } : { named: false, suppress: [] };
  const prompt = instructions.map(i => agentT(locale, 'context.instructionsFrom', { path: i.path, scope: i.appliesTo ?? agentT(locale, 'context.allDirectories'), content: i.content })).join('\n\n');
  if (Buffer.byteLength(prompt) > 128 * 1024) throw new Error(t('context.runtime.instructionsTooLarge'));
  const pin = contextPin(scan.entries);
  await saveSnapshots(snapshots, scan.entries);
  // scanOptions は instructions_for_path が同じ探索（home など）で解き直すために持つ
  // delivered は渡し済みの本文の控え。会話をまたぐ分は core/server.mjs が差し替える
  return { policy, owners, report, instructions, conditional, skills, servers, prompt, pin, scanOptions, locale, mcp, docs, agent, devinImportsStopped: Boolean(devinImportsStopped), delivered: {} };
}

/**
 * 固定された会話の pin を、今のファイルと突き合わせる。会話の入口とコンテキスト画面の「変更あり」に使う。
 * 正否は pin の一致だけで決まる。paths はどれが変わったかの手掛かりで、
 * 会話中に instructions_for_path で読み足した子ディレクトリの指示が差分に混じることがある。
 */
export async function pinChanges(record, options = {}) {
  if (!record?.pin) return null;
  const scan = await scanContext(runtimeSettings(record.policy), { ...options, runtime: true });
  if (contextPin(scan.entries) === record.pin) return { differs: false, paths: [], files: [] };
  // files は画面の「差分を見る」用: 開始時のハッシュ（before）と今のハッシュ（after）、今の更新時刻
  const files = pinnedChanges(record.report?.entries ?? [], scan.entries);
  await Promise.all(files.map(async f => {
    f.modifiedAt = f.after ? (await fs.stat(f.path).catch(() => null))?.mtime?.toISOString() ?? null : null;
  }));
  return { differs: true, paths: files.map(f => f.path).slice(0, 20), files: files.slice(0, 20) };
}

// Only locally authored messages may cross the MCP error boundary.
export class ContextAgentError extends Error {
  code = 'CONTEXT_AGENT_ERROR';
}

export function contextTools(runtime, userPrompt = '') {
  // チャンネルの投稿は <pleiad-channel …>本文</pleiad-channel> の包みで渡る（core/channels/types.mjs）。
  // 包みの開きタグ（属性は `>` を文字参照にしてあるので `[^>]*` で閉じまで取れる）は、行頭の /名前 の手前の境目として空白に置き換える
  const text = String(userPrompt).replace(/<pleiad-channel\b[^>]*>/g, ' ');
  const invoked = new Set(text.match(/\$[\p{L}\p{N}_-]+/gu)?.map(s => s.slice(1)) ?? []);
  // Composer slash mentions can occur anywhere, including multiple manual-only skills.
  for (const match of text.matchAll(/(?:^|[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}（(「『、。，,])\/([\p{L}\p{N}_.:-]+)(?![\p{L}\p{N}_.:\/\\-])/gu)) invoked.add(match[1]);
  const active = runtime.skills.filter(s => !s.metadata?.['disable-model-invocation'] || invoked.has(s.name));
  const locale = runtime.locale;
  const tools = [];
  const req = runtime.docs
    ? docToolRequirements(runtime.agent, runtime.docs, runtime.conditional?.length ?? 0, runtime.instructions?.length ?? 0)
    : { needLoadSkill: runtime.owners.skill === 'ply', needInstructionsForPath: runtime.owners.instruction === 'ply' };
  if (req.needLoadSkill) tools.push({ name: 'load_skill', description: agentT(locale, 'context.tools.load_skill'), inputSchema: properties });
  if (req.needInstructionsForPath) tools.push({ name: 'instructions_for_path', description: agentT(locale, 'context.tools.instructions_for_path'), inputSchema: properties });
  const catalog = active.map(s => agentT(locale, 'context.prompt.skillLine', { name: s.name, description: s.description, id: s.id, dir: path.dirname(s.realPath) })).join('\n');
  // paths 付きの rules は本文を渡さず、どのファイルで読み足すべきかだけを示す
  const scoped = (runtime.conditional ?? []).map(i => agentT(locale, 'context.prompt.scopedLine', { paths: i.paths.join(', '), base: i.pathsBase ?? runtime.policy.cwd }));
  const descendants = req.needInstructionsForPath ? agentT(locale, 'context.prompt.descendants') : '';
  const rules = req.needInstructionsForPath && scoped.length ? agentT(locale, 'context.prompt.scopedRules', { rules: [...new Set(scoped)].join('\n') }) : '';
  const skillList = req.needLoadSkill ? agentT(locale, 'context.prompt.skills', { catalog: catalog || agentT(locale, 'context.prompt.none') }) : '';
  const externalMcp = runtime.servers?.length ? agentT(locale, 'context.prompt.externalMcp') : '';
  // 探索で読めなかったファイル。この回は渡していないことを、エージェントに伝える（黙って欠けると、指示や Skill が無いものとして進めてしまう）
  const unreadable = unreadableNotice(locale, runtime.report?.diagnostics);
  const prompt = [runtime.prompt, descendants, rules, skillList, externalMcp, unreadable].filter(Boolean).join('\n\n');
  // 量を数えるための内訳（右パネルの「指示の量」）。指示ファイルの本文は記録の行（tokens）で数えるので、
  // ここはファイルを包む文（「〈パス〉の指示（適用範囲: …）:」）と案内、Skills の一覧だけ
  const wrappers = (runtime.instructions ?? []).map(i => agentT(locale, 'context.instructionsFrom', { path: i.path, scope: i.appliesTo ?? agentT(locale, 'context.allDirectories'), content: '' }));
  const sections = { guide: [...wrappers, descendants, rules, externalMcp, unreadable].filter(Boolean).join('\n\n'), skills: skillList };
  // 渡し済みの控え。prompt を組み立てた後に触る（プロンプトには影響させない）
  const delivered = runtime.delivered ??= {};
  /** 記録の行を「読み込み済み」にし、頼まれた回数を数える（短い一行で返した分も含む） */
  const mark = id => { const row = runtime.report.entries.find(e => e.id === id); if (row) { row.status = 'loaded'; row.calls = (row.calls ?? 0) + 1; } return row; };
  // partial: この回のプロンプトは一部が欠けている（読めないファイルがあった）。記録としてだけ残す
  // （欠けた回も会話の最初のプロンプトとして固定され、次に読めた分は末尾の知らせで渡る。core/prompt-freeze.mjs）
  return { tools, prompt, sections, externalMcp, partial: Boolean(unreadable), async call(name, args) {
    const full = args?.full === true;
    if (name === 'load_skill') {
      const item = active.find(s => s.id === args?.id);
      if (!item) throw new Error(agentT(locale, 'context.errors.skillUnavailable'));
      const read = await readUnprotected(item.realPath, { maxBytes: 256 * 1024, own: ownPlace(item), dataDir: runtime.scanOptions?.dataDir });
      if (!read) throw new Error(agentT(locale, 'context.errors.skillTooLarge'));
      const body = read.body.toString('utf8');
      // 開始時と本文が違っても止めない。今の本文を渡し、記録のハッシュを渡した内容へ直す（固定しているのは名前と説明だけ）
      const digest = hash(body.replace(/^﻿/, ''));
      const row = mark(item.id);
      if (row) row.hash = digest;
      const before = delivered[item.id];
      delivered[item.id] = digest;
      const dir = path.dirname(item.realPath);
      // 同じ本文を渡し済みなら本文を繰り返さない（会話が長くなるほど同じ Skill が何度も積み上がるため）
      if (before === digest && !full) return textResult(alreadyLine(locale, agentT(locale, 'context.skillLabel', { name: item.name }), agentT(locale, 'context.skillScope', { dir })));
      return textResult(`${before && before !== digest ? agentT(locale, 'context.skillChanged') + '\n' : ''}${agentT(locale, 'context.skillBody', { dir, body })}`);
    }
    if (name === 'instructions_for_path') {
      if (typeof args?.id !== 'string' || !path.isAbsolute(args.id)) throw new ContextAgentError(agentT(locale, 'context.errors.absolutePath'));
      // これから作るファイル（paths 付きの rules はその前に読み足す）も求められるよう、無い部分は在る親の実体パスにつなぐ
      let real = null;
      for (let dir = path.resolve(args.id), rest = []; !real; rest.unshift(path.basename(dir)), dir = path.dirname(dir)) {
        try { real = path.join(await fs.realpath(dir), ...rest); } catch (e) { if (e.code !== 'ENOENT' || path.dirname(dir) === dir) throw e; }
      }
      // 要求側は実体パスにしたので、作業場所も実体で比べる（8.3 短縮名・junction 越しの cwd でも中を拒まない）
      const root = await fs.realpath(runtime.policy.cwd).catch(() => runtime.policy.cwd);
      if (!containsPath(root, real)) throw new ContextAgentError(agentT(locale, 'context.errors.outsideWorkspace'));
      const cwd = (await fs.stat(real).catch(() => null))?.isDirectory() ? real : path.dirname(real);
      const childPolicy = runtime.docs?.instruction
        ? { ...runtime.policy, cwd }
        : { ...runtime.policy, cwd, owners: { ...DEFAULT_OWNERS, instruction: 'ply' } };
      const child = await resolveRuntime(childPolicy, { ...runtime.scanOptions, locale, agent: runtime.agent, devinImportsStopped: Boolean(runtime.devinImportsStopped), forceInstructionCoarse: Boolean(runtime.docs?.instruction?.suppress?.length && !DOC_AGENT_TRAITS[runtime.agent]?.perFileInstructionExclude) });
      // 開始時に渡したものは実体パスでも突き合わせる。子の探索は実体パスの作業場所で解くので、会話の作業場所が
      // 8.3 短縮名・junction 越しだと適用範囲が別の表記になり、id が変わって同じファイルを渡し直してしまう
      const nativeKeep = runtime.docs?.instruction?.nativeKeep ?? [];
      const added = child.instructions.filter(i => !runtime.instructions.some(p => p.id === i.id || pathKey(p.realPath) === pathKey(i.realPath))
        && !nativeKeep.some(k => k.id === i.id || pathKey(k.realPath) === pathKey(i.realPath)));
      // paths 付きの rules は、要求されたパスそのものが glob に当たるものだけ。ユーザーの rules の glob は会話の作業場所から見る
      const rules = child.conditional.filter(i => matchesGlobs(i.paths, i.pathsBase ?? root, real));
      for (const entry of child.report.entries) if (!runtime.report.entries.some(e => e.id === entry.id)) runtime.report.entries.push({ ...entry, status: entry.status === 'supplied' ? 'loaded' : entry.status });
      const wanted = [...added.map(i => ({ item: i, scope: i.appliesTo })),
        ...rules.map(i => ({ item: i, scope: agentT(locale, 'context.rulesScope', { paths: i.paths.join(', '), base: i.pathsBase ?? root }) }))];
      // 1 件ずつ、渡し済みの本文と同じなら短い一行だけ返す（rules の多い場所で同じ本文が何度も積み上がるのを防ぐ）
      const parts = wanted.map(({ item, scope }) => {
        const digest = hash(item.content);
        const before = delivered[item.id];
        delivered[item.id] = digest;
        mark(item.id);
        if (before === digest && !full) return alreadyLine(locale, item.path, scope);
        return `${before && before !== digest ? agentT(locale, 'context.fileChanged') + '\n' : ''}${agentT(locale, 'context.fileBody', { scope, path: item.path, content: item.content })}`;
      });
      // 子の探索で読めなかったファイル（開始時やこの会話で前に伝えたものは除く）も、止めずに伝え、会話の記録に足す
      const told = new Set((runtime.report.diagnostics ?? []).map(d => pathKey(d.path)));
      const fresh = (child.report.diagnostics ?? []).filter(d => !told.has(pathKey(d.path)));
      if (fresh.length) runtime.report.diagnostics = [...(runtime.report.diagnostics ?? []), ...fresh].slice(0, DIAGNOSTICS_KEPT);
      const notice = unreadableNotice(locale, fresh);
      return textResult([parts.join('\n\n') || agentT(locale, 'context.errors.noMore'), notice].filter(Boolean).join('\n\n'));
    }
    throw new Error(agentT(locale, 'context.errors.unknownTool'));
  } };
}

// Convert existing client configuration into transport parameters in memory.
// 設定の誤りは code: 'MCP_CONFIG' で投げる（context-bridge が文言ではなく code で見分けて、理由として画面に出す）
const configError = (message, more = {}) => Object.assign(new Error(message), { code: 'MCP_CONFIG', ...more });
export function mcpTransportConfig(item, cwd, env = inheritedEnv(process.env)) {
  const v = item.definition, source = item.origins[0].source;
  const allowed = ['command','args','env','cwd','url','baseUrl','type','transport','headers','http_headers','env_http_headers','bearer_token_env_var','env_vars','enabled','disabled','startup_timeout_sec','tool_timeout_sec','timeoutMs','enabled_tools','disabled_tools','required','startup_timeout_ms'];
  const unknown = Object.keys(v).filter(k => !allowed.includes(k));
  if (unknown.length) throw configError(t('context.runtime.mcpUnsupported', { name: item.name, keys: unknown.join(', ') }), { unsupported: true });
  const expand = value => typeof value === 'string' ? value.replace(/\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, key, fallback) => {
    if (env[key] !== undefined) return env[key]; if (fallback !== undefined) return fallback; throw configError(t('context.runtime.mcpEnvMissing', { name: item.name, key }));
  }) : value;
  const headers = Object.fromEntries(Object.entries(v.headers ?? v.http_headers ?? {}).map(([k,s]) => [k, expand(s)]));
  for (const [k,e] of Object.entries(v.env_http_headers ?? {})) { if (!env[e]) throw configError(t('context.runtime.mcpEnvMissing', { name: item.name, key: e })); headers[k] = env[e]; }
  if (v.bearer_token_env_var) { if (!env[v.bearer_token_env_var]) throw configError(t('context.runtime.mcpAuthEnvMissing', { name: item.name })); headers.Authorization = `Bearer ${env[v.bearer_token_env_var]}`; }
  const command = expand(v.command), url = expand(v.url ?? v.baseUrl);
  const timeout = v.timeoutMs ?? v.startup_timeout_ms ?? (v.startup_timeout_sec ?? MCP_STARTUP_TIMEOUT_SEC) * 1000;
  if (!Number.isFinite(timeout) || timeout <= 0) throw configError(t('context.runtime.mcpTimeoutInvalid', { name: item.name }));
  const inherited = source === 'codex' ? { ...inheritedEnv(getDefaultEnvironment()), ...Object.fromEntries((v.env_vars ?? []).filter(k => env[k] !== undefined).map(k => [k, env[k]])) } : env;
  if (command) return { type: 'stdio', command, args: (v.args ?? []).map(expand), cwd: v.cwd ? path.resolve(cwd, expand(v.cwd)) : cwd,
    env: { ...inherited, ...Object.fromEntries(Object.entries(v.env ?? {}).map(([k,s]) => [k,expand(s)])) }, timeout: Math.min(MCP_STARTUP_TIMEOUT_SEC * 1000, timeout) };
  if (!url || !/^https?:\/\//.test(url)) throw configError(t('context.runtime.mcpUrlInvalid', { name: item.name }));
  return { type: (v.type ?? v.transport) === 'sse' ? 'sse' : 'http', url, headers, timeout: Math.min(MCP_STARTUP_TIMEOUT_SEC * 1000, timeout) };
}
