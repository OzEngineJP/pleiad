// 設定の画面が読む値のうち、保存してあるファイルから組み立てるもの。
// 起きているホスト（core/server.mjs の opsContext・opsMcp と WS の prefs）と、止まったホストの読み手
// （core/stopped-read/settings.mjs）が同じ組み立てを使う。止まっていても同じ形の答えになるように、ここには
// ファイルを読むことだけを置き、書き込み・通信・エージェントの起動は置かない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { containsPath, pathKey, resolveConfig, scanDirectory, ROOT_KINDS } from './context-settings.mjs';
import { DOC_KINDS, WORKSPACE_SUMMARY_KEY, pathIsGone } from './context-agents.mjs';
import { buildDocMatrix, docScanPlan } from './context-doc-matrix.mjs';
import { scanContext } from './context-scan.mjs';
import { PLUGIN_SOURCES_PINNED } from './prefs-migrations.mjs';
import { OpError } from './ops/registry.mjs';
import { t } from './i18n.mjs';
import { backendAllowed } from './backends/host-policy.mjs';

// 前の版にあって無くした設定（linkOpen は内蔵ブラウザーと一緒に無くした）。読むときは見せず、次に setPref で書くときに落とす
export const RETIRED_PREFS = Object.freeze(['linkOpen']);

/** 画面の prefs（WS の prefs コマンド）の答え。prefs は呼び手が自由に書き換えてよい写し */
export function prefsForScreen(prefs, { hasBackend, compaction }) {
  // 既定のエージェントが無くなっていたら（対応を終えた・無効にした）載せない。web は有効なものへ落とす
  if (prefs.backend && !hasBackend(prefs.backend)) delete prefs.backend;
  prefs.autoCompaction = compaction;
  // 初回接続の前でも作業場所を照合できるよう、ready と同じホームを画面用の写しだけに付ける。
  prefs.homeDir = os.homedir();
  return prefs;
}

function serializeDocRow(row) {
  const compactCopy = (c) => ({
    id: c.id, name: c.name, path: c.path, realPath: c.realPath ?? c.path, scope: c.scope,
    appliesTo: c.appliesTo ?? null, root: c.root ?? null, status: c.status, shadowedBy: c.shadowedBy ?? null,
    tokens: c.tokens ?? null, bytes: c.bytes ?? null, description: c.description ?? null,
    paths: c.paths ?? null, rule: c.rule ?? null, references: c.references ?? null,
    extensions: c.extensions ?? null, origins: c.origins ?? [],
  });
  const c = row.chosen;
  return {
    key: row.key, kind: row.kind, id: row.id, name: row.name, path: row.path, realPath: row.realPath,
    scope: row.scope, appliesTo: row.appliesTo, root: c.root ?? null, tokens: c.tokens ?? null,
    bytes: c.bytes ?? null, description: c.description ?? null, paths: c.paths ?? null,
    isRule: Boolean(c.rule), references: c.references ?? null, extensions: c.extensions ?? null,
    status: c.status, conditional: row.conditional, content: c.content ?? '',
    origins: row.origins, duplicates: row.duplicates.map(compactCopy),
    rule: row.rule, cells: row.cells, rowLocked: row.rowLocked, rowMixed: row.rowMixed,
    rowSwitchOn: row.rowSwitchOn, anyOn: row.anyOn,
    // 行のスイッチの押す向きと戻し先。画面は rowNextOn を setDocRow の on に送る
    rowFixed: row.rowFixed, rowChangeableOn: row.rowChangeableOn, rowNextOn: row.rowNextOn, rowRestore: row.rowRestore,
  };
}

/** 行の見かけ（エージェントごとのマスの状態と選んだ写し）。同じなら「受け継ぐ値どおり」 */
export const docRowSig = (agents, row) => row ? `${agents.map((a) => row.cells[a]?.mode ?? '-').join(',')}|${row.chosen?.path ?? ''}` : null;

/** 場所の段（表と旧い設定の両方の、cwd を含む保存済みの場所）。浅い順 */
function docChainOf(rawConfig, docAgents, cwdKey) {
  if (!cwdKey) return [];
  return [...new Set([...Object.keys(docAgents.places ?? {}), ...Object.keys(rawConfig.places ?? {})])]
    .filter((p) => containsPath(p, cwdKey)).sort((a, b) => a.length - b.length);
}

