// 登録済み Claude アカウントのコネクター設定と、再起動時の読み込みを確かめる。
import { withServer } from '../lib/server-harness/server.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { registry } from '../../core/ops/index.mjs';
import { createClaudeConnectorSettings, CONNECTORS_FILE } from '../../core/claude-connectors.mjs';
import { createClaudeAccounts } from '../../core/claude-accounts.mjs';

export const name = 'claude-connectors-off';
export const title = 'Claude コネクターの設定は人だけが変更でき、旧設定が一覧に影響しない';
const ACCOUNT_ID = 'acct-0123456789ab';

export default async function (t) {
  // 1. 設定の口・画面・操作の一覧に出ていない / server の入口
  const settings = createClaudeConnectorSettings({ dataDir: os.tmpdir() });
  // 書くのは人だけの操作 accounts.setConnectors とアカウントの削除だけ
  t.ok('設定の口は read・list と、書き込みの setEnabled・remove だけ', JSON.stringify(Object.keys(settings).sort()) === JSON.stringify(['file', 'list', 'read', 'remove', 'setEnabled']));
  for (const via of ['mcp', 'cli']) {
    for (const op of ['accounts.setConnectors', 'accounts.refreshConnectors']) {
      const args = { id: ACCOUNT_ID, ...(op === 'accounts.setConnectors' ? { enabled: true } : {}) };
      const result = await registry.invoke({ by: 'agent', via }, op, args);
      t.ok(via + ' に ' + op + ' を公開しない', !result.ok && result.code === 'NOT_FOUND');
    }
  }
  t.ok('設定ファイルは公開設定の一覧に含めない', !JSON.stringify(registry.settings).includes(CONNECTORS_FILE));
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-cn-left-')));
  try {
    await fs.writeFile(path.join(dir, 'claude-accounts.json'), JSON.stringify({ version: 1, accounts: [{ id: ACCOUNT_ID, name: 'fake-account', createdAt: '2026-01-01T00:00:00.000Z' }] }));
    await fs.writeFile(path.join(dir, CONNECTORS_FILE), JSON.stringify({ version: 1, accounts: { [ACCOUNT_ID]: { enabled: true } } }));
    const accounts = createClaudeAccounts({ dataDir: dir, cliConfig: path.join(dir, 'no-cli.json') });
    const resolved = await accounts.resolve(ACCOUNT_ID);
    const listed = await accounts.list();
    t.ok('設定ファイルが残っていても、アカウントの解決は一覧の行（id・名前）だけ・一覧にコネクターの項目は出ない',
      JSON.stringify(resolved) === JSON.stringify({ id: ACCOUNT_ID, name: 'fake-account' }) && JSON.stringify(listed).includes(ACCOUNT_ID) && !JSON.stringify(listed).includes('connectors'));
    t.ok('get は一覧の行（id・名前）だけを返す。無い id は null',
      JSON.stringify(await accounts.get(ACCOUNT_ID)) === JSON.stringify({ id: ACCOUNT_ID, name: 'fake-account' }) && await accounts.get('acct-000000000000') === null);
    await withServer(async (_, run) => {
      const reads = await run('restore', ACCOUNT_ID);
      t.ok('再起動で認証を待たず、登録名とコネクター設定を読む',
        reads.name === 'fake-account' && reads.enabled === true && reads.auth === 0, JSON.stringify(reads));
    }, { dataDir: dir, backends: 'fake,claude' });
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }); }
  }
