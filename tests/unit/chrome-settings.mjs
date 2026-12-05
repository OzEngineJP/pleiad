import assert from 'node:assert/strict';
import { browserAccessOf, browserAccessWrites, browserSitesOf, browserSitesWrites, chromeProfilesError, allowedProfileKeys } from '../../web/operation-access.mjs';

export const name = 'chrome-settings';
export const title = '設定 › 操作の権限: ブラウザーの権限・サイト・Chrome のプロフィール';

export default async function (t) {
  assert.equal(browserAccessOf({}), 'always');
  assert.equal(browserAccessOf({ confirmAgentSites: true }), 'ask');
  assert.equal(browserAccessOf({ browserAccess: 'off', confirmAgentSites: true }), 'off');
  assert.deepEqual(browserAccessWrites('off'), [['confirmAgentSites', true], ['confirmExternalLoads', true], ['browserAccess', 'off']]);
  assert.deepEqual(browserAccessWrites('ask').at(-1), ['browserAccess', null]);
  assert.deepEqual(browserAccessWrites('always'), [['browserAccess', null], ['confirmAgentSites', false], ['confirmExternalLoads', false]]);
  t.ok('権限の 3 択は既存の確認スイッチから読み、緩まない順で書く', true);

  const prefs = { agentSitePermissions: [{ origin: 'https://a.example', mode: 'always', agent: 'claude' }, { origin: 'https://b.example', mode: 'ask' }], externalSitePermissions: [{ origin: 'https://a.example', mode: 'ask' }] };
  assert.deepEqual(browserSitesOf(prefs), [{ origin: 'https://a.example', mode: 'ask' }, { origin: 'https://b.example', mode: 'ask' }]);
  const writes = browserSitesWrites(prefs, [{ origin: 'https://a.example', mode: 'always' }]);
  assert.equal(writes.error, undefined);
  assert.equal(writes.agentSitePermissions[0].agent, 'claude', '変えなかった行の絞り込みは残す');
  assert.equal(browserSitesOf(writes).length, 1);
  assert(browserSitesWrites(prefs, [{ origin: 'https://a.example/path', mode: 'always' }]).error, 'origin 以外は断る');
  t.ok('許可したサイトは origin ごとに厳しい方へまとめて読み書きする', true);

  const def = { browser: 'chrome', dir: 'Default' };
  const work = { browser: 'chrome', dir: 'Profile 1' };
  assert.equal(chromeProfilesError(null, def), null);
  assert.equal(chromeProfilesError([def], def), null);
  assert(chromeProfilesError([], def), '空は断る');
  assert(chromeProfilesError([work], def), '既定を含まなければ断る');
  assert(chromeProfilesError([def, def], def), '重複は断る');
  assert.deepEqual([...allowedProfileKeys({ chromeProfiles: [def, work] })], ['chrome:Default', 'chrome:Profile 1']);
  assert.equal(allowedProfileKeys({}), null);
  t.ok('使ってよいプロフィールは 1 つ以上残り、既定を外せないことをサーバーの検査が守る', true);
}