/** 段 keep だけを残した設定（cwd を含むほかの場所を外す）。全体だけなら keep は [] */
function docConfigsUpTo(rawConfig, docAgents, chain, keep) {
  const legacy = structuredClone(rawConfig), agents = structuredClone(docAgents);
  for (const p of chain) {
    if (keep.includes(p)) continue;
    if (legacy.places) delete legacy.places[p];
    if (agents.places) delete agents.places[p];
  }
  return { legacy, agents };
}

/**
 * 指示・Skills の行ごとの出どころ。全体 → 上の場所 → この場所と段を重ねて表を作り、行の見かけが変わった最後の段を出どころにする。
 *   here:  この場所で変えた（この場所の段で見かけが変わった）行の key
 *   from:  上の保存済みの場所で変えた行の key → その場所のパス（全体からの受け継ぎは載せない）
 *   changes: この場所で変えた行の数（まとめの行も 1 つに数える）
 * 保存の中身（触ったときに写した基準）は変更の数に使わない。写しは受け継ぐ値と同じことが多い
 */
function docRowMarks({ kind, entries, rawConfig, docAgents, matrixCwd, home, devinImportsStopped }) {
  const pk = matrixCwd ? pathKey(matrixCwd) : null;
  const chain = docChainOf(rawConfig, docAgents, pk);
  const empty = { here: new Set(), from: new Map(), changes: 0 };
  if (!chain.length) return empty;
  const pathOf = (p) => rawConfig.places?.[p]?.path ?? docAgents.places?.[p]?.path ?? p;
  const build = (keep) => {
    const { legacy, agents } = docConfigsUpTo(rawConfig, docAgents, chain, keep);
    return buildDocMatrix({ kind, entries, legacyConfig: legacy, docAgentsConfig: agents, cwd: matrixCwd, home, devinImportsStopped });
  };
  const levels = [build([])];
  for (let i = 0; i < chain.length; i++) levels.push(build(chain.slice(0, i + 1)));
  const agents = levels.at(-1).agents;
  const sigAt = (m, key) => docRowSig(agents, key === WORKSPACE_SUMMARY_KEY ? m.summaryRow : m.byKey.get(key));
  const keys = [WORKSPACE_SUMMARY_KEY, ...levels.at(-1).rows.map((r) => r.key)];
  const here = new Set(), from = new Map();
  for (const key of keys) {
    for (let i = levels.length - 1; i >= 1; i--) {
      if (sigAt(levels[i], key) === sigAt(levels[i - 1], key)) continue;
      if (chain[i - 1] === pk) here.add(key); else from.set(key, pathOf(chain[i - 1]));
      break;
    }
  }
  return { here, from, changes: here.size };
}

/**
 * この PC（全体）の段で、Pleiad の表が既定から変えた行の key。既定は表（context-agents.json の defaults[kind]）が無いときの動き
 * （旧い設定か、エージェントそれぞれの設定）。表は初めて触ったときに全部の行の基準を写すので、保存の有無ではなく行の見かけで比べる
 */
function docDefaultChanges({ kind, entries, rawConfig, docAgents, home, devinImportsStopped, matrix }) {
  if (!docAgents.defaults?.[kind]) return new Set();
  const without = structuredClone(docAgents);
  delete without.defaults[kind];
  const base = buildDocMatrix({ kind, entries, legacyConfig: rawConfig, docAgentsConfig: without, cwd: null, home, devinImportsStopped });
  const rowOf = (m, key) => (key === WORKSPACE_SUMMARY_KEY ? m.summaryRow : m.byKey.get(key));
  const changed = new Set();
  for (const key of [WORKSPACE_SUMMARY_KEY, ...matrix.rows.map((r) => r.key)]) {
    if (docRowSig(matrix.agents, rowOf(matrix, key)) !== docRowSig(matrix.agents, rowOf(base, key))) changed.add(key);
  }
  return changed;
}

/**
 * 設定 › プラグインの読み出し（全体の形・指示と Skills の表・場所の一覧）。
 * scanOptions.home を渡さなければ OS のホームを探す。fallbackDir は home が無いときに探す場所。
 * pathHidden(path) が真の場所は、この読み手からは中が見えない（止まったホストの読み手の /workspace など）ので、
 * 見つからないとは言わず、行の数は保存してある分を数える。
 */
