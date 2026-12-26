// 既定のレジストリ。操作を足したら、領域のファイルに書いてここで集める（集め忘れは tests/unit/ops-coverage.mjs が落とす）。
// 設定は `export const settings = [defineSetting(…)]` で出し、ここで集める（今は settings.mjs に置く。持ち主のモジュールへ移していく）。
import { createRegistry } from './registry.mjs';
import { isReviewMode, reviewRegistry } from '../review-mode.mjs';
import { appOps } from './app.mjs';
import { sessionOps } from './sessions.mjs';
import { workspaceOps } from './workspace.mjs';
import { conversationOps } from './conversations.mjs';
import { agentOps } from './agents.mjs';
import { accountOps } from './accounts.mjs';
import { resumeOps } from './resume.mjs';
import { statusOps } from './statuses.mjs';
import { settingOps, settings } from './settings.mjs';
import { delegationOps } from './delegation.mjs';
import { worktreeOps } from './worktrees.mjs';
import { notifyOps } from './notify.mjs';
import { hookOps } from './hooks.mjs';
import { compatOps } from './compat.mjs';
import { computerOps } from './computer.mjs';
import { browserOps } from './browser.mjs';
import { mcpOps } from './mcp.mjs';
import { contextOps } from './context.mjs';
import { remoteOps } from './remote.mjs';
import { probeOps } from './probe.mjs';
import { gitOps } from './git.mjs';
import { gitPrsOps } from './git-prs.mjs';
import { shellOps } from './shell.mjs';
import { sessionWorkOps } from './session-work.mjs';
import { fileOps } from './files.mjs';
import { attachmentOps } from './attachments.mjs';
import { channelOps } from './channels.mjs';
import { draftOps } from './drafts.mjs';
import { todoOps, todoListOps } from './todos.mjs';
import { todoBoardOps } from '../plus/todo-boards.mjs';
import { botOps } from './bots.mjs';
import { memoryOps } from './memory.mjs';
import { brainOps } from './brain.mjs';
import { routineOps } from './routines.mjs';
import { voiceOps } from './voice.mjs';
import { callOps } from './call.mjs';
import { apiKeyOps } from './api-keys.mjs';
import { secretOps } from './secrets.mjs';
import { notificationOps } from './notifications.mjs';
import { plusOps } from './plus.mjs';
import { rowOps } from './rows.mjs';
import { placeOps } from './place.mjs';
import { itemOps } from './items.mjs';

// 権限の配線を確かめる検査用の操作は、fake バックエンドを有効にしたとき（テスト）だけ載せる
const withProbe = String(process.env.PLEIAD_BACKENDS ?? '').split(',').map((s) => s.trim()).includes('fake');

const fullRegistry = createRegistry({
  ops: [...appOps, ...sessionOps, ...resumeOps, ...conversationOps, ...workspaceOps, ...agentOps, ...accountOps, ...statusOps, ...settingOps, ...delegationOps,
    ...worktreeOps, ...notifyOps, ...hookOps, ...compatOps, ...computerOps, ...browserOps, ...mcpOps, ...contextOps, ...remoteOps,
    ...gitOps, ...gitPrsOps, ...shellOps, ...sessionWorkOps, ...fileOps, ...attachmentOps, ...channelOps, ...draftOps, ...todoOps, ...todoListOps, ...todoBoardOps, ...botOps, ...memoryOps, ...brainOps, ...routineOps, ...notificationOps, ...voiceOps, ...callOps, ...apiKeyOps, ...secretOps, ...plusOps, ...rowOps, ...placeOps, ...itemOps, ...(withProbe ? probeOps : [])],
  settings: [...settings],
});

// 審査モードでは、許可の一覧にある操作だけ見せる・通す（core/review-mode.mjs）
export const registry = isReviewMode() ? reviewRegistry(fullRegistry) : fullRegistry;

export { createRegistry, defineOp, defineSetting, OpError } from './registry.mjs';
