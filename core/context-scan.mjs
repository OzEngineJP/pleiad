// Inventory, not a reimplementation of either agent's effective prompt.
// No config writes, MCP launches, shell expansion, or skill execution.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { stringify as tomlText } from 'smol-toml';
import { parseToml as toml } from './toml.mjs';
import { parse as yaml } from 'yaml';
import { KINDS, SOURCES, containsPath, globRegExp, pathKey, scanPlan } from './context-settings.mjs';
import { t } from './i18n.mjs';
import { dataDirFromEnv } from './paths.cjs';
import { estimateTokens } from '../web/token-estimate.mjs';
import { findLegacyPleiadRefs } from './legacy-names.mjs';
import { agentOf } from './backends/agents.mjs';
import { isProtectedPath, openUnprotected, ownPlace, PROTECTED_PATH } from './protected-path.mjs';
// 探索元の名前がそのエージェントのものか（id の直書きを増やさずに、記述の module で見分ける）
const isCopilotSource = (source) => agentOf(source)?.module === './copilot.mjs';

const digest = s => crypto.createHash('sha256').update(s).digest('hex');
const record = v => v && typeof v === 'object' && !Array.isArray(v);
// 読む量の上限（気になる所の計算も同じ上限で読む: core/context-findings.mjs）
export const MAX_FILE = 256 * 1024, MAX_TOTAL = 4 * 1024 * 1024, MAX_ENTRIES = 1000;
// 入力欄の「/」の候補で SKILL.md を並べて読む数。読むのに時間がかかる場所で測り（15 件・1 本 14.6 秒 → 2 本 7.4 秒 → 4 本 4.0 秒 → 8 本 4.0 秒）、増やしても速くならない 4 にした
const SKILL_READ_PARALLEL = 4;
// `~/.claude.json` だけの上限。Claude Code が履歴・機能フラグのキャッシュを溜めて 256 KB を超える（2026-11-19 に 267 KB で全会話の送信が止まった）。
// ここから使うのは MCP の登録だけで、全文は外へ出さない（renderServers）ので、合計の枠（MAX_TOTAL）にも数えない
export const MAX_CLAUDE_JSON = 16 * 1024 * 1024;
// 値を伏せるキー。キー名は残す（何が要るかは見えたほうがよい）
const SECRET_KEYS = new Set(['env', 'headers']), MASK = '••••';
// クエリ文字列に鍵を置く登録（?key=… / ?token=…）があるので、? 以降は伏せる。接続先そのものは残す
const URL_KEYS = new Set(['url', 'baseUrl']);
// 先頭の YAML frontmatter（Skill・Claude の rules）。中身が空の `---\n---` も frontmatter とみなす
export const FRONTMATTER = /^---\r?\n(?:([^]*?)\r?\n)?---(?:\r?\n|$)/;
/** 渡す指示の本文。@参照の行（参照先は探索で別の行になっている）と、rules の frontmatter（paths は範囲として別に示す）を除く */
export const instructionBody = item => (item.rule ? item.content.replace(FRONTMATTER, '') : item.content).split(/\r?\n/).filter(l => !/^\s*@(?:"[^"]+"|\S+)\s*$/.test(l)).join('\n');
/** rules の `paths`。配列か文字列（`,` 区切り。`{a,b}` の中の `,` では切らない）。解釈できなければ null */
function globList(value) {
  const items = typeof value === 'string' ? value.split(/,(?![^{]*\})/) : Array.isArray(value) && value.every(v => typeof v === 'string') ? value : null;
  const globs = items?.map(g => g.trim()).filter(Boolean);
  if (!globs?.length) return null;
  try { globs.forEach(globRegExp); } catch { return null; }
  return globs;
}
const maskQuery = value => typeof value === 'string' ? value.replace(/\?[^]*$/, `?${MASK}`) : value;
/** 画面に出す接続先。ホストとパスだけ（ユーザー名・パスワード・クエリ・フラグメントは落とす） */
export function endpointOf(value) {
  if (typeof value !== 'string') return undefined;
  try { const u = new URL(value); return `${u.host}${u.pathname === '/' ? '' : u.pathname}`; } catch { return undefined; }
}
/** MCP 1 件の定義から、画面に出してよい形を作る */
function safeDefinition(value) {
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEYS.has(key) && record(item)) out[key] = Object.fromEntries(Object.keys(item).map(name => [name, MASK]));
    else out[key] = URL_KEYS.has(key) ? maskQuery(item) : item;
  }
  return out;
}
/**
 * 設定ファイルの行に出す本文。**元ファイルの全文ではなく、MCP 登録だけを書き出し直したもの。**
 * `~/.claude.json` は OAuth アカウントやプロジェクト履歴も持つので、全文はクライアントへ送らない。
 */
function renderServers(file, servers) {
  if (path.extname(file) === '.toml') {
    try { return tomlText({ mcp_servers: servers }); } catch { /* TOML に収まらない値は JSON で出す */ }
  }
  return JSON.stringify({ mcpServers: servers }, null, 2);
}
/**
 * OpenCode の mcp（{ type: local, command: [実行ファイル, …引数], environment } / { type: remote, url, headers }）を、
 * 走査が読む Claude の形（{ command, args, env } / { type: http, url, headers }）に写す。enabled: false はそのまま残す
 */
export function opencodeServers(map) {
  if (map == null) return null;
  if (typeof map !== 'object' || Array.isArray(map)) return map;
  return Object.fromEntries(Object.entries(map).map(([name, v]) => {
    if (!v || typeof v !== 'object') return [name, v];
    const off = v.enabled === false ? { enabled: false } : {};
    if (v.type === 'remote' || typeof v.url === 'string') return [name, { type: 'http', url: v.url, ...(v.headers ? { headers: v.headers } : {}), ...off }];
    const command = Array.isArray(v.command) ? v.command : [v.command];
    return [name, { command: String(command[0] ?? ''), args: command.slice(1).map(String), ...(v.environment ? { env: v.environment } : {}), ...off }];
  }));
}
// Zed の settings.json の context_servers（{ name: { command: { path, args } } } か { name: { url } }）を、走査が読む形に写す
export function zedServers(map) {
  const servers = map?.context_servers;
  if (servers == null) return null;
  if (!record(servers)) return servers;
  return Object.fromEntries(Object.entries(servers).map(([name, v]) => {
    if (!record(v)) return [name, v];
    if (typeof v.url === 'string') return [name, { url: v.url }];
    const cmd = record(v.command) ? v.command : {};
    return [name, { command: String(cmd.path ?? ''), ...(Array.isArray(cmd.args) ? { args: cmd.args.map(String) } : {}) }];
  }));
}
// JSONC（// と /* */ のコメント。Devin の設定ファイルはコメントが書ける）を JSON にする。文字列の中は触らない
/**
 * Devin の読み込み元（devin）で探す MCP のファイルのうち、ほかの道具の設定から取り込むもの（Cursor・Zed・Windsurf）。'cursor' | 'zed' | 'windsurf' | null。
 * Devin の取り込み（read_config_from）が止まる場所では、これらと Claude・OpenCode の定義は Devin に届かない（外部 MCP の表の鍵。core/context-mcp-matrix.mjs）
 */