export function createContextReads({ contextSettings, contextAgents, hooksAgents, plyServers, scanOptions = {}, fallbackDir, getPrefs,
  pathHidden = () => false }) {
  async function docScanContext({ kind, cwd, place }) {
    const isDefault = place === null || place === 'default' || (!place && !cwd);
    const defaultDir = scanOptions.home
      ? await fs.access(scanOptions.home).then(() => scanOptions.home, () => fallbackDir)
      : os.homedir();
    // 見つからなくなった場所: ユーザーの範囲だけを探し、その場所の保存した設定を重ねて見せる（読むだけ。書く操作は scanDirectory で断る）
    let scanDir = defaultDir, gone = null;
    if (!isDefault) {
      const want = place ?? cwd;
      try { scanDir = await scanDirectory(want); }
      catch (e) {
        if (!(await pathIsGone(want).catch(() => false))) throw e;
        gone = path.resolve(want);
      }
    }
    const scopes = isDefault || gone ? ['user'] : ['user', 'directory'];
    const effective = gone
      ? { cwd: gone, ...resolveConfig(await contextSettings.read(), pathKey(gone)) }
      : await contextSettings.get(scanDir, isDefault ? { level: 'default' } : {});
    const scanPlan = docScanPlan(effective.plan, kind);
    const [scan, rawConfig, docAgents] = await Promise.all([
      scanContext({ cwd: scanDir, plan: scanPlan }, { ...scanOptions, plyServers: await plyServers(), scopes }),
      contextSettings.read(),
      contextAgents.read(),
    ]);
    const matrixCwd = isDefault ? null : gone ?? scanDir;
    // その場所の Devin のターンで、Pleiad が Hook を渡すため Devin の取り込みが止まるか（指示・Skills の表の Devin のマスを事実に合わせる。段 2 のレビュー S2）
    const devinImportsStopped = await hooksAgents.devinImportsStopped(matrixCwd);
    return { scan, rawConfig, docAgents, scanDir, isDefault, matrixCwd, devinImportsStopped };
  }

  async function view(cwd) {
    const [v, docAgents] = await Promise.all([contextSettings.view(cwd), contextAgents.read()]);
    const attach = (p, key) => {
      const entry = key ? docAgents.places[pathKey(key)] : docAgents.defaults;
      if (!entry) return p;
      const kinds = { ...p.kinds };
      let extra = 0;
      for (const k of DOC_KINDS) {
        if (!entry[k]) continue;
        kinds[k] = { ...kinds[k], docOverride: true };
        if (key && !kinds[k].override) { kinds[k].override = true; extra++; }
      }
      return key ? { ...p, kinds, overrides: (p.overrides ?? 0) + extra } : { ...p, kinds };
    };
    // 今までの利用者の読み込み元を書き残したか（設定 › プラグインが、外せる読み込み元の一覧と案内を出すかの印）
    const pluginSourcesPinned = ((await getPrefs()).migrations ?? []).includes(PLUGIN_SOURCES_PINNED);
    return { ...v, pluginSourcesPinned, defaults: attach(v.defaults, null), places: v.places.map((p) => attach(p, p.path)) };
  }

  async function docMatrix({ kind, cwd, place } = {}) {
    if (!DOC_KINDS.includes(kind)) throw new OpError('INVALID', t('context.settings.unknownKind'));
    const { scan, rawConfig, docAgents, matrixCwd, devinImportsStopped } = await docScanContext({ kind, cwd, place });
    const matrix = buildDocMatrix({ kind, entries: scan.entries, legacyConfig: rawConfig, docAgentsConfig: docAgents, cwd: matrixCwd, home: scan.home, devinImportsStopped });
    // inheritedOn: この場所の上書き（表と旧い設定の両方）が無かったときの行のスイッチ。右パネルの「全体の設定で外しています」と
    // 「この場所で外しています」を行ごとに分ける（レビュー S8）。この場所に何も無ければ今の値と同じ
    const pk = matrixCwd ? pathKey(matrixCwd) : null;
    let inherited = null;
    if (pk && (docAgents.places?.[pk]?.[kind] || rawConfig.places?.[pk]?.kinds?.[kind])) {
      const agentsBase = structuredClone(docAgents), legacyBase = structuredClone(rawConfig);
      if (agentsBase.places?.[pk]) delete agentsBase.places[pk][kind];
      if (legacyBase.places?.[pk]?.kinds) delete legacyBase.places[pk].kinds[kind];
      const base = buildDocMatrix({ kind, entries: scan.entries, legacyConfig: legacyBase, docAgentsConfig: agentsBase, cwd: matrixCwd, home: scan.home, devinImportsStopped });
      inherited = new Map(base.rows.map((r) => [r.key, r.rowSwitchOn]));
    }
    // 行の出どころ。場所: この場所で変えた（here）・上の場所の設定（from）。全体: 別の設定にした保存済みの場所（elsewhere）
    const marks = docRowMarks({ kind, entries: scan.entries, rawConfig, docAgents, matrixCwd, home: scan.home, devinImportsStopped });
    const elsewhere = new Map();
    if (!pk) {
      const places = [...new Set([...Object.keys(docAgents.places ?? {}), ...Object.keys(rawConfig.places ?? {})])];
      for (const p of places) {
        const at = rawConfig.places?.[p]?.path ?? docAgents.places?.[p]?.path ?? p;
        // ユーザーの物は場所に関わらず同じ写しなので、全体の探索の結果のまま、その場所の段を重ねて比べる
        const m = buildDocMatrix({ kind, entries: scan.entries, legacyConfig: rawConfig, docAgentsConfig: docAgents, cwd: at, home: scan.home, devinImportsStopped });
        for (const r of matrix.rows) {
          if (docRowSig(matrix.agents, m.byKey.get(r.key)) === docRowSig(matrix.agents, r)) continue;
          if (!elsewhere.has(r.key)) elsewhere.set(r.key, []);
          elsewhere.get(r.key).push(at);
        }
      }
    }
    // この PC の段では、既定（表が無いときの動き）から変えた行を「ここで変えた」にする（↺ で既定に戻せる行）。変えた数（changes）には足さない
    const here = pk ? marks.here : docDefaultChanges({ kind, entries: scan.entries, rawConfig, docAgents, home: scan.home, devinImportsStopped, matrix });
    const markOf = (key) => ({ changedHere: here.has(key), ruleFrom: marks.from.get(key) ?? null, elsewhere: elsewhere.get(key) ?? [] });
    return {
      kind, cwd: scan.cwd, home: scan.home, root: scan.root,
      touched: matrix.touched, agentsPlace: matrix.agentsPlace, legacyPlace: matrix.legacyPlace,
      legacyOwner: matrix.legacyOwner, prefer: matrix.legacyRule?.prefer ?? {},
      agents: matrix.agents, labels: matrix.labels, summaryRow: { ...matrix.summaryRow, ...markOf(WORKSPACE_SUMMARY_KEY) },
      changes: marks.changes,
      rows: matrix.rows.map((r) => ({ ...serializeDocRow(r), inheritedOn: inherited?.has(r.key) ? inherited.get(r.key) : r.rowSwitchOn, ...markOf(r.key) })),
      searched: scan.searched, skipped: scan.skipped, diagnostics: scan.diagnostics, limited: scan.limited,
    };
  }

  /**
   * 設定 › プラグインの場所の一覧。保存した場所（設定・表・Hooks のどれかを持つ）ごとに、見つかるか・上の場所・変えた数。
   *   changes: { settings（外部 MCP と種類の設定）, roots（足した・使わないスキャン場所）, instruction, skill, hooks, total }
   * 指示・Skills の数は、その場所を探して行の見かけで数える（見つからない場所は保存の数）
   */
  async function scopes() {
    const [v, docAgents, rawConfig, hooksM] = await Promise.all([
      contextSettings.view(null), contextAgents.read(), contextSettings.read(),
      hooksAgents.matrix({ cwd: null, trust: false }).catch(() => null),
    ]);
    const byKey = new Map();
    const at = (key, p) => { if (!byKey.has(key)) byKey.set(key, { id: key, path: p }); return byKey.get(key); };
    for (const p of v.places) if (p.saved) at(pathKey(p.path), p.path).level = p;
    for (const [k, e] of Object.entries(docAgents.places ?? {})) at(k, rawConfig.places?.[k]?.path ?? e.path ?? k).doc = true;
    for (const h of hooksM?.places ?? []) at(pathKey(h.path), h.path).hooks = h.changes ?? 0;
    const keys = [...byKey.keys()];
    const list = [];
    for (const key of keys) {
      const e = byKey.get(key);
      const hidden = pathHidden(e.path);
      const missing = hidden ? false : await pathIsGone(e.path).catch(() => false);
      const lv = e.level;
      const roots = lv ? ROOT_KINDS.reduce((n, k) => n + (lv.roots?.[k]?.changes ?? 0), 0) : 0;
      const settings = lv ? Object.values(lv.kinds ?? {}).reduce((n, k) => n + (k.changes ?? 0), 0) : 0;
      const docs = {};
      for (const kind of DOC_KINDS) {
        if (!docAgents.places?.[key]?.[kind]) { docs[kind] = 0; continue; }
        if (missing || hidden) { docs[kind] = Object.keys(docAgents.places[key][kind].agents ?? {}).length; continue; }
        try {
          const { scan, matrixCwd, devinImportsStopped } = await docScanContext({ kind, cwd: e.path, place: e.path });
          docs[kind] = docRowMarks({ kind, entries: scan.entries, rawConfig, docAgents, matrixCwd, home: scan.home, devinImportsStopped }).changes;
        } catch { docs[kind] = Object.keys(docAgents.places[key][kind].agents ?? {}).length; }
      }
      // 同じ数を 2 度数えない: 指示・Skills の種類の設定の数は表の数に含める（旧い設定の差分は Skills の選んだ写しだけ）
      const changes = { settings, roots, instruction: docs.instruction, skill: docs.skill, hooks: e.hooks ?? 0 };
      changes.total = changes.settings + changes.roots + changes.instruction + changes.skill + changes.hooks;
      const parent = keys.filter((k) => k !== key && containsPath(k, key)).sort((a, b) => b.length - a.length)[0] ?? null;
      list.push({ id: key, path: e.path, missing, changes, parent: parent ? { id: parent, path: byKey.get(parent).path } : null });
    }
    list.sort((a, b) => (a.missing - b.missing) || a.path.localeCompare(b.path));
    return { places: list };
  }

  return { docScanContext, view, docMatrix, scopes };
}

