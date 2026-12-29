// 設定の項目の出し分け。設定の行は欄（画面・ホスト）のある設定か項目を指し、欄の写しは定義と同じで、判定は shows() の 1 つ。
import { z } from 'zod';
import { generateSettingShows } from '../../scripts/generate-setting-shows.mjs';
import { SETTING_SHOWS } from '../../web/setting-shows.generated.mjs';
import { validShows } from '../../web/shows-rule.mjs';
import { settingsPageList } from '../../web/settings-pages.mjs';
import { settingsPages } from '../../web/frame-settings.mjs';
import { defineSetting } from '../../core/ops/registry.mjs';
import { registry } from '../../core/ops/index.mjs';
import { HOST_ONLY_COMMANDS } from '../../core/ops/policy.mjs';
import { settingsDestination, saveSection, savePath } from '../../web/ui/data/settings-hosts.mjs';
import { frameHash, readFrameRoute } from '../../web/frame-routes.mjs';
import { nearbyOnly, hostKindOf, ITEM_SHOWS, shows } from '../../web/setting-shows.mjs';

export const name = 'setting-shows';
export const traits = ['snapshot'];
export const title = '設定の項目の出し分け: 行は欄のある設定・項目を指し、画面とホストの種類で shows() が決める';

export default async function (t) {
  const pc = { screen: 'desktop', host: 'pc' };
  for (const [item, command] of [['notify.addPhone', 'remotePairingStart'], ['ai.plusLogin', 'plusLogin'],
    ['remote.manage', 'setRemoteSettings'], ['remote.pair', 'remotePairingStart'], ['remote.connection', 'remoteRevoke'],
    ['notify.phones', 'setNotifyDevice'], ['voice', 'invoke'], ['secrets.list', 'setApiKey'], ['page.plugins/mcp', 'savePlyMcp'], ['sharing', 'sharedHostPolicySet'],
    ['page.plugins/instructions', 'setPlyInstructions'], ['page.plugins/outside', 'invoke']]) {
    t.ok(item + ' の遠隔操作はサーバーの許可と一致する', shows(item, pc) &&
      shows(item, { ...pc, remote: true }) === !HOST_ONLY_COMMANDS.has(command)
      && (!HOST_ONLY_COMMANDS.has(command) || nearbyOnly.get(item) === command));
  }
  const hostId = 'b'.repeat(26);
  for (const cloud of [true, false]) {
    const hosts = { own: () => 'a', list: () => [{ id: hostId, cloud }] };
    const [plugins] = settingsPageList({ settings: [], t: id => id, hosts, hostId }, 'plugins');
    t.ok('外の AI から使うタブは選んだ PC だけで表示する ' + cloud, plugins.tabs.some(tab => tab.id === 'outside') === !cloud);
  }
  for (const [page] of settingsPages) {
    const supported = ['general', 'notify', 'voice', 'chat', 'delegation', 'access', 'connections', 'remote', 'plugins', 'secrets'].includes(page);
    t.ok(page + ' の宛先を対応済みのページだけ替える',
      settingsDestination(page, 'host', hostId, 'a').id === (supported ? hostId : 'a')
      && settingsDestination(page, 'account', hostId, 'a').id === 'a');
  }
  for (const tab of ['allow', 'hosts', 'share']) {
    const { position, id } = settingsDestination('remote', 'host', hostId, 'a', tab);
    t.ok('リモート接続 ' + tab + ' は、選ぶ欄を出すなら選んだ PC、出さないなら手元を扱う',
      tab === 'hosts' ? !position && id === 'a' : Boolean(position) && id === hostId);
  }
  for (const item of ['mcp.browserLogin', 'agents.cli', 'agents.install', 'chrome.manage', 'computer.addApp']) {
    t.ok(item + ' はその PC でだけ操作できる', shows(item, pc) && !shows(item, { ...pc, remote: true }));
  }
  for (const [page, tab, section, row] of [['access', 'shell', 'setup', 'shellTool.fake'],
    ['access', '', 'browser'], ['connections', '', 'setup'], ['chat', '', 'chatDefaults'], ['plugins', 'outside', 'services'], ['plugins', 'hooks', 'hooks'], ['secrets', '', 'apiKeys']]) {
    t.ok(page + tab + ' の写しと待ちの戻り先', saveSection(page, tab) === section &&
      savePath(section, row).join('/') === [page, tab].filter(Boolean).join('/'));
  }
  const hash = frameHash({ area: 'settings', path: ['chat'], hostId });
  t.ok('設定の住所のホストと古い住所', hash === '#pleiad/settings/host/' + hostId + '/chat' &&
    readFrameRoute(hash).hostId === hostId && !readFrameRoute('#pleiad/settings/chat').hostId);
  for (const [name, rule] of Object.entries(ITEM_SHOWS)) {
    t.ok(`${name}: 設定のキーやページの名前と重ならない`, !Object.hasOwn(SETTING_SHOWS, name) && !name.startsWith('page.'));
    t.ok(`${name}: 項目の表示条件が正しい`, validShows(rule));
  }
  for (const [id, , , , rule] of settingsPages) {
    t.ok(`${id}: ページの表示条件が正しい`, validShows(rule));
  }
  await generateSettingShows({ check: true });

  const def = (extra) => ({ key: 'planted', summary: 'agent:settings.planted', risk: 'read', schema: z.string(), default: '', read: () => '', sync: false, ...extra });
  const rejects = (shape) => { try { defineSetting(def(shape)); return false; } catch (error) { return /shows/.test(error.message); } };
  t.ok('shows の無い・壊れた設定は定義の時点で落ちる', rejects({}) && rejects({ shows: { screens: ['desktop'] } })
    && rejects({ shows: { screens: ['desktop'], hosts: [] } }) && rejects({ shows: { screens: ['tablet'], hosts: ['pc'] } }));
  t.ok('正しい shows は通る', !rejects({ shows: { screens: ['desktop'], hosts: ['pc'] } }));

  const listed = await registry.get('settings.list');
  t.ok('settings.list の答えの形に shows は足していない', !JSON.stringify(Object.keys(listed.output.shape.settings.element.shape)).includes('shows'));

  const cloud = { screen: 'browser', host: 'cloud' };
  t.ok('クラウドでは PC にしか対象の無い設定を出さない', !shows('computerUse', cloud) && !shows('chromeIdleCloseMinutes', cloud) && !shows('account', cloud));
  t.ok('ブラウザー版でも PC につなげば出る', shows('computerUse', { screen: 'browser', host: 'pc' }) && shows('mcp.browserLogin', { screen: 'browser', host: 'pc' }));

  t.ok('ホストの種類: ブラウザー版は Plus の状態（ホストが分かる前もクラウド）、PC の窓は hostCapabilities で決まる',
    hostKindOf({ host: { kind: 'cloud' }, state: 'cloud-stopped' }, null) === 'cloud'
    && hostKindOf({ state: 'cloud-stopped' }, null) === 'cloud'
    && hostKindOf({ state: 'idle' }, null) === 'cloud' && hostKindOf({ state: 'loading-hosts' }, {}) === 'cloud'
    && hostKindOf({ host: { kind: 'pc' } }, { hostKind: 'cloud' }) === 'pc'
    && hostKindOf(undefined, { hostKind: 'cloud' }) === 'cloud'
    && hostKindOf(undefined, {}) === 'pc' && hostKindOf(undefined, null) === 'pc');
}