export function mcpImportFile(file) {
  const parts = path.normalize(file).split(path.sep);
  const [base, dir, up] = [parts.at(-1), parts.at(-2), parts.at(-3)];
  if (base === 'mcp.json' && dir === '.cursor') return 'cursor';
  if (base === 'settings.json' && (dir === '.zed' || dir === 'zed')) return 'zed';
  if (base === 'mcp_config.json' && up === '.codeium') return 'windsurf';
  return null;
}

export function stripJsonc(text) {
  let out = '', str = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (str) { out += c; if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') str = false; continue; }
    if (c === '"') { str = true; out += c; continue; }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) { if (text[i] === '\n') out += '\n'; i++; } i++; continue; }
    out += c;
  }
  return out;
}
/** 文字列の外の、閉じ括弧の直前のカンマを外す（Copilot の MCP の JSONC は末尾のカンマを受け付ける） */
function stripTrailingCommas(text) {
  let out = '', str = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (str) { out += c; if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') str = false; continue; }
    if (c === '"') { str = true; out += c; continue; }
    if (c === ',') { let j = i + 1; while (j < text.length && /\s/.test(text[j])) j++; if (text[j] === '}' || text[j] === ']') continue; }
    out += c;
  }
  return out;
}
/**
 * 全体（user）の指示ファイルの場所。scanContext のユーザーの段と、Plus の同期（core/plus/sync/targets.mjs）が同じ場所を指すようにここで決める。
 * AGENTS.override.md は含めない（scanContext は別に探す）
 */
export function userInstructionPaths({ home = os.homedir(), claudeHome = process.env.CLAUDE_CONFIG_DIR ?? path.join(home, '.claude'),
  codexHome = process.env.CODEX_HOME ?? path.join(home, '.codex'), geminiHome = path.join(home, '.gemini') } = {}) {
  return { claude: path.join(claudeHome, 'CLAUDE.md'), codex: path.join(codexHome, 'AGENTS.md'), gemini: path.join(geminiHome, 'GEMINI.md') };
}