/**
 * エージェントの設定ファイルにある Hooks（hooks.scan）。コマンドは実行しない。
 * targets は Pleiad がそろえられるエージェントの id、label はその表示名、codexTrust は Codex の行に信頼の状態を重ねる（無ければそのまま）
 */
export async function hooksScan({ hooksConfig, targets, label, codexTrust = (report) => report }, { cwd: dir, scope, trust } = {}) {
  const cwd = dir ? await scanDirectory(dir) : null;
  const report = await hooksConfig.scan({ cwd, scopes: cwd && scope !== 'user' ? ['user', 'directory'] : ['user'] });
  const unifyTargets = targets.map(id => ({ id, label: label(id) }));
  return { ...await codexTrust(report, cwd ?? os.homedir(), { trust: trust === true }), unifyTargets };
}

/** 互換の接続先の一覧（endpoints.list）。このホストで使えるエージェントの分だけ */
export async function endpointsList(compatEndpoints, agent) {
  const data = await compatEndpoints.list(agent);
  return {
    ...data,
    endpoints: data.endpoints.filter(e => backendAllowed(e.agent)),
    defaults: Object.fromEntries(Object.entries(data.defaults).filter(([id]) => backendAllowed(id))),
  };
}

/** 外部 MCP の一覧（mcp.list）。mcpOAuth の状態は保存してある資格情報から読む */
export async function mcpRegistryList({ plyMcp, mcpOAuth, mcpSecrets }) {
  const data = await plyMcp.list();
  const servers = await Promise.all(data.servers.map(async s => ({ ...s, authStatus: s.auth === 'oauth' ? await mcpOAuth.status(s.name, await plyMcp.registration(s.name)) : null })));
  return { ...data, servers, storage: await mcpSecrets.status(), settings: await plyMcp.settings() };
}

/** 外部 MCP の認証の状態（mcp.authStatus） */
export async function mcpRegistryAuthStatus({ plyMcp, mcpOAuth, mcpSecrets }, name) {
  const names = name ? [name] : (await plyMcp.list()).servers.map(s => s.name);
  const rows = await Promise.all(names.map(async n => mcpOAuth.status(n, await plyMcp.registration(n))));
  return { servers: rows, storage: await mcpSecrets.status() };
}
