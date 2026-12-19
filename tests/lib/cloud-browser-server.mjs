// 中継からサーバーへ渡る一度限りの接続範囲を、試験のブラウザーに渡す。
import fs from 'node:fs';
import { forwardBrowserScope } from '../../core/remote/browser-workspace.mjs';

const base = {
  hostKind: 'cloud', workspaceKind: 'organization', workspaceRole: 'admin', owner: true,
  tenantId: process.env.PLEIAD_CLOUD_TENANT_ID, uid: 'user-admin',
};
const scope = process.env.TEST_BROWSER_SCOPE ? { ...base, ...JSON.parse(process.env.TEST_BROWSER_SCOPE) } : base;
const { handle } = forwardBrowserScope(scope, '/ws');
fs.writeFileSync(process.env.TEST_BROWSER_HANDLE, handle);
if (process.env.TEST_INTERNAL_SESSION) {
  const { setSessionData } = await import('../../core/store.mjs');
  await setSessionData(process.env.TEST_INTERNAL_SESSION, 'bot', { kind:'learner' });
}
await import('../../core/server.mjs');
