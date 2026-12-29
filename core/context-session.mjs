// 会話ごとのコンテキストの操作（会話の右パネル「この会話のコンテキスト」が使う）。
// 記録は store の contextSession（{ policy, pin, report, delivered }。core/server.mjs の runTurn が書く）。
//
// - refresh: 開始後に変わった指示・Skills を、今までのやり取りを引き継いだまま読み込み直す（pin を今の内容で取り直す）
// - diff:    開始時の内容（スナップショット）と今の内容
// - setMcp:  「この会話では外す」。方針（policy.removedMcp）に残し、次のターンから接続しない
// - agentMcp: エージェント任せの MCP。各エージェントの設定に登録されているもの（読むだけ。接続はしない）
// - nativeInstructions: エージェント任せの指示。そのエージェントが読む規則で探し、量を見積もる（読むだけ）
// - findings: 指示の量の面の「気になる所」（重複・無いパス。core/context-findings.mjs。読むだけ）
import { scanContext, mcpImportFile } from './context-scan.mjs';
import { KINDS, pathKey } from './context-settings.mjs';
import { pinChanges, readSnapshot, resolveRuntime } from './context-runtime.mjs';
import { contextFindings } from './context-findings.mjs';
import { readUnprotected } from './protected-path.mjs';
import { t } from './i18n.mjs';
import { AGENTS, agentOf } from './backends/agents.mjs';
import { managedBackendIds } from './backends/host-policy.mjs';

const MAX_TEXT = 256 * 1024;
const NAME = /^[a-zA-Z0-9_.-]{1,128}$/;
/** エージェント任せのとき、そのエージェントが読む指示の探す形式（core/context-scan.mjs の sources） */
// エージェントが自分で読む読み込み元（エージェントの記述の contextSources）
const nativeSources = (agent) => agentOf(agent)?.contextSources ?? null;
/**
 * エージェントの設定に MCP を登録できるエージェントと、その読み込み元（common は MCP を持たない）。
 * クラウドのホストで選べるエージェント（Pleiad Agent）は自分では MCP の設定を読まないので、読み込み元なしで足す
 * （一覧の列と、登録の追加で書くエージェントに入る。core/ops/context.mjs）
 */
const mcpAgents = () => [...Object.entries(AGENTS).map(([id, a]) => [id, (a.contextSources ?? []).filter((s) => s !== 'common')]).filter(([, s]) => s.length),
  ...(managedBackendIds ?? []).map((id) => [id, []])];

/**
 * エージェント任せの指示の探索の正本。そのエージェントが読む規則（エージェントの記述の contextSources）で探し、
 * 行に本文（content）・実体のパス・ハッシュ・量（tokens）を残す。nativeInstructions の見積もりと、
 * 自分では読めない指示ファイルを Pleiad が渡すバックエンドの注入（antigravity のカスタムエージェント。issue #107）が使う
 */