// scopes: 探す範囲。既定は両方。設定の画面のユーザーの段は ['user'] だけ（作業場所のファイルを混ぜない）
export async function scanContext(settings, { home = os.homedir(), codexHome = process.env.CODEX_HOME ?? path.join(home, '.codex'), claudeHome = process.env.CLAUDE_CONFIG_DIR ?? path.join(home, '.claude'),
  // backend-allow: 読み込み元（ファイルの形式。core/context-settings.mjs の SOURCES）の名前で、エージェントの分岐ではない
  opencodeHome = process.env.OPENCODE_CONFIG_DIR ?? path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'opencode'), runtime = false, plyServers = null, scopes = ['user', 'directory'],
  // backend-allow: 読み込み元（ファイルの形式。core/context-settings.mjs の SOURCES）の名前で、エージェントの分岐ではない
  devinHome = process.env.DEVIN_CONFIG_HOME ? path.join(process.env.DEVIN_CONFIG_HOME, 'devin') : path.join(process.env.APPDATA ?? process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'devin'),
  geminiHome = path.join(home, '.gemini'), grokHome = process.env.GROK_HOME || path.join(home, '.grok'),
  copilotHome = process.env.COPILOT_HOME ? path.resolve(process.env.COPILOT_HOME) : path.join(home, '.copilot'),
  // softMcp: 名前ごとのモデルで、外部 MCP の設定ファイルが読めない（壊れている・大きすぎる）ときに、そのファイルだけ飛ばして skipped に残す
  softMcp = false,
  // only: 探す種類を絞る（['skill'] なら Skills だけ。入力欄の「/」の候補は Skills しか使わない）
  // progress: 渡すと Skills を並べて読み、順番どおりに足せた分から progress({ entries, read, total, home }) で知らせる（入力欄の「/」の候補を読めた分から出す。
  //   total は読むものの数（SKILL.md の無いフォルダーは数えない）。entries は足せた分の並び（途中の生の配列なので書き換えない）。読み終わった後の返り値は従来と同じ）
  // signal: 止められる（progress があるとき、次の SKILL.md を読む前に止まり、読み途中の 1 件も待たずに、SCAN_ABORTED で落ちる）
  only = null, progress = null, signal = null,
  // dataDir: 作業フォルダーからのリンクをたどって中身を読まない場所（既定はこのホストのデータ置き場）
  dataDir = dataDirFromEnv() } = {}) {
  const { cwd } = settings;
  const userInstructions = userInstructionPaths({ home, claudeHome, codexHome, geminiHome });
  // 種類ごと・範囲（user = home / directory = Git ルート〜作業場所）ごとの探し方。形式 1 の { user, directory } も受け付ける
  const plan = scanPlan(settings);
  const disabledNames = new Set(plan.mcp?.disabled ?? []);
  const entries = [], diagnostics = [], searched = [], configs = [], skipped = [], cache = new Map();
  let bytes = 0, operations = 0, limited = false;
  const claudeJsonKey = pathKey(path.join(home, '.claude.json'));
  // 探索の問題の 1 件。reason は context.scan の下のキー名（エージェントへの知らせは会話の言語で引き直す。message は画面・server.log 用のサーバーの言語）。
  // code は読めなかった理由の OS のコード（EBUSY・EACCES など）。同じファイルの同じ問題は 1 件にする（読めなかったファイルは控えないので、同じ探索で 2 度読むと 2 度出る）
  // i18n-dynamic: context.scan.
  const problem = (file, reason, code) => ({ path: file, reason, message: t(`context.scan.${reason}`), ...(code ? { code } : {}) });
  function issue(file, reason, code) {
    if (diagnostics.length >= 100 || diagnostics.some(d => d.path === file && d.reason === reason)) return;
    diagnostics.push(problem(file, reason, code));
  }
  /** 外部 MCP の設定ファイルの問題。softMcp なら止めずに skipped へ（そのファイルの名前は渡さない） */
  function mcpIssue(file, reason, code) { if (!softMcp) return issue(file, reason, code); if (skipped.length < 100) skipped.push(problem(file, reason, code)); }
  function budget() {
    if (++operations > 5000 || bytes >= MAX_TOTAL || entries.length >= MAX_ENTRIES) {
      // 上限に達したことは 100 件の枠が埋まっていても残す（探索が途中までだと伝えるため）
      if (!limited) diagnostics.push(problem(cwd, 'limitReached'));
      limited = true; return false;
    }
    return true;
  }
  // 並べて読むとき、同じファイル（.agents/skills を common と codex の両方が探す、など）を二重に読まないため、読んでいる途中のものは同じ約束を返す
  // own: 利用者自身の設定の決まった置き場（全体の範囲。足した場所・@参照は含めない）。その置き場がデータ置き場の中にあるホストでも読む。
  // ほかは、開いたものの実体がデータ置き場か /proc の中なら読まない（core/protected-path.mjs）。
  const inflight = new Map();
  async function read(file, { soft = false, own = false } = {}) {
    if (!budget()) return null;
    const pathId = pathKey(file);
    const key = own ? 'own\0' + pathId : pathId;
    if (cache.has(key)) return cache.get(key);
    if (inflight.has(key)) return inflight.get(key);
    // 別の範囲の読み込みは完了だけ待つ。共有できると確認して控えた本文だけを使う。
    const other = inflight.get(own ? pathId : 'own\0' + pathId);
    const reading = other
      ? other.then(() => cache.get(key) ?? readFile(file, soft, own, pathId))
      : readFile(file, soft, own, pathId);
    inflight.set(key, reading);
    try { return await reading; } finally { inflight.delete(key); }
  }
  async function readFile(file, soft, own, key) {
    const report = soft ? mcpIssue : issue;
    try {
      if (!(await fs.stat(file)).isFile()) return null;
      const claudeJson = pathKey(file) === claudeJsonKey;
      const max = claudeJson ? MAX_CLAUDE_JSON : MAX_FILE;
      const { handle, real, stat, place } = await openUnprotected(file, { dataDir, own });
      let body;
      try {
        if (!stat.isFile()) return null;
        if (stat.size > max || (!claudeJson && bytes + stat.size > MAX_TOTAL)) { report(file, 'tooLarge'); return null; }
        if (claudeJson) body = await handle.readFile();   // 調べた後に育っても、下の長さの確かめで止める
        else { const b = Buffer.alloc(MAX_FILE + 1); const r = await handle.read(b, 0, b.length, 0); body = b.subarray(0, r.bytesRead); }
      } finally { await handle.close(); }
      if (body.length > max) { report(file, 'tooLarge'); return null; }
      if (!claudeJson) bytes += body.length;
      const result = { text: body.toString('utf8').replace(/^\uFEFF/, ''), real, bytes: body.length };
      cache.set('own\0' + key, result);
      if (place === null) cache.set(key, result);
      return result;
    } catch (e) {
      if (e.code === PROTECTED_PATH) report(file, 'protectedPath');
      else if (!['ENOENT', 'ENOTDIR'].includes(e.code)) report(file, 'fileUnreadable', e.code);
      return null;
    }
  }
  async function list(dir, ctx) {
    if (!budget()) return [];
    if (await isProtectedPath(dir, { dataDir, own: ownPlace(ctx) })) { issue(dir, 'protectedPath'); return []; }
    try { return (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name)); }
    catch (e) { if (!['ENOENT', 'ENOTDIR'].includes(e.code)) issue(dir, 'dirUnreadable', e.code); return []; }
  }
  const ancestors = [];
  let root = cwd;
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    ancestors.unshift(dir);
    try { await fs.stat(path.join(dir, '.git')); root = dir; break; } catch (e) { if (e.code !== 'ENOENT') issue(dir, 'gitRootFailed', e.code); }
    if (path.dirname(dir) === dir) { ancestors.splice(0, ancestors.length, cwd); break; }
  }
  const exclusions = { user: {}, directory: {} };
  for (const scope of ['user', 'directory']) {
    for (const kind of KINDS) {
      const list = exclusions[scope][kind] = [];
      if (only && !only.includes(kind)) continue;
      for (const p of plan[scope].kinds[kind]?.excludePaths ?? []) {
        list.push(p);
        try { list.push(await fs.realpath(p)); } catch {}
      }
    }
  }
  function add(data, file, ctx, { kind, name, status = 'candidate', ...more }) {
    // 外部 MCP は名前でも外せる（同じ設定ファイルの他の登録は残す）
    const excluded = exclusions[ctx.scope][kind].some(p => containsPath(p, file) || containsPath(p, data.real)) || (kind === 'mcp' && disabledNames.has(name));
    const id = digest([kind, pathKey(data.real), ctx.appliesTo ? pathKey(ctx.appliesTo) : '', name].join('\0')).slice(0, 24);
    const same = entries.find(e => e.id === id && e.status !== 'excluded' && !excluded);
    if (same) { if (status === 'shadowed') same.status = status; if (!same.origins.some(o => o.path === file && o.source === ctx.source && o.scope === ctx.scope)) same.origins.push({ path: file, source: ctx.source, scope: ctx.scope }); return same; }
    // root: 足した場所（探す場所を足す）で見つかったとき、その場所。画面が「追加した場所」として分けて出す
    const item = { id, kind, name, path: file, realPath: data.real, scope: ctx.scope, appliesTo: ctx.appliesTo,
      origins: [{ path: file, source: ctx.source, scope: ctx.scope }], status: excluded ? 'excluded' : status,
      owner: 'native', ...(ctx.root ? { root: ctx.root } : {}), ...more };
    entries.push(item); return item;
  }
  // more は行に足す項目（rules の rule / paths / pathsBase）。@参照先にも paths を引き継ぎ、同じ条件でだけ渡す
  async function instruction(file, ctx, status = 'candidate', depth = 0, stack = new Set(), more = {}) {
    const data = await read(file, { own: ownPlace(ctx) && depth === 0 });
    if (!data || !data.text.trim()) return;
    const key = pathKey(data.real);
    if (stack.has(key)) { issue(file, 'circularReference'); return; }
    // tokens: 渡す本文の量の見積もり（設定と右パネルの行の「約 N」、右パネルの「指示の量」）
    const item = add(data, file, ctx, { kind: 'instruction', name: path.basename(file), status, bytes: data.bytes, hash: digest(data.text), content: data.text,
      tokens: estimateTokens(instructionBody({ ...more, content: data.text })), references: [], ...more });
    if (item.status === 'excluded' || item.status === 'shadowed') return;
    // Only standalone @path imports; ambiguous inline imports are reported, not guessed.
    if (ctx.source !== 'claude') return;
    const imports = data.text.replace(/```[^]*?```/g, '').split(/\r?\n/).filter(l => /^\s*@/.test(l));
    for (const line of imports) {
      const match = /^\s*@(?:"([^"]+)"|(\S+))\s*$/.exec(line);
      if (!match) { issue(file, 'complexImport'); continue; }
      const ref = match[1] ?? match[2];
      if (/^[a-z]+:\/\//i.test(ref)) { issue(file, 'urlImport'); continue; }
      const target = path.resolve(path.dirname(file), /^~[/\\]/.test(ref) ? path.join(home, ref.slice(2)) : ref);
      if (!item.references.includes(target)) item.references.push(target);
      if (depth >= 5) { issue(target, 'importDepth'); continue; }
      if (!await read(target)) { issue(target, 'importUnreadable'); continue; }
      const { rule, ...inherited } = more;
      await instruction(target, ctx, status === 'conditional' ? 'conditional' : 'candidate', depth + 1, new Set([...stack, key]), inherited);
    }
  }
  /**
   * Claude の rules（`.claude/rules` の下の `.md`。下位フォルダーも見る）。frontmatter の `paths` が無いものは同じ場所の CLAUDE.md と同じ扱い。
   * あるものは status: conditional で、開始時には渡さず instructions_for_path で当たるファイルを扱うときだけ渡す。
   * pathsBase は glob の起点（プロジェクトなら .claude のある場所、ユーザーの rules は null = 会話の作業場所）
   */
  async function rules(dir, ctx, pathsBase, depth = 0) {
    if (!depth) searched.push({ path: dir, kind: 'instruction', ...ctx });
    for (const entry of await list(dir, ctx)) {
      const file = path.join(dir, entry.name), md = /\.md$/i.test(entry.name);
      if (entry.isDirectory() || (entry.isSymbolicLink() && !md)) { if (depth < 10) await rules(file, ctx, pathsBase, depth + 1); continue; }
      if (!md) continue;
      const data = await read(file, { own: ownPlace(ctx) });
      if (!data) continue;
      const match = FRONTMATTER.exec(data.text);
      let meta = null;
      try { meta = match ? yaml(match[1] ?? '', { maxAliasCount: 20, logLevel: 'silent' }) : null; }
      catch { issue(file, 'ruleFrontmatter'); continue; }
      const raw = record(meta) ? meta.paths : undefined, paths = raw == null ? null : globList(raw);
      if (raw != null && !paths) { issue(file, 'rulePaths'); continue; }
      await instruction(file, ctx, paths ? 'conditional' : 'candidate', 0, new Set(), { rule: true, ...(paths ? { paths, pathsBase } : {}) });
    }
  }
  // Copilot の path ごとの指示（.github/instructions の下の *.instructions.md・$COPILOT_HOME/instructions）。frontmatter の applyTo があれば条件付き
  async function copilotInstructions(dir, ctx, pathsBase, depth = 0) {
    if (!depth) searched.push({ path: dir, kind: 'instruction', ...ctx });
    for (const entry of await list(dir, ctx)) {
      const file = path.join(dir, entry.name), md = /\.instructions\.md$/i.test(entry.name);
      if (entry.isDirectory() || (entry.isSymbolicLink() && !md)) { if (depth < 10) await copilotInstructions(file, ctx, pathsBase, depth + 1); continue; }
      if (!md) continue;
      const data = await read(file, { own: ownPlace(ctx) });
      if (!data) continue;
      const match = FRONTMATTER.exec(data.text);
      let meta = null;
      try { meta = match ? yaml(match[1] ?? '', { maxAliasCount: 20, logLevel: 'silent' }) : null; }
      catch { issue(file, 'ruleFrontmatter'); continue; }
      const raw = record(meta) ? meta.applyTo : undefined, paths = raw == null ? null : globList(raw);
      if (raw != null && !paths) { issue(file, 'rulePaths'); continue; }
      await instruction(file, ctx, paths ? 'conditional' : 'candidate', 0, new Set(), { rule: true, ...(paths ? { paths, pathsBase } : {}) });
    }
  }
  function addSkill(data, file, ctx, dirName) {
    const match = FRONTMATTER.exec(data.text);
    let meta = {};
    try { if (!match) throw new Error(); meta = yaml(match[1] ?? '', { maxAliasCount: 20, logLevel: 'silent' }); if (!record(meta)) throw new Error(); }
    catch { meta = {}; issue(file, 'skillFrontmatter'); }
    const name = typeof meta?.name === 'string' ? meta.name : dirName;
    // 本文は frontmatter を含めたまま返す。画面が表に起こす項目を絞らないため
    add(data, file, ctx, { kind: 'skill', name, description: typeof meta?.description === 'string' ? meta.description : '', hash: digest(data.text),
      bytes: data.bytes, content: data.text,
      ...(runtime ? { metadata: meta } : {}), extensions: Object.keys(meta ?? {}).filter(k => !['name', 'description', 'license', 'compatibility', 'metadata'].includes(k)) });
  }
  // progress があるときは、SKILL.md の読みを後でまとめて並べて行う（フォルダーの一覧は速いので、先に全部並べる）
  const skillJobs = [];
  async function skills(dir, ctx) {
    searched.push({ path: dir, kind: 'skill', ...ctx });
    for (const entry of await list(dir, ctx)) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const file = path.join(dir, entry.name, 'SKILL.md');
      if (progress) { skillJobs.push({ file, ctx, dirName: entry.name, done: false, data: null }); continue; }
      const data = await read(file, { own: ownPlace(ctx) });
      if (data) addSkill(data, file, ctx, entry.name);
    }
  }
  /**
   * 読むのに時間がかかる場所（読みが 1 件ずつ遅い）でも早く出るよう、SKILL.md を SKILL_READ_PARALLEL 並びで読む。
   * 足すのは並びの順（直列と同じ並び）で、先頭から読めた分だけ。total は読むものの数で、SKILL.md の無いフォルダーは読んだ時点で外す（棒が戻らない）
   */
  async function runSkillJobs() {
    let total = skillJobs.length, done = 0, next = 0, flushed = 0;
    const tell = () => progress({ entries, read: done, total, home });
    tell();
    // 止められたら、読み途中の 1 件（遅い場所では 1 件に何秒もかかる）を待たずに離れる。読み自体は裏で終わる（結果は捨てる）
    const stopped = signal ? new Promise((resolve) => { if (signal.aborted) resolve(null); else signal.addEventListener('abort', () => resolve(null), { once: true }); }) : null;
    const worker = async () => {
      while (next < skillJobs.length) {
        if (signal?.aborted) return;
        const job = skillJobs[next++];
        job.data = stopped ? await Promise.race([read(job.file, { own: ownPlace(job.ctx) }).catch(() => null), stopped]) : await read(job.file, { own: ownPlace(job.ctx) });
        if (signal?.aborted) return;
        job.done = true;
        if (job.data) done++; else total--;
        while (flushed < skillJobs.length && skillJobs[flushed].done) {
          const j = skillJobs[flushed++];
          if (j.data) addSkill(j.data, j.file, j.ctx, j.dirName);
        }
        tell();
      }
    };
    await Promise.all(Array.from({ length: Math.min(SKILL_READ_PARALLEL, skillJobs.length) }, worker));
    if (signal?.aborted) throw Object.assign(new Error('scan aborted'), { code: 'SCAN_ABORTED' });
  }
  /**
   * Devin が読む他ツールの規則（.devin/rules・.windsurf/rules・.cursor/rules の .md・.mdc）。
   * 発動条件は frontmatter（windsurf の trigger・cursor の alwaysApply / globs）。paths・globs があるものは条件付き
   */
  async function otherRules(dir, ctx, depth = 0) {
    if (!depth) searched.push({ path: dir, kind: 'instruction', ...ctx });
    for (const entry of await list(dir, ctx)) {
      const file = path.join(dir, entry.name), md = /\.(md|mdc)$/i.test(entry.name);
      if (entry.isDirectory() || (entry.isSymbolicLink() && !md)) { if (depth < 10) await otherRules(file, ctx, depth + 1); continue; }
      if (!md) continue;
      const data = await read(file, { own: ownPlace(ctx) });
      if (!data) continue;
      const match = FRONTMATTER.exec(data.text);
      let meta = null;
      try { meta = match ? yaml(match[1] ?? '', { maxAliasCount: 20, logLevel: 'silent' }) : null; }
      catch { issue(file, 'ruleFrontmatter'); continue; }
      const raw = record(meta) ? meta.paths ?? meta.globs : undefined, paths = raw == null ? null : globList(raw);
      if (raw != null && !paths) { issue(file, 'rulePaths'); continue; }
      await instruction(file, ctx, paths ? 'conditional' : 'candidate', 0, new Set(), { rule: true, ...(paths ? { paths, pathsBase: ctx.appliesTo } : {}) });
    }
  }
  async function mcp(file, ctx, select) {
    searched.push({ path: file, kind: 'mcp', ...ctx });
    const data = await read(file, { soft: true, own: ownPlace(ctx) });
    if (!data) return;
    // 空のファイル（0 バイト・空白だけ）は MCP が 1 つも無いものとして扱う（壊れているのではない）
    if (!data.text.trim()) return;
    // Devin の設定ファイル（.devin/・DEVIN_CONFIG_HOME の config）は JSONC
    // backend-allow: 読み込み元（ファイルの形式。core/context-settings.mjs の SOURCES）の名前で、エージェントの分岐ではない
    const text = ctx.source === 'devin' ? stripJsonc(data.text) : ctx.source === 'copilot' ? stripTrailingCommas(stripJsonc(data.text)) : data.text;
    let config;
    try { config = path.extname(file) === '.toml' ? toml(text) : JSON.parse(text); }
    catch { mcpIssue(file, 'mcpParse'); return; }
    if (!record(config)) { mcpIssue(file, 'mcpInvalid'); return; }
    const servers = select(config);
    if (servers == null) return;
    if (!record(servers)) { mcpIssue(file, 'mcpServersInvalid'); return; }
    const shown = {};
    for (const [name, value] of Object.entries(servers)) {
      if (!budget()) break;
      if (!record(value)) { mcpIssue(file, 'mcpServerInvalid'); continue; }
      shown[name] = safeDefinition(value);
      add(data, file, ctx, { kind: 'mcp', name, status: value.enabled === false || value.disabled === true ? 'disabled' : 'candidate',
        ...(runtime ? { definition: value, hash: digest(JSON.stringify(value)) } : {}), transport: typeof value.command === 'string' ? 'stdio' : typeof (value.url ?? value.baseUrl) === 'string' ? 'http' : 'unknown',
        // 起動の形だけ。env と url は値を返さず、キーの有無だけ返す
        ...(typeof value.command === 'string' ? { command: value.command } : { endpoint: endpointOf(value.url ?? value.baseUrl) }),
        ...(Array.isArray(value.args) ? { args: value.args.filter(a => typeof a === 'string' || typeof a === 'number').map(String) } : {}),
        ...(record(value.env) ? { envKeys: Object.keys(value.env) } : {}) });
    }
    // 設定ファイル自身も画面の行になる（登録はその子）。bytes は書き出した本文の長さで、元ファイルの大きさではない
    if (!configs.some(c => pathKey(c.path) === pathKey(file))) {
      const body = renderServers(file, shown);
      configs.push({ path: file, realPath: data.real, source: ctx.source, scope: ctx.scope, bytes: Buffer.byteLength(body), content: body });
    }
  }
    // kinds はこの (base, source) で探す種類。種類ごとに探す形式が違うので、呼ぶ側が絞って渡す
  async function scanBase(base, source, scope, kinds, custom = false) {
    const spec = { kinds };
    const ctx = { source, scope, appliesTo: scope === 'user' ? null : custom ? cwd : base, ...(custom ? { root: base } : {}) };
    const user = scope === 'user';
    if (source === 'common') {
      if (spec.kinds.includes('instruction') && (!user || custom)) {
        searched.push({ path: base, kind: 'instruction', ...ctx });
        await instruction(path.join(base, 'AGENTS.md'), ctx);
      }
      if (spec.kinds.includes('skill')) await skills(path.join(base, '.agents', 'skills'), ctx);
      return;
    }
    const configDir = user && !custom ? { codex: codexHome, claude: claudeHome, opencode: opencodeHome, devin: devinHome, antigravity: geminiHome, grok: grokHome, copilot: copilotHome }[source]
    // backend-allow: 読み込み元（ファイルの形式。core/context-settings.mjs の SOURCES）の名前で、エージェントの分岐ではない
      : path.join(base, source === 'devin' ? '.devin' : source === 'antigravity' ? '.gemini' : source === 'copilot' ? '.github' : `.${source}`);
    if (spec.kinds.includes('instruction')) {
      const dir = user && !custom ? configDir : base;
      const userMain = user && !custom ? userInstructions : null;
      searched.push({ path: dir, kind: 'instruction', ...ctx });
      if (source === 'codex') {
        const override = await read(path.join(dir, 'AGENTS.override.md'), { own: ownPlace(ctx) });
        await instruction(path.join(dir, 'AGENTS.override.md'), ctx);
        await instruction(userMain?.codex ?? path.join(dir, 'AGENTS.md'), ctx, override?.text.trim() ? 'shadowed' : 'candidate');
      } else if (source === 'claude') {
        await instruction(userMain?.claude ?? path.join(dir, 'CLAUDE.md'), ctx);
        if (!user || custom) { await instruction(path.join(configDir, 'CLAUDE.md'), ctx); await instruction(path.join(base, 'CLAUDE.local.md'), ctx); }
        await rules(path.join(configDir, 'rules'), ctx, user && !custom ? null : base);
      // backend-allow: 読み込み元（ファイルの形式。core/context-settings.mjs の SOURCES）の名前で、エージェントの分岐ではない
      } else if (source === 'opencode' && user && !custom) {
        // OpenCode の全体の指示は設定の置き場の AGENTS.md。作業場所の AGENTS.md は common が探す
        await instruction(path.join(configDir, 'AGENTS.md'), ctx);
    // backend-allow: 読み込み元（ファイルの形式。core/context-settings.mjs の SOURCES）の名前で、エージェントの分岐ではない
      } else if (source === 'devin') {
        if (user && !custom) {
          await instruction(path.join(configDir, 'AGENTS.md'), ctx);
          await instruction(path.join(configDir, 'AGENT.md'), ctx);
          await instruction(path.join(home, '.devin', 'global_rules.md'), ctx);
          await otherRules(path.join(home, '.devin', 'rules'), ctx);
        } else {
          await instruction(path.join(base, 'AGENTS.local.md'), ctx);
          await instruction(path.join(base, 'AGENT.md'), ctx);
          await instruction(path.join(base, '.windsurfrules'), ctx);
          await instruction(path.join(base, '.devin', 'global_rules.md'), ctx);
          await instruction(path.join(base, '.windsurf', 'global_rules.md'), ctx);
          await otherRules(path.join(base, '.devin', 'rules'), ctx);
          await otherRules(path.join(base, '.windsurf', 'rules'), ctx);
          await otherRules(path.join(base, '.cursor', 'rules'), ctx);
        }
    // backend-allow: 読み込み元（ファイルの形式。core/context-settings.mjs の SOURCES）の名前で、エージェントの分岐ではない
      } else if (source === 'antigravity') {
        await instruction(userMain?.gemini ?? path.join(dir, 'GEMINI.md'), ctx);
      // backend-allow: 読み込み元（ファイルの形式。core/context-settings.mjs の SOURCES）の名前で、エージェントの分岐ではない
      } else if (source === 'grok' || isCopilotSource(source)) {
        if (isCopilotSource(source)) {
          // Copilot の指示は $COPILOT_HOME/copilot-instructions.md・instructions の下の *.instructions.md と
          // .github/copilot-instructions.md・.github/instructions の下の *.instructions.md
          await instruction(path.join(configDir, 'copilot-instructions.md'), ctx);
          await copilotInstructions(path.join(configDir, 'instructions'), ctx, user && !custom ? null : base);
        } else {
          // Grok の全体の指示は $GROK_HOME/AGENTS.md。作業場所の AGENTS.md は common、CLAUDE.* は claude が探し、ここでは Grok だけが読む別名の AGENT.md を探す
          if (user && !custom) await instruction(path.join(configDir, 'AGENTS.md'), ctx);
          else await instruction(path.join(dir, 'AGENT.md'), ctx);
          // .grok/rules/ の .md はすべて読む（ユーザーは $GROK_HOME/rules/。~/.grok/docs/user-guide/12-project-rules.md）
          await rules(path.join(configDir, 'rules'), ctx, user && !custom ? null : base);
        }
      }
    }
    if (spec.kinds.includes('skill')) {
      // どの読み込み元も configDir/skills を探す。Copilot の Skills は $COPILOT_HOME/skills（全体）と .github/skills（作業場所）がこれに当たる
      // （.agents・.claude は common・claude が探す）
      await skills(path.join(configDir, 'skills'), ctx);
      if (source === 'codex' && !custom) await skills(path.join(user ? home : base, '.agents', 'skills'), ctx);
    // backend-allow: 読み込み元（ファイルの形式。core/context-settings.mjs の SOURCES）の名前で、エージェントの分岐ではない
      else if (source === 'devin') {
        if (user && !custom) {
          await skills(path.join(path.dirname(configDir), 'cognition', 'skills'), ctx);
          for (const ch of ['windsurf', 'windsurf-next', 'windsurf-insiders']) await skills(path.join(home, '.codeium', ch, 'skills'), ctx);
          await skills(path.join(home, '.copilot', 'skills'), ctx);
        } else {
          await skills(path.join(base, '.cognition', 'skills'), ctx);
          await skills(path.join(base, '.windsurf', 'skills'), ctx);
          await skills(path.join(base, '.github', 'skills'), ctx);
        }
    // backend-allow: 読み込み元（ファイルの形式。core/context-settings.mjs の SOURCES）の名前で、エージェントの分岐ではない
      } else if (source === 'antigravity' && user && !custom) await skills(path.join(configDir, 'antigravity', 'global_skills'), ctx);
    }
    if (spec.kinds.includes('mcp')) {
      if (source === 'codex') await mcp(path.join(configDir, 'config.toml'), ctx, v => v.mcp_servers);
      // OpenCode は設定の置き場（全体）と作業場所の opencode.json の mcp。形を Claude の形（command・args・env・url）に写して並べる
      // backend-allow: 読み込み元（ファイルの形式。core/context-settings.mjs の SOURCES）の名前で、エージェントの分岐ではない
      else if (source === 'opencode') await mcp(path.join(user && !custom ? configDir : base, 'opencode.json'), ctx, v => opencodeServers(v.mcp));
    // backend-allow: 読み込み元（ファイルの形式。core/context-settings.mjs の SOURCES）の名前で、エージェントの分岐ではない
      else if (source === 'devin') {
        if (user && !custom) {
          await mcp(path.join(configDir, 'mcp_config.json'), ctx, v => v.mcpServers);
          await mcp(path.join(configDir, 'config.json'), ctx, v => v.mcpServers); // v3000.3 より前の置き場
          await mcp(path.join(home, '.cursor', 'mcp.json'), ctx, v => v.mcpServers);
          await mcp(path.join(home, '.config', 'zed', 'settings.json'), ctx, zedServers);
          for (const ch of ['windsurf', 'windsurf-next', 'windsurf-insiders']) await mcp(path.join(home, '.codeium', ch, 'mcp_config.json'), ctx, v => v.mcpServers);
        } else {
          await mcp(path.join(base, '.devin', 'mcp_config.json'), ctx, v => v.mcpServers);
          await mcp(path.join(base, '.devin', 'mcp_config.local.json'), ctx, v => v.mcpServers);
          await mcp(path.join(base, '.devin', 'config.json'), ctx, v => v.mcpServers); // v3000.3 より前の置き場
          await mcp(path.join(base, '.devin', 'config.local.json'), ctx, v => v.mcpServers);
          await mcp(path.join(base, '.cursor', 'mcp.json'), ctx, v => v.mcpServers);
          await mcp(path.join(base, '.zed', 'settings.json'), ctx, zedServers);
        }
    // backend-allow: 読み込み元（ファイルの形式。core/context-settings.mjs の SOURCES）の名前で、エージェントの分岐ではない
      } else if (source === 'antigravity') {
        await mcp(path.join(configDir, 'settings.json'), ctx, v => v.mcpServers);
        if (user && !custom) await mcp(path.join(configDir, 'config', 'mcp_config.json'), ctx, v => v.mcpServers);
      }
      // Copilot の MCP は $COPILOT_HOME/mcp-config.json と作業場所の .mcp.json・.github/mcp.json（JSONC。作業場所は素の名前の形も受ける）
      else if (isCopilotSource(source)) {
        if (user && !custom) await mcp(path.join(configDir, 'mcp-config.json'), ctx, v => v.mcpServers);
        else {
          await mcp(path.join(base, '.mcp.json'), ctx, v => v.mcpServers ?? v);
          await mcp(path.join(base, '.github', 'mcp.json'), ctx, v => v.mcpServers ?? v);
        }
      }
      // Grok の MCP は config.toml の [mcp_servers.<name>]（全体と作業場所の .grok/config.toml）
      // backend-allow: 読み込み元（ファイルの形式。core/context-settings.mjs の SOURCES）の名前で、エージェントの分岐ではない
      else if (source === 'grok') await mcp(path.join(configDir, 'config.toml'), ctx, v => v.mcp_servers);
      else if (source === 'claude' && user && !custom) {
        await mcp(path.join(home, '.claude.json'), ctx, v => v.mcpServers);
      } else {
        await mcp(path.join(base, '.mcp.json'), ctx, v => v.mcpServers);
        if (source === 'claude' && !custom && base === cwd) await mcp(path.join(home, '.claude.json'), ctx,
          v => Object.entries(v.projects ?? {}).find(([p]) => pathKey(p) === pathKey(cwd))?.[1]?.mcpServers);
      }
    }
  }
  for (const scope of ['user', 'directory'].filter(s => scopes.includes(s))) {
    const spec = plan[scope];
    // 探す形式は種類ごと。並びは種類の順に初めて出てきた順（形式 1 は全種類で同じ並び）
    const wanted = KINDS.filter(k => !only || only.includes(k));
    const sources = [...new Set(wanted.flatMap(k => spec.kinds[k]?.sources ?? []))];
    for (const source of sources) {
      const kinds = wanted.filter(k => spec.kinds[k]?.sources.includes(source));
      for (const base of scope === 'user' ? [home] : ancestors) await scanBase(base, source, scope, kinds);
    }
    // 足した場所（探す場所を足す）は種類ごと。その種類の、この範囲の探す形式で、プロジェクトと同じ置き方を探す
    const roots = [...new Set(wanted.flatMap(k => spec.kinds[k] ? spec.roots[k] ?? [] : []))];
    for (const base of roots) {
      for (const source of SOURCES) {
        const kinds = wanted.filter(k => spec.kinds[k]?.sources.includes(source) && (spec.roots[k] ?? []).includes(base));
        if (kinds.length) await scanBase(base, source, scope, kinds, true);
      }
    }
  }
  if (progress) await runSkillJobs();
  // Pleiad 自身の登録（core/pleiad-mcp.mjs）。ユーザー全体に効き、同名のネイティブ登録より優先する
  if (plyServers?.servers?.length && plan.user.kinds.mcp && scopes.includes('user') && (!only || only.includes('mcp'))) {
    const file = plyServers.file, ctx = { source: 'ply', scope: 'user', appliesTo: null }, shown = {};
    searched.push({ path: file, kind: 'mcp', ...ctx });
    for (const { name, definition } of plyServers.servers) {
      if (!budget()) break;
      shown[name] = safeDefinition(definition);
      add({ real: file }, file, ctx, { kind: 'mcp', name, status: definition.enabled === false ? 'disabled' : 'candidate', auth: definition.auth,
        ...(runtime ? { definition, hash: digest(JSON.stringify(definition)) } : {}), transport: definition.transport === 'stdio' ? 'stdio' : 'http',
        ...(definition.url ? { endpoint: endpointOf(definition.url) } : {}),
        ...(definition.command ? { command: definition.command } : {}), ...(Array.isArray(definition.args) ? { args: definition.args } : {}),
        ...(definition.envKeys ? { envKeys: definition.envKeys } : {}) });
    }
    const body = JSON.stringify({ mcpServers: shown }, null, 2);
    configs.push({ path: file, realPath: file, source: 'ply', scope: 'user', bytes: Buffer.byteLength(body), content: body });
    const preferred = new Set(entries.filter(e => e.kind === 'mcp' && e.origins[0].source === 'ply' && e.status === 'candidate').map(e => e.name));
    for (const e of entries) if (e.kind === 'mcp' && e.origins[0].source !== 'ply' && e.status === 'candidate' && preferred.has(e.name)) { e.status = 'shadowed'; e.shadowedBy = 'ply'; }
  }
  // 同じ名前の外部 MCP・Skill が複数あるときは 1 つだけ使う。選んだ定義（prefer: 名前 → 設定ファイル。Skills は SKILL.md）があればそれ、
  // 無ければ先に見つかったもの（ユーザー → 作業場所の順）。
  // 同じ実体（リンクなど）は別の定義と数えない。残った方は実行時に duplicate として一度だけ渡す
  for (const kind of ['mcp', 'skill']) {
    const byName = new Map();
    for (const e of entries) if (e.kind === kind && e.status === 'candidate') byName.set(e.name, [...(byName.get(e.name) ?? []), e]);
    for (const [name, list] of byName) {
      if (kind === 'mcp' ? list.length < 2 : new Set(list.map(e => pathKey(e.realPath))).size < 2) continue;
      const want = plan[kind]?.prefer?.[name];
      const chosen = (want && list.find(e => e.origins.some(o => pathKey(o.path) === pathKey(want)))) ?? list[0];
      for (const e of list) if (e !== chosen && (kind === 'mcp' || pathKey(e.realPath) !== pathKey(chosen.realPath))) { e.status = 'shadowed'; e.shadowedBy = 'choice'; }
    }
  }
  for (const item of entries) {
    if (item.status !== 'candidate') continue;
    item.conflicts = entries.filter(e => e !== item && e.status === 'candidate' && e.kind === item.kind &&
      (item.kind === 'instruction' ? e.hash === item.hash : e.name === item.name)).map(e => e.id);
    if (item.kind === 'instruction') item.conflictReason = t('context.scan.conflictInstruction');
    else item.conflictReason = t('context.scan.conflictName');
  }
  // 利用者の指示・Skill ファイルに旧 MCP 名（ply_*）が残っているかを検出する（書き換えはせず、設定画面で 1 回だけ案内する）
  const legacyByReal = new Map();
  for (const item of entries) {
    if (item.kind !== 'instruction' && item.kind !== 'skill') continue;
    if (typeof item.content !== 'string' || !item.content) continue;
    const refs = findLegacyPleiadRefs(item.content);
    if (!refs.length) continue;
    const key = pathKey(item.realPath ?? item.path);
    const prev = legacyByReal.get(key);
    if (prev) {
      for (const name of refs) if (!prev.names.includes(name)) prev.names.push(name);
      prev.names.sort();
    } else {
      legacyByReal.set(key, { path: item.path, realPath: item.realPath ?? item.path, kind: item.kind, names: refs });
    }
  }
  const legacyPlyRefs = [...legacyByReal.values()];
  // home と root は画面がツリーの根（「ユーザー」「この場所」）を作るために使う
  return { previewOnly: true, owner: 'native', cwd, root, home, scannedAt: new Date().toISOString(), entries, searched, configs, diagnostics, skipped, limited,
    ...(legacyPlyRefs.length ? { legacyPlyRefs } : {}),
    // i18n-dynamic: context.scan.limitations.
    limitations: ['preview', 'excluded', 'unsupported', 'rules', 'directories', 'mcp', 'ply'].map(k => t(`context.scan.limitations.${k}`)) };
}

