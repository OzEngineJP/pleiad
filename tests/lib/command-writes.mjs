// 画面が送った命令が、変更か読み取りか。操作の一覧（core/ops の risk）と、操作に載っていない命令の表（tests/ops-baseline.json）から決める。
// 表の理由の種類（human-only・ui-internal など）は読み取りと変更を分けないので、読むだけの命令をここで名指しする。
// 名指しに無いものは変更として扱う（新しい命令は、読むだけだと書くまで変更の側に入る）。
import { readFileSync } from 'node:fs';
import { registry } from '../../core/ops/index.mjs';

const { commands } = JSON.parse(readFileSync(new URL('../ops-baseline.json', import.meta.url), 'utf8'));

/** 読むだけの命令と、画面の見え方だけを伝える命令（presence・watchSession・pageEnv・pageWatch） */
export const READ_COMMANDS = new Set([
  'claudeAccounts', 'sharedHostPolicy', 'onboardingStatus', 'loadSession', 'watchSession', 'hostCapabilities', 'resolvePath',
  'workspaceHosts', 'prefs', 'hookTargets', 'plyHookPreview', 'uploadCheck', 'cliSelectionStatus', 'cliSelectionProbe',
  'presence', 'pageEnv', 'pageResolve', 'pageWatch',
]);

/** 画面を配ったホストへの合図（人が触っている・重い）。設定の変更ではない */
const SIGNALS = new Set(['app.userActive', 'app.reportSlow']);

/** @returns {{ name: string, write: boolean }} どちらの表にも無い命令は失敗にする */
export function classifyCommand(command, args = {}) {
  if (command === 'invoke') {
    const op = registry.get(args.op);
    if (!op) throw new Error('分類の無い操作: ' + args.op);
    return { name: args.op, write: op.risk !== 'read' && !SIGNALS.has(args.op) };
  }
  const op = registry.getLegacy(command);
  if (op) return { name: command, write: op.risk !== 'read' };
  if (!(command in commands)) throw new Error('分類の無い命令: ' + command);
  // ワークスペースの一覧の読みと切り替えは、同じ命令の引数で分かれる
  if (command === 'remotePcWorkspaces') return { name: command, write: args.enabled !== undefined };
  return { name: command, write: !READ_COMMANDS.has(command) };
}

/** 名指ししたのに、もう表に無い命令 */
export const staleReads = () => [...READ_COMMANDS].filter(name => !(name in commands));
