// 中継からサーバーへ渡る一度限りの接続範囲を、試験のブラウザーに渡す。
import fs from 'node:fs';
import { forwardBrowserScope } from '../../core/remote/browser-workspace.mjs';

const { handle } = forwardBrowserScope({
  hostKind: 'cloud', workspaceKind: 'organization', workspaceRole: 'admin', owner: true,
  tenantId: process.env.PLEIAD_CLOUD_TENANT_ID, uid: 'user-admin',
}, '/ws');
fs.writeFileSync(process.env.TEST_BROWSER_HANDLE, handle);
await import('../../core/server.mjs');