export async function nativeInstructionEntries(cwd, agent, scanOptions = {}) {
  const sources = nativeSources(agent);
  if (!sources) return { cwd, agent, entries: null };
  const scope = { sources, excludePaths: [] };
  const kinds = Object.fromEntries(KINDS.map(k => [k, k === 'instruction' ? scope : null]));
  const scan = await scanContext({ cwd, plan: { user: { roots: [], kinds }, directory: { roots: [], kinds }, mcp: { disabled: [], prefer: {} }, skill: { prefer: {} } } }, scanOptions);
  const seen = new Set(), entries = [];
  for (const e of scan.entries) {
    if (e.kind !== 'instruction' || e.status !== 'candidate' || typeof e.content !== 'string') continue;
    // 作業場所が home だと、同じファイルがユーザーと作業場所の両方で見つかる（core/context-runtime.mjs の resolveRuntime と同じまとめ方）
    const key = `${pathKey(e.realPath ?? e.path)}:${e.appliesTo ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ id: e.id, name: e.name, path: e.path, scope: e.scope, appliesTo: e.appliesTo, tokens: e.tokens, hash: e.hash, content: e.content, realPath: e.realPath });
  }
  return { cwd: scan.cwd, agent, entries, diagnostics: scan.diagnostics, limited: scan.limited };
}

// devinImportsStopped(cwd, agent): その場所のそのエージェントのターンで、Pleiad が Hook を渡すため取り込みが止まるか（Devin だけ。core/hooks-agents.mjs の importsStoppedFor）
export function createContextSession({ store, snapshots, plyServers = async () => null, liveRecord = () => null, isRunning = () => false, scanOptions = {}, devinImportsStopped = async () => false }) {
  async function saved(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) throw new Error(t('context.session.sessionRequired'));
    const record = await store.getContextSession(sessionId);
    if (!record?.report) throw new Error(t('context.session.noRecord'));
    return record;
  }

  // 記録の「読む → 変える → 書く」は会話ごとに 1 本の列に並べる。読むたびに別の写しが返るので、重ねると後の書き込みが
  // 先の変更（「この会話では外す」）を消す。前の処理が失敗しても次は動く
  const chains = new Map();
  function serial(sessionId, work) {
    const next = (chains.get(sessionId) ?? Promise.resolve()).then(work);
    const tail = next.catch(() => {});
    chains.set(sessionId, tail);
    tail.then(() => { if (chains.get(sessionId) === tail) chains.delete(sessionId); });
    return next;
  }

  /** 指示・Skills を読み込み直す。返答中は受け付けない（ターンの終わりに古い記録で上書きされるため） */
  const refresh = (sessionId) => serial(sessionId, () => reload(sessionId));
  async function reload(sessionId) {
    const record = await saved(sessionId);
    if (!record.pin) throw new Error(t('context.session.notManaged'));
    if (isRunning(sessionId)) throw new Error(t('context.session.busy'));
    const devin = await devinImportsStopped(record.policy?.cwd, record.policy?.agent);
    const runtime = await resolveRuntime(record.policy, { ...scanOptions, plyServers: await plyServers(), snapshots, devinImportsStopped: devin });
    // MCP は次のターンでつなぎ直す。それまでは直前のターンの様子（接続中・要ログイン・失敗と回数）を残す
    const before = new Map((record.report?.entries ?? []).filter(e => e.kind === 'mcp').map(e => [e.id, e]));
    for (const row of runtime.report.entries) {
      const was = before.get(row.id);
      if (row.kind !== 'mcp' || row.status !== 'pending' || !was || !['connected', 'needs-auth', 'failed', 'standby'].includes(was.status)) continue;
      for (const k of ['status', 'reason', 'reasonCode', 'tools', 'calls', 'capabilities']) if (was[k] !== undefined) row[k] = was[k];
    }
    // 渡し済みの控え（delivered）は引き継がない。読み込み直した後は instructions_for_path / load_skill が本文をもう一度渡す
    // Pleiad が入れた指示（added）は指示ファイルの読み込み直しと関係が無いので、直前のターンの記録のまま残す
    const next = { policy: { ...record.policy, refreshedAt: new Date().toISOString() }, pin: runtime.pin, report: runtime.report, ...(record.added ? { added: record.added } : {}),
      // 会話の最初に渡した共通の指示の固定（core/prompt-freeze.mjs）。読み込み直した分は、次のターンの末尾の知らせで渡る
      ...(record.frozen ? { frozen: record.frozen } : {}) };
    await store.setSessionData(sessionId, 'contextSession', next);
    return next;
  }

  /** 開始時と今の中身。開始時の中身が残っていないもの（この版より前に始めた会話）は before が null で beforeMissing */
  async function diff(sessionId) {
    const record = await saved(sessionId);
    const changed = await pinChanges(record, scanOptions);
    if (!changed?.differs) return { files: [] };
    const files = await Promise.all(changed.files.map(async f => {
      const before = f.before ? await readSnapshot(snapshots, f.before) : null;
      let after = null;
      if (f.after) {
        const read = await readUnprotected(f.path, { maxBytes: MAX_TEXT, own: f.own === true, dataDir: scanOptions.dataDir }).catch(() => null);
        after = read ? read.body.toString('utf8').replace(/^﻿/, '') : null;
      }
      return { path: f.path, name: f.name, kind: f.kind, modifiedAt: f.modifiedAt ?? null, before, after, beforeMissing: Boolean(f.before) && before === null, removed: !f.after };
    }));
    return { files };
  }

  /**
   * 「この会話では外す」（removed: true）/ 戻す（false）。走っているターンがあればその記録も同じに直す
   * （ターンの終わりに記録を書き戻すので、片方だけ直すと戻ってしまう）
   */
  async function setMcp(sessionId, name, removed) {
    if (typeof name !== 'string' || !NAME.test(name)) throw new Error(t('context.session.invalidMcpName'));
    // 走っているターンの記録は 1 つの物をそのまま直すので、列を待たせない
    const live = liveRecord(sessionId);
    if (live) return applyMcp(sessionId, live, name, removed);
    // 列を待つ間にターンが走り始めたら、そのターンの記録を直す
    return serial(sessionId, async () => applyMcp(sessionId, liveRecord(sessionId) ?? await saved(sessionId), name, removed));
  }
  async function applyMcp(sessionId, record, name, removed) {
    markMcp(record, name, removed);
    await store.setSessionData(sessionId, 'contextSession', record);
    return record;
  }
  function markMcp(record, name, removed) {
    const list = new Set(record.policy?.removedMcp ?? []);
    if (removed) list.add(name); else list.delete(name);
    record.policy = { ...record.policy, removedMcp: [...list].sort() };
    for (const row of record.report?.entries ?? []) {
      if (row.kind !== 'mcp' || row.name !== name) continue;
      if (removed && row.status !== 'shadowed' && row.status !== 'excluded' && row.status !== 'disabled') { row.status = 'removed'; row.reason = t('context.removedHere'); row.tools = 0; }
      else if (!removed && row.status === 'removed') { row.status = 'pending'; row.reason = t('context.session.reconnectNext'); }
    }
  }

  /**
   * 準備を終えたターンを走っているターンとして登録する。record は準備の初めに読んだ記録から作るので、そのあと登録までに
   * 変わった「この会話では外す」は、保存してある記録を読み直して写す（写さないと、ターンの書き戻しで消える）。
   * 列の中で読み直してから await を挟まず register を呼ぶので、並んでいる setMcp は読み直す前か、登録の後（走っている記録を直す）になる
   */
  function startTurn(sessionId, record, register) {
    if (!sessionId) return register(); // 新しい会話には保存してある記録が無い
    return serial(sessionId, async () => {
      const policy = (await store.getContextSession(sessionId))?.policy;
      if (policy) {
        const now = policy.removedMcp ?? [], had = record.policy?.removedMcp ?? [];
        for (const name of now.filter(n => !had.includes(n))) markMcp(record, name, true);
        for (const name of had.filter(n => !now.includes(n))) markMcp(record, name, false);
      }
      register();
    });
  }

  /**
   * 各エージェントの設定に登録されている外部 MCP（Claude・Codex）。担当がエージェントのときに見比べる用。
   * 探索の設定（探す形式・除外）には従わず、登録されているものをそのまま並べる。接続・起動はしない
   */
  async function agentMcp(cwd) {
    const owners = mcpAgents();
    const scope = { sources: [...new Set(owners.flatMap(([, s]) => s))], excludePaths: [] };
    const kinds = Object.fromEntries(KINDS.map(k => [k, k === 'mcp' ? scope : null]));
    const scan = await scanContext({ cwd, plan: { user: { roots: [], kinds }, directory: { roots: [], kinds }, mcp: { disabled: [], prefer: {} }, skill: { prefer: {} } } }, scanOptions);
    const agents = Object.fromEntries(owners.map(([id]) => [id, []]));
    // 自分の設定の定義か（読み込み元がそのエージェント自身で、ほかの道具から取り込むファイルではない）。取り込みが止まる場所の鍵に使う
    const ownIn = (e, id) => e.status !== 'disabled' && e.origins.some(o => o.source === id && !mcpImportFile(o.path));
    for (const e of scan.entries) {
      if (e.kind !== 'mcp') continue;
      for (const source of new Set(e.origins.map(o => o.source))) for (const [id, sources] of owners) {
        if (!sources.includes(source)) continue;
        // 同じ名前は最初の定義を出し、scopes に有効な定義のある範囲を集める（作業場所にもある名前を止められないエージェントの鍵）
        const seen = agents[id].find(s => s.name === e.name);
        if (seen) { if (e.status !== 'disabled' && !seen.scopes.includes(e.scope)) seen.scopes.push(e.scope); seen.own ||= ownIn(e, id); continue; }
        agents[id].push({ name: e.name, transport: e.transport, endpoint: e.endpoint ?? null, command: e.command ?? null, path: e.path, scope: e.scope,
          scopes: e.status === 'disabled' ? [] : [e.scope], disabled: e.status === 'disabled', own: ownIn(e, id) });
      }
    }
    // その場所で取り込みが止まるエージェント（Devin が Pleiad から Hook を受け取る場所）: 取り込んだだけの定義は届かない（importStopped。表示の鍵だけで、実行時は変えない）
    for (const [id, list] of Object.entries(agents)) {
      const stopped = list.some(s => !s.own) && await devinImportsStopped(cwd, id).catch(() => false);
      for (const s of list) { if (stopped && !s.own && !s.disabled) s.importStopped = true; delete s.own; }
    }
    return { cwd: scan.cwd, agents, diagnostics: scan.diagnostics };
  }

  /**
   * エージェント任せの指示の見積もり（右パネルの「指示の量」の「推定」）。Pleiad は中身を渡していないので、
   * そのエージェントが読む規則（Claude は CLAUDE.md・rules、Codex は AGENTS.md）で探した結果を数える。
   * 探索の設定（探す形式・除外・足した場所）には従わない。paths 付きの rules（開始時には読まれない）と、override に隠れたものは数えない。
   * 規則を知らないエージェント（antigravity など）は entries: null
   */
  async function nativeInstructions(cwd, agent) {
    const found = await nativeScan(cwd, agent);
    return { ...found, entries: found.entries?.map(({ content, realPath, ...e }) => e) ?? null };
  }
  /** nativeInstructions の探索。行に本文（content）と実体のパスを残す（気になる所が使う） */
  const nativeScan = (cwd, agent) => nativeInstructionEntries(cwd, agent, scanOptions);

  /**
   * 指示の量の面の「気になる所」（「② 気になる所を知らせる」）。数えている指示ファイルと同じものを対象にする:
   * Pleiad がそろえる会話は記録の行のうち渡したもの（supplied。今のファイルを読む）、エージェント任せの会話は nativeInstructions と同じ探索。
   * 規則を知らないエージェントは null。保存しない
   */
  async function findings(sessionId, cwd, agent) {
    const record = await saved(sessionId);
    const report = record.report;
    const docTouched = Boolean(record.policy?.docSourceState?.instruction?.touched);
    const managed = report.status !== 'native' && ((record.policy?.owners ?? report.owners ?? {}).instruction === 'ply' || docTouched);
    const where = managed ? report.cwd ?? cwd : cwd;
    const rows = managed
      ? report.entries.filter(e => e.kind === 'instruction' && (e.status === 'supplied' || (docTouched && e.status === 'native')))
      : (await nativeScan(where, agent)).entries;
    if (!rows) return null;
    return contextFindings(rows, { cwd: where });
  }

  return { refresh, diff, setMcp, startTurn, agentMcp, nativeInstructions, findings };
}
