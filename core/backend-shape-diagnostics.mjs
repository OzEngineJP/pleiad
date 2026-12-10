import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_BYTES = 64 * 1024;
// 会話ログの形を読む実装があるのは claude・codex だけ。この2つの形式だけ診断対象にする
const VERIFIED = { codex: '0.160.0', claude: '2.1.303' };
const KINDS = {
  codex: new Set(['rollout-unreadable', 'rollout-session-meta', 'rollout-turn-id']),
  // cost-state-*: 使用量の開始時点（transcript の cost-state。core/backends/claude-cost-state.mjs）が読めない
  // bot-prompt-shape: bot のターンで system prompt の append・ツールの一覧が前のターンから変わった（キャッシュが落ちる原因の手がかり。
  // core/backends/claude-prompt-shape.mjs）。変わった部分の名前とハッシュだけを detail に持つ
  claude: new Set(['transcript-shape', 'transcript-unreadable', 'transcript-slim-leak', 'subagent-shape', 'subagent-unreadable', 'subagent-slim-leak', 'subagent-meta', 'cost-state-shape', 'cost-state-missing', 'bot-prompt-shape']),
};
const PART_NAMES = new Set(['context', 'visualize', 'browser', 'agent', 'computer', 'control', 'shell', 'secrets', 'bot', 'tools']);
/** detail は部分の名前とハッシュ（12 桁の 16 進）だけ通す。それ以外（本文・パス・秘密）は落とす */
function cleanDetail(detail) {
  if (!detail || typeof detail !== 'object') return null;
  const names = (list) => (Array.isArray(list) ? list.filter((n) => PART_NAMES.has(n)).sort() : []);
  const hashes = (map) => Object.fromEntries(Object.entries(map ?? {}).filter(([n, h]) => PART_NAMES.has(n) && typeof h === 'string' && /^[0-9a-f]{12}$/.test(h)).sort(([a], [b]) => (a < b ? -1 : 1)));
  const changed = names(detail.changed);
  const now = hashes(detail.now), was = hashes(detail.was);
  // ハッシュが 1 つも無い行（形の違う値が全部落ちた）は残さない
  return changed.length && (Object.keys(now).length || Object.keys(was).length) ? { changed, now, was } : null;
}
const queues = new Map();
const versions = value => typeof value === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-(?:alpha|beta|rc)\.\d{1,5})?$/.test(value) ? value : 'unknown';

/** 非公開形式の変化だけを記録する。入力本文・ファイル名・例外は受け取らない。 */
export function recordBackendShapeMismatch({ dataDir, backend, kind, detectedVersion, detail }) {
  // 表の外の id（試験用の fake など）は記録しない
  if (!dataDir || !Object.hasOwn(KINDS, backend) || !KINDS[backend].has(kind)) return Promise.resolve();
  const file = path.join(dataDir, 'backend-shape-errors.log');
  const version = versions(detectedVersion);
  // detail（変わった部分のハッシュ）を持つ種類は、同じ版でもハッシュの組が違えば別の行にする
  const extra = cleanDetail(detail);
  if (kind === 'bot-prompt-shape' && !extra) return Promise.resolve();
  const key = `${backend}/${kind}/${version}${extra ? `/${JSON.stringify(extra)}` : ''}`;
  const previous = queues.get(file) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const old = await fs.readFile(file, 'utf8').catch(() => '');
    if (old.split('\n').some(line => {
      try { const row = JSON.parse(line); return `${row.backend}/${row.kind}/${row.detectedVersion}${row.detail ? `/${JSON.stringify(row.detail)}` : ''}` === key; }
      catch { return false; }
    })) return;
    const row = { backend, kind, detectedVersion: version, verifiedVersion: VERIFIED[backend], at: new Date().toISOString(), ...(extra ? { detail: extra } : {}) };
    const appended = old + JSON.stringify(row) + '\n';
    const bytes = Buffer.from(appended);
    const clipped = bytes.length > MAX_BYTES ? bytes.subarray(bytes.length - MAX_BYTES / 2).toString('utf8').replace(/^[^\n]*\n/, '') : appended;
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(file, clipped);
  });
  queues.set(file, next);
  return next.catch(() => {});
}