/** 入力欄「/」の候補。コンテキスト画面と同じ探索結果から作る */
export function skillList(report, masker) {
  const description = text => (masker ? masker.json(text) : text).replace(/\s+/g, ' ').trim().slice(0, 120);
  const label = (entry) => {
    if (entry.scope === 'user' || entry.origins?.some(o => o.scope === 'user')) return t('context.scan.fromUser');
    if (entry.appliesTo) return t('context.scan.fromProject');
    // 配置元（.agents / .claude / .codex …）が分かるものはその名前を出す
    for (const origin of entry.origins ?? []) {
      const dir = origin.path.split(/[\\/]/).find(part => /^\.[a-z0-9_-]+$/i.test(part));
      if (dir) return dir === '.agents' ? t('context.scan.fromCommon') : dir.slice(1);
    }
    return t('context.scan.fromProject');
  };
  const byName = new Map();
  for (const e of report.entries ?? []) {
    if (e.kind !== 'skill' || e.status !== 'candidate') continue;
    // 同名は探索が選んだ 1 つだけが candidate に残る（選んだ定義か、先に見つかったもの。右パネル・渡す定義と同じ）。同じ実体の重なりは先頭
    if (byName.has(e.name)) continue;
    byName.set(e.name, {
      name: e.name,
      description: e.description ?? description(String(e.content ?? '').replace(/^---[\s\S]*?---\r?\n?/, '')),
      hint: [
        typeof e?.metadata?.['argument-hint'] === 'string' && e.metadata['argument-hint'] ? e.metadata['argument-hint'] : '',
        Array.isArray(e?.extensions?.arguments) && e.extensions.arguments.some(a => !a?.optional)
          ? t('context.scan.requiredArgs') : '',
      ].filter(Boolean).join(' '),
      from: label(e),
    });
  }
  return [...byName.values()];
}
